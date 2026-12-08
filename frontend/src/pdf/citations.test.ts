import { describe, expect, it } from "vitest";
import { buildCitationIndex, findInlineCitations, findReferenceSectionStart, findReferenceTargets } from "./citations";

describe("findReferenceSectionStart", () => {
  it("只認獨立成行的標題，忽略句中出現的字樣", () => {
    const pages = [
      { pageIndex: 0, text: "We discuss related references in the text.\nMore body." },
      { pageIndex: 1, text: "Conclusion.\nReferences\n[1] A. Author. Title. 2020." },
    ];
    expect(findReferenceSectionStart(pages)).toEqual({ pageIndex: 1, offset: "Conclusion.\nReferences\n".length });
  });

  it("支援中文標題", () => {
    const pages = [{ pageIndex: 0, text: "本文結論。\n參考文獻\n[1] 某作者。標題。2020。" }];
    const start = findReferenceSectionStart(pages);
    expect(start?.pageIndex).toBe(0);
    expect(pages[0].text.slice(start!.offset)).toBe("[1] 某作者。標題。2020。");
  });

  it("找不到標題時回傳 null", () => {
    expect(findReferenceSectionStart([{ pageIndex: 0, text: "No bibliography here [1]." }])).toBeNull();
  });
});

describe("findReferenceTargets", () => {
  it("逐條取得 [n] 的起訖位置，條目可跨頁換行延續", () => {
    const pages = [
      { pageIndex: 0, text: "Conclusion.\nReferences\n[1] First author. Some\ntitle, 2020.\n[2] Second" },
      { pageIndex: 1, text: " author continues here. 2021.\n[3] Third author. 2022." },
    ];
    const start = findReferenceSectionStart(pages)!;
    const targets = findReferenceTargets(pages, start);
    expect([...targets.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    const t1 = targets.get(1)!;
    expect(pages[0].text.slice(t1.start, t1.end)).toBe("[1]");
    const t3 = targets.get(3)!;
    expect(t3.pageIndex).toBe(1);
    expect(pages[1].text.slice(t3.start, t3.end)).toBe("[3]");
  });

  it("同編號重複出現時保留第一次（正式條目）", () => {
    const pages = [{ pageIndex: 0, text: "References\n[1] Real entry. 2020.\nSee also [1] mentioned again." }];
    const start = findReferenceSectionStart(pages)!;
    const targets = findReferenceTargets(pages, start);
    const t = targets.get(1)!;
    expect(pages[0].text.slice(t.start, t.end)).toBe("[1]");
    expect(t.start).toBe("References\n".length);
  });
});

describe("findInlineCitations", () => {
  const targets = new Map([
    [1, { pageIndex: 2, start: 0, end: 3 }],
    [2, { pageIndex: 2, start: 10, end: 13 }],
    [3, { pageIndex: 2, start: 20, end: 23 }],
  ]);

  it("找出逗號分隔的多重引用，各自對應獨立數字", () => {
    const pages = [{ pageIndex: 0, text: "Earlier work [1] and later work [2, 3] build on this." }];
    const marks = findInlineCitations(pages, { pageIndex: 1, offset: 0 }, targets);
    expect(marks.map((m) => m.number)).toEqual([1, 2, 3]);
    for (const m of marks) expect(pages[0].text.slice(m.start, m.end)).toBe(String(m.number));
  });

  it("不是已知編號就不建立標記（例如機率區間或未出現在文獻清單的數字）", () => {
    const pages = [{ pageIndex: 0, text: "values lie in [0, 1] and token is [CLS]." }];
    const marks = findInlineCitations(pages, { pageIndex: 1, offset: 0 }, targets);
    // 0 不在 targets 中；1 在，因此只有 "1" 會被標記，CLS 不含方括號內純數字不會匹配
    expect(marks.map((m) => m.number)).toEqual([1]);
  });

  it("非數字內容（如 [t1, t2]）完全不匹配", () => {
    const pages = [{ pageIndex: 0, text: "the pair [t1, t2] denotes time steps." }];
    expect(findInlineCitations(pages, { pageIndex: 1, offset: 0 }, targets)).toEqual([]);
  });

  it("不掃描參考文獻標題之後的內容", () => {
    const pages = [{ pageIndex: 1, text: "before [1]\nReferences\n[1] actual entry" }];
    const refSection = { pageIndex: 1, offset: "before [1]\nReferences\n".length };
    const marks = findInlineCitations(pages, refSection, targets);
    expect(marks).toHaveLength(1);
    expect(marks[0].start).toBe("before [".length);
  });
});

describe("buildCitationIndex", () => {
  it("端到端：內文引用與文獻清單互相對應", () => {
    const pages = [
      { pageIndex: 0, text: "We build on prior work [1] and [2, 3].\nReferences" },
      { pageIndex: 1, text: "[1] Alice. Paper one. 2019.\n[2] Bob. Paper two. 2020.\n[3] Carol. Paper three. 2021." },
    ];
    const index = buildCitationIndex(pages);
    expect(index.marks.map((m) => m.number)).toEqual([1, 2, 3]);
    expect(index.targets.size).toBe(3);
    const target2 = index.targets.get(2)!;
    expect(pages[1].text.slice(target2.start, target2.end)).toBe("[2]");
  });

  it("沒有參考文獻標題時不產生任何標記", () => {
    const pages = [{ pageIndex: 0, text: "No citations or bibliography in this short note [1]." }];
    const index = buildCitationIndex(pages);
    expect(index.marks).toEqual([]);
    expect(index.targets.size).toBe(0);
  });
});
