// Receipt verification (spec §6.5): given the text a receipt was pinned to and the document's
// text now, decide whether the cited words are current, moved, changed or removed. Deterministic,
// no model calls. Only text that was *inserted* can be a move target, so a look-alike that was
// already in the document never absorbs a receipt whose own passage changed.

import { diffLines, diffWordsWithSpace } from "diff";
import { contextAround, cuts, findQuote, looseOccurrences, occurrences } from "./anchor.js";
import { sha256 } from "./hash.js";
import { loose } from "./normalize.js";
import { detectSections, findSection, type Section } from "./sections.js";

export interface Segment {
  o0: number;
  o1: number;
  n0: number;
  n1: number;
  eq: boolean;
}

export interface VerifyResult {
  status: "current" | "moved" | "changed" | "removed";
  start?: number;
  end?: number;
  reason: string;
  old_text?: string;
  new_text?: string;
}

const REFINE_LIMIT = 50_000;

/** Segments that tile both texts: equal runs, and replacements (either side may be empty). */
export function align(oldText: string, newText: string): Segment[] {
  const raw: Segment[] = [];
  let o = 0;
  let n = 0;
  const push = (ol: number, nl: number, eq: boolean) => {
    if (ol === 0 && nl === 0) return;
    raw.push({ o0: o, o1: o + ol, n0: n, n1: n + nl, eq });
    o += ol;
    n += nl;
  };
  const parts = diffLines(oldText, newText);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const next = parts[i + 1];
    if (!part.added && !part.removed) {
      push(part.value.length, part.value.length, true);
    } else if (next && (next.added || next.removed) && next.added !== part.added) {
      const removed = part.removed ? part.value : next.value;
      const added = part.added ? part.value : next.value;
      i++;
      if (removed.length > REFINE_LIMIT || added.length > REFINE_LIMIT) {
        push(removed.length, added.length, false);
        continue;
      }
      for (const w of diffWordsWithSpace(removed, added)) {
        if (w.added) push(0, w.value.length, false);
        else if (w.removed) push(w.value.length, 0, false);
        else push(w.value.length, w.value.length, true);
      }
    } else if (part.removed) push(part.value.length, 0, false);
    else push(0, part.value.length, false);
  }
  if (o !== oldText.length || n !== newText.length) throw new Error("align: segments do not tile both texts");

  const segs: Segment[] = [];
  for (const s of raw) {
    const last = segs[segs.length - 1];
    if (last && last.eq === s.eq) {
      last.o1 = s.o1;
      last.n1 = s.n1;
    } else segs.push({ ...s });
  }
  return segs;
}

/** New-text offset for old offset `p`; inside a replacement, its start (side "start") or end. */
function mapPos(segs: Segment[], p: number, side: "start" | "end"): number {
  for (const s of segs) {
    const inside = side === "start" ? p >= s.o0 && p < s.o1 : p > s.o0 && p <= s.o1;
    if (!inside) continue;
    if (s.eq) return s.n0 + (p - s.o0);
    return side === "start" ? s.n0 : s.n1;
  }
  // p sits on a boundary no segment claims (0, or the end of the text)
  if (p <= 0) return 0;
  const last = segs[segs.length - 1];
  return last ? last.n1 : 0;
}

/**
 * Where old [start, end) lies in the new text. `intact`: every character of [start-1, end+1)
 * lies in equal segments and nothing was inserted strictly inside that window.
 */
export function mapSpan(segs: Segment[], start: number, end: number): { start: number; end: number; intact: boolean } {
  const oldLen = segs.length > 0 ? segs[segs.length - 1].o1 : 0;
  const ws = Math.max(0, start - 1);
  const we = Math.min(oldLen, end + 1);
  let intact = true;
  for (const s of segs) {
    if (s.eq) continue;
    if (s.o0 === s.o1 ? ws < s.o0 && s.o0 < we : s.o0 < we && ws < s.o1) {
      intact = false;
      break;
    }
  }
  const ns = mapPos(segs, start, "start");
  const ne = end > start ? mapPos(segs, end, "end") : ns;
  return { start: ns, end: Math.max(ns, ne), intact };
}

