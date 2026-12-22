// Deterministic backfill (spec §6.7): find the sentence a legacy claim most likely rests on.
// No LLM: IDF-weighted token overlap plus number and defined-term bonuses, minus a length penalty.

import { extractNumbers, sameNumber, type CanonNumber } from "./numbers.js";
import { ABBREV } from "./watches.js";

export const DEFAULT_TAU = 0.75;
export const DEFAULT_DELTA = 0.1;
export const NUMBER_BONUS = 0.15;
export const TERM_BONUS = 0.1;
/** Caps the defined-term bonus so a run of capitalized boilerplate can't outvote the content words. */
export const TERM_BONUS_CAP = 0.3;
const LENGTH_PENALTY = 0.05;

const STOP = new Set(("a an and any are as at be been by can could do does each either for from had has have " +
  "if in into is it its may might must no nor not of on or other our shall should so such than that the their " +
  "them then there these this those to under upon was were which while who will with within would").split(" "));

export interface Idf {
  weights: Map<string, number>;
  /** Weight of a token that occurs in no window (it can't discriminate, so it counts as average). */
  unseen: number;
}

export interface Window {
  start: number;
  end: number;
}

/** Content tokens: lowercase words of 2+ letters, stopwords and pure numbers dropped. */
export function tokens(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    if (w.length < 2 || STOP.has(w) || /^\p{N}+$/u.test(w)) continue;
    out.push(w);
  }
  return out;
}

export function buildIdf(texts: string[]): Idf {
  const df = new Map<string, number>();
  for (const t of texts) for (const w of new Set(tokens(t))) df.set(w, (df.get(w) ?? 0) + 1);
  const n = texts.length;
  const weights = new Map<string, number>();
  let sum = 0;
  for (const [w, d] of df) {
    const v = Math.log((n + 1) / (d + 1)) + 1;
    weights.set(w, v);
    sum += v;
  }
  return { weights, unseen: weights.size ? sum / weights.size : 1 };
}

function boundary(text: string, i: number): boolean {
  const ch = text[i];
  if (ch === "\n") return true;
  if (!/[.!?]/.test(ch) || !/\s/.test(text[i + 1] ?? " ")) return false;
  if (ch !== ".") return true;
  const word = /([\p{L}.]+)$/u.exec(text.slice(Math.max(0, i - 8), i))?.[1]?.toLowerCase() ?? "";
  return !ABBREV.has(word);
}

/** Sentence spans (trimmed, non-empty) in order. */
export function sentences(text: string, within?: Window): Window[] {
  const lo = within?.start ?? 0;
  const hi = within?.end ?? text.length;
  const out: Window[] = [];
  let s = lo;
  const push = (a: number, b: number) => {
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b > a && /[\p{L}\p{N}]/u.test(text.slice(a, b))) out.push({ start: a, end: b });
  };
  for (let i = lo; i < hi; i++) {
    if (boundary(text, i)) {
      push(s, text[i] === "\n" ? i : i + 1);
      s = i + 1;
    }
  }
  push(s, hi);
  return out;
}

/** Every sentence, and every pair of adjacent sentences. */
export function candidateWindows(text: string, within?: Window): Window[] {
  const ss = sentences(text, within);
  const out = [...ss];
  for (let i = 0; i + 1 < ss.length; i++) out.push({ start: ss[i].start, end: ss[i + 1].end });
  return out;
}

