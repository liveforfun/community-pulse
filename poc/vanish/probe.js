'use strict';

// 1단계: 사이트별 "삭제된 글" 응답이 어떻게 생겼는지 실제 표본으로 확인한다 (로컬 전용, 배포 없음).
//
// 최근 스냅샷에서 "인기 목록에 잠깐 떴다가 빨리 사라진 글"을 사이트마다 N개 골라(삭제됐을 가능성이 높다)
// 각 글을 GET 과 HEAD 로 한 번씩 열어 본다. 결과·원본 HTML 은 poc/vanish/out/ 에 남긴다.
//
// 예의: 정직한 UA, robots.txt(User-agent: *) 준수, 사이트당 동시 1개 · 요청 간 6~9초.
// 403/429/430 이 오면 그 사이트는 즉시 멈춘다.
//
// 실행: node poc/vanish/probe.js [사이트당 개수=25]

const fs = require('fs');
const path = require('path');
const https = require('https');
const { URL } = require('url');
const { declaredCharset, USER_AGENT } = require('../../collector/http');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(__dirname, 'out');
const PER_SITE = Number(process.argv[2]) || 25;
const GAP_MS = 6000;
const JITTER_MS = 3000;
const STOP_STATUSES = [403, 429, 430];

const sleep = ms => new Promise(r => setTimeout(r, ms));

function request(url, method, redirects = 3) {
    return new Promise(resolve => {
        const u = new URL(url);
        const req = https.request(u, { method, headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'ko' } }, res => {
            const status = res.statusCode;
            if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
                res.resume();
                return resolve(request(new URL(res.headers.location, u).toString(), method, redirects - 1)
                    .then(r => Object.assign(r, { redirectedFrom: r.redirectedFrom || url })));
            }
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const buf = Buffer.concat(chunks);
                let body = '';
                if (method === 'GET') {
                    const cs = declaredCharset(res.headers, buf) || 'utf-8';
                    try { body = new TextDecoder(cs).decode(buf); } catch (e) { body = buf.toString('utf8'); }
                }
                resolve({ status, finalUrl: url, bytes: buf.length, headers: res.headers, body });
            });
        });
        req.setTimeout(20000, () => { req.destroy(); resolve({ status: 0, finalUrl: url, bytes: 0, error: 'timeout', body: '' }); });
        req.on('error', e => resolve({ status: 0, finalUrl: url, bytes: 0, error: e.message, body: '' }));
        req.end();
    });
}

