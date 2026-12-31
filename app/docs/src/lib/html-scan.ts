/**
 * Linear-time scanning for the small HTML subset Docs reads.
 *
 * Documents are user-supplied and can be megabytes long. A regular expression
 * such as `<[^>]*>` rescans to the end of the input from every `<` that has no
 * `>`, which blocks the server for seconds to hours. These helpers match the
 * same text as the expressions they replace but never read a stretch twice.
 */

/** `indexOf(needle)` for non-decreasing positions, linear over all calls. */
export function forwardSearch(find: (from: number) => number): (from: number) => number {
  let searchedFrom = 0;
  let found = -2;
  return (from) => {
    const reusable = found !== -2 && from >= searchedFrom && (found === -1 || from <= found);
    if (!reusable) {
      searchedFrom = from;
      found = find(from);
    }
    return found;
  };
}

/** Replace every `<...>`, like `/<[^>]*>/g`. An unclosed `<` stays as text. */
export function replaceTags(html: string, replacement: string): string {
  let result = "";
  let position = 0;
  for (;;) {
    const open = html.indexOf("<", position);
    const close = open < 0 ? -1 : html.indexOf(">", open);
    if (close < 0) return result + html.slice(position);
    result += html.slice(position, open) + replacement;
    position = close + 1;
  }
}

export interface HtmlBlock {
  readonly tag: string;
  readonly inner: string;
  readonly start: number;
  readonly end: number;
}

/**
 * Yield each `<tag ...>inner</tag>` up to the first matching end tag. `opening`
 * is a sticky expression for `<tag` whose first group is the tag name.
 */
export function* htmlBlocks(html: string, opening: RegExp): Generator<HtmlBlock> {
  const nextTagEnd = forwardSearch((from) => html.indexOf(">", from));
  const nextEndTag = new Map<string, (from: number) => number>();
  let position = 0;
  for (;;) {
    const start = html.indexOf("<", position);
    if (start < 0) return;
    position = start + 1;
    opening.lastIndex = start;
    const match = opening.exec(html);
    if (!match) continue;
    const tagEnd = nextTagEnd(opening.lastIndex);
    if (tagEnd < 0) return;
    const tag = match[1].toLowerCase();
    let search = nextEndTag.get(tag);
    if (!search) {
      const endTag = new RegExp(`</${tag}>`, "gi");
      search = forwardSearch((from) => {
        endTag.lastIndex = from;
        return endTag.exec(html)?.index ?? -1;
      });
      nextEndTag.set(tag, search);
    }
    const innerEnd = search(tagEnd + 1);
    if (innerEnd < 0) continue;
    const end = innerEnd + tag.length + 3;
    yield { tag, inner: html.slice(tagEnd + 1, innerEnd), start, end };
    position = end;
  }
}

/**
 * Find the `>` that ends a tag, skipping quoted attribute values. Returns -1
 * when the tag or one of its quotes is unclosed. Call with increasing positions.
 */
export function quotedTagEnd(html: string): (from: number) => number {
  const findSpecial = (from: number): number => {
    const special = /[>"']/g;
    special.lastIndex = from;
    return special.exec(html)?.index ?? -1;
  };
  const nextSpecial = forwardSearch(findSpecial);
  // Quotes already known to lead to no `>`: reaching one again is a failure.
  const dead = new Set<number>();
  return (from) => {
    const visited: number[] = [];
    let at = nextSpecial(from);
    while (at >= 0 && html[at] !== ">" && !dead.has(at)) {
      visited.push(at);
      const quoteEnd = html.indexOf(html[at], at + 1);
      at = quoteEnd < 0 ? -1 : findSpecial(quoteEnd + 1);
    }
    if (at >= 0 && html[at] === ">") return at;
    for (const quote of visited) dead.add(quote);
    return -1;
  };
}