/** Capitalized words of the claim (not its first word): likely defined terms ("Borrower"). */
function definedTerms(claim: string): string[] {
  const out = new Set<string>();
  const words = [...claim.matchAll(/\p{Lu}[\p{L}'-]+/gu)];
  for (const m of words) {
    if (m.index === claim.search(/\p{L}/u)) continue;
    if (STOP.has(m[0].toLowerCase())) continue;
    out.add(m[0]);
  }
  return [...out];
}

export function scoreWindow(window: string, claim: string, idf: Idf): number {
  const c = new Set(tokens(claim));
  if (c.size === 0) return 0;
  const w = tokens(window);
  const ws = new Set(w);
  let total = 0;
  let hit = 0;
  for (const t of c) {
    const v = idf.weights.get(t) ?? idf.unseen;
    total += v;
    if (ws.has(t)) hit += v;
  }
  let score = hit / total;

  const wn = extractNumbers(window, { ignoreRefs: true });
  for (const n of extractNumbers(claim, { ignoreRefs: true })) if (wn.some((m) => sameNumber(n, m))) score += NUMBER_BONUS;

  let terms = 0;
  for (const t of definedTerms(claim)) if (new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "u").test(window)) terms += TERM_BONUS;
  score += Math.min(terms, TERM_BONUS_CAP);

  score -= LENGTH_PENALTY * Math.max(0, Math.log(w.length / Math.max(c.size, 1)));
  return score;
}

export interface Pick extends Window {
  score: number;
  /** Lead over the best window that does not overlap this one. */
  margin: number;
}

/**
 * The best window when it scores ≥ minScore and leads the best non-overlapping window by
 * ≥ minMargin; otherwise null (ambiguous or absent: better unanchored than wrongly anchored).
 */
export function pickWindow(
  text: string,
  claim: string,
  idf: Idf,
  opts: { within?: Window; minScore?: number; minMargin?: number } = {},
): Pick | null {
  const best = bestWindow(text, claim, idf, opts.within);
  if (!best) return null;
  if (best.score < (opts.minScore ?? DEFAULT_TAU) || best.margin < (opts.minMargin ?? DEFAULT_DELTA)) return null;
  return best;
}

/** A candidate window with what scoring needs from it, computed once per text and range. */
interface PreparedWindow extends Window {
  set: Set<string>;
  count: number;
  numbers: CanonNumber[];
}

// Backfill scores thousands of claims against the same few documents (and the same sections):
// keep each text's prepared windows, per range, for the most recent texts.
const PREPARED = new Map<string, Map<string, PreparedWindow[]>>();

function preparedWindows(text: string, within?: Window): PreparedWindow[] {
  let byRange = PREPARED.get(text);
  if (byRange) {
    PREPARED.delete(text);
    PREPARED.set(text, byRange);
  } else {
    byRange = new Map();
    PREPARED.set(text, byRange);
    if (PREPARED.size > 4) PREPARED.delete(PREPARED.keys().next().value!);
  }
  const key = within ? `${within.start}:${within.end}` : "all";
  let ws = byRange.get(key);
  if (!ws) {
    ws = candidateWindows(text, within).map((w) => {
      const slice = text.slice(w.start, w.end);
      const toks = tokens(slice);
      return { ...w, set: new Set(toks), count: toks.length, numbers: extractNumbers(slice, { ignoreRefs: true }) };
    });
    if (byRange.size > 256) byRange.delete(byRange.keys().next().value!);
    byRange.set(key, ws);
  }
  return ws;
}

/** Score order: higher score first, then earlier start, then earlier end. */
const before = (a: { score: number; start: number; end: number }, b: { score: number; start: number; end: number }) =>
  a.score > b.score || (a.score === b.score && (a.start < b.start || (a.start === b.start && a.end < b.end)));

/**
 * The top window and its margin, without thresholds (used for diagnostics). Same result as
 * scoring every candidate window with scoreWindow, from prepared windows.
 */
export function bestWindow(text: string, claim: string, idf: Idf, within?: Window): Pick | null {
  const ws = preparedWindows(text, within);
  if (!ws.length) return null;
  const c = new Set(tokens(claim));
  const claimTokens = [...c];
  const weights = claimTokens.map((t) => idf.weights.get(t) ?? idf.unseen);
  let total = 0;
  for (const v of weights) total += v;
  const claimNumbers = extractNumbers(claim, { ignoreRefs: true });
  const terms = definedTerms(claim).map((t) => ({ t, re: new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "u") }));

  const scored = ws.map((w) => {
    if (c.size === 0) return { start: w.start, end: w.end, score: 0 };
    let hit = 0;
    for (let i = 0; i < claimTokens.length; i++) if (w.set.has(claimTokens[i])) hit += weights[i];
    let score = hit / total;
    for (const n of claimNumbers) if (w.numbers.some((m) => sameNumber(n, m))) score += NUMBER_BONUS;
    let bonus = 0;
    if (terms.length) {
      const slice = text.slice(w.start, w.end);
      for (const { t, re } of terms) if (slice.includes(t) && re.test(slice)) bonus += TERM_BONUS;
    }
    score += Math.min(bonus, TERM_BONUS_CAP);
    score -= LENGTH_PENALTY * Math.max(0, Math.log(w.count / Math.max(c.size, 1)));
    return { start: w.start, end: w.end, score };
  });
  let top = scored[0];
  for (const w of scored) if (before(w, top)) top = w;
  let rival: typeof top | undefined;
  for (const w of scored) if ((w.end <= top.start || w.start >= top.end) && (!rival || before(w, rival))) rival = w;
  return { ...top, margin: rival ? top.score - rival.score : top.score };
}
