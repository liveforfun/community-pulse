'use strict';

// 7일 종합 TOP 50.
//
// 30분 스냅샷이 각각 그 시점의 TOP 3 를 담는 것과 달리, 여기서는 창 전체에서
// 가장 화제였던 글 50개를 뽑는다. 같은 글이 여러 슬롯에 반복 등장하므로
// 정규화된 제목으로 중복을 합치고 **최고 점수를 찍은 시점(peakSlot)** 을 남긴다.

const fs = require('fs');
const path = require('path');

const { normalizeTitle, slimItems } = require('./cluster');

const TOP_N = 50;
const WINDOW_DAYS = 7;
// 최근 7일(매 수집마다 갱신) 외에 지난 주(월~일)를 몇 주까지 보관·노출할지
const ARCHIVE_WEEKS = 3;

function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return fallback;
    }
}

function consider(bestByTitle, cluster, slotLabel) {
    const key = normalizeTitle(cluster.title) || cluster.title;
    const prev = bestByTitle.get(key);
    if (prev && prev.score >= cluster.score) return;

    bestByTitle.set(key, {
        title: cluster.title,
        score: cluster.score,
        totalViews: cluster.totalViews,
        totalComments: cluster.totalComments,
        deltaViews: cluster.deltaViews,
        deltaComments: cluster.deltaComments,
        // score 가 30분 환산 기준이므로 표시용 증가분도 환산값을 따라간다.
        // 환산 필드가 없는 옛 스냅샷은 원값으로 대체한다.
        deltaViewsNorm: cluster.deltaViewsNorm === undefined ? cluster.deltaViews : cluster.deltaViewsNorm,
        deltaCommentsNorm: cluster.deltaCommentsNorm === undefined ? cluster.deltaComments : cluster.deltaCommentsNorm,
        deltaBasis: cluster.deltaBasis,
        cumulativeScore: cluster.cumulativeScore,
        viewsComplete: cluster.viewsComplete,
        commentsComplete: cluster.commentsComplete,
        scoreBasis: cluster.scoreBasis,
        memberCount: cluster.memberCount,
        communities: cluster.communities,
        peakSlot: slotLabel,
        items: slimItems(cluster.items)
    });
}

/**
 * 최근 windowDays 일치 상위 글을 집계해 data/weekly.json 을 만든다.
 *
 * 원본이 남은 날은 전체 클러스터를 후보로 삼는다. 보관 기간을 넘겨 원본이 삭제된 날은
 * 일별 요약을 쓰는데, 요약에는 그날 TOP 3 만 남아 있으므로 후보가 3개로 줄어든다
 * (용량 통제를 위한 의도된 손실 — README 의 누적 정책 참조).
 */
