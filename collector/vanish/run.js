'use strict';

// 사라진 인기글 추적 (2단계: 비공개 시험 운영. 공개 화면 없음)
//
// 30분 수집 직후 한 번 실행된다.
//  1) 이번 스냅샷에서 커뮤니티별 상위 5개 글을 추적 목록에 넣는다.
//     (전체 TOP 20 으로 고르면 점수가 큰 루리웹이 대부분이라 요청 예산을 넘고,
//      삭제가 가장 많은 디시는 거의 안 잡힌다 — 2026-12 실측)
//  2) 목록에 떠 있는 글은 살아 있다 → 따로 확인하지 않는다(추가 요청 0).
//     목록에서 빠진 글만 빠진 직후 · 1일 · 7일 뒤에 글 주소를 열어 본다.
//  3) 삭제·숨김은 두 번 연속 확인됐을 때만 확정한다(차단·일시 오류를 삭제로 세지 않는다).
//
// 차단 방지:
//  - 사이트마다 회차당 요청 상한(MAX_PER_RUN), 같은 사이트는 한 번에 하나씩 5~8초 간격
//  - 판정에 필요한 만큼만 받는다(HEAD / 응답 코드만 / 앞 4KB)
//  - 403·429·430·503 이 오거나, 이번 회차 목록 수집이 그 사이트에서 막혔으면 그 사이트 확인을 6시간 멈춘다
//  - robots.txt(User-agent: *) 가 막은 글은 열지 않는다
//  - 브라우저 위장·프록시·IP 바꾸기는 하지 않는다
//
// 저장: 비공개 R2 버킷(community-pulse-private) ← private/vanish/ (git 에도, 공개 버킷에도 두지 않는다)
// 로그: Actions 로그는 공개이므로 제목·주소를 찍지 않고 건수만 남긴다.
//
// 실행: node collector/vanish/run.js            (data/latest.json 기준)
//       VANISH_DIR=... MAX_PER_RUN=... 로 바꿀 수 있다.

const fs = require('fs');
const path = require('path');
const detect = require('./detect');
const robots = require('./robots');

const ROOT = path.join(__dirname, '..', '..');
const DIR = path.resolve(ROOT, process.env.VANISH_DIR || 'private/vanish');
const STATE_FILE = path.join(DIR, 'state.json');
const EVENTS_DIR = path.join(DIR, 'events');
const SUMMARY_FILE = path.join(DIR, 'summary.json');

const TRACK_PER_COMMUNITY = 5;
const MAX_PER_RUN = Number(process.env.MAX_PER_RUN) || 12; // 호스트당 회차(30분)당 → 시간당 최대 24회
const GAP_MS = 5000;
const JITTER_MS = 3000;
const BLOCK_PAUSE_MS = 6 * 3600 * 1000;
const RETRY_MS = 25 * 60 * 1000; // 다음 회차
const CHECK_OFFSETS_MS = [0, 24, 168].map(h => h * 3600 * 1000);
const MAX_UNKNOWN = 6;
const TITLE_RETENTION_DAYS = 30;

const HOUR = 3600 * 1000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const iso = t => new Date(t).toISOString();

function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return fallback;
    }
}

function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data) + '\n');
}

/**
 * 같은 글이 주소 꼬리(쿼리)만 바뀌어 다른 글로 잡히지 않게 한다.
 * 루리웹은 ?m=…&t=… 이 회차마다 바뀌고, 디시는 &page= 가 붙는다. 확인 요청도 이 주소로 보낸다.
 */
function postKey(it) {
    try {
        const u = new URL(it.url);
        if (it.community === 'ruliweb') return u.origin + u.pathname;
        if (it.community === 'dc_stock' || it.community === 'dc_realestate') {
            return u.origin + u.pathname + '?id=' + u.searchParams.get('id') + '&no=' + u.searchParams.get('no');
        }
        return it.url;
    } catch (e) {
        return it.url;
    }
}