/** The new-text range [n0, n1) lies entirely in non-equal (inserted or replaced) segments. */
export function insertedOnly(segs: Segment[], n0: number, n1: number): boolean {
  for (const s of segs) {
    if (s.eq && s.n0 < n1 && n0 < s.n1) return false;
  }
  return true;
}

/** Grow [start, end) to the enclosing sentence or line, at most `max` characters each way. */
export function widenToSentence(text: string, start: number, end: number, max = 300): { start: number; end: number } {
  let s = Math.max(0, start - max);
  for (let i = start - 1; i >= Math.max(0, start - max); i--) {
    if (text[i] === "\n") {
      s = i + 1;
      break;
    }
    if (/[.!?;]/.test(text[i]) && /\s/.test(text[i + 1] ?? "") && i + 1 < start) {
      s = i + 2;
      break;
    }
    if (i === 0) s = 0;
  }
  let e = Math.min(text.length, end + max);
  for (let j = Math.max(end, s); j < Math.min(text.length, end + max); j++) {
    if (text[j] === "\n") {
      e = j;
      break;
    }
    if (j >= end - 1 && /[.!?;]/.test(text[j]) && (j + 1 === text.length || /\s/.test(text[j + 1]))) {
      e = j + 1;
      break;
    }
  }
  while (s < e && text[s] === " ") s++;
  while (e > s && text[e - 1] === " ") e--;
  return { start: s, end: Math.max(s, e) };
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function commonSuffix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
  return i;
}

const isBlank = (s: string) => s.trim().length === 0;

/**
 * The symbols that carry meaning in code and formulas, in order ("2.0 * x" vs "2.0 ** x").
 * Reformatting may change prose punctuation, case and spacing, never these.
 */