function build(dataDir, todayDay, windowDays) {
    const days = windowDays || WINDOW_DAYS;

    const start = new Date(todayDay + 'T00:00:00Z');
    start.setUTCDate(start.getUTCDate() - (days - 1));
    const startDay = start.toISOString().slice(0, 10);

    const snapshotRoot = path.join(dataDir, 'snapshots');
    const dailyRoot = path.join(dataDir, 'daily');

    const candidateDays = new Set();
    if (fs.existsSync(snapshotRoot)) {
        fs.readdirSync(snapshotRoot).forEach(d => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(d)) candidateDays.add(d);
        });
    }
    if (fs.existsSync(dailyRoot)) {
        fs.readdirSync(dailyRoot).forEach(f => {
            const m = f.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
            if (m) candidateDays.add(m[1]);
        });
    }

    const bestByTitle = new Map();
    const sourceAgg = {};
    const daysUsed = [];
    const partialDays = [];
    // 원본 대신 일별 요약으로 읽은 날. 요약은 그날 상위권만 담으므로 candidateCount 가 작아진다.
    const dailyDays = [];
    let snapshotCount = 0;
    let itemCountTotal = 0;
    // 점수 체계가 누적 → 증분으로 바뀌었다. 두 방식은 스케일이 완전히 달라서
    // 같은 순위표에 놓으면 구버전 스냅샷이 이긴다. 증분 스냅샷만 후보로 삼는다.
    let legacySnapshotCount = 0;

    function aggregateSources(sources) {
        (sources || []).forEach(s => {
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
            const key = (s.status || 'error') + 'Count';
            if (agg[key] !== undefined) agg[key]++;
            agg.itemCountTotal += s.itemCount || 0;
        });
    }

    Array.from(candidateDays)
        .filter(day => day >= startDay && day <= todayDay)
        .sort()
        .forEach(day => {
            const dayDir = path.join(snapshotRoot, day);

            if (fs.existsSync(dayDir)) {
                const files = fs.readdirSync(dayDir).filter(f => /^\d{4}\.json$/.test(f)).sort();
                files.forEach(f => {
                    const snap = readJson(path.join(dayDir, f), null);
                    if (!snap) return;
                    snapshotCount++;
                    itemCountTotal += snap.itemCount || 0;
                    aggregateSources(snap.sources);
                    if (snap.scoreMode !== 'delta') { legacySnapshotCount++; return; }
                    (snap.clusters || snap.top || []).forEach(c => consider(bestByTitle, c, snap.slot));
                });
                if (files.length > 0) daysUsed.push(day);
                return;
            }

            const daily = readJson(path.join(dailyRoot, day + '.json'), null);
            if (!daily) return;

            snapshotCount += daily.snapshotCount || 0;
            itemCountTotal += daily.itemCountTotal || 0;
            (daily.sourceSummary || []).forEach(s => {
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
                agg.okCount += s.okCount || 0;
                agg.emptyCount += s.emptyCount || 0;
                agg.blockedCount += s.blockedCount || 0;
                agg.errorCount += s.errorCount || 0;
                agg.itemCountTotal += s.itemCountTotal || 0;
            });
            // 커뮤니티별 순위도 후보에 넣어야 커뮤니티 필터의 TOP N 이 원본으로 집계한 것과 같아진다.
            // (전체 TOP 에 없는 커뮤니티 글은 byCommunity 에만 있다. 겹치는 글은 consider 가 합친다)
            (daily.top || [])
                .concat(...Object.values(daily.byCommunity || {}))
                .forEach(c => consider(bestByTitle, c, c.peakSlot || daily.date));

            daysUsed.push(day);
            dailyDays.push(day);
            // 요약이 TOP 50 이면 이 날의 후보는 정확하다(rollup.js 머리말 참고).
            // 그보다 적게 남긴 옛 요약(TOP 3)만 후보가 잘린 날로 표시한다.
            if ((daily.topN || 3) < TOP_N) partialDays.push(day);
        });

    const ranked = Array.from(bestByTitle.values()).sort((a, b) => b.score - a.score);

    // 커뮤니티별 TOP N 을 따로 계산한다.
    // 전체 TOP N 만 저장하고 프론트에서 걸러내면, 전체 상위권에 그 커뮤니티 글이 적을 때
    // 결과가 0~3개로 쪼그라든다(초기 구현의 버그). 후보 전체에서 커뮤니티별로 다시 뽑아야 한다.
    const byCommunity = {};
    ranked.forEach(c => {
        (c.communities || []).forEach(id => {
            if (!byCommunity[id]) byCommunity[id] = [];
            if (byCommunity[id].length < TOP_N) byCommunity[id].push(c);
        });
    });
    Object.keys(byCommunity).forEach(id => {
        byCommunity[id] = byCommunity[id].map((c, i) => Object.assign({ rank: i + 1 }, c));
    });

    return {
        kind: 'weekly',
        generatedAt: new Date().toISOString(),
        windowDays: days,
        fromDay: daysUsed.length ? daysUsed[0] : null,
        toDay: daysUsed.length ? daysUsed[daysUsed.length - 1] : null,
        daysUsed,
        // 옛 일별 요약(TOP 3)으로 읽어 후보가 제한된 날 — UI 가 이 사실을 밝힐 수 있게 한다
        partialDays,
        dailyDays,
        snapshotCount,
        // 점수 체계 전환 이전(누적 점수) 스냅샷 수 — 순위 후보에서 제외했다
        legacySnapshotCount,
        itemCountTotal,
        candidateCount: ranked.length,
        top: ranked.slice(0, TOP_N).map((c, i) => Object.assign({ rank: i + 1 }, c)),
        byCommunity,
        sourceSummary: Object.values(sourceAgg)
    };
}

function writeJson(file, obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function addDays(day, n) {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

/** day 가 속한 주(월~일)의 월요일 */
function mondayOf(day) {
    const dow = new Date(day + 'T00:00:00Z').getUTCDay(); // 0=일
    return addDays(day, -((dow + 6) % 7));
}

/**
 * 지난 주(월~일) 종합을 data/weeks/<월요일>.json 으로 한 번만 만든다.
 *
 * 끝난 주는 결과가 바뀌지 않으므로 매 수집마다 다시 쓰지 않는다(최근 7일 weekly.json 과 다른 점).
 * 일요일의 일별 요약은 월요일 첫 수집에서 만들어지므로, 그 뒤에 호출해야 한다.
 * @returns {string[]} 새로 만든 주의 월요일 목록
 */
function buildMissingWeeks(dataDir, todayDay, count) {
    const created = [];
    const thisMonday = mondayOf(todayDay);
    for (let i = 1; i <= (count || ARCHIVE_WEEKS); i++) {
        const monday = addDays(thisMonday, -7 * i);
        const target = path.join(dataDir, 'weeks', monday + '.json');
        if (fs.existsSync(target)) continue;
        const summary = build(dataDir, addDays(monday, 6), 7);
        if (!summary.daysUsed.length) continue;
        summary.kind = 'week';
        summary.weekStart = monday;
        summary.weekEnd = addDays(monday, 6);
        writeJson(target, summary);
        created.push(monday);
    }
    return created;
}

/** 인덱스용 주 목록 (최신순, 최근 ARCHIVE_WEEKS 주) */
function listWeeks(dataDir) {
    const dir = path.join(dataDir, 'weeks');
    if (!fs.existsSync(dir)) return [];
    return fs
        .readdirSync(dir)
        .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
        .reverse()
        .slice(0, ARCHIVE_WEEKS)
        .map(f => {
            const w = readJson(path.join(dir, f), null);
            if (!w) return null;
            return {
                weekStart: w.weekStart,
                weekEnd: w.weekEnd,
                path: 'weeks/' + f,
                snapshotCount: w.snapshotCount,
                itemCountTotal: w.itemCountTotal,
                top1: w.top.length > 0 ? w.top[0].title : null
            };
        })
        .filter(Boolean);
}

module.exports = { build, buildMissingWeeks, listWeeks, mondayOf, addDays, TOP_N, WINDOW_DAYS, ARCHIVE_WEEKS };
