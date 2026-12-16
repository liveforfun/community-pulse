'use strict';

// Node 16 에는 전역 fetch 가 없으므로 https 모듈을 직접 쓴다.
const https = require('https');
const { URL } = require('url');

// 브라우저를 위장하지 않는다. 디시인사이드·에펨코리아는 AI 학습 크롤러를 UA 이름으로
// 차단하는데, 이 수집기는 학습 크롤러가 아니므로 정직하게 자신을 밝히고
// robots.txt 의 `User-agent: *` 규칙만 지킨다. 차단당하면 우회하지 않고 기록한다.
const USER_AGENT =
    'community-pulse-bot/1.0 (+https://github.com/liveforfun/community-pulse)';

const REQUEST_DELAY_MS = 1500;
const MAX_REDIRECTS = 3;

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 응답이 스스로 밝힌 인코딩을 찾는다: Content-Type 헤더 → 본문 앞부분의 <meta charset>.
 *
 * 소스 설정의 encoding 은 "밝힌 게 없을 때"의 기본값일 뿐이다. 웃긴대학이 2026-11-26 경
 * euc-kr → utf-8 로 바꿨는데 설정값을 고정으로 믿은 탓에 3주간 제목이 전부 깨져 저장됐다
 * (잘못 읽힌 바이트는 이미 손실돼 복원할 수 없었다).
 */
function declaredCharset(headers, buf) {
    const fromHeader = /charset\s*=\s*["']?([\w-]+)/i.exec((headers && headers['content-type']) || '');
    if (fromHeader) return fromHeader[1].toLowerCase();
    const head = buf.slice(0, 4096).toString('latin1');
    const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
    return fromMeta ? fromMeta[1].toLowerCase() : null;
}

// 사이트마다 인코딩이 다르다. Node 16 은 full-icu 를 포함하므로 TextDecoder 로 euc-kr 을 읽는다.
function decodeBody(buf, encoding) {
    if (!encoding || encoding === 'utf-8' || encoding === 'utf8') return buf.toString('utf8');
    try {
        return new TextDecoder(encoding).decode(buf);
    } catch (e) {
        // 디코더가 없으면 utf8 로 떨어뜨린다(깨진 텍스트가 파서 0건으로 드러난다)
        return buf.toString('utf8');
    }
}

function once(url, timeoutMs, redirectsLeft, encoding) {
    return new Promise(resolve => {
        let target;
        try {
            target = new URL(url);
        } catch (e) {
            resolve({ ok: false, status: 0, body: '', error: 'invalid url: ' + url });
            return;
        }

        const req = https.get(
            target,
            {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Accept': 'text/html,application/xhtml+xml',
                    'Accept-Language': 'ko-KR,ko;q=0.9'
                }
            },
            res => {
                const status = res.statusCode || 0;
                const location = res.headers.location;

                if (status >= 300 && status < 400 && location) {
                    res.resume();
                    if (redirectsLeft <= 0) {
                        resolve({ ok: false, status, body: '', error: 'too many redirects' });
                        return;
                    }
                    const next = new URL(location, target).toString();
                    once(next, timeoutMs, redirectsLeft - 1, encoding).then(resolve);
                    return;
                }

                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => {
                    const buf = Buffer.concat(chunks);
                    const body = decodeBody(buf, declaredCharset(res.headers, buf) || encoding);
                    resolve({
                        ok: status >= 200 && status < 300,
                        status,
                        body,
                        error: status >= 200 && status < 300 ? null : 'http ' + status
                    });
                });
            }
        );

        req.setTimeout(timeoutMs, () => {
            req.destroy();
            resolve({ ok: false, status: 0, body: '', error: 'timeout ' + timeoutMs + 'ms' });
        });

        req.on('error', err => {
            resolve({ ok: false, status: 0, body: '', error: err.message });
        });
    });
}

async function get(url, options) {
    const opts = options || {};
    const timeoutMs = opts.timeoutMs || 15000;
    const retries = opts.retries === undefined ? 2 : opts.retries;
    const encoding = opts.encoding || 'utf-8';

    let last = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        if (attempt > 0) await sleep(1000 * attempt);
        last = await once(url, timeoutMs, MAX_REDIRECTS, encoding);
        if (last.ok) return last;
        // 4xx 는 재시도해도 같은 결과다. 차단·삭제된 경로를 반복 요청하지 않는다.
        if (last.status >= 400 && last.status < 500) return last;
    }
    return last;
}

module.exports = { get, sleep, declaredCharset, USER_AGENT, REQUEST_DELAY_MS };
