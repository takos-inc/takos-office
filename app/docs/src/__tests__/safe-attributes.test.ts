import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { getSchema, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import { FontSizeTextStyle } from "../lib/font-size-text-style.ts";
import {
  safeColor,
  SafeColor,
  safeFontFamily,
  SafeFontFamily,
  SafeHighlight,
  SafeLink,
  SafeTextAlign,
  sanitizeNodeAttributes,
} from "../lib/safe-attributes.ts";

const OPTIONS = { HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" } };
const schema = getSchema([
  StarterKit, FontSizeTextStyle, SafeColor, SafeFontFamily, SafeTextAlign,
  SafeHighlight.configure({ multicolor: true }), SafeLink.configure(OPTIONS),
  Table.configure({ resizable: true }), TableRow, TableCell, TableHeader,
]);

/** Every attribute object the editor would write to the DOM for this stored document. */
function rendered(content: JSONContent[]): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const collect = (spec: unknown) => {
    if (!Array.isArray(spec)) return;
    for (const part of spec.slice(1)) {
      if (Array.isArray(part)) collect(part);
      else if (part && typeof part === "object") found.push(part as Record<string, unknown>);
    }
  };
  const doc = schema.nodeFromJSON(sanitizeNodeAttributes(structuredClone({ type: "doc", content })));
  doc.descendants((node) => {
    if (!node.isText) collect(node.type.spec.toDOM?.(node));
    for (const mark of node.marks) collect(mark.type.spec.toDOM?.(mark, true));
  });
  return found;
}
const text = (marks: JSONContent["marks"]): JSONContent => ({ type: "paragraph", content: [{ type: "text", text: "x", marks }] });

describe("stored document attributes stay one CSS value", () => {
  const PAYLOADS = [
    "red; position: fixed; inset: 0",
    "red;background-image:url(https://example.invalid/x)",
    "url(https://example.invalid/x)",
    "image-set('https://example.invalid/x' 1x)",
    "red} body{display:none",
    "red/**/;top:0",
    "r\\65 d",
    "red\n;top:0",
    "\"red",
    "var(--x, url(https://example.invalid/x))",
    ["red;top:0"],
    { toString: "red" },
    7,
  ];
  for (const payload of PAYLOADS) {
    test(`refuses ${JSON.stringify(payload)}`, () => {
      const output = rendered([
        text([{ type: "textStyle", attrs: { color: payload, fontFamily: payload, fontSize: payload } }]),
        text([{ type: "highlight", attrs: { color: payload } }]),
        { type: "paragraph", attrs: { textAlign: payload }, content: [{ type: "text", text: "x" }] },
        { type: "heading", attrs: { level: 1, textAlign: payload }, content: [{ type: "text", text: "x" }] },
      ]);
      for (const attrs of output) {
        expect(attrs.style ?? null).toBeNull();
        expect(attrs["data-color"] ?? null).toBeNull();
      }
    });
  }

  test("keeps the values the toolbar, paste and imports produce", () => {
    for (const color of ["#ff9900", "#FFF", "#11223344", "red", "transparent", "rgb(1, 2, 3)", "rgba(1,2,3,.5)", "rgb(1 2 3 / 50%)", "hsl(120deg 50% 50%)", "oklch(0.7 0.1 200)", "color(display-p3 1 0 0)"]) {
      expect(safeColor(color)).toBe(color);
      expect(rendered([text([{ type: "textStyle", attrs: { color } }])])).toContainEqual({ style: `color: ${color}` });
      expect(rendered([text([{ type: "highlight", attrs: { color } }])])).toContainEqual({ "data-color": color, style: `background-color: ${color}; color: inherit` });
    }
    const toolbar = readFileSync(new URL("../components/Toolbar.tsx", import.meta.url), "utf8");
    const families = [...(/const FONT_FAMILIES = \[([^\]]*)\]/.exec(toolbar)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(families.length).toBeGreaterThan(3);
    for (const family of [...families, "Arial, Helvetica, sans-serif", "\"Times New Roman\", serif", "'M+ 1p'", "游ゴシック", "Yu Gothic UI"]) {
      expect(safeFontFamily(family)).toBe(family);
      expect(rendered([text([{ type: "textStyle", attrs: { fontFamily: family } }])])).toContainEqual({ style: `font-family: ${family}` });
    }
    for (const textAlign of ["left", "center", "right", "justify"]) {
      expect(rendered([{ type: "paragraph", attrs: { textAlign } }])).toContainEqual({ style: `text-align: ${textAlign}` });
    }
  });

  test("a stored document cannot choose link classes, targets or relations", () => {
    const link = rendered([text([{ type: "link", attrs: { href: "https://example.com/", class: "fixed inset-0", target: "_self", rel: "opener" } }])]).find((attrs) => "href" in attrs)!;
    expect(link).toMatchObject({ href: "https://example.com/", target: "_blank", rel: "noopener noreferrer" });
    expect(link.class ?? null).toBeNull();
  });

  test("a code language is one class name", () => {
    const code = (language: unknown) => rendered([{ type: "codeBlock", attrs: { language }, content: [{ type: "text", text: "x" }] }]).map((a) => a.class ?? null).filter(Boolean);
    expect(code("ts fixed inset-0")).toEqual([]);
    expect(code(["ts fixed"])).toEqual([]);
    expect(code("c++")).toEqual(["language-c++"]);
  });

  test("column widths are numbers", () => {
    const table = (colwidth: unknown) => rendered([{ type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colwidth }, content: [{ type: "paragraph" }] }] }] }]).flatMap((a) => (a.style ? [a.style] : []));
    for (const width of [["1px;position:fixed"], "9;top:0", [["1;top:0"]]]) {
      expect(table(width)).toEqual(["min-width: 25px", "min-width: 25px"]);
    }
    expect(table([120])).toEqual(["width: 120px", "width: 120px"]);
  });

  test("the editor mounts no stock extension that renders these attributes unchecked", () => {
    const editor = readFileSync(new URL("../components/Editor.tsx", import.meta.url), "utf8");
    expect(editor).not.toMatch(/@tiptap\/extension-(?:color|font-family|highlight|link|text-align|text-style)"/);
    expect(editor).toContain("sanitizeNodeAttributes(JSON.parse(content)");
  });
});
