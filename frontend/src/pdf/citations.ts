/**
 * 從頁面文字找出數字方括號引用（如 [12]、[3, 4]）並連到文末參考文獻條目。
 *
 * 只處理學術論文常見的「編號方括號」格式。條目以 "[n]" 開頭、獨立成行；
 * 內文中的方括號數字只有在對得到一個已知條目編號時才視為可點擊的引用。
 * 作者年代制（如 "(Smith et al., 2020)"）不在此範圍內。
 */

export interface PageTextSource { pageIndex: number; text: string }

export interface CitationMark { key: string; pageIndex: number; start: number; end: number; number: number }
export interface CitationTarget { pageIndex: number; start: number; end: number }
export interface CitationIndex { marks: CitationMark[]; targets: Map<number, CitationTarget> }

const REFERENCE_HEADING = /^(references?|bibliography|works cited|參考文獻|參考資料|引用文獻)$/i;

/** 找「References」等標題獨立成行的位置，回傳標題之後（該頁內）的偏移。 */
export function findReferenceSectionStart(pages: PageTextSource[]): { pageIndex: number; offset: number } | null {
  for (const p of pages) {
    let offset = 0;
    for (const line of p.text.split("\n")) {
      if (REFERENCE_HEADING.test(line.trim())) return { pageIndex: p.pageIndex, offset: offset + line.length + 1 };
      offset += line.length + 1;
    }
  }
  return null;
}

const ENTRY_RE = /(?:^|\n)[ \t]*\[(\d{1,4})\]/g;

/** 參考文獻清單中每個編號條目的 "[n]" 起訖位置（第一次出現為準）。 */
export function findReferenceTargets(pages: PageTextSource[], start: { pageIndex: number; offset: number }): Map<number, CitationTarget> {
  const targets = new Map<number, CitationTarget>();
  for (const p of pages) {
    if (p.pageIndex < start.pageIndex) continue;
    const base = p.pageIndex === start.pageIndex ? start.offset : 0;
    const text = p.pageIndex === start.pageIndex ? p.text.slice(base) : p.text;
    for (const m of text.matchAll(ENTRY_RE)) {
      const n = Number(m[1]);
      if (targets.has(n)) continue; // 保留第一次出現的正式條目，避免附錄雜訊覆寫
      const bracketStart = base + m.index! + m[0].indexOf("[");
      targets.set(n, { pageIndex: p.pageIndex, start: bracketStart, end: bracketStart + m[1].length + 2 });
    }
  }
  return targets;
}

const GROUP_RE = /\[([0-9][0-9,\s–—-]*)\]/g;
const NUM_RE = /\d+/g;

/** 參考文獻標題之前，內文中可對應到已知編號的方括號引用。 */
export function findInlineCitations(
  pages: PageTextSource[],
  refSection: { pageIndex: number; offset: number } | null,
  targets: Map<number, CitationTarget>,
): CitationMark[] {
  const marks: CitationMark[] = [];
  for (const p of pages) {
    if (refSection && p.pageIndex > refSection.pageIndex) break;
    const limit = refSection && p.pageIndex === refSection.pageIndex ? refSection.offset : p.text.length;
    const scanned = p.text.slice(0, limit);
    for (const g of scanned.matchAll(GROUP_RE)) {
      const groupStart = g.index! + 1; // 跳過開頭的 "["
      NUM_RE.lastIndex = 0;
      let nm: RegExpExecArray | null;
      while ((nm = NUM_RE.exec(g[1]))) {
        const n = Number(nm[0]);
        const target = targets.get(n);
        if (!target) continue;
        const start = groupStart + nm.index;
        marks.push({ key: `citation:${p.pageIndex}:${start}`, pageIndex: p.pageIndex, start, end: start + nm[0].length, number: n });
      }
    }
  }
  return marks;
}

export function buildCitationIndex(pages: PageTextSource[]): CitationIndex {
  const refStart = findReferenceSectionStart(pages);
  if (!refStart) return { marks: [], targets: new Map() };
  const targets = findReferenceTargets(pages, refStart);
  if (!targets.size) return { marks: [], targets };
  return { marks: findInlineCitations(pages, refStart, targets), targets };
}
