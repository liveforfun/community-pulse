'use strict';

// 일별 요약 롤업.
//
// 30분 단위 원본 스냅샷은 7일만 보관하지만(용량·커밋 수 통제), 이력 자체는 영구히 남겨야 한다.
// 그래서 "완료된 날"마다 그날의 TOP 50(전체·커뮤니티별)과 슬롯 목록을 요약 파일로 압축해 보관한다.
// 원본 삭제는 반드시 롤업이 존재하는 날에만 허용한다(snapshot.js 의 prune 참조).
//
// TOP 50 인 이유: 7일 종합(weekly.js)이 원본이 지워진 날을 일별 요약으로 대신 읽는다.
// 주간 점수는 "주 안의 최고 점수"이므로, 주간 TOP 50 에 드는 글은 최고점을 찍은 그날에도
// 반드시 일별 TOP 50 안에 있다. 즉 일별 TOP 50 만 남겨도 지난 주의 TOP 50 을 정확히 다시 만들 수 있다.
// (2026-12-16 이전 요약은 TOP 3 였다. 최근 30일치는 git 이력의 원본으로 다시 만들었다.)

const fs = require('fs');
const path = require('path');

const { normalizeTitle, slimItems } = require('./cluster');
const keywords = require('./keywords');

const DAILY_TOP_N = 50;
const DAILY_KEYWORD_LIMIT = 200;

function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return fallback;
    }
}

function writeJson(file, obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

/** 하루치 스냅샷들을 읽어 요약 객체를 만든다 */
function buildDaily(dataDir, day) {
    const dayDir = path.join(dataDir, 'snapshots', day);
    if (!fs.existsSync(dayDir)) return null;

    const files = fs
        .readdirSync(dayDir)
        .filter(f => /^\d{4}\.json$/.test(f))
        .sort();
    if (files.length === 0) return null;

    const slots = [];
    const sourceAgg = {};
    // 같은 글이 여러 슬롯에 걸쳐 등장하므로 제목 기준으로 중복을 합치고 최고 점수를 남긴다
    const bestByTitle = new Map();
    const keywordLists = [];
    let itemCountTotal = 0;

    files.forEach(file => {
        const snap = readJson(path.join(dayDir, file), null);
        if (!snap) return;

        itemCountTotal += snap.itemCount || 0;
        if (snap.keywords) keywordLists.push(snap.keywords);

        const okSources = (snap.sources || []).filter(s => s.status === 'ok').length;
        slots.push({
            slot: snap.slot,
            capturedAt: snap.capturedAt,
            top1: snap.top && snap.top.length > 0 ? snap.top[0].title : null,
            itemCount: snap.itemCount,
            clusterCount: snap.clusterCount,
            okSources,
            totalSources: (snap.sources || []).length
        });

        (snap.sources || []).forEach(s => {
            const agg =
                sourceAgg[s.id] ||
                (sourceAgg[s.id] = {
                    id: s.id,
                    name: s.name,
                    okCount: 0,
                    emptyCount: 0,
                    blockedCount: 0,
                    errorCount: 0,
                    itemCountTotal: 0
                });
            const key = s.status + 'Count';
            if (agg[key] !== undefined) agg[key]++;
            agg.itemCountTotal += s.itemCount || 0;
        });

        // 점수 체계 전환 이전(누적 점수) 스냅샷은 스케일이 달라 후보에서 제외한다
        if (snap.scoreMode !== 'delta') return;

        // 그날의 최고 화제글을 뽑는다. TOP 3 만 보는 게 아니라 전체 클러스터를 후보로 둔다.
        (snap.clusters || snap.top || []).forEach(cluster => {
            const key = normalizeTitle(cluster.title) || cluster.title;
            const prev = bestByTitle.get(key);
            if (!prev || cluster.score > prev.score) {
                bestByTitle.set(key, {
                    title: cluster.title,
                    score: cluster.score,
                    totalViews: cluster.totalViews,
                    totalComments: cluster.totalComments,
                    deltaViews: cluster.deltaViews,
                    deltaComments: cluster.deltaComments,
                    // score 와 같은 30분 환산 기준. 옛 스냅샷은 원값으로 대체한다.
                    deltaViewsNorm: cluster.deltaViewsNorm === undefined ? cluster.deltaViews : cluster.deltaViewsNorm,
                    deltaCommentsNorm: cluster.deltaCommentsNorm === undefined ? cluster.deltaComments : cluster.deltaCommentsNorm,
                    deltaBasis: cluster.deltaBasis,
                    cumulativeScore: cluster.cumulativeScore,
                    viewsComplete: cluster.viewsComplete,
                    commentsComplete: cluster.commentsComplete,
                    scoreBasis: cluster.scoreBasis,
                    memberCount: cluster.memberCount,
                    communities: cluster.communities,
                    peakSlot: snap.slot,
                    items: slimItems(cluster.items)
                });
            }
        });
    });

    const ranked = Array.from(bestByTitle.values()).sort((a, b) => b.score - a.score);

    const top = ranked.slice(0, DAILY_TOP_N).map((c, i) => Object.assign({ rank: i + 1 }, c));

    // 커뮤니티별 TOP N 을 따로 계산한다(weekly.js 와 같은 이유 — 전체 TOP N 을 걸러내면
    // 상위권에 없는 커뮤니티는 결과가 비어버린다).
    const byCommunity = {};
    ranked.forEach(c => {
        (c.communities || []).forEach(id => {
            if (!byCommunity[id]) byCommunity[id] = [];
            if (byCommunity[id].length < DAILY_TOP_N) byCommunity[id].push(c);
        });
    });
    Object.keys(byCommunity).forEach(id => {
        byCommunity[id] = byCommunity[id].map((c, i) => Object.assign({ rank: i + 1 }, c));
    });

    return {
        date: day,
        kind: 'daily',
        // 몇 위까지 남겼는지. 이 필드가 없는 옛 요약은 TOP 3 다(weekly.js 가 정확도 판단에 쓴다).
        topN: DAILY_TOP_N,
        snapshotCount: slots.length,
        firstCapturedAt: slots.length ? slots[0].capturedAt : null,
        lastCapturedAt: slots.length ? slots[slots.length - 1].capturedAt : null,
        itemCountTotal,
        top,
        byCommunity,
        slots,
        sourceSummary: Object.values(sourceAgg),
        // 원본이 삭제된 뒤에도 7일 키워드 집계에 참여할 수 있도록 하루치 합계를 보존한다.
        // keywords.merge() 가 다시 먹을 수 있는 {w, n, c} 형태로 저장한다.
        keywords: keywords
            .merge(keywordLists)
            .slice(0, DAILY_KEYWORD_LIMIT)
            .map(k => ({ w: k.w, n: k.exposure, c: k.communities }))
    };
}

/**
 * 완료된 날(오늘 이전) 중 롤업이 없는 날의 요약을 생성한다.
 * 오늘은 아직 수집이 진행 중이므로 만들지 않는다.
 * @returns {string[]} 새로 생성한 날짜 목록
 */
function buildMissing(dataDir, todayDay) {
    const snapshotDir = path.join(dataDir, 'snapshots');
    if (!fs.existsSync(snapshotDir)) return [];

    const created = [];

    for (const day of fs.readdirSync(snapshotDir).sort()) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        if (day >= todayDay) continue; // 오늘(및 미래)은 아직 미완료

        const target = path.join(dataDir, 'daily', day + '.json');
        if (fs.existsSync(target)) continue;

        const daily = buildDaily(dataDir, day);
        if (!daily) continue;

        writeJson(target, daily);
        created.push(day);
    }

    return created;
}

