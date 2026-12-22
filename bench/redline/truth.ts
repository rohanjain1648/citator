// Ground truth from the mutation log (never from any system's output).

import type { Mutation } from "./mutate.js";

export type Truth = "must_flag" | "must_not_flag" | "trivial";

const CONTENT = new Set(["value", "delete", "insert", "renumber"]);
const TRIVIAL = new Set(["case", "punct", "whitespace", "typo"]);

/**
 * must_flag: a value, delete or renumber edit touches [start-1, end+1) — the edges count,
 * because "$50,000" → "$50,000,000" changes what the quote says — or an insertion lands strictly
 * inside the quote.
 * trivial: only case / punctuation / whitespace / typo edits inside the span.
 * must_not_flag: everything else, including a move of the containing paragraph.
 */
export function truthOf(f: { start: number; end: number }, log: Mutation[]): Truth {
  let trivial = false;
  for (const m of log) {
    if (m.kind === "move") continue;
    const [a, b] = m.old;
    if (CONTENT.has(m.kind)) {
      // Replacements and deletions count at the edge characters too ("$50,000" → "$50,000,000");
      // a pure insertion changes the quote only strictly inside it.
      const touches = a === b ? a > f.start && a < f.end : a < f.end + 1 && b > f.start - 1;
      if (touches) return "must_flag";
    } else if (TRIVIAL.has(m.kind) && a < f.end && b > f.start) {
      trivial = true;
    }
  }
  return trivial ? "trivial" : "must_not_flag";
}

/** Where the span's text sits in v2 (assuming it is intact): inside a moved paragraph, or shifted. */
export function expectedSpan(f: { start: number; end: number }, log: Mutation[]): { start: number; end: number } {
  const mv = log.find((m) => m.kind === "move" && f.start >= m.old[0] && f.end <= m.old[1]);
  if (mv) return { start: mv.new[0] + (f.start - mv.old[0]), end: mv.new[0] + (f.end - mv.old[0]) };
  // Map an offset outside every edited range: v2 = v1 − deletions before it + insertions before it.
  const map = (x: number) => {
    let d = 0;
    for (const m of log) {
      if (m.old[1] <= x) d -= m.old[1] - m.old[0];
    }
    // Insertions are in v2 coordinates: add those that land before the mapped point.
    let y = x + d;
    for (const m of [...log].sort((p, q) => p.new[0] - q.new[0])) if (m.new[0] <= y) y += m.new[1] - m.new[0];
    return y;
  };
  const start = map(f.start);
  return { start, end: start + (f.end - f.start) };
}
