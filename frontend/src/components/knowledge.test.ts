import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { graphColumns } from "./KnowledgeGraph";
import { RichText, sourceOffsets } from "./RichText";

describe("knowledge layout and excerpt mapping", () => {
  it("visits each node in a cyclic multigraph once and includes isolated cards", () => {
    const nodes = ["a", "b", "c", "d"].map((id) => ({ id, title: id }));
    const edges = [["a", "b"], ["b", "c"], ["c", "a"], ["a", "b"]].map(([parent, child], i) => ({
      id: String(i), parent_card_id: parent, child_card_id: child, kind: "RELATED_TO",
    }));
    const ids = [...graphColumns({ nodes, edges }).values()].flat();
    expect(ids).toHaveLength(4);
    expect(new Set(ids)).toEqual(new Set(nodes.map((node) => node.id)));
  });

  it("renders math while discarding raw HTML, unsafe URLs, and remote images", () => {
    const text = "Math $x^2$\n\n<script>bad()</script>\n\n[unsafe](javascript:alert(1))\n\n![remote](https://example.org/pixel)";
    const output = renderToStaticMarkup(createElement(RichText, { text }));
    expect(output).toContain("katex");
    expect(output).not.toMatch(/<script|javascript:|<img|example\.org/);
  });

  it("renders the standard LaTeX delimiters and keeps examples inside code literal", () => {
    const code = "\x60";
    const text = [
      String.raw`行內 \(\alpha_i\) 和 $x^2$。`,
      String.raw`\[\frac{x}{y}\]`,
      "$$z^2 = 1$$",
      "$$\nq^2 = 4\n$$",
      code + String.raw`\(u\)` + code,
      String.raw`\\(v\\)`,
      "> " + code.repeat(3) + "latex\n> " + String.raw`\[w\]` + "\n> " + code.repeat(3),
    ].join("\n\n");
    const output = renderToStaticMarkup(createElement(RichText, { text }));
    expect(output.match(/class="katex"/g)).toHaveLength(5);
    expect(output.match(/class="katex-display"/g)).toHaveLength(3);
    expect(output).toContain(String.raw`<code>\(u\)</code>`);
    expect(output).toContain(String.raw`\[w\]`);
    expect(output).not.toContain("katex-error");
  });

  it("retains the selected occurrence through Markdown syntax", () => {
    const raw = "An **EMA** and another **EMA**";
    const plain = "An EMA and another EMA";
    const start = plain.lastIndexOf("EMA");
    const mapped = sourceOffsets(raw, plain, start, start + 3);
    expect(mapped).toEqual([raw.lastIndexOf("EMA"), raw.lastIndexOf("EMA") + 3]);
  });
});
