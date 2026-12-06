import { describe, expect, it } from "vitest";
import {
  buildPageText, isWordLike, locateOffset, mergeRects, normToViewportRect, trimOffsets, viewportRectToNorm,
} from "./geometry";

// 與 PDF.js PageViewport 同樣的仿射轉換（scale + rotation），用來測試正規化座標在縮放/旋轉下可逆。
function viewport(scale: number, rotation: number, viewBox = [0, 0, 612, 792]) {
  const [x0, y0, x1, y1] = viewBox;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let a, b, c, d;
  switch (rotation) {
    case 90: [a, b, c, d] = [0, 1, 1, 0]; break;
    case 180: [a, b, c, d] = [-1, 0, 0, 1]; break;
    case 270: [a, b, c, d] = [0, -1, -1, 0]; break;
    default: [a, b, c, d] = [1, 0, 0, -1];
  }
  const w = rotation % 180 ? (y1 - y0) * scale : (x1 - x0) * scale;
  const h = rotation % 180 ? (x1 - x0) * scale : (y1 - y0) * scale;
  const t = [a * scale, b * scale, c * scale, d * scale, 0, 0];
  t[4] = w / 2 - (t[0] * cx + t[2] * cy);
  t[5] = h / 2 - (t[1] * cx + t[3] * cy);
  const apply = (x: number, y: number) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
  const det = t[0] * t[3] - t[1] * t[2];
  const inv = (x: number, y: number) => {
    const xx = x - t[4], yy = y - t[5];
    return [(t[3] * xx - t[2] * yy) / det, (-t[1] * xx + t[0] * yy) / det];
  };
  return {
    viewBox,
    convertToPdfPoint: inv,
    convertToViewportPoint: apply,
  };
}

describe("buildPageText", () => {
  it("joins items with EOL newlines and skips marked content", () => {
    const m = buildPageText([{ str: "ab", hasEOL: true }, {}, { str: "cd" }, { str: "", hasEOL: true }, { str: "e" }]);
    expect(m.text).toBe("ab\ncd\ne");
    expect(m.starts).toEqual([0, 3, 5, 6]);
    expect(locateOffset(m, 3)).toEqual([1, 0]);
    expect(locateOffset(m, 5, true)).toEqual([1, 2]);
  });
  it("trims selection whitespace", () => {
    expect(trimOffsets(" word\n", 0, 6)).toEqual([1, 5]);
  });
  it("classifies word-like selections", () => {
    expect(isWordLike("momentum")).toBe(true);
    expect(isWordLike("a b c d e f")).toBe(false);
  });
});

describe("normalized rects survive zoom and rotation", () => {
  const norm: [number, number, number, number] = [0.1, 0.2, 0.45, 0.23];
  for (const rot of [0, 90, 180, 270]) {
    for (const scale of [0.8, 1.3, 2]) {
      it(`rot=${rot} scale=${scale}`, () => {
        const vp = viewport(scale, rot);
        const [l, t, w, h] = normToViewportRect(vp, norm);
        const back = viewportRectToNorm(vp, l, t, l + w, t + h);
        back.forEach((v, i) => expect(v).toBeCloseTo(norm[i], 4));
      });
    }
  }
});

describe("mergeRects", () => {
  it("merges adjacent same-line rects", () => {
    expect(mergeRects([[0.1, 0.2, 0.2, 0.22], [0.2, 0.2, 0.3, 0.22], [0.1, 0.3, 0.2, 0.32]])).toEqual([
      [0.1, 0.2, 0.3, 0.22], [0.1, 0.3, 0.2, 0.32],
    ]);
  });
});
