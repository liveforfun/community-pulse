'use strict';

// Claude 로 뽑는 키워드 (화면의 위쪽 "이번 수집 빈출 키워드"와 아래쪽 "7일간 키워드 노출량").
//
// 기존 keywords.js 는 띄어쓰기로 자른 토큰이라 "근황·이유·jpg" 같은 제목 습관어, "아닌데·안심할" 같은
// 제목 조각, "둠스데" 같은 잘린 단어가 상위권을 차지했다. 여기서는 Claude 가 인물·작품·이슈 이름을
// 원형으로 뽑는다. Claude 를 못 쓰면(토큰 없음·한도 초과) 결과를 만들지 않고, 화면은 기존 키워드를 쓴다.
//
// 1) 30분 키워드  : 수집마다 그 스냅샷의 제목 전체를 Claude 에 보낸다 → snapshot.llmKeywords
// 2) 키워드 사전  : 7일 표본 제목(날마다 오래 노출된 제목 상위 N개)으로 대표 이름 + 제목 속 표기들을 만든다.
//                   화제가 바뀌는 속도에 맞춰 VOCAB_REFRESH_HOURS 마다 새로 만든다 → data/llm-vocab.json
// 3) 7일 노출량   : 매 수집마다 코드가 원본 스냅샷 전체에서 사전의 표기를 찾아 센다 (LLM 호출 없음)
//                   노출량 정의는 기존과 같다: 스냅샷마다 그 키워드가 들어간 글 수의 합 → data/keywords-llm.json

const fs = require('fs');
const path = require('path');
const claude = require('./claude');

const SNAPSHOT_KEYWORD_N = 30;
const VOCAB_KEYWORD_N = 150;
const VOCAB_REFRESH_HOURS = 6;
const VOCAB_TITLES_PER_DAY = 400;
const WINDOW_DAYS = 7;
const AGGREGATE_LIMIT = 120;
// 웃긴대학은 이 슬롯 전까지 제목이 깨진 채 저장됐다 (EUC-KR 오판독). 키워드 사전·집계에서 뺀다.
const HUMORUNIV_FIXED_FROM = '2026-12-16T23:00+09:00';

const EXPOSURE_DEFINITION = '스냅샷마다 해당 키워드가 들어간 글 수의 합 (Claude 키워드 사전 기준)';

const RULES = [
    '키워드 기준:',
    '- 인물·단체·정당·기업·작품·게임·상품·지명·사건 이름, 또는 구체적인 이슈를 가리키는 명사(구). 원형으로 쓴다 (잘린 "둠스데" 가 아니라 "둠스데이").',
    '- 넓은 분야 이름은 빼라: 주식, 부동산, 정치, 게임, 연예, 경제, 아파트, 코인, 영화, 축구 같은 일반어.',
    '- 제목 습관어는 빼라: 근황, 이유, 의외로, 레전드, 반응, 후기, 논란, 사진, 짤, jpg, 오늘자 등.'
].join('\n');

const PERSONA = '너는 한국 온라인 커뮤니티(루리웹, 클리앙, 인벤, 웃긴대학, 인스티즈, 디시 주식·부동산 갤러리 등) 인기글 제목에서 ' +
    '화제 키워드를 뽑는 편집자다. 커뮤니티 은어·별명·줄임말에 익숙하다.';

function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return fallback;
    }
}

