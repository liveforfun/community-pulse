'use strict';

// robots.txt 의 `User-agent: *` 규칙으로 글 주소를 열어도 되는지 판단한다.
// 디시는 갤러리 안의 개별 글을 Disallow 로 막아 두기도 해서(부동산갤 2건 확인) 글마다 확인해야 한다.
// 규칙은 상태 파일에 24시간 캐시한다.

const http = require('../http');

const TTL_MS = 24 * 3600 * 1000;

function parse(text) {
    const rules = [];
    let inStar = false;
    let lastWasAgent = false;
    String(text || '').split(/\r?\n/).forEach(line => {
        const m = /^\s*([\w-]+)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line);
        if (!m) return;
        const key = m[1].toLowerCase();
        if (key === 'user-agent') {
            if (!lastWasAgent) inStar = false;
            if (m[2] === '*') inStar = true;
            lastWasAgent = true;
            return;
        }
        lastWasAgent = false;
        if (inStar && (key === 'allow' || key === 'disallow') && m[2]) {
            rules.push({ allow: key === 'allow', path: m[2] });
        }
    });
    return rules;
}

function matches(rulePath, p) {
    const body = rulePath.replace(/\$$/, '');
    const re = new RegExp('^' + body.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') +
        (rulePath.endsWith('$') ? '$' : ''));
    return re.test(p);
}

/** 가장 긴 규칙이 이긴다. 같은 길이면 Allow 가 이긴다. */
function isAllowed(rules, url) {
    const u = new URL(url);
    const p = u.pathname + u.search;
    let best = null;
    rules.forEach(r => {
        if (!matches(r.path, p)) return;
        if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
    });
    return !best || best.allow;
}

/**
 * @param {object} cache 상태 파일의 robots 캐시 { origin: {fetchedAt, rules, ok} }
 * @returns {Promise<{allowed: boolean, known: boolean}>} known=false 면 robots.txt 를 못 읽었다 → 확인하지 않는다
 */
async function check(cache, url, now) {
    const origin = new URL(url).origin;
    let entry = cache[origin];
    if (!entry || now - entry.fetchedAt > TTL_MS) {
        const res = await http.get(origin + '/robots.txt', { retries: 1 });
        // 404 = robots.txt 없음 = 제한 없음. 그 밖의 실패는 판단 불가로 둔다.
        entry = {
            fetchedAt: now,
            ok: res.ok || res.status === 404,
            rules: res.ok ? parse(res.body) : []
        };
        cache[origin] = entry;
    }
    if (!entry.ok) return { allowed: false, known: false };
    return { allowed: isAllowed(entry.rules, url), known: true };
}

module.exports = { check, parse, isAllowed };