/** 롤업 존재 여부 — prune 이 원본을 지워도 되는지 판단하는 근거 */
function hasDaily(dataDir, day) {
    return fs.existsSync(path.join(dataDir, 'daily', day + '.json'));
}

/** data/daily/*.json 을 훑어 인덱스용 경량 목록을 만든다 (최신순) */
function listDaily(dataDir) {
    const dir = path.join(dataDir, 'daily');
    if (!fs.existsSync(dir)) return [];

    return fs
        .readdirSync(dir)
        .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
        .reverse()
        .map(f => {
            const daily = readJson(path.join(dir, f), null);
            if (!daily) return null;
            return {
                date: daily.date,
                path: 'daily/' + f,
                snapshotCount: daily.snapshotCount,
                itemCountTotal: daily.itemCountTotal,
                top1: daily.top.length > 0 ? daily.top[0].title : null,
                // 이력에서 원문으로 바로 가기 위한 링크. items 는 증분순이라 items[0] 이
                // top1 제목의 출처다. 매 실행마다 daily 파일을 다시 읽으므로 옛 날짜도 채워진다.
                top1Url:
                    daily.top.length > 0 && (daily.top[0].items || []).length > 0
                        ? daily.top[0].items[0].url || null
                        : null
            };
        })
        .filter(Boolean);
}

module.exports = { buildDaily, buildMissing, hasDaily, listDaily, DAILY_TOP_N };
