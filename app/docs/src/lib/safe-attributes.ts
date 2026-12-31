/**
 * TipTap runs `parseHTML` only on pasted HTML. Attributes loaded from stored
 * JSON reach `renderHTML` unchecked, and the stock extensions copy them into
 * `style` and `class`. These versions render a value only when it is a single
 * CSS value of the expected kind; stored content is left as it is.
 */
import type { JSONContent } from "@tiptap/core";
import Color from "@tiptap/extension-color";
import FontFamily from "@tiptap/extension-font-family";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import TextAlign from "@tiptap/extension-text-align";

type Attributes = Record<string, unknown>;

const COLOR =
  /^(?:#[0-9a-f]{3,8}|[a-z]{1,30}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([a-z0-9%.,/ +-]{1,100}\))$/i;
const FAMILY = String.raw`(?:"[\p{L}\p{N} ._&+-]+"|'[\p{L}\p{N} ._&+-]+'|[\p{L}\p{N}_-]+(?: +[\p{L}\p{N}_-]+)*)`;
const FONT_FAMILY = new RegExp(`^${FAMILY}(?: *, *${FAMILY})*$`, "u");
const ALIGNMENTS = ["left", "center", "right", "justify"];

export function safeColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const color = value.trim();
  return COLOR.test(color) ? color : null;
}

export function safeFontFamily(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 512) return null;
  const family = value.trim();
  return FONT_FAMILY.test(family) ? family : null;
}

export const SafeColor = Color.extend({
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        color: {
          default: null,
          parseHTML: (element) => element.style.color?.replace(/['"]+/g, ""),
          renderHTML: (attributes: Attributes) => {
            const color = safeColor(attributes.color);
            return color ? { style: `color: ${color}` } : {};
          },
        },
      },
    }];
  },
});

export const SafeFontFamily = FontFamily.extend({
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        fontFamily: {
          default: null,
          parseHTML: (element) => element.style.fontFamily,
          renderHTML: (attributes: Attributes) => {
            const family = safeFontFamily(attributes.fontFamily);
            return family ? { style: `font-family: ${family}` } : {};
          },
        },
      },
    }];
  },
});

export const SafeHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element) =>
          element.getAttribute("data-color") || element.style.backgroundColor,
        renderHTML: (attributes) => {
          const color = safeColor(attributes.color);
          return color
            ? {
              "data-color": color,
              style: `background-color: ${color}; color: inherit`,
            }
            : {};
        },
      },
    };
  },
});

export const SafeTextAlign = TextAlign.extend({
  addOptions() {
    return {
      types: ["heading", "paragraph"],
      alignments: ALIGNMENTS,
      defaultAlignment: null,
    };
  },
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        textAlign: {
          default: null,
          parseHTML: (element) =>
            ALIGNMENTS.includes(element.style.textAlign)
              ? element.style.textAlign
              : null,
          renderHTML: (attributes: Attributes) =>
            ALIGNMENTS.includes(attributes.textAlign as string)
              ? { style: `text-align: ${attributes.textAlign}` }
              : {},
        },
      },
    }];
  },
});

/** `target`, `rel` and `class` come from the editor's own options, never from the document. */
export const SafeLink = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      target: { default: null, rendered: false },
      rel: { default: null, rendered: false },
      class: { default: null, rendered: false },
    };
  },
});

/**
 * Two stock nodes read raw attributes past `renderHTML` above: a code block puts
 * `language` into `class`, and a table puts its cells' `colwidth` into `style`.
 */
export function sanitizeNodeAttributes(root: JSONContent): JSONContent {
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const node = pending.pop() as JSONContent | null;
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node.content)) {
      for (const child of node.content) pending.push(child);
    }
    const attrs = node.attrs;
    if (!attrs || typeof attrs !== "object") continue;
    if (
      attrs.language != null &&
      !(typeof attrs.language === "string" && /^[\w+#.-]{1,64}$/.test(attrs.language))
    ) {
      attrs.language = null;
    }
    if (
      attrs.colwidth != null &&
      !(Array.isArray(attrs.colwidth) &&
        attrs.colwidth.every((width) => width === null || Number.isFinite(width)))
    ) {
      attrs.colwidth = null;
    }
  }
  return root;
}
