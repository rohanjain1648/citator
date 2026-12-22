// Human locators: "draft-credit-agreement.docx ¶212 (§2.06)", "src/checker.py L40–42",
// "fees.xlsx Fees!7", "memo.pdf p.3 L5".

import { lineAt, lineStarts } from "../core/normalize.js";
import { detectSections, sectionAt, type Section } from "../core/sections.js";
import type { Document, Locator } from "../types.js";

const sectionCache = new Map<string, Section[]>();

/** Sections of a text (memoized by identity of the text; small LRU). */
export function sectionsOf(text: string): Section[] {
  let s = sectionCache.get(text);
  if (s) return s;
  s = detectSections(text);
  if (sectionCache.size >= 8) sectionCache.delete(sectionCache.keys().next().value!);
  sectionCache.set(text, s);
  return s;
}

const startsCache = new Map<string, number[]>();
function startsOf(text: string): number[] {
  let s = startsCache.get(text);
  if (s) return s;
  s = lineStarts(text);
  if (startsCache.size >= 8) startsCache.delete(startsCache.keys().next().value!);
  startsCache.set(text, s);
  return s;
}

export function locatorFor(doc: Document, text: string, start: number, end: number): Locator {
  const starts = startsOf(text);
  const line_start = lineAt(starts, start);
  const line_end = lineAt(starts, Math.max(start, end - 1));
  const loc: Locator = { line_start, line_end };
  const kind = doc.kind;
  if (kind === "xlsx") {
    const line = text.slice(starts[line_start - 1], starts[line_start] ?? text.length);
    const m = /^(.+?)!(\d+):/.exec(line);
    if (m) { loc.sheet = m[1]; loc.row = Number(m[2]); }
    return loc;
  }
  if (kind === "pdf") {
    let page = 1;
    let pageStartLine = 1;
    for (let i = 0; i < line_start - 1; i++) {
      const a = starts[i];
      const b = starts[i + 1] ?? text.length;
      if (text.slice(a, b).trim() === "\f" || text.slice(a, b) === "\f\n") { page++; pageStartLine = i + 2; }
    }
    loc.page = page;
    loc.page_line = line_start - pageStartLine + 1;
  }
  const sec = sectionAt(sectionsOf(text), start);
  if (sec) loc.section = sec.number ?? sec.title;
  return loc;
}

function sectionLabel(s: string): string {
  return /^[0-9IVXLCDM]+(?:\.[0-9A-Za-z]+)*$/.test(s) ? `§${s}` : s;
}

/** "name ¶12 (§2.06)"; with `{ name: false }` only the position ("¶12 (§2.06)"). */
export function formatLocator(doc: Document, loc: Locator, opts: { name?: boolean } = {}): string {
  const name = doc.path ?? doc.name;
  const range = (p: string) => (loc.line_end > loc.line_start ? `${p}${loc.line_start}–${loc.line_end}` : `${p}${loc.line_start}`);
  let pos: string;
  if (doc.kind === "xlsx" && loc.sheet) pos = `${loc.sheet}!${loc.row}`;
  else if (doc.kind === "pdf" && loc.page) pos = `p.${loc.page} L${loc.page_line ?? loc.line_start}`;
  else if (doc.kind === "docx") pos = range("¶");
  else pos = range("L");
  if (loc.section && doc.kind !== "code" && doc.kind !== "xlsx") pos += ` (${sectionLabel(loc.section)})`;
  return opts.name === false ? pos : `${name} ${pos}`;
}
