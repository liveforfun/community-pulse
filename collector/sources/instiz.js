'use strict';

const { text, toInt, all } = require('./html');

// 인스티즈 이슈 게시판. robots.txt 에 Disallow 규칙이 없다(Sitemap 만 존재).
// 조회수·댓글수 모두 목록에서 제공한다.
//
// 2026-12 개편 이후 마크업 (현재):
//   <tr id="list{글번호}_{난수}" data-cate="1">
//     <td class="listsubject r{글번호}">
//       <a href="https://www.instiz.net/pt/{글번호}?page=1">
//         <div class="sbj">제목<span class="cmt2" title="유효 댓글 수 ">3</span></div>
//         <div class="list_subtitle"><div class="listno regdate">0:40 | 조회 3883 | 좋아요 2</div></div>
//
// 개편 전 마크업(<tr id="detour"> + td.listno 3칸)도 계속 읽는다 — 사이트가 되돌리거나
// A/B 로 섞어 내보내도 0건이 되지 않게 한다.
//
// 상단 "green" 슬라이드(<tr id="greenv">)는 인기글 요약이라 조회수가 없고 본 목록과 중복되므로 제외한다.

const ROW_RE = /<tr\b[^>]*id="(?:list\d+_\d+|detour)"[^>]*>([\s\S]*?)<\/tr>/g;
const CMT_RE = /<span\b[^>]*class="cmt\d*"[^>]*>([\s\S]*?)<\/span>/;

function parseRow(row) {
    // 클래스 순서가 "r123 listsubject" / "listsubject r123" 둘 다 올 수 있다
    const subjectM = row.match(/<td\b[^>]*class="(?:r\d+\s+listsubject|listsubject\s+r\d+)"[^>]*>([\s\S]*?)<\/td>/);
    if (!subjectM) return null;
    const cell = subjectM[1];

    const linkM = cell.match(/href="(https:\/\/www\.instiz\.net\/pt\/\d+)[^"]*"/);
    if (!linkM) return null;

    // 사이트가 사용자에게 보여주는 표시값을 쓴다(화면과 대조 검증이 가능해야 한다)
    const cmtM = cell.match(CMT_RE);

    let title;
    let postedAt = null;
    let views = null;
    let recommends = null;

    const sbjM = cell.match(/<div\b[^>]*class="sbj"[^>]*>([\s\S]*?)<\/div>/);
    if (sbjM) {
        // 새 마크업
        title = text(sbjM[1].replace(new RegExp(CMT_RE.source, 'g'), ''));
        const metaM = cell.match(/<div\b[^>]*class="listno[^"]*"[^>]*>([\s\S]*?)<\/div>/);
        if (metaM) {
            const parts = text(metaM[1].replace(/<span\b[^>]*class="tb_spr"[^>]*>[\s\S]*?<\/span>/g, '|'))
                .split('|').map(s => s.trim()).filter(Boolean);
            parts.forEach(p => {
                if (/^조회/.test(p)) views = toInt(p);
                else if (/^(좋아요|추천)/.test(p)) recommends = toInt(p);
                else if (postedAt === null) postedAt = p;
            });
        }
    } else {
        // 개편 전 마크업: 제목 <a> 안에 댓글 배지, td.listno 3칸이 시각/조회/추천
        title = text(cell.replace(new RegExp(CMT_RE.source, 'g'), ''));
        const listnos = all(/<td\b[^>]*class="listno"[^>]*>([\s\S]*?)<\/td>/, row).map(x => text(x[1]));
        postedAt = listnos.length > 0 ? listnos[0] : null;
        views = listnos.length > 1 ? toInt(listnos[1]) : null;
        recommends = listnos.length > 2 ? toInt(listnos[2]) : null;
    }

    if (!title) return null;

    return {
        title,
        url: linkM[1],
        author: null, // 목록에서 익명 처리되어 제공되지 않음
        comments: cmtM ? toInt(cmtM[1]) || 0 : 0,
        views,
        // 좋아요가 0 이면 칸 자체가 없다
        recommends: recommends === null && views !== null ? 0 : recommends,
        postedAt
    };
}

function parse(html) {
    const items = [];
    const seen = new Set();
    for (const m of all(ROW_RE, html)) {
        const item = parseRow(m[1]);
        if (!item || seen.has(item.url)) continue;
        seen.add(item.url);
        items.push(item);
    }
    return items;
}

module.exports = {
    id: 'instiz',
    name: '인스티즈',
    url: 'https://www.instiz.net/pt',
    provides: { views: true, comments: true },
    parse
};