function kstDay(t) {
    return new Date(t + 9 * HOUR).toISOString().slice(0, 10);
}

// ---------- 1) 스냅샷 반영 ----------

function updateFromSnapshot(state, snap, now) {
    const sourceStatus = {};
    (snap.sources || []).forEach(s => { sourceStatus[s.id] = s.status; });

    // 목록 수집 자체가 막힌 사이트는 글 확인도 쉰다 — 본 수집이 우선이다
    Object.keys(sourceStatus).forEach(id => {
        if (sourceStatus[id] === 'blocked') state.blocked[id] = iso(now + BLOCK_PAUSE_MS);
    });

    const onList = new Set();
    (snap.clusters || []).forEach(c => (c.items || []).forEach(it => { if (it.url) onList.add(postKey(it)); }));

    // 묶음은 점수순으로 정렬돼 있다
    let added = 0;
    const perCommunity = {};
    (snap.clusters || []).forEach((c, rank) => (c.items || []).forEach(it => {
        if (!it.url || !detect.supports(it.community)) return;
        perCommunity[it.community] = (perCommunity[it.community] || 0) + 1;
        if (perCommunity[it.community] > TRACK_PER_COMMUNITY) return;
        const key = postKey(it);
        let p = state.posts[key];
        if (!p) {
            p = state.posts[key] = {
                c: it.community, t: it.title, first: snap.capturedAt, lastOnList: snap.capturedAt,
                bestRank: rank + 1, status: 'tracking', dropped: null, step: 0, next: null,
                pending: null, unknown: 0, checks: 0
            };
            added++;
        }
        p.bestRank = Math.min(p.bestRank, rank + 1);
    }));

    let dropped = 0;
    Object.keys(state.posts).forEach(url => {
        const p = state.posts[url];
        if (p.status !== 'tracking') return;
        if (onList.has(url)) {
            // 다시 떠 있으면 살아 있다. 빠졌다 돌아온 글은 일정을 처음부터 다시 잡는다.
            p.lastOnList = snap.capturedAt;
            p.dropped = null;
            p.step = 0;
            p.next = null;
            p.pending = null;
            return;
        }
        // 이번 회차에 그 사이트 목록을 못 받았으면 "빠졌다"고 판단할 수 없다
        if (sourceStatus[p.c] !== 'ok') return;
        if (!p.dropped) {
            p.dropped = snap.capturedAt;
            p.step = 0;
            p.next = iso(now);
            dropped++;
        }
    });
    return { added, dropped };
}

// ---------- 2) 확인 ----------

function dueList(state, now) {
    const bySite = {};
    Object.keys(state.posts).forEach(url => {
        const p = state.posts[url];
        if (p.status !== 'tracking' || !p.next || Date.parse(p.next) > now) return;
        (bySite[p.c] = bySite[p.c] || []).push(url);
    });
    // 확정 대기 → 막 빠진 글 → 오래 기다린 글 순
    Object.keys(bySite).forEach(site => bySite[site].sort((a, b) => {
        const pa = state.posts[a];
        const pb = state.posts[b];
        return (pb.pending ? 1 : 0) - (pa.pending ? 1 : 0) || pa.step - pb.step || Date.parse(pa.next) - Date.parse(pb.next);
    }));
    return bySite;
}

function finalize(state, url, p, kind, now, events) {
    p.status = kind;
    p.finalAt = iso(now);
    p.next = null;
    events.push({
        kind, c: p.c, t: p.t, url,
        firstSeen: p.first, lastOnList: p.lastOnList, detectedAt: iso(now), bestRank: p.bestRank,
        // 목록에 처음 뜬 때부터 마지막으로 목록에 보인 때까지 = 최소 생존 시간
        minutesOnList: Math.round((Date.parse(p.lastOnList) - Date.parse(p.first)) / 60000)
    });
}