function writeJson(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

function addDays(day, n) {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

// ---------- 1) 30분 키워드 ----------

const SNAPSHOT_SCHEMA = {
    type: 'object',
    properties: {
        keywords: {
            type: 'array',
            items: {
                type: 'object',
                properties: { word: { type: 'string' }, ids: { type: 'array', items: { type: 'integer' } } },
                required: ['word', 'ids']
            }
        }
    },
    required: ['keywords']
};

/**
 * 스냅샷 한 건의 키워드. keywords.summarizeSnapshot 과 같은 {w, n, c} 형태로 돌려준다.
 * @returns {Promise<null | {model: string, keywords: Array<{w, n, c}>}>}
 */
async function snapshotKeywords(items) {
    if (!claude.isEnabled() || items.length === 0) return null;

    const system = [
        PERSONA,
        '입력은 한 시점(30분 수집)의 인기글 목록이다. 각 줄은 "번호|커뮤니티|제목".',
        '할 일: 이 시점에서 화제인 키워드를 최대 ' + SNAPSHOT_KEYWORD_N + '개 뽑아라.',
        RULES,
        '- ids: 그 키워드를 다루는 글 번호들 (표기가 달라도 같은 대상이면 포함). 2건 이상 다뤄진 것을 우선한다.'
    ].join('\n');
    const input = '글 목록 (' + items.length + '건):\n' +
        items.map((it, i) => i + '|' + (it.communityName || it.community) + '|' + String(it.title).replace(/\s+/g, ' ')).join('\n');

    const res = await claude.ask({ system, input, schema: SNAPSHOT_SCHEMA, label: '30분 키워드' });
    if (!res || !Array.isArray(res.data.keywords)) return null;

    const keywords = res.data.keywords
        .map(k => {
            const ids = Array.from(new Set((k.ids || []).filter(id => items[id])));
            const c = {};
            ids.forEach(id => {
                const community = items[id].community || 'unknown';
                c[community] = (c[community] || 0) + 1;
            });
            return { w: String(k.word || '').trim(), n: ids.length, c };
        })
        .filter(k => k.w && k.n > 0)
        .sort((a, b) => b.n - a.n)
        .slice(0, SNAPSHOT_KEYWORD_N);

    console.log('  [30분 키워드] ' + res.seconds.toFixed(1) + '초 · ' + keywords.length + '개');
    return { model: claude.DEFAULT_MODEL, keywords };
}

// ---------- 원본 스냅샷 읽기 ----------

/** 창 안의 원본 스냅샷에서 글 등장 건을 모은다 */
function loadOccurrences(dataDir, toDay) {
    const fromDay = addDays(toDay, -(WINDOW_DAYS - 1));
    const snapRoot = path.join(dataDir, 'snapshots');
    const occ = [];
    const days = [];
    const slots = new Set();
    if (!fs.existsSync(snapRoot)) return { occ, days, slots, fromDay };

    fs.readdirSync(snapRoot)
        .filter(day => day >= fromDay && day <= toDay)
        .sort()
        .forEach(day => {
            days.push(day);
            fs.readdirSync(path.join(snapRoot, day)).filter(f => f.endsWith('.json')).sort().forEach(f => {
                const snap = readJson(path.join(snapRoot, day, f), null);
                if (!snap || !snap.clusters) return;
                slots.add(snap.slot);
                snap.clusters.forEach(c => (c.items || []).forEach(it => {
                    if (it.community === 'humoruniv' && snap.slot < HUMORUNIV_FIXED_FROM) return;
                    occ.push({ day, slot: snap.slot, title: String(it.title || ''), community: it.community || 'unknown' });
                }));
            });
        });
    return { occ, days, slots, fromDay };
}

// ---------- 2) 키워드 사전 ----------

const VOCAB_SCHEMA = {
    type: 'object',
    properties: {
        keywords: {
            type: 'array',
            items: {
                type: 'object',
                properties: { word: { type: 'string' }, aliases: { type: 'array', items: { type: 'string' } } },
                required: ['word', 'aliases']
            }
        }
    },
    required: ['keywords']
};

function vocabIsFresh(vocab, now) {
    if (!vocab || !vocab.generatedAt) return false;
    return now - Date.parse(vocab.generatedAt) < VOCAB_REFRESH_HOURS * 3600 * 1000;
}

/** 날마다 가장 많은 스냅샷에 걸린 제목 상위 N개 */
function sampleTitles(occ) {
    const byDay = {};
    occ.forEach(o => {
        const m = (byDay[o.day] = byDay[o.day] || new Map());
        m.set(o.title, (m.get(o.title) || 0) + 1);
    });
    const picked = new Set();
    Object.keys(byDay).sort().forEach(day => {
        Array.from(byDay[day].entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, VOCAB_TITLES_PER_DAY)
            .forEach(([t]) => picked.add(t));
    });
    return Array.from(picked);
}

/**
 * 사전이 없거나 오래됐으면 새로 만든다. 실패하면 기존 사전을 그대로 둔다.
 * @returns {Promise<{refreshed: boolean, vocab: object|null}>}
 */
async function refreshVocab(dataDir, toDay, now) {
    const file = path.join(dataDir, 'llm-vocab.json');
    const current = readJson(file, null);
    if (vocabIsFresh(current, now.getTime()) || !claude.isEnabled()) return { refreshed: false, vocab: current };

    const { occ } = loadOccurrences(dataDir, toDay);
    const sample = sampleTitles(occ);
    if (sample.length === 0) return { refreshed: false, vocab: current };

    const system = [
        PERSONA,
        '입력은 최근 ' + WINDOW_DAYS + '일 동안 오래 노출된 인기글 제목들이다 (한 줄에 하나).',
        '할 일: 여러 제목에 걸쳐 화제가 된 키워드를 최대 ' + VOCAB_KEYWORD_N + '개 뽑아라. 많이 언급된 것부터.',
        RULES,
        '- word: 대표 이름 (가장 널리 쓰이는 정식 표기).',
        '- aliases: 제목에 **실제로 나온 그대로의** 표기들 (조사 없이). 예: word "어벤져스: 둠스데이" → aliases ["둠스데이", "어벤져스 둠스데이"].',
        '  한 글자짜리 표기는 넣지 마라. 다른 단어의 일부로 흔히 나오는 짧은 표기도 넣지 마라.'
    ].join('\n');

    const res = await claude.ask({ system, input: sample.join('\n'), schema: VOCAB_SCHEMA, label: '키워드 사전' });
    if (!res || !Array.isArray(res.data.keywords) || res.data.keywords.length === 0) return { refreshed: false, vocab: current };

    const vocab = {
        generatedAt: now.toISOString(),
        model: claude.DEFAULT_MODEL,
        sampleTitles: sample.length,
        keywords: res.data.keywords
            .map(k => ({
                word: String(k.word || '').trim(),
                aliases: Array.from(new Set((k.aliases || []).map(a => String(a).trim()).filter(a => a.length >= 2)))
            }))
            .filter(k => k.word)
    };
    writeJson(file, vocab);
    console.log('  [키워드 사전] ' + res.seconds.toFixed(1) + '초 · 표본 ' + sample.length + '개 → ' + vocab.keywords.length + '개');
    return { refreshed: true, vocab };
}

// ---------- 3) 7일 노출량 ----------

function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 표기 → 정규식. 단어 중간에서 걸리지 않게 왼쪽은 단어 경계를 요구한다
 * (예: "한녀" 가 "대한녀자" 같은 말 속에서 잡히지 않게). 한글 표기는 오른쪽에 조사·접미사("들")가
 * 붙는 게 정상이라 오른쪽은 열어 두고, 영문·숫자 표기는 오른쪽도 경계를 요구한다. 표기 안의 공백은 있어도 없어도 된다.
 */
function patternOf(alias) {
    const a = String(alias).toLowerCase().trim();
    if (a.replace(/\s+/g, '').length < 2) return null;
    const body = a.split(/\s+/).map(escapeRegExp).join('\\s*');
    const asciiEnd = /[a-z0-9]$/.test(a);
    return new RegExp('(?:^|[^가-힣a-z0-9])' + body + (asciiEnd ? '(?![a-z0-9])' : ''), 'i');
}

function buildExposure(dataDir, toDay, vocab) {
    const { occ, days, slots, fromDay } = loadOccurrences(dataDir, toDay);
    const entries = (vocab.keywords || []).map(k => ({
        w: k.word,
        patterns: Array.from(new Set([k.word].concat(k.aliases || []))).map(patternOf).filter(Boolean),
        exposure: 0,
        slotSet: new Set(),
        communities: {}
    })).filter(e => e.patterns.length > 0);

    occ.forEach(o => {
        const title = o.title.toLowerCase();
        entries.forEach(e => {
            if (!e.patterns.some(p => p.test(title))) return;
            e.exposure++;
            e.slotSet.add(o.slot);
            e.communities[o.community] = (e.communities[o.community] || 0) + 1;
        });
    });

    const keywords = entries
        .filter(e => e.exposure > 0)
        .sort((a, b) => b.exposure - a.exposure)
        .slice(0, AGGREGATE_LIMIT)
        .map(e => ({ w: e.w, exposure: e.exposure, slots: e.slotSet.size, communities: e.communities }));

    return {
        generatedAt: new Date().toISOString(),
        windowDays: WINDOW_DAYS,
        fromDay,
        toDay,
        daysUsed: days,
        snapshotCount: slots.size,
        keywordCount: keywords.length,
        exposureDefinition: EXPOSURE_DEFINITION,
        vocabGeneratedAt: vocab.generatedAt,
        vocabModel: vocab.model,
        keywords
    };
}

/**
 * 수집 직후 호출: 사전을 (필요하면) 새로 만들고 7일 노출량을 다시 센다.
 * 사전이 한 번도 만들어진 적 없으면 아무것도 쓰지 않는다 — 화면은 기존 keywords.json 을 쓴다.
 */
async function updateWeekly(dataDir, toDay, now) {
    const { refreshed, vocab } = await refreshVocab(dataDir, toDay, now);
    if (!vocab) return null;
    const summary = buildExposure(dataDir, toDay, vocab);
    writeJson(path.join(dataDir, 'keywords-llm.json'), summary);
    return { refreshed, summary };
}

module.exports = {
    snapshotKeywords,
    updateWeekly,
    buildExposure,
    patternOf,
    VOCAB_REFRESH_HOURS,
    WINDOW_DAYS
};
