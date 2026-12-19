// ===== Community Pulse — 수집된 스냅샷을 읽어 렌더한다 =====
//
// 이 파일은 데이터를 만들지 않는다. collector 가 저장한 data/*.json 만 읽는다.
// 조회수·댓글수를 제공하지 않는 소스가 있으므로(null), 그 사실을 화면에 반드시 표시한다.

const COMMUNITY_CONFIG = {
    ruliweb: { id: 'ruliweb', name: '루리웹', color: '#4d8fd6', bgColor: 'rgba(77,143,214,0.14)' },
    instiz: { id: 'instiz', name: '인스티즈', color: '#2b963a', bgColor: 'rgba(43,150,58,0.14)' },
    // 더쿠·뽐뿌는 GitHub Actions IP 차단으로 수집 제외(collector/sources/index.js 참고).
    // 과거 데이터 색상 표시용으로 설정만 남기고 필터 버튼은 숨긴다.
    theqoo: { id: 'theqoo', name: '더쿠', color: '#d9628f', bgColor: 'rgba(217,98,143,0.14)', retired: true },
    clien: { id: 'clien', name: '클리앙', color: '#17a2a2', bgColor: 'rgba(23,162,162,0.14)' },
    inven: { id: 'inven', name: '인벤 오픈이슈', color: '#c0563b', bgColor: 'rgba(192,86,59,0.14)' },
    ppomppu: { id: 'ppomppu', name: '뽐뿌', color: '#c99a1e', bgColor: 'rgba(201,154,30,0.14)', retired: true },
    humoruniv: { id: 'humoruniv', name: '웃긴대학', color: '#7cb342', bgColor: 'rgba(124,179,66,0.14)' },
    dc_stock: { id: 'dc_stock', name: '디시 주식갤', color: '#6b7ce0', bgColor: 'rgba(107,124,224,0.14)' },
    dc_realestate: { id: 'dc_realestate', name: '디시 부동산갤', color: '#b07ce0', bgColor: 'rgba(176,124,224,0.14)' }
};

const TOP_N = 20; // 30분 스냅샷 보기
const TRENDING_LIMIT = 12; // 이번 수집 빈출 키워드 개수
const DAILY_TOP_N = 50; // 일별 요약 보기 (2026-12-16 이전 요약은 3개만 저장돼 있다)
const DAILY_VIEW_DAYS = 30; // 1일 단위 보기에 노출할 최근 일수
const WEEKLY_TOP_N = 50; // 7일 종합 보기 (기본)
const SLOT_MINUTES = 30;

const STATUS_LABEL = {
    ok: { text: '정상', cls: 'ok' },
    empty: { text: '수집 0건', cls: 'warn' },
    blocked: { text: '차단됨', cls: 'blocked' },
    error: { text: '실패', cls: 'error' }
};

// 증분 근거
const DELTA_NOTE = {
    measured: null,
    'new-in-window': '이 창에서 처음 관측 — 누적값 전부를 증가분으로 계산',
    'first-seen': '이번에 처음 관측되어 증가분을 알 수 없음'
};

const BASIS_NOTE = {
    'views+comments': null,
    'comments-only': '조회수 미제공 — 댓글수만으로 산출',
    'views-only': '댓글수 미제공 — 조회수만으로 산출',
    partial: '일부 글의 지표가 미제공 — 합산값이 불완전'
};

// 워드클라우드 색 램프 — dataviz 검증기(ordinal, dark, surface #101622) 전 항목 PASS.
// 단일 블루 hue 의 명도 단계이므로 색은 크기와 같은 값(노출량)을 중복 인코딩한다.
// 커뮤니티를 색으로 구분하지 않는 이유: 흩뿌려진 마크(전 쌍 비교)에서 5색은
// 색약 분리 기준을 통과하지 못한다. 커뮤니티는 툴팁과 표에서 텍스트로 제공한다.
const KEYWORD_RAMP = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#1c5cab'];
const CLOUD_HEIGHT = 360;
const CLOUD_MIN_FONT = 13;
const CLOUD_MAX_FONT = 54;
const CLOUD_SPIRAL_STEPS = 14000;
const BAR_TOP_N = 20;

const state = {
    index: null,
    // 화면에 보고 있는 데이터셋 (30분 스냅샷 / 일별 요약 / 7일 종합)
    snapshot: null,
    // 항상 최신 스냅샷. 헤더의 수집 시각·카운트다운은 보고 있는 보기와 무관하게 이것을 쓴다
    latest: null,
    keywords: null,
    keywordView: 'cloud',
    community: 'all',
    query: '',
    countdownTimer: null,
    cloudResizeTimer: null
};

// DOM
const el = {
    communityTabs: document.getElementById('communityTabs'),
    newsGrid: document.getElementById('newsGrid'),
    activeFilterName: document.getElementById('activeFilterName'),
    newsTotalCount: document.getElementById('newsTotalCount'),
    sourceStatus: document.getElementById('sourceStatus'),
    unitSelect: document.getElementById('unitSelect'),
    snapshotSelect: document.getElementById('snapshotSelect'),
    latestBtn: document.getElementById('latestBtn'),
    searchInput: document.getElementById('searchInput'),
    clearSearchBtn: document.getElementById('clearSearchBtn'),
    trendingKeywords: document.getElementById('trendingKeywords'),
    lastUpdatedTime: document.getElementById('lastUpdatedTime'),
    countdownDisplay: document.getElementById('countdownDisplay'),
    timerProgressBar: document.getElementById('timerProgressBar'),
    refreshBtn: document.getElementById('manualRefreshBtn'),
    refreshIcon: document.getElementById('refreshIcon'),
    timelineList: document.getElementById('timelineList'),
    timelineSub: document.getElementById('timelineSub'),
    toastContainer: document.getElementById('toastContainer'),
    keywordSubtitle: document.getElementById('keywordSubtitle'),
    keywordCloud: document.getElementById('keywordCloud'),
    keywordBar: document.getElementById('keywordBar'),
    keywordTable: document.getElementById('keywordTable'),
    keywordFootnote: document.getElementById('keywordFootnote'),
    vanishSection: document.getElementById('vanishSection'),
    vanishSubtitle: document.getElementById('vanishSubtitle'),
    vanishStats: document.getElementById('vanishStats'),
    vanishCommunities: document.getElementById('vanishCommunities'),
    vanishLifetime: document.getElementById('vanishLifetime'),
    vanishKeywords: document.getElementById('vanishKeywords'),
    vanishFootnote: document.getElementById('vanishFootnote')
};

// ===== 유틸 =====

function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** null 은 "미제공"이다. 0 과 구분해서 표기한다. */
function metric(value) {
    if (value === null || value === undefined) return '미제공';
    return Number(value).toLocaleString();
}

/** 증가분 표기. null 은 "측정 불가" 다. */
function delta(value) {
    if (value === null || value === undefined) return '측정불가';
    return '+' + Number(value).toLocaleString();
}

/**
 * 수집 간격이 30분에서 벗어났는지 본다.
 *
 * GitHub Actions 예약 실행은 부하에 따라 건너뛰어져 간격이 몇 시간까지 벌어진다.
 * 수집기가 증가분을 30분치로 환산해 순위를 매기므로, 화면도 "30분 증가분"이라고
 * 단정하지 않고 실제 경과시간을 밝힌다. 옛 스냅샷에는 이 필드가 없다.
 */