function advance(p, now) {
    p.step++;
    if (p.step >= CHECK_OFFSETS_MS.length) {
        p.status = 'survived';
        p.finalAt = iso(now);
        p.next = null;
        return;
    }
    p.next = iso(Date.parse(p.dropped) + CHECK_OFFSETS_MS[p.step]);
}

async function checkSite(site, urls, limit, state, now, events, tally) {
    const t = (tally[site] = { checked: 0, alive: 0, deleted: 0, hidden: 0, unknown: 0, robots: 0, blocked: false });
    if (state.blocked[site] && Date.parse(state.blocked[site]) > now) {
        t.blocked = true;
        return;
    }
    for (const url of urls.slice(0, limit)) {
        const p = state.posts[url];
        const rb = await robots.check(state.robots, url, Date.now());
        if (!rb.known) {
            p.next = iso(Date.now() + RETRY_MS);
            t.unknown++;
            continue;
        }
        if (!rb.allowed) {
            p.status = 'robots';
            p.next = null;
            t.robots++;
            continue;
        }

        const r = await detect.check(p.c, url);
        p.checks++;
        p.lastStatus = r.status;
        t.checked++;

        if (r.state === 'blocked') {
            state.blocked[site] = iso(Date.now() + BLOCK_PAUSE_MS);
            p.next = iso(Date.now() + RETRY_MS);
            t.blocked = true;
            break;
        }
        if (r.state === 'deleted' || r.state === 'hidden') {
            if (p.pending === r.state) {
                finalize(state, url, p, r.state, Date.now(), events);
                t[r.state]++;
            } else {
                p.pending = r.state;
                p.next = iso(Date.now() + RETRY_MS);
            }
        } else if (r.state === 'alive') {
            p.pending = null;
            p.unknown = 0;
            t.alive++;
            advance(p, Date.now());
        } else {
            p.unknown++;
            t.unknown++;
            if (p.unknown >= MAX_UNKNOWN) {
                p.unknown = 0;
                advance(p, Date.now());
            } else {
                p.next = iso(Date.now() + RETRY_MS);
            }
        }
        await sleep(GAP_MS + Math.random() * JITTER_MS);
    }
}

// ---------- 3) 저장 · 정리 · 요약 ----------

function appendEvents(events) {
    const byDay = {};
    events.forEach(e => { (byDay[kstDay(Date.parse(e.detectedAt))] = byDay[kstDay(Date.parse(e.detectedAt))] || []).push(e); });
    Object.keys(byDay).forEach(day => {
        const file = path.join(EVENTS_DIR, day + '.json');
        writeJson(file, readJson(file, []).concat(byDay[day]));
    });
}

/** 제목·주소는 30일만 둔다. 그 뒤로는 통계에 필요한 값만 남긴다. */
function purge(state, now) {
    const cutoff = now - TITLE_RETENTION_DAYS * 24 * HOUR;
    Object.keys(state.posts).forEach(url => {
        const p = state.posts[url];
        if (p.status !== 'tracking' && p.finalAt && Date.parse(p.finalAt) < cutoff) delete state.posts[url];
        else if (p.status === 'tracking' && Date.parse(p.first) < cutoff) delete state.posts[url];
    });
    if (!fs.existsSync(EVENTS_DIR)) return;
    const cutoffDay = kstDay(cutoff);
    fs.readdirSync(EVENTS_DIR).filter(f => f.endsWith('.json') && f.slice(0, 10) < cutoffDay).forEach(f => {
        const file = path.join(EVENTS_DIR, f);
        const list = readJson(file, []);
        if (!list.some(e => e.t || e.url)) return;
        writeJson(file, list.map(e => { const o = Object.assign({}, e); delete o.t; delete o.url; return o; }));
    });
}

function median(nums) {
    if (nums.length === 0) return null;
    const s = nums.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}

