'use strict';

// 글 하나가 아직 살아 있는지 확인한다. 사이트별 판정 규칙은 poc/vanish/FINDINGS.md (2026-12-19 실측).
//
// 사이트 부담을 줄이려고 본문을 받지 않거나(HEAD), 응답 코드만 보고 끊거나(status),
// 판정에 필요한 앞부분만 읽고 끊는다(peek). 수집기처럼 정직한 UA 를 쓰고 브라우저를 흉내 내지 않는다.

const https = require('https');
const { URL } = require('url');
const { USER_AGENT } = require('../http');

const TIMEOUT_MS = 15000;
const PEEK_BYTES = 4096;

// 이 응답이 오면 그 사이트 확인을 멈춘다(우회하지 않는다)
const BLOCK_STATUSES = [403, 429, 430, 503];

const RULES = {
    // 디시: 삭제 = 404 + 빈 본문. HEAD 도 404.
    dc_stock: { method: 'HEAD' },
    dc_realestate: { method: 'HEAD' },
    // 루리웹: 삭제 = 404. HEAD 도 404.
    ruliweb: { method: 'HEAD' },
    // 인스티즈: 없는 글 = 410 Gone. (작성자 삭제가 같은지는 운영 중 첫 사례로 확인)
    instiz: { method: 'HEAD' },
    // 인벤: HEAD 는 살아 있는 글에도 404 라 못 쓴다. GET 응답 코드만 보고 본문은 받지 않는다.
    inven: { method: 'GET', readBytes: 0 },
    // 클리앙: 삭제 = 404. 200 인데 로그인 화면이면 회원 전용으로 바뀐 글(숨김).
    clien: {
        method: 'GET',
        readBytes: PEEK_BYTES,
        classify200: head => (/<title>\s*클리앙\s*:\s*로그인/.test(head) ? 'hidden' : 'alive')
    },
    // 웃긴대학: 삭제돼도 200. 본문이 msg.html?…mode=112 로 이동시키는 짧은 페이지다.
    humoruniv: {
        method: 'GET',
        readBytes: PEEK_BYTES,
        classify200: head => (/msg\.html\?[^'"]*mode=112/.test(head) ? 'deleted' : 'alive')
    }
};

function supports(community) {
    return Object.prototype.hasOwnProperty.call(RULES, community);
}

function request(url, rule) {
    return new Promise(resolve => {
        let target;
        try {
            target = new URL(url);
        } catch (e) {
            return resolve({ status: 0, head: '', error: 'invalid url' });
        }
        let done = false;
        const finish = r => {
            if (done) return;
            done = true;
            resolve(r);
        };
        const req = https.request(target, {
            method: rule.method,
            headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'ko' }
        }, res => {
            const status = res.statusCode || 0;
            const location = res.headers.location || null;
            if (rule.method === 'HEAD' || !rule.readBytes || status !== 200) {
                res.destroy();
                return finish({ status, location, head: '' });
            }
            let buf = Buffer.alloc(0);
            res.on('data', chunk => {
                buf = Buffer.concat([buf, chunk]);
                if (buf.length >= rule.readBytes) {
                    res.destroy();
                    finish({ status, location, head: buf.slice(0, rule.readBytes).toString('utf8') });
                }
            });
            res.on('end', () => finish({ status, location, head: buf.toString('utf8') }));
            res.on('error', () => finish({ status, location, head: buf.toString('utf8') }));
        });
        req.setTimeout(TIMEOUT_MS, () => {
            req.destroy();
            finish({ status: 0, head: '', error: 'timeout' });
        });
        req.on('error', err => finish({ status: 0, head: '', error: err.message }));
        req.end();
    });
}

/**
 * @returns {Promise<{state: 'alive'|'deleted'|'hidden'|'unknown'|'blocked', status: number}>}
 */
async function check(community, url) {
    const rule = RULES[community];
    if (!rule) return { state: 'unknown', status: 0 };
    const r = await request(url, rule);
    const s = r.status;
    let state;
    if (BLOCK_STATUSES.includes(s)) state = 'blocked';
    else if (s === 404 || s === 410) state = 'deleted';
    else if (s === 200) state = rule.classify200 ? rule.classify200(r.head) : 'alive';
    // 3xx 는 따라가지 않는다: 어디로 보내는지(삭제 안내·로그인·다른 글)가 사이트마다 달라 판정하지 않는다
    else state = 'unknown';
    return { state, status: s };
}

module.exports = { check, supports, BLOCK_STATUSES };
