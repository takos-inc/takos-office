import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { DocumentStore } from "../document-store.ts";
import {
  createDocsMcpServer,
  documentContentToPlainText,
  replaceTextInModel,
  sanitizeHtmlForExport,
  type DocNode,
} from "../mcp.ts";
import { extractDocumentPreview } from "../lib/document-preview.ts";
import { htmlToTiptapBlocks } from "../lib/html-to-tiptap.ts";

type Document = NonNullable<Awaited<ReturnType<DocumentStore["get"]>>>;

const SIZE = 250_000;
// Quadratic work on 250 KB takes tens of seconds here; linear work takes
// milliseconds. The bound leaves room for a loaded machine.
const LIMIT_MS = 2_000;

const fill = (unit: string, size = SIZE) => unit.repeat(Math.floor(size / unit.length));
const HOSTILE: Record<string, string> = {
  "unclosed links": fill("<a "),
  "unclosed links after a closed tag": `<a>${fill("<a ", SIZE - 3)}`,
  "bare angle brackets": `<a>${fill("<", SIZE - 3)}`,
  "blocks without an end tag": fill("<p>"),
  "mixed blocks without end tags": fill("<p><li><pre><h1><blockquote><div><tr>"),
  "unclosed links in one paragraph": `<p>${fill("<a ", SIZE - 7)}</p>`,
  "unbalanced quotes in one paragraph": `<p>${fill(`<a "<b '`, SIZE - 7)}</p>`,
  "one unclosed quote before many tags": `<p>${fill("<a>", SIZE / 2)}${fill("<a ", SIZE / 2 - 20)}"</p>`,
  "hyphenated tag name": `<${fill("a-", SIZE - 1)}`,
  "hyphenated tag names": fill("<a-a-a-a-a-a"),
  "attribute name without a value": `<a ${fill("a", SIZE - 4)}>`,
  "attribute name followed by spaces": `<a ${fill("a", SIZE / 2)}${fill(" ", SIZE / 2 - 4)}>`,
  "open quotes in attributes": `<a ${fill(`a="b='`, SIZE - 4)}>`,
  "deeply nested marks": `<p>${fill("<b>x", SIZE - 7)}</p>`,
  "deeply nested links": `<p>${fill("<a>x", SIZE - 7)}</p>`,
  "unmatched closing marks": `<p>${fill("<b>", SIZE / 2)}${fill("</i>", SIZE / 2 - 7)}</p>`,
  "line breaks without an end": fill("<br "),
  "tag followed by spaces": `<${fill(" ", SIZE - 1)}`,
};

function bounded<T>(run: () => T): T {
  const started = performance.now();
  const result = run();
  expect(performance.now() - started).toBeLessThan(LIMIT_MS);
  return result;
}

for (const [name, html] of Object.entries(HOSTILE)) {
  test(`linear conversion, sanitizing, text export and preview: ${name}`, () => {
    expect(html.length).toBeLessThanOrEqual(SIZE);
    bounded(() => htmlToTiptapBlocks(html));
    bounded(() => sanitizeHtmlForExport(html));
    bounded(() => documentContentToPlainText(html));
    bounded(() => extractDocumentPreview(html));
  });
}

async function connect(content: string) {
  const document = { id: "doc", title: "Doc", content, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" } as unknown as Document;
  const store = {
    list: async () => [document],
    get: async () => document,
    create: async (title: string, body: string) => ({ ...document, title, content: body }),
    update: async (_id: string, change: Partial<Document>) => ({ ...document, ...change }),
  } as unknown as DocumentStore;
  const server = createDocsMcpServer({ store, nativeRendering: true });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

test("every MCP tool that reads or writes HTML answers in bounded time", async () => {
  for (const [name, html] of Object.entries(HOSTILE)) {
    const client = await connect(html);
    for (const [tool, args] of [
      ["docs_create", { title: "t", content: html }],
      ["docs_set_content", { id: "doc", content: html }],
      ["docs_get_text", { id: "doc" }],
      ["docs_export_html", { id: "doc" }],
      ["docs_export_text", { id: "doc" }],
      ["docs_screenshot", { id: "doc" }],
    ] as const) {
      const started = performance.now();
      const result = await client.callTool({ name: tool, arguments: args });
      expect({ name, tool, isError: result.isError ?? false }).toEqual({ name, tool, isError: false });
      expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    }
    await client.close();
  }
}, 600_000);

test("a stored document at the 8 MiB REST limit is read in bounded time", async () => {
  for (const html of [fill("<a ", 8 * 1024 * 1024), fill("<p>", 8 * 1024 * 1024), `<p>${fill("word ", 8 * 1024 * 1024 - 7)}</p>`, fill("x", 8 * 1024 * 1024), `<p>${fill("x\n", 8 * 1024 * 1024 - 7)}</p>`]) {
    const client = await connect(html);
    for (const tool of ["docs_get_text", "docs_export_html", "docs_screenshot"]) {
      const started = performance.now();
      await client.callTool({ name: tool, arguments: { id: "doc" } });
      expect(performance.now() - started).toBeLessThan(20_000);
    }
    await client.close();
  }
}, 600_000);

test("replacing every match across many text nodes is linear", () => {
  const doc = { type: "doc", content: Array.from({ length: 60_000 }, () => ({ type: "paragraph", content: [{ type: "text", text: "ab" }] })) } as DocNode;
  expect(bounded(() => replaceTextInModel(doc, "ba", "-", true))).toBe(59_999);
  expect(doc.content[0]!.content![0]!.text).toBe("a-");
  expect(doc.content[1]!.content![0]!.text).toBe("-");
  expect(doc.content[59_999]!.content![0]!.text).toBe("b");
});

test("unclosed and quoted markup keeps its earlier meaning", () => {
  expect(sanitizeHtmlForExport("1 < 2 <p title='x'>c</p> <a href=")).toBe("1 &lt; 2 <p>c</p> &lt;a href=");
  expect(sanitizeHtmlForExport(`<a novalue href = "https://x.test/">x</a>`)).toContain('href="https://x.test/"');
  expect(htmlToTiptapBlocks(`<p>1 < 2 <a title="a > b" href="https://x.test/">link</a> <b</p>`)).toEqual([{
    type: "paragraph",
    content: [
      { type: "text", text: "1 < 2 " },
      { type: "text", text: "link", marks: [{ type: "link", attrs: { href: "https://x.test/" } }] },
      { type: "text", text: " <b" },
    ],
  }]);
  expect(htmlToTiptapBlocks("<P>one<p>two</P>three</p>")).toEqual([
    { type: "paragraph", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }] },
  ]);
});

test("equal nested marks are carried once until the outermost one ends", () => {
  expect(htmlToTiptapBlocks("<p><b><strong>x</strong>y</b>z</p>")).toEqual([{
    type: "paragraph",
    content: [
      { type: "text", text: "x", marks: [{ type: "bold" }] },
      { type: "text", text: "y", marks: [{ type: "bold" }] },
      { type: "text", text: "z" },
    ],
  }]);
});