function windowInfo(snapshot) {
    if (!snapshot) return null;
    const minutes = snapshot.elapsedMinutes;
    if (minutes === null || minutes === undefined) return null;

    const norm = snapshot.deltaNormalization || {};
    const slotMinutes = norm.slotMinutes || 30;
    // 몇 분 어긋나는 것은 예약 실행의 정상 범위다. 눈에 띄는 차이만 알린다.
    const off = Math.abs(minutes - slotMinutes) > slotMinutes * 0.2;

    return {
        minutes,
        slotMinutes,
        normalized: norm.applied === true,
        reason: norm.reason || null,
        off,
        text: minutes >= 120
            ? Math.floor(minutes / 60) + '시간 ' + Math.round(minutes % 60) + '분'
            : Math.round(minutes) + '분'
    };
}

function communityOf(id) {
    return COMMUNITY_CONFIG[id] || { id, name: id, color: '#94a3b8', bgColor: 'rgba(148,163,184,0.14)' };
}

function toast(message) {
    if (!el.toastContainer) return;
    const div = document.createElement('div');
    div.className = 'toast';
    div.textContent = message;
    el.toastContainer.appendChild(div);
    setTimeout(() => div.remove(), 3200);
}

function formatSlot(slotLabel) {
    // "2026-07-26T19:00+09:00" → "07/26 19:00"
    const m = String(slotLabel).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) return slotLabel;
    return m[2] + '/' + m[3] + ' ' + m[4] + ':' + m[5];
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function formatDay(day) {
    // "2026-12-14" → "12/14(월)"
    const m = String(day || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return day || '?';
    return m[2] + '/' + m[3] + '(' + WEEKDAYS[new Date(day + 'T00:00:00Z').getUTCDay()] + ')';
}

// 모바일 회선·배포 교체 순간에 요청 하나가 멈추거나 실패해도 화면 전체가 죽지 않게
// 타임아웃 + 재시도를 건다. 같은 파일을 여러 번 받지 않게 진행 중 요청은 공유한다.
const FETCH_TIMEOUT_MS = 10000;
const FETCH_RETRIES = 2;
const inflight = new Map();

// 수집 데이터는 git 저장소가 아니라 Cloudflare R2(버킷 community-pulse-data)에 있다.
// 로컬 개발(npm run serve)에서는 collector 가 만든 ./data/ 를 그대로 읽는다.
const DATA_ORIGIN = 'https://comm-data.power-worker.com/';
const IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.protocol === 'file:';

function dataUrl(path) {
    return IS_LOCAL ? path : DATA_ORIGIN + path.replace(/^data\//, '');
}

async function fetchOnce(path) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
    try {
        // 1분 단위로만 캐시를 깬다(매 요청 고유 쿼리 대신) — 새로고침 연타·재시도가 캐시를 탄다
        const bust = Math.floor(Date.now() / 60000);
        const res = await fetch(path + '?t=' + bust, { cache: 'no-cache', signal: ctrl ? ctrl.signal : undefined });
        if (!res.ok) throw new Error(path + ' → HTTP ' + res.status);
        return await res.json();
    } catch (err) {
        if (err && err.name === 'AbortError') throw new Error(path + ' → 응답 시간 초과');
        throw err;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function fetchJson(path) {
    if (inflight.has(path)) return inflight.get(path);
    const p = (async () => {
        let lastErr;
        for (let attempt = 0; attempt <= FETCH_RETRIES; attempt++) {
            if (attempt > 0) await new Promise(r => setTimeout(r, 800 * attempt));
            try {
                return await fetchOnce(dataUrl(path));
            } catch (err) {
                lastErr = err;
            }
        }
        throw lastErr;
    })();
    inflight.set(path, p);
    p.finally(() => inflight.delete(path)).catch(() => {});
    return p;
}

// ===== 렌더 =====

// 수집 대상에서 제외한 소스(더쿠·뽐뿌)는 과거 스냅샷·기간 집계에 상태 기록이 남아 있어도 표시하지 않는다
function isActiveSource(s) {
    const c = COMMUNITY_CONFIG[s.id];
    return !(c && c.retired);
}

function renderCommunityPills() {
    el.communityTabs.innerHTML = '';

    const counts = {};
    if (state.snapshot) {
        // 30분 스냅샷은 그 시점 수집 건수, 기간 종합은 누적 건수를 보여준다
        if (state.snapshot.sourceSummary) {
            state.snapshot.sourceSummary.forEach(s => { counts[s.id] = s.itemCountTotal; });
        } else {
            state.snapshot.sources.forEach(s => { counts[s.id] = s.itemCount; });
        }
    }

    const makePill = (id, label, count) => {
        const btn = document.createElement('button');
        btn.className = 'community-tab' + (state.community === id ? ' active' : '');
        btn.innerHTML = escapeHtml(label) + (count === null ? '' : ' <span class="pill-count">' + count + '</span>');
        btn.onclick = () => {
            state.community = id;
            renderCommunityPills();
            renderFeed();
        };
        el.communityTabs.appendChild(btn);
    };

    const total = state.snapshot ? state.snapshot.itemCount : null;
    makePill('all', '전체보기', total);
    // 보고 있는 기간에 수집된 글이 없는 커뮤니티는 버튼을 숨긴다(눌러도 빈 화면뿐이다)
    Object.values(COMMUNITY_CONFIG)
        .filter(c => counts[c.id] > 0)
        .forEach(c => makePill(c.id, c.name, counts[c.id] === undefined ? null : counts[c.id]));
}

function renderSourceStatus() {
    if (!state.snapshot) return;

    // 일별 요약·7일 종합은 기간 집계이므로 슬롯 단위 상태와 표기가 다르다
    if (state.snapshot.isDaily || state.snapshot.isWeekly) {
        const chips = (state.snapshot.sourceSummary || []).filter(isActiveSource).map(s => {
            const total = s.okCount + s.emptyCount + s.blockedCount + s.errorCount;
            const cls = s.okCount === total ? 'ok' : s.okCount === 0 ? 'error' : 'warn';
            return (
                '<div class="source-chip ' + cls + '">' +
                '<span class="source-name">' + escapeHtml(s.name) + '</span>' +
                '<span class="source-state">' + s.okCount + '/' + total + ' 회 정상</span>' +
                '<span class="source-count">누적 ' + s.itemCountTotal.toLocaleString() + '건</span>' +
                '</div>'
            );
        });

        const heading = state.snapshot.isWeekly
            ? (state.snapshot.fromDay || '?') + ' ~ ' + (state.snapshot.toDay || '?') + ' 7일 종합'
            : escapeHtml(state.snapshot.date) + ' 일별 요약';

        el.sourceStatus.innerHTML =
            '<div class="source-status-head">' +
            '<span class="material-symbols-rounded">calendar_month</span>' +
            '<strong>' + heading + '</strong>' +
            '<span class="source-status-sum">' + state.snapshot.snapshotCount.toLocaleString() + '개 수집 집계</span>' +
            '</div>' +
            '<div class="source-chips">' + chips.join('') + '</div>' +
            // 원본이 삭제된 날은 후보가 그날 TOP 3 로 제한된다 — 순위 해석에 영향이 있으므로 밝힌다
            ((state.snapshot.partialDays || []).length > 0
                ? '<div class="basis-warning" style="margin-top:12px;margin-bottom:0">' +
                  '<span class="material-symbols-rounded">warning</span>' +
                  '30분 원본이 삭제된 ' + state.snapshot.partialDays.length +
                  '일은 일별 요약(그날 TOP 3)만 후보로 집계되었습니다' +
                  '</div>'
                : '');
        return;
    }

    const sources = state.snapshot.sources.filter(isActiveSource);
    const items = sources.map(s => {
        const label = STATUS_LABEL[s.status] || { text: s.status, cls: 'warn' };
        const provides = [];
        if (!s.provides.views) provides.push('조회수 미제공');
        if (!s.provides.comments) provides.push('댓글수 미제공');

        return (
            '<div class="source-chip ' + label.cls + '">' +
            '<span class="source-name">' + escapeHtml(s.name) + '</span>' +
            '<span class="source-state">' + label.text + '</span>' +
            '<span class="source-count">' + s.itemCount + '건</span>' +
            (provides.length ? '<span class="source-note">' + provides.join(' · ') + '</span>' : '') +
            (s.error ? '<span class="source-error" title="' + escapeHtml(s.error) + '">' + escapeHtml(s.error) + '</span>' : '') +
            '</div>'
        );
    });

    const okCount = sources.filter(s => s.status === 'ok').length;

    // 예약 실행이 건너뛰어져 간격이 벌어진 수집인지 밝힌다 — 순위 해석에 영향이 있다
    const win = windowInfo(state.snapshot);
    const windowNote = win && win.off
        ? '<div class="basis-warning" style="margin-top:12px;margin-bottom:0">' +
          '<span class="material-symbols-rounded">schedule</span>' +
          '직전 수집과 ' + escapeHtml(win.text) + ' 차이입니다(예정 간격 ' + win.slotMinutes + '분). ' +
          (win.normalized
              ? '증가분을 30분치로 환산해 순위를 매겼습니다.'
              : '환산하지 않은 원값으로 순위를 매겼습니다.') +
          '</div>'
        : '';

    el.sourceStatus.innerHTML =
        '<div class="source-status-head">' +
        '<span class="material-symbols-rounded">monitor_heart</span>' +
        '<strong>소스 수집 상태</strong>' +
        '<span class="source-status-sum">' + okCount + ' / ' + sources.length + ' 정상</span>' +
        '</div>' +
        '<div class="source-chips">' + items.join('') + '</div>' +
        windowNote;
}

/** 커뮤니티 필터·검색어를 적용해 TOP N 클러스터를 재산출한다 */
function selectClusters() {
    if (!state.snapshot) return [];

    let clusters = state.snapshot.clusters || [];

    if (state.community !== 'all') {
        // 기간 종합(7일·일별)은 전체 TOP N 만 들고 있으므로 그 안에서 걸러내면
        // 상위권에 없는 커뮤니티가 0개로 비어버린다. 수집기가 미리 계산해 둔
        // 커뮤니티별 순위를 쓴다.
        if (state.snapshot.byCommunity) {
            clusters = state.snapshot.byCommunity[state.community] || [];
        } else {
            // 30분 스냅샷은 전체 클러스터를 들고 있어 직접 걸러도 정확하다
            clusters = clusters.filter(c => c.communities.indexOf(state.community) !== -1);
        }
    }

    if (state.query) {
        const q = state.query.toLowerCase();
        clusters = clusters.filter(c => {
            if (c.title.toLowerCase().indexOf(q) !== -1) return true;
            return c.items.some(i => i.title.toLowerCase().indexOf(q) !== -1);
        });
    }

    const topN = state.snapshot.topN || TOP_N;
    return clusters.slice().sort((a, b) => b.score - a.score).slice(0, topN);
}

function renderFeed() {
    const clusters = selectClusters();
    const topN = state.snapshot ? state.snapshot.topN || TOP_N : TOP_N;

    const filterName =
        state.community === 'all' ? '전체 커뮤니티' : communityOf(state.community).name;
    const periodName = state.snapshot && state.snapshot.isWeekly
        ? '7일 종합'
        : state.snapshot && state.snapshot.isDaily
        ? '하루 종합'
        : '이번 수집';
    const win = windowInfo(state.snapshot);
    const scoreLabel = state.snapshot && state.snapshot.scoreMode === 'cumulative-fallback'
        ? '누적 조회수+댓글수 기준(비교 대상 없음)'
        : win && win.off && win.normalized
        ? '30분 환산 증가분 기준'
        : '30분 증가분 기준';
    el.activeFilterName.textContent =
        filterName + ' · ' + periodName + ' ' + scoreLabel + ' TOP ' + topN;

    if (!state.snapshot) {
        el.newsTotalCount.textContent = '-';
    } else if (state.snapshot.isWeekly) {
        // 일별 요약으로 읽은 날이 섞이면 후보 수가 그날 상위권만큼으로 줄어 의미가 달라진다 — 표기하지 않는다
        el.newsTotalCount.textContent =
            '7일 누적 ' + state.snapshot.itemCount.toLocaleString() + '건' +
            (state.snapshot.dailyDays.length
                ? ' 중 최고 화제글'
                : ' · 후보 ' + state.snapshot.candidateCount.toLocaleString() + '개 중 최고 화제글');
    } else if (state.snapshot.isDaily) {
        el.newsTotalCount.textContent =
            '하루 누적 ' + state.snapshot.itemCount.toLocaleString() + '건 중 최고 화제글';
    } else {
        el.newsTotalCount.textContent =
            state.snapshot.itemCount + '개 글 → ' + state.snapshot.clusterCount + '개 그룹';
    }

    if (clusters.length === 0) {
        el.newsGrid.innerHTML =
            '<div class="empty-state">' +
            '<span class="material-symbols-rounded">inbox</span>' +
            '<p>표시할 그룹이 없습니다.</p>' +
            '</div>';
        return;
    }

    // 4위 이하는 메달이 없으므로 숫자로 표기한다
    const MEDALS = ['🥇 1위', '🥈 2위', '🥉 3위'];
    const rankLabel = idx => MEDALS[idx] || idx + 1 + '위';

    // 점수·지표는 30분 환산값이다. 환산 필드가 없는 옛 스냅샷은 원값으로 대체한다.
    const deltaOf = (c, normKey, rawKey) => (c[normKey] === undefined ? c[rawKey] : c[normKey]);
    const deltaLabel = win && win.off && win.normalized ? '30분 환산' : '30분';
    const windowChip = win && win.off
        ? '<div class="basis-chip"><span class="material-symbols-rounded">schedule</span>' +
          (win.normalized
              ? '이번 수집은 직전 수집과 ' + win.text + ' 차이입니다 — 증가분을 30분치로 환산해 비교했습니다'
              : '이번 수집은 직전 수집과 ' + win.text + ' 차이입니다 — 환산하지 않은 원값입니다') +
          '</div>'
        : '';

    el.newsGrid.innerHTML = clusters
        .map((cluster, idx) => {
            const note = BASIS_NOTE[cluster.scoreBasis];
            const deltaNote = DELTA_NOTE[cluster.deltaBasis];

            // 커뮤니티 태그는 카드 상단에 이미 있으므로 여기서는 제목과 원문 링크만 둔다
            const sources = cluster.items
                .map(
                    item =>
                        '<a class="cluster-source" href="' + escapeHtml(item.url) + '" target="_blank" rel="noopener noreferrer">' +
                        '<span class="cluster-source-title">' + escapeHtml(item.title) + '</span>' +
                        '<span class="cluster-source-go">원문 ↗</span>' +
                        '</a>'
                )
                .join('');

            const communityBadges = cluster.communities
                .map(id => {
                    const c = communityOf(id);
                    return '<span class="community-badge" style="background:' + c.bgColor + ';color:' + c.color + '">' + escapeHtml(c.name) + '</span>';
                })
                .join('');

            return (
                '<article class="news-card">' +
                '<div class="card-rank-row">' +
                '<span class="rank-medal' + (idx > 2 ? ' plain' : '') + '">' + rankLabel(idx) + '</span>' +
                '<span class="card-group-count">' +
                (cluster.peakSlot ? '최고 ' + formatSlot(cluster.peakSlot) + ' · ' : '') +
                '유사글 ' + cluster.memberCount + '건 묶음</span>' +
                '</div>' +
                '<h3 class="card-title">' + escapeHtml(cluster.title) + '</h3>' +
                '<div class="card-communities">' + communityBadges + '</div>' +
                // 지표와 지표 결손 경고를 모두 접기 안에 넣는다. 경고가 있는 카드는
                // 요약줄에 작은 경고 아이콘을 남겨 펼칠 이유가 보이게 한다.
                '<details class="metrics-toggle">' +
                '<summary>' +
                '<span class="material-symbols-rounded chevron">expand_more</span>' +
                '<span class="summary-text">지표 보기</span>' +
                ((note || deltaNote) ? '<span class="summary-warn material-symbols-rounded" title="' + escapeHtml(note || deltaNote) + '">warning</span>' : '') +
                '<span class="summary-score">증분 ' + cluster.score.toLocaleString() + '</span>' +
                '</summary>' +
                '<div class="metrics-body">' +
                '<div class="card-metrics">' +
                '<div class="metric-box"><span class="metric-label">' + deltaLabel + ' 조회 증가</span><strong>' + delta(deltaOf(cluster, 'deltaViewsNorm', 'deltaViews')) + '</strong></div>' +
                '<div class="metric-box"><span class="metric-label">' + deltaLabel + ' 댓글 증가</span><strong>' + delta(deltaOf(cluster, 'deltaCommentsNorm', 'deltaComments')) + '</strong></div>' +
                '<div class="metric-box"><span class="metric-label">증분 점수</span><strong>' + cluster.score.toLocaleString() + '</strong></div>' +
                '</div>' +
                '<div class="card-metrics cumulative">' +
                '<div class="metric-box"><span class="metric-label">누적 조회수</span><strong>' + metric(cluster.totalViews) + '</strong></div>' +
                '<div class="metric-box"><span class="metric-label">누적 댓글수</span><strong>' + metric(cluster.totalComments) + '</strong></div>' +
                '<div class="metric-box"><span class="metric-label">묶인 글</span><strong>' + cluster.memberCount + '건</strong></div>' +
                '</div>' +
                windowChip +
                (deltaNote
                    ? '<div class="basis-chip"><span class="material-symbols-rounded">schedule</span>' + escapeHtml(deltaNote) + '</div>'
                    : '') +
                (note
                    ? '<div class="basis-chip"><span class="material-symbols-rounded">warning</span>' + escapeHtml(note) + '</div>'
                    : '') +
                '</div>' +
                '</details>' +
                '<div class="cluster-sources">' +
                '<div class="cluster-sources-label">묶인 글 ' + cluster.items.length + '건</div>' +
                sources +
                '</div>' +
                '</article>'
            );
        })
        .join('');
}

/**
 * 이번 수집 빈출 키워드. 수집기가 Claude 로 뽑아 둔 키워드(llmKeywords)가 있으면 그것을 쓴다.
 * 30분 스냅샷을 보고 있으면 그 스냅샷의 것을, 7일·1일 보기에서는 가장 최근 수집의 것을 쓴다.
 * 없으면(옛 스냅샷, Claude 호출 실패) 클러스터 대표 제목에서 빈출 토큰을 뽑는다.
 */
function llmTrendingKeywords() {
    const snap = state.snapshot;
    const source = snap && !snap.isWeekly && !snap.isDaily ? snap : state.latest;
    const llm = source && source.llmKeywords;
    if (!llm || !Array.isArray(llm.keywords) || llm.keywords.length === 0) return null;
    // 2건 이상 다뤄진 것을 먼저, 모자라면 1건짜리로 채운다
    const multi = llm.keywords.filter(k => k.n > 1);
    return multi.concat(llm.keywords.filter(k => k.n <= 1)).slice(0, TRENDING_LIMIT);
}

function renderTrendingKeywords() {
    if (!state.snapshot) return;

    const llmTop = llmTrendingKeywords();
    if (llmTop) {
        renderTrendingTags(llmTop);
        return;
    }

    const STOP = ['그리고', '하지만', '있는', '없는', '진짜', '이거', '그거', '요즘', '지금', '너무', '오늘'];
    const counts = {};

    (state.snapshot.clusters || []).forEach(c => {
        c.title
            .replace(/[^가-힣a-zA-Z0-9\s]/g, ' ')
            .split(/\s+/)
            .forEach(word => {
                if (word.length < 2 || word.length > 10) return;
                if (STOP.indexOf(word) !== -1) return;
                counts[word] = (counts[word] || 0) + 1;
            });
    });

    const top = Object.keys(counts)
        .map(w => ({ w, n: counts[w] }))
        .filter(x => x.n > 1)
        .sort((a, b) => b.n - a.n)
        .slice(0, TRENDING_LIMIT);

    if (top.length === 0) {
        el.trendingKeywords.innerHTML = '<span class="trending-empty">2회 이상 등장한 키워드가 없습니다</span>';
        return;
    }

    renderTrendingTags(top);
}

function renderTrendingTags(top) {
    el.trendingKeywords.innerHTML = top
        .map(x =>
            '<button class="trending-tag" data-keyword="' + escapeHtml(x.w) + '">' +
            escapeHtml(x.w) + '<span class="tag-count">' + x.n + '</span></button>'
        )
        .join('');

    Array.from(el.trendingKeywords.querySelectorAll('.trending-tag')).forEach(btn => {
        btn.onclick = () => {
            el.searchInput.value = btn.dataset.keyword;
            state.query = btn.dataset.keyword;
            el.clearSearchBtn.classList.remove('hidden');
            renderFeed();
        };
    });
}

// ===== 7일 키워드 시각화 =====

function dominantCommunity(communities) {
    const entries = Object.keys(communities || {}).map(id => [id, communities[id]]);
    if (entries.length === 0) return null;
    entries.sort((a, b) => b[1] - a[1]);
    return { id: entries[0][0], count: entries[0][1], total: entries.length };
}

/** 노출량 → 램프 인덱스 (0 = 가장 큼) */
function rampIndex(exposure, min, max) {
    if (max === min) return 2;
    const t = (exposure - min) / (max - min);
    const idx = KEYWORD_RAMP.length - 1 - Math.round(t * (KEYWORD_RAMP.length - 1));
    return Math.max(0, Math.min(KEYWORD_RAMP.length - 1, idx));
}

/** 글자 크기: 면적이 값에 비례하도록 제곱근 스케일. 최대 크기는 컨테이너 폭에 맞춰 좁아진다. */
function cloudFontSize(exposure, min, max, maxFont) {
    if (max === min) return (CLOUD_MIN_FONT + maxFont) / 2;
    const t = Math.sqrt((exposure - min) / (max - min));
    return CLOUD_MIN_FONT + t * (maxFont - CLOUD_MIN_FONT);
}

function keywordTooltipText(k) {
    const dom = dominantCommunity(k.communities);
    const parts = ['노출량 ' + k.exposure.toLocaleString(), '등장 슬롯 ' + k.slots.toLocaleString()];
    if (dom) {
        parts.push('주요 커뮤니티 ' + communityOf(dom.id).name + (dom.total > 1 ? ' 외 ' + (dom.total - 1) : ''));
    }
    return k.w + ' — ' + parts.join(' · ');
}

/**
 * 아르키메데스 나선 배치 + AABB 충돌 검사로 워드클라우드를 배치한다.
 * 외부 라이브러리를 쓰지 않으므로 텍스트 폭은 canvas measureText 로 실측한다.
 * 배치 실패한 단어는 버리고 개수를 각주에 밝힌다(조용히 누락시키지 않는다).
 */
function renderKeywordCloud() {
    if (!state.keywords) return;

    const words = state.keywords.keywords;
    const box = el.keywordCloud;
    const width = box.clientWidth || 640;

    // 모바일 대응:
    //  - 최대 글자 크기를 폭에 비례시킨다. 54px 고정이면 폭 390px 화면에서 긴 한글 단어가
    //    컨테이너보다 넓어져 통째로 버려졌다(상위 키워드가 사라지는 원인).
    //  - 좁은 화면은 세로를 늘려 배치 면적을 확보한다.
    // 높이는 폭에 반비례하게 키운다(좁을수록 세로로 확보). 실측 배치율 기준으로 정한 값이다.
    const height = width < 560 ? 660 : width < 1100 ? 520 : CLOUD_HEIGHT;
    const maxFont = Math.max(28, Math.min(CLOUD_MAX_FONT, Math.round(width / 9)));

    if (words.length === 0) {
        box.innerHTML = '<div class="empty-state"><p>집계된 키워드가 없습니다.</p></div>';
        return;
    }

    const max = words[0].exposure;
    const min = words[words.length - 1].exposure;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    const placed = [];
    const rendered = [];
    const cx = width / 2;
    const cy = height / 2;
    const PAD = 5;

    words.forEach(k => {
        let fontSize = cloudFontSize(k.exposure, min, max, maxFont);
        const setFont = () => {
            ctx.font = '700 ' + fontSize + 'px Pretendard, system-ui, sans-serif';
            return ctx.measureText(k.w).width;
        };

        let textWidth = setFont();

        // 컨테이너보다 넓으면 버리지 않고 들어갈 때까지 줄인다
        while (textWidth + PAD * 2 > width && fontSize > CLOUD_MIN_FONT) {
            fontSize = Math.max(CLOUD_MIN_FONT, fontSize - 2);
            textWidth = setFont();
        }

        const textHeight = fontSize * 1.18;

        if (textWidth + PAD * 2 > width) return; // 최소 크기로도 안 들어가면 포기

        let spot = null;
        // 나선을 촘촘히 돌며 빈 자리를 찾는다. 타원 비율을 컨테이너 종횡비에 맞춰
        // 가로로 퍼지게 한다. 파라미터는 실데이터 시뮬레이션으로 조정했다
        // (폭 420~1280px 에서 120개 중 51~120개 배치, 렌더 약 56ms).
        const yScale = height / width;
        const maxRadius = Math.sqrt(width * width + height * height);

        for (let t = 0; t < CLOUD_SPIRAL_STEPS; t++) {
            const angle = t * 0.08;
            const radius = 0.7 * angle;
            if (radius > maxRadius) break; // 컨테이너를 벗어난 뒤로는 탐색 무의미

            const x = cx + radius * Math.cos(angle) - textWidth / 2;
            const y = cy + radius * yScale * Math.sin(angle) - textHeight / 2;

            if (x < PAD || y < PAD || x + textWidth > width - PAD || y + textHeight > height - PAD) {
                continue;
            }

            const hit = placed.some(
                p =>
                    x < p.x + p.w + PAD &&
                    x + textWidth + PAD > p.x &&
                    y < p.y + p.h + PAD &&
                    y + textHeight + PAD > p.y
            );

            if (!hit) {
                spot = { x, y, w: textWidth, h: textHeight };
                break;
            }
        }

        if (!spot) return;

        placed.push(spot);
        rendered.push({ k, spot, fontSize });
    });

    box.style.height = height + 'px';
    box.innerHTML = rendered
        .map(r => {
            const color = KEYWORD_RAMP[rampIndex(r.k.exposure, min, max)];
            return (
                '<span class="cloud-word" style="left:' + r.spot.x.toFixed(1) + 'px;top:' + r.spot.y.toFixed(1) +
                'px;font-size:' + r.fontSize.toFixed(1) + 'px;color:' + color + '"' +
                ' title="' + escapeHtml(keywordTooltipText(r.k)) + '"' +
                ' data-word="' + escapeHtml(r.k.w) + '">' +
                escapeHtml(r.k.w) +
                '</span>'
            );
        })
        .join('');

    Array.from(box.querySelectorAll('.cloud-word')).forEach(span => {
        span.onclick = () => {
            el.searchInput.value = span.dataset.word;
            state.query = span.dataset.word;
            el.clearSearchBtn.classList.remove('hidden');
            renderFeed();
            el.searchInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
    });

    const dropped = words.length - rendered.length;
    el.keywordFootnote.textContent =
        (dropped > 0
            ? '화면 크기에 맞춰 상위 ' + rendered.length + '개만 표시했습니다. 나머지 ' + dropped +
              '개는 막대·표 보기에서 볼 수 있습니다. '
            : '키워드 ' + rendered.length + '개 전부 표시. ') +
        '노출량 = ' + state.keywords.exposureDefinition;
}

function renderKeywordBar() {
    if (!state.keywords) return;

    const words = state.keywords.keywords.slice(0, BAR_TOP_N);
    if (words.length === 0) {
        el.keywordBar.innerHTML = '<div class="empty-state"><p>집계된 키워드가 없습니다.</p></div>';
        return;
    }

    const max = words[0].exposure;

    el.keywordBar.style.height = 'auto';
    el.keywordBar.innerHTML =
        '<div class="bar-chart">' +
        words
            .map(k => {
                const pct = max === 0 ? 0 : (k.exposure / max) * 100;
                const dom = dominantCommunity(k.communities);
                return (
                    '<div class="bar-row" title="' + escapeHtml(keywordTooltipText(k)) + '">' +
                    '<span class="bar-label">' + escapeHtml(k.w) + '</span>' +
                    '<span class="bar-track">' +
                    '<span class="bar-fill" style="width:' + pct.toFixed(1) + '%"></span>' +
                    '</span>' +
                    '<span class="bar-value">' + k.exposure.toLocaleString() + '</span>' +
                    '<span class="bar-meta">' + escapeHtml(dom ? communityOf(dom.id).name : '-') + '</span>' +
                    '</div>'
                );
            })
            .join('') +
        '</div>';

    el.keywordFootnote.textContent =
        '상위 ' + words.length + '개 · 노출량 = ' + state.keywords.exposureDefinition;
}

function renderKeywordTable() {
    if (!state.keywords) return;

    const words = state.keywords.keywords;
    if (words.length === 0) {
        el.keywordTable.innerHTML = '<div class="empty-state"><p>집계된 키워드가 없습니다.</p></div>';
        return;
    }

    el.keywordTable.style.height = 'auto';
    el.keywordTable.innerHTML =
        '<div class="table-scroll"><table class="viz-table">' +
        '<thead><tr><th>순위</th><th>키워드</th><th class="num">노출량</th><th class="num">등장 슬롯</th><th>커뮤니티 분포</th></tr></thead><tbody>' +
        words
            .map((k, i) => {
                const dist = Object.keys(k.communities)
                    .map(id => [id, k.communities[id]])
                    .sort((a, b) => b[1] - a[1])
                    .map(e => communityOf(e[0]).name + ' ' + e[1])
                    .join(', ');
                return (
                    '<tr><td>' + (i + 1) + '</td>' +
                    '<td class="kw">' + escapeHtml(k.w) + '</td>' +
                    '<td class="num">' + k.exposure.toLocaleString() + '</td>' +
                    '<td class="num">' + k.slots.toLocaleString() + '</td>' +
                    '<td class="dist">' + escapeHtml(dist) + '</td></tr>'
                );
            })
            .join('') +
        '</tbody></table></div>';

    el.keywordFootnote.textContent =
        '전체 ' + words.length + '개 · 노출량 = ' + state.keywords.exposureDefinition;
}

function renderKeywordSection() {
    if (!state.keywords) {
        el.keywordSubtitle.textContent = '키워드 집계 데이터가 없습니다 (npm run collect 실행 필요)';
        return;
    }

    const k = state.keywords;
    el.keywordSubtitle.textContent =
        (k.fromDay || '?') + ' ~ ' + (k.toDay || '?') +
        ' · ' + k.daysUsed.length + '일 · 스냅샷 ' + k.snapshotCount.toLocaleString() + '건 집계 · 키워드 ' + k.keywordCount + '개' +
        (k.vocabGeneratedAt ? ' · Claude 키워드 사전 (' + formatSlot(new Date(Date.parse(k.vocabGeneratedAt) + 9 * 3600000).toISOString()) + ' 갱신)' : '');

    el.keywordCloud.classList.toggle('hidden', state.keywordView !== 'cloud');
    el.keywordBar.classList.toggle('hidden', state.keywordView !== 'bar');
    el.keywordTable.classList.toggle('hidden', state.keywordView !== 'table');

    if (state.keywordView === 'cloud') renderKeywordCloud();
    else if (state.keywordView === 'bar') renderKeywordBar();
    else renderKeywordTable();
}

/** 현재 보기의 단위: 'week' | 'day' | 'slot' */
function currentUnit() {
    const snap = state.snapshot;
    if (!snap) return 'week';
    return snap.isWeekly ? 'week' : snap.isDaily ? 'day' : 'slot';
}

/** 단위별 첫 번째(가장 최근) 항목 값 */
function firstValueOfUnit(unit) {
    if (unit === 'week') return 'weekly';
    if (unit === 'day') return ((state.index.days || [])[0] || {}).path || null;
    return (state.index.slots[0] || {}).path || null;
}

function loadByValue(value) {
    if (!value) return;
    if (value === 'weekly') return loadWeekly();
    if (value.indexOf('weeks/') === 0) return loadWeekly(null, value);
    return value.indexOf('daily/') === 0 ? loadDaily(value) : loadSnapshot(value);
}

// 1단계: 단위(7일 / 1일 / 30분), 2단계: 그 단위 안의 시점
function renderSnapshotSelect() {
    if (!state.index) return;

    const snap = state.snapshot;
    const unit = currentUnit();
    const days = (state.index.days || []).slice(0, DAILY_VIEW_DAYS);
    const opt = (value, label, selected) =>
        '<option value="' + escapeHtml(value) + '"' + (selected ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';

    el.unitSelect.innerHTML =
        opt('week', '7일 단위 · TOP ' + WEEKLY_TOP_N, unit === 'week') +
        (days.length ? opt('day', '1일 단위 · TOP ' + DAILY_TOP_N, unit === 'day') : '') +
        opt('slot', '30분 단위 · TOP ' + TOP_N, unit === 'slot');

    if (unit === 'week') {
        el.snapshotSelect.innerHTML =
            opt('weekly', '최근 7일' + (state.weeklyRange ? ' (' + state.weeklyRange + ')' : ''), snap && !snap.weekPath) +
            (state.index.weeks || [])
                .map(w => opt(w.path, formatDay(w.weekStart) + ' ~ ' + formatDay(w.weekEnd), snap && snap.weekPath === w.path))
                .join('');
    } else if (unit === 'day') {
        el.snapshotSelect.innerHTML = days
            .map(d => opt(d.path, formatDay(d.date) + ' (' + d.snapshotCount + '회 수집)', snap.date === d.date))
            .join('');
    } else {
        // 30분 단위는 날짜별로 묶는다
        const groups = [];
        state.index.slots.forEach(s => {
            const day = String(s.slot).slice(0, 10);
            if (!groups.length || groups[groups.length - 1].day !== day) groups.push({ day, items: [] });
            groups[groups.length - 1].items.push(s);
        });
        el.snapshotSelect.innerHTML = groups
            .map(g =>
                '<optgroup label="' + escapeHtml(formatDay(g.day)) + '">' +
                g.items
                    .map(s => opt(s.path, formatSlot(s.slot).slice(6) + ' (' + s.okSources + '/' + s.totalSources + ' 정상, ' + s.itemCount + '건)', snap.slot === s.slot))
                    .join('') +
                '</optgroup>'
            )
            .join('');
    }
}

function renderTimeline() {
    if (!state.index) return;

    const slots = state.index.slots;
    const days = state.index.days || [];

    el.timelineSub.textContent =
        '원본 ' + slots.length + '개(최근 ' + (state.index.retentionDays || 7) + '일) · 일별 요약 ' + days.length + '일(영구 보존)';

    if (slots.length === 0 && days.length === 0) {
        el.timelineList.innerHTML = '<div class="empty-state"><p>아직 누적된 스냅샷이 없습니다.</p></div>';
        return;
    }

    // 행 본문은 1위 그룹 대표 글의 원문 링크다(제목만 보여주고 갈 곳이 없으면 소용이 없다).
    // 그 시점 순위를 다시 불러오는 기존 동작은 오른쪽 버튼으로 남긴다.
    // top1Url 이 없는 경우: 수집 결과가 없던 슬롯, 또는 아직 이 필드 없이 기록된 옛 인덱스 항목.
    const timelineRow = row => {
        const body =
            '<span class="timeline-time">' + escapeHtml(row.time) + '</span>' +
            '<span class="timeline-top1">' + escapeHtml(row.title || '수집 결과 없음') + '</span>' +
            '<span class="timeline-meta">' + escapeHtml(row.meta) + '</span>';

        return (
            '<div class="timeline-row' + (row.daily ? ' daily' : '') + (row.active ? ' active' : '') + '">' +
            (row.url
                ? '<a class="timeline-open" href="' + escapeHtml(row.url) + '" target="_blank" rel="noopener noreferrer"' +
                  ' title="' + escapeHtml(row.title || '') + ' — 원문 열기">' + body + '</a>'
                : '<span class="timeline-open nolink" title="원문 링크가 없는 항목입니다">' + body + '</span>') +
            '<button class="timeline-load" data-path="' + escapeHtml(row.path) + '" data-kind="' + row.kind + '"' +
            ' title="이 시점 순위 보기" aria-label="' + escapeHtml(row.time) + ' 순위 보기">' +
            '<span class="material-symbols-rounded">bar_chart</span>' +
            '</button>' +
            '</div>'
        );
    };

    const slotRows = slots.slice(0, 48).map(s =>
        timelineRow({
            kind: 'slot',
            path: s.path,
            time: formatSlot(s.slot),
            title: s.top1,
            url: s.top1Url,
            meta: s.itemCount + '건 · ' + s.okSources + '/' + s.totalSources,
            active: state.snapshot && !state.snapshot.isDaily && state.snapshot.slot === s.slot
        })
    );

    const dayRows = days.map(d =>
        timelineRow({
            kind: 'daily',
            daily: true,
            path: d.path,
            time: d.date.slice(5),
            title: d.top1,
            url: d.top1Url,
            meta: d.snapshotCount + '회 · 누적 ' + d.itemCountTotal.toLocaleString() + '건',
            active: state.snapshot && state.snapshot.isDaily && state.snapshot.date === d.date
        })
    );

    el.timelineList.innerHTML =
        '<div class="timeline-group-label">30분 단위 원본</div>' +
        (slotRows.length ? slotRows.join('') : '<div class="timeline-none">없음</div>') +
        (dayRows.length
            ? '<div class="timeline-group-label">일별 요약 · 영구 보존</div>' + dayRows.join('')
            : '');

    Array.from(el.timelineList.querySelectorAll('.timeline-load')).forEach(btn => {
        btn.onclick = () =>
            btn.dataset.kind === 'daily' ? loadDaily(btn.dataset.path) : loadSnapshot(btn.dataset.path);
    });
}

// ===== 카운트다운 =====
//
// GitHub Actions 예약 실행은 부하에 따라 수 분 지연되거나 건너뛸 수 있다.
// 따라서 "정확히 30분 후"를 약속하지 않고, 기록된 capturedAt 기준의 "예정" 시각으로 표기한다.

function updateCountdown() {
    // 헤더의 수집 시각·카운트다운은 "수집이 얼마나 최신인가"를 알리는 정보이므로
    // 어떤 보기를 보고 있든 항상 최신 스냅샷 기준으로 표시한다.
    if (!state.latest) return;

    const captured = new Date(state.latest.capturedAt);
    const elapsedMin = (Date.now() - captured.getTime()) / 60000;

    el.lastUpdatedTime.textContent =
        '마지막 수집: ' + captured.toLocaleString('ko-KR', { hour12: false }) +
        ' (' + (elapsedMin < 1 ? '방금 전' : Math.floor(elapsedMin) + '분 전') + ')';

    const remaining = SLOT_MINUTES - (elapsedMin % SLOT_MINUTES);
    if (elapsedMin > SLOT_MINUTES * 2) {
        el.countdownDisplay.textContent = '지연';
        el.countdownDisplay.title = '예정 주기를 넘겼습니다. GitHub Actions 실행이 지연되거나 건너뛰어졌을 수 있습니다.';
        el.timerProgressBar.style.width = '100%';
        return;
    }

    const mm = Math.floor(remaining);
    const ss = Math.floor((remaining - mm) * 60);
    el.countdownDisplay.textContent =
        String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
    el.timerProgressBar.style.width = ((SLOT_MINUTES - remaining) / SLOT_MINUTES * 100).toFixed(1) + '%';
}

// ===== 로딩 =====

async function loadSnapshot(path) {
    try {
        state.snapshot = await fetchJson('data/' + path);
        renderAll();
    } catch (err) {
        toast('스냅샷을 불러오지 못했습니다: ' + err.message);
    }
}

/**
 * 7일 종합 TOP 50 을 불러온다. 인자가 없으면 최근 7일(기본 보기),
 * weekPath('weeks/<월요일>.json')를 주면 지난 주(월~일) 종합이다.
 * 30분 스냅샷과 형태가 다르므로 렌더 경로가 공유되도록 맞춰준다.
 */
async function loadWeekly(preloaded, weekPath) {
    try {
        const w = await (preloaded || fetchJson('data/' + (weekPath || 'weekly.json')));
        if (!weekPath) state.weeklyRange = formatDay(w.fromDay) + ' ~ ' + formatDay(w.toDay);
        state.snapshot = {
            isWeekly: true,
            weekPath: weekPath || null,
            dailyDays: w.dailyDays || [],
            topN: WEEKLY_TOP_N,
            slot: 'weekly',
            fromDay: w.fromDay,
            toDay: w.toDay,
            capturedAt: w.generatedAt,
            snapshotCount: w.snapshotCount,
            itemCount: w.itemCountTotal,
            candidateCount: w.candidateCount,
            clusterCount: w.top.length,
            partialDays: w.partialDays || [],
            sourceSummary: w.sourceSummary,
            sources: [],
            clusters: w.top,
            byCommunity: w.byCommunity || null,
            top: w.top
        };
        renderAll();
    } catch (err) {
        toast('7일 종합을 불러오지 못했습니다: ' + err.message);
        // 7일 종합이 없으면 최신 스냅샷으로 물러난다
        if (state.latest) {
            state.snapshot = state.latest;
            renderAll();
        }
    }
}

/**
 * 일별 요약을 불러온다. 30분 스냅샷과 형태가 달라 렌더 경로가 공유되도록 맞춰준다.
 * (요약에는 전체 클러스터가 없고 그날의 TOP 50 만 있다 — 2026-12-16 이전 요약은 TOP 3)
 */
async function loadDaily(path) {
    try {
        const daily = await fetchJson('data/' + path);
        state.snapshot = {
            isDaily: true,
            topN: DAILY_TOP_N,
            date: daily.date,
            slot: daily.date,
            capturedAt: daily.lastCapturedAt,
            snapshotCount: daily.snapshotCount,
            itemCount: daily.itemCountTotal,
            clusterCount: daily.top.length,
            sourceSummary: daily.sourceSummary,
            sources: [],
            clusters: daily.top,
            byCommunity: daily.byCommunity || null,
            top: daily.top
        };
        renderAll();
    } catch (err) {
        toast('일별 요약을 불러오지 못했습니다: ' + err.message);
    }
}

function renderAll() {
    renderCommunityPills();
    renderSourceStatus();
    renderFeed();
    renderTrendingKeywords();
    renderSnapshotSelect();
    renderTimeline();
    renderKeywordSection();
    updateCountdown();
}

// ===== 사라진 인기글 =====
// 수집기가 추적한 인기글 중 삭제가 확인된 글의 통계만 보여 준다. 원문·제목·링크는 데이터에도 없다.

function vanishBars(rows, valueOf, max, metaOf) {
    if (rows.length === 0) return '<p class="vanish-empty">아직 데이터가 없습니다.</p>';
    return rows.map(r => {
        const v = valueOf(r);
        const pct = max > 0 ? (v / max) * 100 : 0;
        return '<div class="bar-row">' +
            '<span class="bar-label">' + escapeHtml(r.label) + '</span>' +
            '<span class="bar-track">' + (v > 0 ? '<span class="bar-fill" style="width:' + pct.toFixed(1) + '%"></span>' : '') + '</span>' +
            '<span class="bar-value">' + v.toLocaleString() + '</span>' +
            '<span class="bar-meta">' + escapeHtml(metaOf ? metaOf(r) : '') + '</span>' +
            '</div>';
    }).join('');
}

function formatMinutes(m) {
    if (m === null || m === undefined) return '-';
    if (m < 60) return m + '분';
    if (m < 1440) return (m / 60).toFixed(m < 600 ? 1 : 0) + '시간';
    return (m / 1440).toFixed(1) + '일';
}

function renderVanish(v) {
    if (!el.vanishSection) return;
    if (!v || !v.tracked) {
        el.vanishSection.classList.add('hidden');
        return;
    }
    el.vanishSection.classList.remove('hidden');

    const since = v.trackingSince ? new Date(v.trackingSince) : null;
    const sinceDays = since ? (Date.now() - since.getTime()) / 86400000 : 0;
    el.vanishSubtitle.textContent =
        '최근 ' + v.windowDays + '일 · 커뮤니티별 상위 인기글을 추적해 삭제된 글을 셉니다' +
        (since ? ' · ' + since.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }) + ' ' +
            since.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) + '부터 추적' : '');

    const rate = v.tracked > 0 ? (v.deleted / v.tracked) * 100 : 0;
    const stat = (value, label) => '<div class="vanish-stat"><div class="v">' + value + '</div><div class="k">' + label + '</div></div>';
    el.vanishStats.innerHTML =
        stat(v.tracked.toLocaleString(), '추적한 인기글') +
        stat(v.deleted.toLocaleString() + ' <small style="font-size:0.8rem;color:#94a3b8">(' + rate.toFixed(1) + '%)</small>', '삭제 확인') +
        stat(v.deletedToday.toLocaleString(), '오늘 삭제 확인') +
        stat(formatMinutes(v.medianMinutesOnList), '삭제 글이 목록에 떠 있던 시간(중앙값)');

    const comms = (v.byCommunity || []).map(c => ({
        label: communityOf(c.id).name, deleted: c.deleted, tracked: c.tracked, hidden: c.hidden
    }));
    const maxDel = Math.max.apply(null, comms.map(c => c.deleted).concat(0));
    el.vanishCommunities.innerHTML = vanishBars(comms, c => c.deleted, maxDel,
        c => '추적 ' + c.tracked + (c.tracked ? ' · ' + ((c.deleted / c.tracked) * 100).toFixed(0) + '%' : ''));

    const life = (v.lifetime || []).map(b => ({ label: b.label, n: b.n }));
    const maxLife = Math.max.apply(null, life.map(b => b.n).concat(0));
    el.vanishLifetime.innerHTML = v.deleted > 0
        ? vanishBars(life, b => b.n, maxLife, b => v.deleted ? ((b.n / v.deleted) * 100).toFixed(0) + '%' : '')
        : '<p class="vanish-empty">아직 삭제가 확인된 글이 없습니다.</p>';

    const kws = v.keywords || [];
    el.vanishKeywords.innerHTML = v.deleted > 0
        ? '<h3 class="vanish-h3">삭제된 글의 주제 키워드</h3>' + (kws.length
            ? '<div class="vanish-chips">' + kws.map(k => {
                const where = (k.c || []).map(id => communityOf(id).name).join(', ');
                return '<span class="vanish-chip" title="' + escapeHtml(where) + '">' + escapeHtml(k.w) +
                    '<b>' + k.n + '</b>' + (where ? '<small>' + escapeHtml(where) + '</small>' : '') + '</span>';
            }).join('') + '</div>'
            : '<p class="vanish-empty">삭제 글의 주제를 정리하는 중입니다. 다음 수집 때 표시됩니다.</p>')
        : '';

    const notes = [
        '원문·제목·링크는 공개하지 않습니다. 작성자나 운영진이 지운 글이기 때문입니다.',
        '목록에서 빠진 인기글만 빠진 직후·1일·7일 뒤에 다시 열어 확인하고, 두 번 연속 삭제로 확인된 글만 셉니다. 회원 전용 전환 등 숨김(' + v.hidden + '건)은 따로 셉니다.',
        '"목록에 떠 있던 시간"은 인기 목록에 처음 보인 때부터 마지막으로 보인 때까지입니다(30분 단위).',
        '주제 키워드는 Claude 가 삭제된 글 제목에서 뽑은 것입니다. 숫자는 그 주제의 삭제 글 수이고, 일반인 이름은 넣지 않습니다.'
    ];
    if (sinceDays < v.windowDays) notes.push('추적을 시작한 지 ' + v.windowDays + '일이 안 돼 집계 기간이 짧습니다.');
    if ((v.paused || []).length) notes.push('차단 신호로 확인을 잠시 멈춘 곳: ' + v.paused.map(id => communityOf(id).name).join(', '));
    el.vanishFootnote.innerHTML = notes.map(escapeHtml).join('<br>');
}

async function loadAll() {
    el.refreshIcon.classList.add('icon-spin');
    try {
        // 4개 파일을 한꺼번에 요청한다(예전에는 index·latest → keywords → weekly 순차라 왕복이 3번이었다)
        const weeklyP = fetchJson('data/weekly.json');
        weeklyP.catch(() => {});
        // 7일 키워드: 수집기가 Claude 키워드 사전으로 센 결과가 있으면 그것을, 없으면 기존 토큰 방식
        const keywordsP = fetchJson('data/keywords-llm.json')
            .catch(() => fetchJson('data/keywords.json'))
            .catch(() => null);
        // 사라진 인기글 통계(시험 운영). 없으면 섹션을 숨긴다.
        fetchJson('data/vanish.json').then(renderVanish, () => renderVanish(null));
        const [index, latest] = await Promise.all([
            fetchJson('data/index.json'),
            fetchJson('data/latest.json')
        ]);
        state.index = index;
        state.latest = latest;

        // 키워드 집계는 없어도 나머지 화면이 동작해야 한다
        state.keywords = await keywordsP;

        // 기본 보기는 7일 종합 TOP 50. 실패 시 loadWeekly 가 최신 스냅샷으로 물러난다.
        await loadWeekly(weeklyP);
    } catch (err) {
        el.newsGrid.innerHTML =
            '<div class="empty-state">' +
            '<span class="material-symbols-rounded">error</span>' +
            '<p>수집 데이터를 불러오지 못했습니다.</p>' +
            '<p class="empty-detail">' + escapeHtml(err.message) + '</p>' +
            '<p class="empty-detail">아직 수집한 적이 없다면 <code>npm run collect</code> 를 먼저 실행하세요. ' +
            'file:// 로 직접 열면 브라우저가 fetch 를 막으므로 <code>npm run serve</code> 로 확인하세요.</p>' +
            '</div>';
        el.lastUpdatedTime.textContent = '수집 기록 없음';
    } finally {
        el.refreshIcon.classList.remove('icon-spin');
    }
}

function initApp() {
    el.refreshBtn.onclick = loadAll;

    // 기본 보기(7일 종합)로 돌아가는 버튼
    el.latestBtn.onclick = () => loadWeekly();

    // 단위를 바꾸면 그 단위의 가장 최근 시점을 연다
    el.unitSelect.onchange = e => loadByValue(firstValueOfUnit(e.target.value));
    el.snapshotSelect.onchange = e => loadByValue(e.target.value);

    el.searchInput.oninput = e => {
        state.query = e.target.value.trim();
        el.clearSearchBtn.classList.toggle('hidden', state.query === '');
        renderFeed();
    };

    el.clearSearchBtn.onclick = () => {
        el.searchInput.value = '';
        state.query = '';
        el.clearSearchBtn.classList.add('hidden');
        renderFeed();
    };

    Array.from(document.querySelectorAll('.viz-view-btn')).forEach(btn => {
        btn.onclick = () => {
            state.keywordView = btn.dataset.view;
            Array.from(document.querySelectorAll('.viz-view-btn')).forEach(b => {
                const active = b === btn;
                b.classList.toggle('active', active);
                b.setAttribute('aria-selected', active ? 'true' : 'false');
            });
            renderKeywordSection();
        };
    });

    // 클라우드는 컨테이너 폭에 맞춰 배치하므로 리사이즈 시 다시 배치한다
    window.addEventListener('resize', () => {
        clearTimeout(state.cloudResizeTimer);
        state.cloudResizeTimer = setTimeout(() => {
            if (state.keywordView === 'cloud') renderKeywordCloud();
        }, 200);
    });

    loadAll();
    state.countdownTimer = setInterval(updateCountdown, 1000);

    // 탭을 켜둔 채로 두거나 백그라운드에서 돌아왔을 때 새 슬롯이 올라왔으면 조용히 갱신한다
    // 사용자가 과거 스냅샷을 보고 있으면 화면을 바꾸지 않는다(기본 보기일 때만 갱신).
    const refreshIfStale = async () => {
        if (document.hidden || !state.latest || !state.latest.capturedAt) return;
        const age = Date.now() - Date.parse(state.latest.capturedAt);
        if (age < (SLOT_MINUTES + 3) * 60000) return;
        try {
            const latest = await fetchJson('data/latest.json');
            if (latest.slot === state.latest.slot) return;
            if (state.snapshot && state.snapshot.isWeekly && !state.snapshot.weekPath) loadAll();
            else state.latest = latest;
        } catch (e) { /* 다음 주기에 다시 시도 */ }
    };
    setInterval(refreshIfStale, 5 * 60000);
    document.addEventListener('visibilitychange', refreshIfStale);
}

document.addEventListener('DOMContentLoaded', initApp);