// ---- robots.txt (User-agent: * 그룹만, 접두어 + * 와일드카드) ----
const robotsCache = {};
async function robotsRules(origin) {
    if (robotsCache[origin]) return robotsCache[origin];
    const r = await request(origin + '/robots.txt', 'GET');
    const rules = [];
    let inStar = false;
    let lastWasAgent = false;
    String(r.body || '').split(/\r?\n/).forEach(line => {
        const m = /^\s*([\w-]+)\s*:\s*(.*?)\s*(#.*)?$/.exec(line);
        if (!m) return;
        const key = m[1].toLowerCase();
        if (key === 'user-agent') {
            if (!lastWasAgent) inStar = false;
            if (m[2] === '*') inStar = true;
            lastWasAgent = true;
            return;
        }
        lastWasAgent = false;
        if (inStar && (key === 'allow' || key === 'disallow') && m[2]) rules.push({ allow: key === 'allow', path: m[2] });
    });
    robotsCache[origin] = rules;
    return rules;
}
function ruleMatches(rule, p) {
    const re = new RegExp('^' + rule.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*').replace(/\\\$$/, '$'));
    return re.test(p);
}
async function allowed(url) {
    const u = new URL(url);
    const p = u.pathname + u.search;
    let best = null;
    (await robotsRules(u.origin)).forEach(r => {
        if (ruleMatches(r.path, p) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
    });
    return !best || best.allow;
}

// ---- 표본 고르기 ----
function pickSamples() {
    const snapDir = path.join(ROOT, 'data', 'snapshots');
    const days = fs.readdirSync(snapDir).sort();
    const posts = new Map(); // url → {community, title, seen, bestRank, firstSlot}
    days.forEach(day => fs.readdirSync(path.join(snapDir, day)).sort().forEach(f => {
        const s = JSON.parse(fs.readFileSync(path.join(snapDir, day, f), 'utf8'));
        (s.clusters || []).forEach((c, rank) => (c.items || []).forEach(it => {
            if (!it.url) return;
            const p = posts.get(it.url) || { url: it.url, community: it.community, title: it.title, seen: 0, bestRank: 1e9, firstSlot: s.slot };
            p.seen++;
            p.bestRank = Math.min(p.bestRank, rank);
            posts.set(it.url, p);
        }));
    }));
    const lastDay = days[days.length - 1];
    const bySite = {};
    posts.forEach(p => {
        if (p.firstSlot.slice(0, 10) >= lastDay) return; // 오늘 뜬 글은 아직 이르다
        (bySite[p.community] = bySite[p.community] || []).push(p);
    });
    const picked = {};
    Object.keys(bySite).forEach(site => {
        const list = bySite[site];
        // 순위가 높았는데 1~2번만 보인 글 = 빨리 사라진 글 → 삭제 후보. 나머지는 대조군(오래 떠 있던 글).
        const quick = list.filter(p => p.seen <= 2).sort((a, b) => a.bestRank - b.bestRank);
        const steady = list.filter(p => p.seen >= 8).sort((a, b) => a.bestRank - b.bestRank);
        const nQuick = Math.ceil(PER_SITE * 0.8);
        picked[site] = quick.slice(0, nQuick).map(p => Object.assign({ group: 'quick' }, p))
            .concat(steady.slice(0, PER_SITE - nQuick).map(p => Object.assign({ group: 'steady' }, p)));
    });
    return picked;
}

function textOf(html) {
    return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

async function probeSite(site, list, results) {
    for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (!(await allowed(p.url))) {
            results.push({ site, url: p.url, group: p.group, skipped: 'robots' });
            continue;
        }
        const g = await request(p.url, 'GET');
        await sleep(1500);
        const h = await request(p.url, 'HEAD');
        const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(g.body || '') || [])[1] || '';
        const file = site + '_' + String(i).padStart(2, '0') + '.html';
        fs.writeFileSync(path.join(OUT, 'html', file), g.body || '');
        results.push({
            site, group: p.group, url: p.url, seen: p.seen, bestRank: p.bestRank,
            get: { status: g.status, bytes: g.bytes, finalUrl: g.finalUrl, redirectedFrom: g.redirectedFrom || null, error: g.error || null },
            head: { status: h.status, finalUrl: h.finalUrl, error: h.error || null },
            title: title.replace(/\s+/g, ' ').trim().slice(0, 120),
            text: textOf(g.body || '').slice(0, 300),
            html: file
        });
        console.log(site, i, p.group, g.status, g.bytes, 'HEAD', h.status, '|', title.replace(/\s+/g, ' ').trim().slice(0, 50));
        if (STOP_STATUSES.includes(g.status) || STOP_STATUSES.includes(h.status)) {
            console.log(site, '차단 신호 — 이 사이트는 여기서 멈춘다');
            break;
        }
        await sleep(GAP_MS + Math.random() * JITTER_MS);
    }
}

(async () => {
    fs.mkdirSync(path.join(OUT, 'html'), { recursive: true });
    const picked = pickSamples();
    Object.keys(picked).forEach(s => console.log('표본', s, picked[s].length));
    const results = [];
    await Promise.all(Object.keys(picked).map(site => probeSite(site, picked[site], results)));
    fs.writeFileSync(path.join(OUT, 'probe.json'), JSON.stringify(results, null, 2));
    console.log('저장: poc/vanish/out/probe.json (' + results.length + '건)');
})();
