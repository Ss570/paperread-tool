import Markdown from "react-markdown";
import { fromMarkdown } from "mdast-util-from-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";

const latexDelimiters = /\\\\|\\\(([^\r\n]+?)\\\)|\\\[([\s\S]+?)\\\]|(?<![\\$])\$\$([^\r\n]+?)\$\$(?!\$)/g;

interface MarkdownNode {
  type: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MarkdownNode[];
}

function normalizeLatex(text: string) {
  if (!/\\[[(]|\$\$[^\r\n]+\$\$/.test(text)) return text;
  const literalSpans: [number, number][] = [];
  function collectLiteralSpans(node: MarkdownNode) {
    if (["code", "inlineCode", "html", "definition"].includes(node.type)) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) literalSpans.push([start, end]);
      return;
    }
    node.children?.forEach(collectLiteralSpans);
  }
  // Use Markdown's source positions so delimiters shown as sample code stay literal.
  collectLiteralSpans(fromMarkdown(text));
  return text.replace(latexDelimiters, (match, inline, display, displayDollars, offset: number) => {
    if (literalSpans.some(([start, end]) => offset < end && offset + match.length > start)) return match;
    if (inline !== undefined) return "$" + inline.trim() + "$";
    const block = display ?? displayDollars;
    return block === undefined ? match : "\n\n$$\n" + block.trim() + "\n$$\n\n";
  });
}

export function hasMarkup(text: string) {
  return /[$*\x60_#[\]<>]|\\\(|^[-+] /m.test(text);
}

export function RichText({ text, onCard, onSource }: {
  text: string; onCard?: (id: string) => void; onSource?: (id: string) => void;
}) {
  // Keep an unformatted message as a single selectable text node.
  if (!text.includes("\n") && !hasMarkup(text)) return <>{text}</>;
  return <Markdown skipHtml remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[[rehypeKatex, { trust: false }]]}
    components={{
      img: ({ alt }) => <span>{alt}</span>,
      a: ({ href, children }) => {
        const card = /^#card-([a-f0-9-]+)$/i.exec(href ?? "");
        const source = /^#source-([a-f0-9-]+)$/i.exec(href ?? "");
        if (card && onCard) return <button className="link" onClick={() => onCard(card[1])}>{children}</button>;
        if (source && onSource) return <button className="link" onClick={() => onSource(source[1])}>{children}</button>;
        return href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
      },
    }}>{normalizeLatex(text)}</Markdown>;
}

/** Convert visible selection offsets to the persisted Markdown offsets. */
export function sourceOffsets(raw: string, rendered: string, start: number, end: number): [number, number] | null {
  if (start >= end) return null;
  if (raw === rendered) return [start, end];
  const quote = rendered.slice(start, end);
  let occurrence = 0;
  for (let prev = rendered.indexOf(quote); prev >= 0 && prev < start; prev = rendered.indexOf(quote, prev + quote.length)) {
    occurrence += 1;
  }
  let match = raw.indexOf(quote);
  while (match >= 0 && occurrence-- > 0) match = raw.indexOf(quote, match + quote.length);
  if (match >= 0) return [match, match + quote.length];
  // Formatting delimiters can sit between characters in the visible selection.
  let rawIndex = 0;
  let first = -1;
  for (let i = 0; i < end; i++) {
    const index = raw.indexOf(rendered[i], rawIndex);
    if (index < 0) {
      if (/\s/.test(rendered[i])) continue;
      return null;
    }
    if (i >= start && first < 0) first = index;
    rawIndex = index + 1;
  }
  return first >= 0 && rawIndex > first ? [first, rawIndex] : null;
}
