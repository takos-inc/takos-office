/**
 * Minimal HTML -> TipTap converter for legacy documents.
 *
 * Legacy `.takosdoc` files predating the TipTap JSON format stored rendered
 * HTML. Flattening that to plain text on the first edit dropped headings,
 * bold/italic, links and lists. This converter preserves the common block and
 * inline structure instead. It is intentionally small (no full DOM): block
 * elements are tokenized, then inline content is walked with a mark stack.
 * Anything it does not recognise degrades to text, never to raw tags.
 */

import { htmlBlocks, quotedTagEnd } from "./html-scan.ts";

interface Mark {
  type: string;
  attrs?: Record<string, unknown>;
}
interface Node {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: Node[];
  marks?: Mark[];
}

const VOID_INLINE = new Set(["br"]);
const INLINE_MARKS: Record<string, Mark | null> = {
  strong: { type: "bold" },
  b: { type: "bold" },
  em: { type: "italic" },
  i: { type: "italic" },
  u: { type: "underline" },
  s: { type: "strike" },
  strike: { type: "strike" },
  del: { type: "strike" },
  code: { type: "code" },
  mark: { type: "highlight" },
};

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

/** Parse inline HTML into TipTap text nodes, tracking the active marks. */
function parseInline(html: string): Node[] {
  const nodes: Node[] = [];
  // One entry per mark type, however deeply equal tags nest: a text node carries
  // each mark once, so its size does not grow with the nesting depth.
  const active = new Map<string, { mark: Mark; depth: number }>();
  const tagName = /<(\/?)([a-z0-9]+)/iy;
  const tagEnd = quotedTagEnd(html);
  let textStart = 0;

  const pushText = (raw: string) => {
    if (!raw) return;
    const text = decodeEntities(raw);
    if (!text) return;
    const node: Node = { type: "text", text };
    if (active.size) node.marks = [...active.values()].map(({ mark }) => ({ ...mark }));
    nodes.push(node);
  };

  let open = -1;
  while ((open = html.indexOf("<", open + 1)) >= 0) {
    tagName.lastIndex = open;
    const match = tagName.exec(html);
    if (!match) continue;
    const nameEnd = tagName.lastIndex;
    const end = tagEnd(nameEnd);
    if (end < 0) continue;
    pushText(html.slice(textStart, open));
    textStart = end + 1;
    open = end;

    const tag = match[2].toLowerCase();
    const isClose = match[1] !== "";

    if (tag === "br") {
      nodes.push({ type: "hardBreak" });
      continue;
    }
    if (tag === "a") {
      // As in HTML, links do not nest: a new link ends the current one.
      active.delete("link");
      if (!isClose) {
        const href = html.slice(nameEnd, end)
          .match(/href\s*=\s*"([^"]*)"|href\s*=\s*'([^']*)'/i);
        active.set("link", {
          mark: { type: "link", attrs: { href: href ? href[1] ?? href[2] ?? "" : "" } },
          depth: 1,
        });
      }
      continue;
    }
    const mark = INLINE_MARKS[tag];
    if (mark) {
      const current = active.get(mark.type);
      if (!isClose) {
        if (current) current.depth += 1;
        else active.set(mark.type, { mark, depth: 1 });
      } else if (current && --current.depth === 0) {
        active.delete(mark.type);
      }
    }
    // Unknown inline tags are dropped (their text content is still emitted).
  }
  pushText(html.slice(textStart));
  return nodes;
}

function block(type: string, inner: string, attrs?: Record<string, unknown>): Node {
  const content = parseInline(inner).filter((n) =>
    n.type !== "text" || (n.text ?? "") !== ""
  );
  const node: Node = { type };
  if (attrs) node.attrs = attrs;
  if (content.length) node.content = content;
  return node;
}

/**
 * Convert legacy HTML into TipTap block nodes. Returns `null` when the input
 * has no recognisable block structure, so the caller can fall back.
 */
export function htmlToTiptapBlocks(html: string): Node[] | null {
  const blocks: Node[] = [];
  for (const { tag, inner } of htmlBlocks(html, /<(h[1-6]|p|blockquote|pre|li)\b/iy)) {
    if (/^h[1-6]$/.test(tag)) {
      blocks.push(block("heading", inner, { level: Number(tag[1]) }));
    } else if (tag === "li") {
      blocks.push(block("paragraph", inner));
    } else if (tag === "blockquote") {
      blocks.push({ type: "blockquote", content: [block("paragraph", inner)] });
    } else if (tag === "pre") {
      blocks.push(block("codeBlock", inner));
    } else {
      blocks.push(block("paragraph", inner));
    }
  }

  return blocks.length ? blocks : null;
}