function buildSummary(state, now) {
    const fromDay = kstDay(now - 6 * 24 * HOUR);
    const events = [];
    if (fs.existsSync(EVENTS_DIR)) {
        fs.readdirSync(EVENTS_DIR).filter(f => f.slice(0, 10) >= fromDay).forEach(f => {
            readJson(path.join(EVENTS_DIR, f), []).forEach(e => events.push(e));
        });
    }
    const byCommunity = {};
    const bump = (c, k) => {
        byCommunity[c] = byCommunity[c] || { tracked: 0, tracking: 0, deleted: 0, hidden: 0, survived: 0, robots: 0 };
        byCommunity[c][k]++;
    };
    Object.keys(state.posts).forEach(url => {
        const p = state.posts[url];
        if (Date.parse(p.first) < now - 7 * 24 * HOUR) return;
        bump(p.c, 'tracked');
        if (p.status !== 'deleted' && p.status !== 'hidden') bump(p.c, p.status);
    });
    events.forEach(e => bump(e.c, e.kind));
    const deleted = events.filter(e => e.kind === 'deleted');
    return {
        generatedAt: iso(now),
        windowDays: 7,
        fromDay,
        deleted: deleted.length,
        hidden: events.length - deleted.length,
        medianMinutesOnList: median(deleted.map(e => e.minutesOnList)),
        byCommunity,
        blocked: state.blocked
    };
}

async function main() {
    const now = Date.now();
    const snap = readJson(path.join(ROOT, 'data', 'latest.json'), null);
    if (!snap) {
        console.log('사라진 인기글: data/latest.json 이 없어 건너뛴다');
        return;
    }
    const state = readJson(STATE_FILE, null) || { version: 1, posts: {}, robots: {}, blocked: {} };

    const { added, dropped } = updateFromSnapshot(state, snap, now);
    const due = dueList(state, now);
    const events = [];
    const tally = {};
    // 예산은 사이트(호스트) 단위다. 디시 주식갤·부동산갤은 같은 호스트라 하나의 예산을 나눠 쓰고 차례로 돈다.
    const byHost = {};
    Object.keys(due).forEach(site => {
        const host = new URL(due[site][0]).host;
        (byHost[host] = byHost[host] || []).push(site);
    });
    const limits = {};
    await Promise.all(Object.keys(byHost).map(async host => {
        const sites = byHost[host];
        for (const site of sites) {
            limits[site] = Math.ceil(MAX_PER_RUN / sites.length);
            await checkSite(site, due[site], limits[site], state, now, events, tally);
        }
    }));

    purge(state, Date.now());
    writeJson(STATE_FILE, state);
    appendEvents(events);
    const summary = buildSummary(state, Date.now());
    writeJson(SUMMARY_FILE, summary);

    // 공개 로그: 건수만
    const tracking = Object.values(state.posts).filter(p => p.status === 'tracking').length;
    console.log('사라진 인기글: 새로 추적 ' + added + ' · 목록에서 빠짐 ' + dropped + ' · 추적 중 ' + tracking +
        ' · 7일 삭제 ' + summary.deleted + ' (숨김 ' + summary.hidden + ')');
    Object.keys(tally).sort().forEach(site => {
        const t = tally[site];
        const waiting = due[site].length - Math.min(due[site].length, limits[site]);
        console.log('  ' + site + ': ' + (t.blocked && t.checked === 0 ? '쉬는 중(차단 신호)' :
            '확인 ' + t.checked + ' · 살아있음 ' + t.alive + ' · 삭제 확정 ' + t.deleted + ' · 숨김 ' + t.hidden +
            ' · 판단불가 ' + t.unknown + (t.robots ? ' · robots 제외 ' + t.robots : '') +
            (t.blocked ? ' · 차단 신호로 중단' : '') + (waiting > 0 ? ' · 다음 회차로 ' + waiting : '')));
    });
}

if (require.main === module) {
    main().catch(err => {
        // 수집 체인을 끊지 않는다
        console.log('::warning::사라진 인기글 확인 실패: ' + err.message);
    });
}

module.exports = { updateFromSnapshot, dueList, buildSummary, CHECK_OFFSETS_MS };
