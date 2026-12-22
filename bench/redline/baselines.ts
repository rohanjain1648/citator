// The baselines Citator is compared with. Each sees the same v1/v2 text.

import { createHash } from "node:crypto";
import { detectSections, sectionAt, type Section } from "../../src/core/sections.js";

export interface Ctx {
  v1: string;
  v2: string;
  v1Lines: string[];
  v2Lines: string[];
  lineStarts1: number[];
  s1: Section[];
  s2: Section[];
}

export interface Baseline {
  id: string;
  name: string;
  predict(f: { start: number; end: number }, ctx: Ctx): "flag" | "ok";
}

export function makeCtx(v1: string, v2: string): Ctx {
  const lineStarts1 = [0];
  for (let i = 0; i < v1.length; i++) if (v1[i] === "\n") lineStarts1.push(i + 1);
  return { v1, v2, v1Lines: v1.split("\n"), v2Lines: v2.split("\n"), lineStarts1, s1: detectSections(v1), s2: detectSections(v2) };
}

const h = (s: string) => createHash("sha256").update(s).digest("hex");

function lineIndex(starts: number[], off: number): number {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
  return lo;
}

export const BASELINES: Baseline[] = [
  { id: "B0", name: "No check (status quo)", predict: () => "ok" },
  { id: "B1", name: "File hash changed", predict: (_f, c) => (h(c.v1) === h(c.v2) ? "ok" : "flag") },
  {
    id: "B2",
    name: "Same line/¶ index differs",
    predict: (f, c) => {
      const a = lineIndex(c.lineStarts1, f.start), b = lineIndex(c.lineStarts1, Math.max(f.start, f.end - 1));
      for (let i = a; i <= b; i++) if (c.v1Lines[i] !== c.v2Lines[i]) return "flag";
      return "ok";
    },
  },
  {
    id: "B3",
    name: "Containing section hash differs",
    predict: (f, c) => {
      const s = sectionAt(c.s1, f.start);
      if (!s) {
        const first1 = c.s1[0]?.start ?? c.v1.length, first2 = c.s2[0]?.start ?? c.v2.length;
        return h(c.v1.slice(0, first1)) === h(c.v2.slice(0, first2)) ? "ok" : "flag";
      }
      const t = (s.number ? c.s2.find((x) => x.number === s.number && x.level === s.level) : undefined)
        ?? c.s2.find((x) => x.title === s.title && x.level === s.level);
      if (!t) return "flag";
      return h(c.v1.slice(s.start, s.end)) === h(c.v2.slice(t.start, t.end)) ? "ok" : "flag";
    },
  },
];
