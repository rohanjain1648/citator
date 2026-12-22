// Quote anchoring (spec §6.4 step 2): find where an evidence quote sits in a document's
// normalized text. Search order: exact, elided ("a ... b"), loose, then fuzzy (token F1 ≥ 0.8).
// A fuzzy match pins the source's own wording, never the quote's.

import { looseIndex, normalize } from "./normalize.js";
import { extractNumbers, sameNumber } from "./numbers.js";

export type AnchorMethod = "exact" | "loose" | "fuzzy" | "elided";

export interface Span {
  start: number;
  end: number;
}

export interface AnchorHit {
  found: true;
  method: AnchorMethod;
  start: number;
  end: number;
  score: number;
  occurrences: number;
  warnings: string[];
}

export interface AnchorMiss {
  found: false;
  closest?: { start: number; end: number; score: number; text: string };
}

export type AnchorResult = AnchorHit | AnchorMiss;

export const FUZZY_THRESHOLD = 0.8;
const MAX_GAP = 2000;
const MAX_OCCURRENCES = 1000;
const MAX_SEEDS = 8;

const EDGE = /^(?:["'`]|\.{3}|\s)+|(?:["'`]|\.{3}|\s)+$/g;

/** Normalized, without wrapping quote marks or leading/trailing ellipses. */
export function cleanQuote(q: string): string {
  return normalize(q).replace(EDGE, "");
}

/** Up to `n` characters either side of [start, end), never splitting a surrogate pair. */
export function contextAround(text: string, start: number, end: number, n = 64): { prefix: string; suffix: string } {
  let from = Math.max(0, start - n);
  if (from > 0 && isLowSurrogate(text.charCodeAt(from))) from--;
  let to = Math.min(text.length, end + n);
  if (to < text.length && isLowSurrogate(text.charCodeAt(to))) to++;
  return { prefix: text.slice(from, start), suffix: text.slice(end, to) };
}

function isLowSurrogate(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

/** True when a boundary at `p` would split a word or a number ("$5|0,000", "agency fee|s"). */
export function cuts(s: string, p: number): boolean {
  if (p <= 0 || p >= s.length) return false;
  const a = s[p - 1];
  const b = s[p];
  if (WORD_CHAR.test(a) && WORD_CHAR.test(b)) return true;
  if ((b === "," || b === ".") && isDigit(a) && isDigit(s[p + 1])) return true;
  if ((a === "," || a === ".") && isDigit(b) && isDigit(s[p - 2])) return true;
  return false;
}

/** Occurrences of `needle` in `hay` that begin and end on token boundaries. */
export function occurrences(hay: string, needle: string, from = 0, maxStart = Infinity): number[] {
  const out: number[] = [];
  if (!needle) return out;
  for (let i = hay.indexOf(needle, from); i !== -1 && i <= maxStart && out.length < MAX_OCCURRENCES; i = hay.indexOf(needle, i + 1)) {
    if (!cuts(hay, i) && !cuts(hay, i + needle.length)) out.push(i);
  }
  return out;
}

interface Token {
  t: string;
  ls: number; // [ls, le) in the loose string
  le: number;
}

interface Prepared {
  text: string;
  loose: string;
  map: Int32Array;
  tokens: Token[];
}

/** Loose-form tokens: split on spaces, sentence dots trimmed ("fee." and "fee" are one token). */
function tokenize(loose: string): Token[] {
  const out: Token[] = [];
  for (const m of loose.matchAll(/[^ ]+/g)) {
    let ls = m.index;
    let le = ls + m[0].length;
    while (ls < le && loose[ls] === ".") ls++;
    while (le > ls && loose[le - 1] === ".") le--;
    if (le > ls) out.push({ t: loose.slice(ls, le), ls, le });
  }
  return out;
}

// Backfill anchors hundreds of quotes against the same few documents: keep their indexes.
const CACHE = new Map<string, Prepared>();

function prepare(text: string): Prepared {
  const hit = CACHE.get(text);
  if (hit) {
    CACHE.delete(text);
    CACHE.set(text, hit);
    return hit;
  }
  const { loose, map } = looseIndex(text);
  const prepared = { text, loose, map, tokens: tokenize(loose) };
  CACHE.set(text, prepared);
  if (CACHE.size > 8) CACHE.delete(CACHE.keys().next().value!);
  return prepared;
}

/** How many times the quote occurs ignoring case, punctuation, quotes/dashes and line breaks. */
export function looseOccurrences(text: string, quote: string): number {
  const q = looseIndex(cleanQuote(quote)).loose;
  return q ? occurrences(prepare(text).loose, q).length : 0;
}

/** Document span covering loose characters [ls, le). */
function toDoc(p: Prepared, ls: number, le: number): Span {
  const last = p.map[le - 1];
  return { start: p.map[ls], end: last + ((p.text.codePointAt(last) ?? 0) > 0xffff ? 2 : 1) };
}

function pick(spans: Span[], within?: Span): { span: Span; inside: boolean } {
  if (within) {
    const inside = spans.find(s => s.start >= within.start && s.end <= within.end);
    if (inside) return { span: inside, inside: true };
  }
  return { span: spans[0], inside: false };
}

function warningsFor(quote: string, tokenCount: number, count: number, inside: boolean): string[] {
  const w: string[] = [];
  if (quote.length < 12 || tokenCount < 3) w.push("low_specificity");
  if (count > 1 && !inside) w.push(`ambiguous (${count} occurrences)`);
  return w;
}

function elided(p: Prepared, quote: string): Span[] {
  const segs = quote
    .split(/\s*\.{3}\s*/)
    .map(s => looseIndex(s).loose)
    .filter(s => s.length > 0);
  if (segs.length < 2) return [];
  const spans: Span[] = [];
  for (const first of occurrences(p.loose, segs[0])) {
    let pos = first + segs[0].length;
    let complete = true;
    for (const seg of segs.slice(1)) {
      const next = occurrences(p.loose, seg, pos, pos + MAX_GAP)[0];
      if (next === undefined) {
        complete = false;
        break;
      }
      pos = next + seg.length;
    }
    if (complete) spans.push(toDoc(p, first, pos));
  }
  return spans;
}

interface Candidate {
  span: Span;
  score: number;
}

/** Best token windows around the places sharing the most tokens with the quote. */
function fuzzyCandidates(p: Prepared, qTokens: string[]): Candidate[] {
  const n = qTokens.length;
  const T = p.tokens.length;
  if (n === 0 || T === 0) return [];
  const need = new Map<string, number>();
  for (const t of qTokens) need.set(t, (need.get(t) ?? 0) + 1);

  // Slide a window of n tokens, counting tokens shared with the quote.
  const w = Math.min(n, T);
  const have = new Map<string, number>();
  let overlap = 0;
  const add = (t: string) => {
    const c = (have.get(t) ?? 0) + 1;
    have.set(t, c);
    if (c <= (need.get(t) ?? 0)) overlap++;
  };
  const remove = (t: string) => {
    const c = have.get(t)!;
    if (c <= (need.get(t) ?? 0)) overlap--;
    have.set(t, c - 1);
  };
  // A window scoring F1 ≥ 0.8 shares at least n/2 tokens with some n-token window, so only those
  // are worth refining; the single best window is kept too, to report the closest passage.
  const minOverlap = Math.max(1, Math.ceil(n / 2));
  const scored: { s: number; ov: number }[] = [];
  let top = { s: 0, ov: -1 };
  for (let e = 0; e < T; e++) {
    add(p.tokens[e].t);
    if (e >= w) remove(p.tokens[e - w].t);
    if (e < w - 1) continue;
    if (overlap > top.ov) top = { s: e - w + 1, ov: overlap };
    if (overlap >= minOverlap) scored.push({ s: e - w + 1, ov: overlap });
  }
  if (scored.length === 0) scored.push(top);
  scored.sort((a, b) => b.ov - a.ov || a.s - b.s);
  const seeds: number[] = [];
  for (const c of scored) {
    if (seeds.some(s => Math.abs(s - c.s) < n)) continue;
    seeds.push(c.s);
    if (seeds.length >= MAX_SEEDS) break;
  }

  // Around each seed, try every window [s, e] near it and keep the best token F1.
  const out: Candidate[] = [];
  const half = Math.ceil(n / 2);
  for (const seed of seeds) {
    let best = { s: seed, e: seed, f1: -1 };
    for (let s = Math.max(0, seed - half); s <= Math.min(T - 1, seed + half); s++) {
      const counts = new Map<string, number>();
      let ov = 0;
      for (let e = s; e < Math.min(T, s + 2 * n); e++) {
        const t = p.tokens[e].t;
        const c = (counts.get(t) ?? 0) + 1;
        counts.set(t, c);
        if (c <= (need.get(t) ?? 0)) ov++;
        const f1 = (2 * ov) / (e - s + 1 + n);
        if (f1 > best.f1 || (f1 === best.f1 && e - s < best.e - best.s)) best = { s, e, f1 };
      }
    }
    if (best.f1 <= 0) continue;
    const span = toDoc(p, p.tokens[best.s].ls, p.tokens[best.e].le);
    if (!out.some(c => c.span.start < span.end && span.start < c.span.end)) out.push({ span, score: best.f1 });
  }
  return out.sort((a, b) => b.score - a.score || a.span.start - b.span.start);
}

/** Every number the quote states must appear in the passage: numbers are what claims hinge on. */
function numbersAgree(quote: string, passage: string): boolean {
  const have = extractNumbers(passage);
  return extractNumbers(quote).every(q => have.some(h => sameNumber(q, h)));
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Locate `quote` in `text` (already normalized). With `within` (usually the cited section), an
 * occurrence inside it is preferred and several occurrences are then not ambiguous. `checkNumbers:
 * false` lets a fuzzy match differ in its numbers (verification looks for an edited passage).
 */
export function findQuote(text: string, quote: string, opts: { within?: Span; checkNumbers?: boolean } = {}): AnchorResult {
  const q = cleanQuote(quote);
  if (!q) return { found: false };
  const { within } = opts;
  const p = prepare(text);
  const qLoose = looseIndex(q).loose;
  const qTokens = tokenize(qLoose).map(t => t.t);

  const hit = (method: AnchorMethod, spans: Span[], score: number, extra: string[] = []): AnchorHit => {
    const { span, inside } = pick(spans, within);
    return {
      found: true,
      method,
      start: span.start,
      end: span.end,
      score,
      occurrences: spans.length,
      warnings: [...extra, ...warningsFor(q, qTokens.length, spans.length, inside)],
    };
  };

  const exact = occurrences(text, q).map(i => ({ start: i, end: i + q.length }));
  if (exact.length > 0) return hit("exact", exact, 1);

  const elidedSpans = elided(p, q);
  if (elidedSpans.length > 0) return hit("elided", elidedSpans, 1);

  const looseSpans = occurrences(p.loose, qLoose).map(i => toDoc(p, i, i + qLoose.length));
  if (looseSpans.length > 0) return hit("loose", looseSpans, 1);

  const candidates = fuzzyCandidates(p, qTokens);
  const passages = candidates.map(c => ({ ...c, ok: opts.checkNumbers === false || numbersAgree(q, text.slice(c.span.start, c.span.end)) }));
  const accepted = qTokens.length >= 4 ? passages.filter(c => c.score >= FUZZY_THRESHOLD && c.ok) : [];
  if (accepted.length > 0) {
    const { span } = pick(accepted.map(c => c.span), within);
    const chosen = accepted.find(c => c.span === span)!;
    return hit("fuzzy", [span, ...accepted.filter(c => c !== chosen).map(c => c.span)], round3(chosen.score), ["paraphrased"]);
  }

  const best = passages[0];
  if (!best) return { found: false };
  return {
    found: false,
    closest: { start: best.span.start, end: best.span.end, score: round3(best.score), text: text.slice(best.span.start, best.span.end) },
  };
}
