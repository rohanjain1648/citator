import { CitatorError } from "../errors.js";
import type { Watch } from "../types.js";
import { sha256 } from "./hash.js";

export interface SectionRef {
  /** e.g. "2.06" or "2.06(b)". */
  number: string;
  /** The enclosing sentence. */
  sentence: string;
  /** The sentence amends, overrides or waives the section. */
  amending: boolean;
  /** Offsets of the number in the text. */
  start: number;
  end: number;
}

const AMENDING = /amend|delet|replac|restat|supersed|modif|waiv|substitut|insert|notwithstanding|in lieu of|override/i;
const NUM = String.raw`\d+(?:\.\d+)*(?:\([a-z0-9]+\))*`;
const REF = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:Sections?|Secs?\.|§§?)\s*(${NUM})((?:\s*(?:,|and|or|through|to)\s*(?:${NUM}))*)`, "giu");
const LIST_ITEM = new RegExp(NUM, "gi");
/** Words whose trailing period does not end a sentence. */
export const ABBREV = new Set(["sec", "secs", "no", "nos", "art", "arts", "inc", "corp", "co", "ltd", "e.g", "i.e", "etc", "vs", "mr", "ms", "mrs", "dr", "st", "u.s", "para", "paras", "cl"]);
const MAX_SENTENCE = 600;

function isBoundary(text: string, i: number): boolean {
  const ch = text[i];
  if (ch === "\n") return true;
  if (!/[.!?;]/.test(ch) || !/\s/.test(text[i + 1] ?? " ")) return false;
  if (ch !== ".") return true;
  const word = /([\p{L}.]+)$/u.exec(text.slice(Math.max(0, i - 8), i))?.[1]?.toLowerCase() ?? "";
  return !ABBREV.has(word);
}

function sentenceAround(text: string, start: number, end: number): string {
  let s = start;
  while (s > 0 && start - s < MAX_SENTENCE && !isBoundary(text, s - 1)) s--;
  let e = end;
  while (e < text.length && e - end < MAX_SENTENCE && !isBoundary(text, e)) e++;
  if (e < text.length && text[e] !== "\n") e++;
  return text.slice(s, e).trim();
}

/** References to sections in a text ("Section 2.06", "§ 9.01", "Sections 2.06 and 2.07", "Sec. 7.01(b)"). */
export function sectionRefs(text: string): SectionRef[] {
  const out: SectionRef[] = [];
  for (const m of text.matchAll(REF)) {
    const first = m[1];
    const firstStart = m.index! + m[0].indexOf(first, m[0].length - first.length - m[2].length);
    const items: { number: string; start: number }[] = [{ number: first, start: firstStart }];
    if (m[2]) {
      const listStart = firstStart + first.length;
      for (const li of m[2].matchAll(LIST_ITEM)) items.push({ number: li[0], start: listStart + li.index! });
    }
    for (const it of items) {
      const end = it.start + it.number.length;
      const sentence = sentenceAround(text, it.start, end);
      out.push({ number: it.number, sentence, amending: AMENDING.test(sentence), start: it.start, end });
    }
  }
  return out;
}

const MAX_MATCHES = 10_000;

function compile(pattern: string): RegExp {
  try {
    return new RegExp(pattern, "giu");
  } catch {
    try {
      return new RegExp(pattern, "gi");
    } catch (err) {
      throw new CitatorError("invalid", `invalid watch pattern ${JSON.stringify(pattern)}: ${(err as Error).message}`);
    }
  }
}

/** Every case-insensitive match of `pattern`, as "key:matched text", sorted. Empty matches are skipped. */
export function explicitMatches(pattern: string, corpus: { key: string; text: string }[]): string[] {
  const re = compile(pattern);
  const out: string[] = [];
  for (const doc of corpus) {
    for (const m of doc.text.matchAll(re)) {
      if (m[0] === "") continue;
      out.push(`${doc.key}:${m[0]}`);
      if (out.length >= MAX_MATCHES) break;
    }
    if (out.length >= MAX_MATCHES) break;
  }
  return out.sort();
}

export function fingerprint(items: string[]): string {
  return sha256(items.join("\n"));
}

/** absent: violated when there are more matches than at capture. unchanged: violated when the match set's fingerprint differs. */
export function evalWatch(w: Watch, corpus: { key: string; text: string }[]): { violated: boolean; matches: number; sample?: string } {
  const items = explicitMatches(w.pattern, corpus);
  const violated = w.kind === "absent" ? items.length > w.matches_at_capture : fingerprint(items) !== w.fingerprint;
  const res: { violated: boolean; matches: number; sample?: string } = { violated, matches: items.length };
  if (violated && items.length) res.sample = items[0];
  return res;
}
