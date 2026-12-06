"""引文定位：以引文＋前後文在（可能已換版的）頁面文字中找回選段。

- 同一 PDF 版本：直接使用儲存的頁碼與字元偏移，因此重複短語仍指向使用者選的那一次出現。
- 換版：先找出引文（空白正規化後）的所有出現位置，再用前後文相似度排序。
  只有一個出現、或第一名明顯領先，才自動定位；否則回傳多個候選交由使用者確認。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, asdict

CONTEXT_CHARS = 64
# 第一名與第二名的前後文分數差距大於此值才視為唯一解。
MARGIN = 0.25
# 只有一個引文出現時，前後文至少要有這個相似度才自動採用（否則仍請使用者確認）。
MIN_SINGLE_SCORE = 0.0

_WS = re.compile(r"\s+")


def normalize(text: str) -> tuple[str, list[int]]:
    """將連續空白壓成一個空格、去除軟連字號與行尾連字號斷詞。

    回傳 (正規化字串, 正規化索引 -> 原始索引的對照表)。對照表長度為 len(norm)+1，
    最後一格是原始字串結尾，方便換算 end offset。
    """
    out: list[str] = []
    mapping: list[int] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "­":
            i += 1
            continue
        # 行尾連字號：word-\nnext -> wordnext
        if ch == "-" and i + 1 < n and text[i + 1] == "\n" and out and out[-1].isalpha():
            j = i + 1
            while j < n and text[j].isspace():
                j += 1
            if j < n and text[j].islower():
                i = j
                continue
        if ch.isspace():
            j = i
            while j < n and text[j].isspace():
                j += 1
            if out and out[-1] != " ":
                out.append(" ")
                mapping.append(i)
            i = j
            continue
        out.append(ch)
        mapping.append(i)
        i += 1
    # 去掉結尾空白
    if out and out[-1] == " ":
        out.pop()
        mapping.pop()
    mapping.append(n)
    return "".join(out), mapping


def norm_only(text: str) -> str:
    return normalize(text)[0]


def context_for(text: str, start: int, end: int, n: int = CONTEXT_CHARS) -> tuple[str, str, str]:
    return text[start:end], text[max(0, start - n):start], text[end:end + n]


def _common_suffix(a: str, b: str) -> int:
    k = 0
    while k < len(a) and k < len(b) and a[-1 - k] == b[-1 - k]:
        k += 1
    return k


def _common_prefix(a: str, b: str) -> int:
    k = 0
    while k < len(a) and k < len(b) and a[k] == b[k]:
        k += 1
    return k


@dataclass
class Candidate:
    page_index: int
    start: int
    end: int
    score: float
    prefix_match: int
    suffix_match: int
    snippet: str

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class LocateResult:
    status: str  # unique | ambiguous | not_found
    candidates: list[Candidate]

    @property
    def best(self) -> Candidate | None:
        return self.candidates[0] if self.candidates else None


def find_candidates(pages: dict[int, str], quote: str, prefix: str, suffix: str) -> list[Candidate]:
    nq = norm_only(quote)
    if not nq:
        return []
    np_ = norm_only(prefix)
    ns = norm_only(suffix)
    cands: list[Candidate] = []
    for page_index in sorted(pages):
        text = pages[page_index]
        ntext, mapping = normalize(text)
        pos = ntext.find(nq)
        while pos != -1:
            nend = pos + len(nq)
            before = ntext[max(0, pos - len(np_) - 1):pos].rstrip()
            after = ntext[nend:nend + len(ns) + 1].lstrip()
            pm = _common_suffix(np_.rstrip(), before)
            sm = _common_prefix(ns.lstrip(), after)
            denom = len(np_.strip()) + len(ns.strip())
            score = (pm + sm) / denom if denom else 1.0
            start = mapping[pos]
            end = mapping[nend - 1] + 1
            snip_s = max(0, start - 40)
            snippet = (
                ("…" if snip_s else "")
                + text[snip_s:start].replace("\n", " ")
                + "【" + text[start:end].replace("\n", " ") + "】"
                + text[end:end + 40].replace("\n", " ")
                + "…"
            )
            cands.append(Candidate(page_index, start, end, round(min(score, 1.0), 4), pm, sm, snippet))
            pos = ntext.find(nq, pos + 1)
    cands.sort(key=lambda c: (-c.score, c.page_index, c.start))
    return cands


def locate(pages: dict[int, str], quote: str, prefix: str, suffix: str) -> LocateResult:
    cands = find_candidates(pages, quote, prefix, suffix)
    if not cands:
        return LocateResult("not_found", [])
    if len(cands) == 1:
        if cands[0].score >= MIN_SINGLE_SCORE:
            return LocateResult("unique", cands)
        return LocateResult("ambiguous", cands)
    top, second = cands[0], cands[1]
    if top.score - second.score > MARGIN:
        return LocateResult("unique", cands)
    return LocateResult("ambiguous", cands)


def verify_offsets(text: str, start: int, end: int, quote: str) -> bool:
    return 0 <= start <= end <= len(text) and text[start:end] == quote