const SYMBOLS = /[*\/+=<>&|^~[\]{}#@\\`]/g;
const symbols = (s: string) => (s.match(SYMBOLS) ?? []).join("");
/** Spacing only: runs of whitespace collapse, and none is kept next to punctuation or a symbol ("2.0 * x" = "2.0*x"). */
const tight = (s: string) => s.replace(/\s+/g, " ").replace(/ ?([^\w\s]) ?/g, "$1").trim();
/** The quote ended its line, and the new text carries more on that line after it ("return x" → "return x + 1"). */
const lineExtended = (oldText: string, end: number, newText: string, newEnd: number) => {
  // A finished sentence stays finished: the next one on the line is a separate statement.
  if (/[.;:!?]["'\u201d)]*\s*$/.test(oldText.slice(Math.max(0, end - 4), end))) return false;
  if (end < oldText.length && oldText[end] !== "\n" && oldText[end] !== "\r") return false;
  const nl = newText.slice(newEnd).search(/\r?\n/);
  const rest = newText.slice(newEnd, nl < 0 ? newText.length : newEnd + nl).trim();
  // A new sentence after a heading or list item ("… Existence Any such amount …") is a separate
  // statement; a continuation ("+ 1", "if retry") changes what the line says.
  return rest.length > 0 && !/^\p{Lu}/u.test(rest);
};

export function verifyQuote(
  r: { start: number; end: number; quote: string },
  oldText: string,
  newText: string,
  segs: Segment[] = align(oldText, newText),
): VerifyResult {
  const { start, end, quote } = r;
  const m = mapSpan(segs, start, end);
  // "$50,000" → "$50,000,000": the diff may place the insertion past the window, but the pinned
  // span's edges then split a number or word in the new text.
  const extended = cuts(newText, m.start) || cuts(newText, m.end) || lineExtended(oldText, end, newText, m.end);
  if (m.intact && !extended) return { status: "current", reason: m.start === start ? "unchanged" : "shifted", start: m.start, end: m.end };

  const ws = Math.max(0, start - 1);
  const we = Math.min(oldText.length, end + 1);
  const w = mapSpan(segs, ws, we);
  const newWindow = newText.slice(w.start, w.end);
  const oldWindow = oldText.slice(ws, we);
  const respaced = (loose(newWindow) === loose(oldWindow) && symbols(newWindow) === symbols(oldWindow)) || tight(newWindow) === tight(oldWindow);
  if (!extended && !isBlank(newWindow) && respaced) {
    return { status: "current", reason: "reformatted", start: m.start, end: m.end };
  }

  let cands = occurrences(newText, quote).filter(c => insertedOnly(segs, c, c + quote.length));
  // Near-duplicate boilerplate can make the aligner pair parts of a passage with look-alike text,
  // so a moved copy is not "inserted only" and a re-wrapped one has a garbled window. A quote that
  // matches exactly once in each version (verbatim, or ignoring case, punctuation and line
  // breaks, with the same numbers) is still the same text: in place → current, else moved.
  // A loose match must also be the only loose look-alike in both versions: an upper-case contents
  // line or a re-wrapped copy of an address was already in the document, so it can never absorb a
  // receipt whose own passage changed.
  if (cands.length === 0) {
    const was = findQuote(oldText, quote, { checkNumbers: true });
    const now = findQuote(newText, quote, { checkNumbers: true });
    const sure = (h: typeof now) => h.found && (h.method === "exact" || h.method === "loose") && h.occurrences === 1;
    const looseOk = !now.found || now.method !== "loose" || (looseOccurrences(oldText, quote) === 1 && looseOccurrences(newText, quote) === 1);
    const sameSymbols = !now.found || now.method === "exact" || symbols(newText.slice(now.start, now.end)) === symbols(quote);
    if (sure(was) && sure(now) && now.found && looseOk && sameSymbols) {
      const inPlace = now.start < m.end + 1 && now.end > m.start - 1;
      if (inPlace) {
        if (!extended) return { status: "current", reason: now.method === "exact" ? "shifted" : "reformatted", start: now.start, end: now.end };
      } else if (now.method === "exact") cands = [now.start];
      else return { status: "moved", reason: "moved", start: now.start, end: now.end };
    }
  }
  if (cands.length > 0) {
    const old = contextAround(oldText, start, end);
    let best = { c: cands[0], score: -1 };
    for (const c of cands) {
      const ctx = contextAround(newText, c, c + quote.length);
      const score = commonSuffix(old.prefix, ctx.prefix) + commonPrefix(old.suffix, ctx.suffix);
      if (score > best.score || (score === best.score && Math.abs(c - m.start) < Math.abs(best.c - m.start))) best = { c, score };
    }
    return { status: "moved", reason: "moved", start: best.c, end: best.c + quote.length };
  }

  if (isBlank(newText.slice(m.start, m.end))) {
    let found: { start: number; end: number; score: number } | null = null;
    for (const s of segs) {
      if (s.eq || s.n1 - s.n0 < 2) continue;
      const f = findQuote(newText.slice(s.n0, s.n1), quote, { checkNumbers: false });
      if (f.found && (!found || f.score > found.score)) found = { start: s.n0 + f.start, end: s.n0 + f.end, score: f.score };
    }
    if (!found) return { status: "removed", reason: "deleted", old_text: quote };
    const wide = widenToSentence(newText, found.start, found.end);
    return { status: "changed", reason: "moved and edited", start: found.start, end: found.end, old_text: quote, new_text: newText.slice(wide.start, wide.end) };
  }

  // Only the section numbers inside its references changed, because the document was renumbered
  // around it ("Section 2.07" → "Section 2.08"): the same words under a new number.
  if (!extended && !isBlank(quote) && renumberedOnly(quote, newText.slice(m.start, m.end), oldText, newText)) {
    return { status: "moved", reason: "renumbered", start: m.start, end: m.end };
  }
  const wide = widenToSentence(newText, m.start, m.end);
  return { status: "changed", reason: "edited", start: m.start, end: m.end, old_text: quote, new_text: newText.slice(wide.start, wide.end) };
}

/**
 * Hash of a section's text, without its own number, so a renumbered section with the same
 * words keeps its hash: sha256(loose(sectionText minus its heading number)).
 */
export function sectionHash(text: string, section: Pick<Section, "start" | "end" | "number">): string {
  let body = text.slice(section.start, section.end);
  if (section.number) {
    const nl = body.indexOf("\n");
    const head = nl === -1 ? body : body.slice(0, nl);
    const i = head.indexOf(section.number);
    if (i !== -1) body = body.slice(0, i) + body.slice(i + section.number.length);
  }
  return sha256(loose(body));
}

// Re-checking thousands of section receipts against one document: detect its sections and hash
// each one once per text.
const SECTION_INDEX = new Map<string, { sections: Section[]; hashes: Map<Section, string> }>();

function sectionIndex(text: string): { sections: Section[]; hashOf: (s: Section) => string } {
  let idx = SECTION_INDEX.get(text);
  if (idx) {
    SECTION_INDEX.delete(text);
    SECTION_INDEX.set(text, idx);
  } else {
    idx = { sections: detectSections(text), hashes: new Map() };
    SECTION_INDEX.set(text, idx);
    if (SECTION_INDEX.size > 4) SECTION_INDEX.delete(SECTION_INDEX.keys().next().value!);
  }
  const { sections, hashes } = idx;
  return {
    sections,
    hashOf: (s) => {
      let h = hashes.get(s);
      if (h === undefined) { h = sectionHash(text, s); hashes.set(s, h); }
      return h;
    },
  };
}

/**
 * Section references such as "Section 2.06", "Sections 2.08(a) and 2.09" or "§ 4.01", whose numbers a
 * renumbering changes throughout a document. Only numbers inside a reference count: "0.375%",
 * "4.25%" or "5.25:1.00" are terms, and a change to them is a change.
 */
const SECTION_REF = /(?:\bSections?|§§?)\s*\d+\.\d+(?:\([a-z0-9]+\))*(?:\s*(?:,|and|or|through|to)\s*\d+\.\d+(?:\([a-z0-9]+\))*)*/gi;
/** loose(s) with the numbers inside its section references replaced by "#". */
export const unnumbered = (s: string) => loose(s.replace(SECTION_REF, (ref) => ref.replace(/\d+\.\d+/g, "#")));
/** The section numbers inside s's section references, in order. */
const refNumbers = (s: string) => [...s.matchAll(SECTION_REF)].flatMap(m => m[0].match(/\d+\.\d+/g) ?? []);
/** The title words of the section numbered n ("Section 2.07 - Upfront Fee" → "upfront fee"); "" if it has none. */
const titleOf = (sections: Section[], n: string) => {
  const s = sections.find(x => x.number === n && x.title);
  return s ? loose(s.title.replace(n, "").replace(/^\s*(?:sections?|§+|article)\b/i, "")) : "";
};

/**
 * a (old text) and b (new text) differ only in the numbers of their section references, and each
 * changed number follows its section through a renumbering: the section that had the old number
 * now has the new one (same title), and another section took the old number. A reference pointed
 * at a different section, or a lone heading renumbered, is an edit.
 */
function renumberedOnly(a: string, b: string, oldText: string, newText: string): boolean {
  if (a === b || unnumbered(a) !== unnumbered(b) || symbols(a) !== symbols(b)) return false;
  const na = refNumbers(a);
  const nb = refNumbers(b);
  // At least one reference number must differ: otherwise the edit is not a renumbering at all.
  if (na.length !== nb.length || na.every((n, i) => n === nb[i])) return false;
  const olds = sectionIndex(oldText).sections;
  const news = sectionIndex(newText).sections;
  return na.every((o, i) => {
    if (o === nb[i]) return true;
    const title = titleOf(olds, o);
    return title !== "" && title === titleOf(news, nb[i]) && news.some(s => s.number === o);
  });
}

/** The [start, end) spans of the section references in s. */
const refSpans = (s: string) => [...s.matchAll(SECTION_REF)].map(m => [m.index, m.index + m[0].length] as const);
const within = (spans: ReturnType<typeof refSpans>, a: number, b: number) => spans.some(([s, e]) => s <= a && b <= e);
/** [a, b) grown to the surrounding word: a diff inside "2.06" compares "2.06" with "2.07". */
const wordAround = (s: string, a: number, b: number) => {
  while (a > 0 && /[\w.]/.test(s[a - 1])) a--;
  while (b < s.length && /[\w.]/.test(s[b])) b++;
  return { a, b };
};

export function verifySection(
  r: { start: number; end: number; title: string; number?: string; hash: string },
  oldText: string,
  newText: string,
  segs?: Segment[],
): VerifyResult {
  const { sections, hashOf } = sectionIndex(newText);
  const span = (s: Section) => ({ start: s.start, end: s.end });
  const sameHash = (s: Section) => hashOf(s) === r.hash;
  const current = (s: Section): VerifyResult => ({ status: "current", reason: s.start === r.start ? "unchanged" : "shifted", ...span(s) });
  const changed = (s: Section): VerifyResult => {
    const oldSec = oldText.slice(r.start, r.end);
    const newSec = newText.slice(s.start, s.end);
    // The first substantive difference: skip ones that only renumber a cross-reference.
    const diffs = align(oldSec, newSec).filter(x => !x.eq);
    const oldRefs = refSpans(oldSec);
    const newRefs = refSpans(newSec);
    const renumber = (x: Segment) => {
      const o = wordAround(oldSec, x.o0, x.o1);
      const n = wordAround(newSec, x.n0, x.n1);
      return within(oldRefs, o.a, o.b) && within(newRefs, n.a, n.b);
    };
    const first = diffs.find(x => !renumber(x)) ?? diffs[0];
    const at = first ? widenToSentence(newSec, first.n0, first.n1) : { start: 0, end: newSec.length };
    return { status: "changed", reason: "section edited", ...span(s), new_text: newSec.slice(at.start, at.end) };
  };

  // A contents line can repeat the number: any section with the number and the same body is it.
  const byNumber = r.number ? sections.filter(s => s.number?.toUpperCase() === r.number!.toUpperCase()) : [];
  const same = byNumber.find(sameHash);
  if (same) return current(same);
  const elsewhere = sections.find(sameHash);
  if (elsewhere) return { status: "moved", reason: "renumbered", ...span(elsewhere) };

  // Its successor through the diff: a section inserted above can take its number, and a
  // renumbering changes its own heading and cross-references without changing what it says.
  const succ = successor(sections, segs ?? align(oldText, newText), r.start, r.end);
  if (succ) {
    const was = oldText.slice(r.start, r.end);
    const now = newText.slice(succ.start, succ.end);
    if (was === now || renumberedOnly(was, now, oldText, newText)) {
      const renumbered = r.number !== undefined && succ.number !== undefined && succ.number.toUpperCase() !== r.number.toUpperCase();
      return renumbered ? { status: "moved", reason: "renumbered", ...span(succ) } : { status: "current", reason: "cross-references renumbered", ...span(succ) };
    }
    return changed(succ);
  }
  if (byNumber.length) return changed(byNumber.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a)));
  const byTitle = findSection(sections, r.title);
  if (byTitle) {
    if (!sameHash(byTitle)) return changed(byTitle);
    const renumbered = r.number !== undefined && byTitle.number !== r.number;
    return renumbered ? { status: "moved", reason: "renumbered", ...span(byTitle) } : current(byTitle);
  }
  return { status: "removed", reason: "section not found" };
}

/** The new section most like the old span once mapped through the diff (Jaccard overlap ≥ 0.3): a
 * containing article or a neighbor that only touches it is not its successor. */
function successor(sections: Section[], segs: Segment[], start: number, end: number): Section | undefined {
  const m = mapSpan(segs, start, end);
  const len = m.end - m.start;
  if (len <= 0) return undefined;
  let best: Section | undefined;
  let bestScore = 0;
  for (const s of sections) {
    const overlap = Math.min(s.end, m.end) - Math.max(s.start, m.start);
    if (overlap <= 0) continue;
    const score = overlap / (s.end - s.start + len - overlap);
    if (score > bestScore) { best = s; bestScore = score; }
  }
  return bestScore >= 0.3 ? best : undefined;
}

