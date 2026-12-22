// Seeded findings: verbatim quotes an agent might cite, stratified across the document.

import { sentences } from "../../src/core/backfill.js";
import { occurrences } from "../../src/core/anchor.js";
import type { Section } from "../../src/core/sections.js";
import type { Rng } from "../lib/rng.js";

export interface SeedFinding { id: string; quote: string; start: number; end: number; content: string }
export interface SeedDerived { id: string; premises: string[]; content: string }

export function seedFindings(text: string, sections: Section[], rng: Rng, n = 40): SeedFinding[] {
  void sections;
  const cands = sentences(text)
    .map((s) => ({ ...s, words: [...text.slice(s.start, s.end).matchAll(/\S+/g)] }))
    .filter((s) => s.words.length >= 6);
  if (!cands.length) return [];
  const weight = (s: { start: number; end: number }) => {
    const t = text.slice(s.start, s.end);
    return 1 + (/\d/.test(t) ? 2 : 0) + (/(?<=\s)\p{Lu}\p{Ll}+/u.test(t) ? 1 : 0);
  };
  const out: SeedFinding[] = [];
  const usedSent = new Set<number>();
  const bins = Math.min(n, cands.length);
  for (let b = 0; b < bins && out.length < n; b++) {
    const lo = (text.length * b) / bins, hi = (text.length * (b + 1)) / bins;
    const inBin = cands.filter((s) => s.start >= lo && s.start < hi && !usedSent.has(s.start));
    const pool = inBin.length ? inBin : cands.filter((s) => !usedSent.has(s.start));
    if (!pool.length) break;
    for (let attempt = 0; attempt < 8; attempt++) {
      const s = rng.weighted(pool, weight);
      const len = rng.int(6, Math.min(30, s.words.length));
      const first = rng.int(0, s.words.length - len);
      const a = s.start + s.words[first].index!;
      const last = s.words[first + len - 1];
      const e = s.start + last.index! + last[0].length;
      let quote = text.slice(a, e).replace(/[,;:]$/, "");
      const end = a + quote.length;
      if (quote.split(/\s+/).length < 6 || occurrences(text, quote).length !== 1) continue;
      usedSent.add(s.start);
      out.push({ id: `f${out.length + 1}`, quote, start: a, end, content: `The agreement provides: ${quote}` });
      break;
    }
  }
  return out;
}

export function seedDerived(obs: SeedFinding[], rng: Rng, n = 10): SeedDerived[] {
  const out: SeedDerived[] = [];
  for (let i = 0; i < n && obs.length >= 2; i++) {
    const k = rng.int(2, Math.min(4, obs.length));
    const premises = rng.shuffle([...obs]).slice(0, k).map((o) => o.id);
    out.push({ id: `d${i + 1}`, premises, content: `Conclusion ${i + 1} drawn from ${premises.join(", ")}.` });
  }
  return out;
}
