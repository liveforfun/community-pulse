'use strict';

// Claude 호출. Claude Code CLI 의 비대화 모드(claude -p)를 쓴다.
//
// 인증은 구독 계정 토큰(CLAUDE_CODE_OAUTH_TOKEN, `claude setup-token` 으로 발급)이다.
// GitHub Actions 에서는 저장소 Secrets 의 CLAUDE_CODE_OAUTH_TOKEN 을 환경변수로 넘긴다.
//
// 이 모듈은 실패해도 예외를 던지지 않고 null 을 돌려준다. Claude 는 키워드 품질을 높이는
// 부가 단계일 뿐이라, 사용량 한도·토큰 만료·네트워크 오류가 수집 자체를 막으면 안 된다.

const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const DEFAULT_MODEL = process.env.CLAUDE_MODEL || 'sonnet';
const TIMEOUT_MS = 4 * 60 * 1000;

/** 토큰(또는 API 키)이 없으면 호출 자체를 건너뛴다 — 로컬에서 수집기만 돌릴 때 */
function isEnabled() {
    return Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY);
}

function claudeBin() {
    if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
    // Windows 에서는 npm 전역 설치가 claude.cmd 를 만드는데, shell 없이 spawn 하려면 실행 파일 경로가 필요하다
    if (process.platform === 'win32') {
        try {
            const exe = path.join(execSync('npm root -g').toString().trim(), '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
            if (fs.existsSync(exe)) return exe;
        } catch (e) { /* PATH 의 claude 로 */ }
    }
    return 'claude';
}

/**
 * @param {{system: string, input: string, schema: object, model?: string, label?: string}} req
 * @returns {Promise<null | {data: object, models: string[], seconds: number}>}
 */
function ask(req) {
    if (!isEnabled()) return Promise.resolve(null);
    const started = Date.now();
    const label = req.label || 'claude';

    return new Promise(resolve => {
        let child;
        try {
            child = spawn(claudeBin(), [
                '-p',
                '--model', req.model || DEFAULT_MODEL,
                '--output-format', 'json',
                '--json-schema', JSON.stringify(req.schema),
                '--system-prompt', req.system + '\n도구를 쓰지 말고 JSON 으로만 답하라.',
                '--tools', '',
                '--no-session-persistence'
            ], { env: process.env });
        } catch (err) {
            console.log('  [' + label + '] 실행 실패: ' + err.message);
            return resolve(null);
        }

        let out = '';
        let err = '';
        const timer = setTimeout(() => {
            console.log('  [' + label + '] ' + TIMEOUT_MS / 1000 + '초 초과 — 중단');
            child.kill();
        }, TIMEOUT_MS);

        child.stdout.on('data', c => { out += c; });
        child.stderr.on('data', c => { err += c; });
        child.on('error', e => {
            clearTimeout(timer);
            console.log('  [' + label + '] 실행 실패: ' + e.message);
            resolve(null);
        });
        child.on('close', code => {
            clearTimeout(timer);
            let j;
            try {
                j = JSON.parse(out);
            } catch (e) {
                console.log('  [' + label + '] 출력 해석 실패 (종료 코드 ' + code + '): ' +
                    // stdout 은 모델 출력(수집 글 기반 키워드)이라 공개 Actions 로그에 남기지 않는다
                    (err ? err.slice(0, 300) : '(stderr 없음 · stdout ' + out.length + '자)'));
                return resolve(null);
            }
            if (j.is_error) {
                // 사용량 한도·토큰 만료 등. 메시지만 남기고 기존 방식으로 물러난다.
                console.log('  [' + label + '] 오류: ' + String(j.result).slice(0, 300));
                return resolve(null);
            }
            let data = j.structured_output;
            if (!data) {
                try {
                    data = JSON.parse(String(j.result).replace(/^```(?:json)?\s*|\s*```$/g, ''));
                } catch (e) {
                    console.log('  [' + label + '] 결과 JSON 해석 실패');
                    return resolve(null);
                }
            }
            resolve({ data, models: Object.keys(j.modelUsage || {}), seconds: (Date.now() - started) / 1000 });
        });
        child.stdin.end(req.input);
    });
}

module.exports = { ask, isEnabled, DEFAULT_MODEL };
