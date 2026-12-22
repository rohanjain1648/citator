// Scripted redlines with an exact log (ground truth). Each mutation is one deletion at `old`
// (v1 offsets) plus one insertion at `new` (v2 offsets); a move deletes a paragraph and inserts
// the identical text elsewhere.

import { sentences } from "../../src/core/backfill.js";
import type { Section } from "../../src/core/sections.js";
import type { Rng } from "../lib/rng.js";

export type MutationKind = "value" | "delete" | "insert" | "move" | "renumber" | "whitespace" | "case" | "punct" | "typo";

export interface Mutation {
  kind: MutationKind;
  old: [number, number];
  new: [number, number];
  oldText: string;
  newText: string;
}

/** Rebuilds v2 from v1 and the log: remove every old range, then insert every newText at its v2 offset. */
export function applyLog(v1: string, log: Mutation[]): string {
  let base = v1;
  for (const m of [...log].sort((a, b) => b.old[0] - a.old[0])) base = base.slice(0, m.old[0]) + base.slice(m.old[1]);
  for (const m of [...log].sort((a, b) => a.new[0] - b.new[0])) base = base.slice(0, m.new[0]) + m.newText + base.slice(m.new[0]);
  return base;
}

interface Op { at: number; del: number; ins: string; mut: number; role: "both" | "del" | "ins" }

const NUMBER = /\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|\$?\d+(?:\.\d+)?%?/g;
const INSERTS = [
  " Notwithstanding the foregoing, the Required Lenders may waive this requirement in writing.",
  " This provision shall survive the termination of this Agreement.",
  " Any such amount shall be payable in immediately available funds.",
  " The foregoing shall not apply to any Permitted Lien.",
];

function newValue(tok: string, rng: Rng): string {
  const m = /^(\$?)([\d,]+)(\.\d+)?(%?)$/.exec(tok);
  if (!m) return `${tok}0`;
  const n = Number(m[2].replace(/,/g, ""));
  const factor = rng.pick([2, 3, 5, 10]);
  let v = String(n * factor === n ? n + 1 : n * factor);
  if (m[2].includes(",")) v = Number(v).toLocaleString("en-US");
  return `${m[1]}${v}${m[3] ?? ""}${m[4]}`;
}

export function mutate(text: string, rng: Rng, sections: Section[], n = 12): { text: string; log: Mutation[] } {
  const used: [number, number][] = [];
  const free = (a: number, b: number) => used.every(([x, y]) => b + 2 <= x || a >= y + 2);
  const take = (a: number, b: number) => { used.push([a, b]); };
  const ops: Op[] = [];
  const kinds: MutationKind[] = [];
  const sents = sentences(text).filter((s) => text.slice(s.start, s.end).split(/\s+/).length >= 6);
  const lines: [number, number][] = [];
  { let s = 0; for (let i = 0; i <= text.length; i++) if (i === text.length || text[i] === "\n") { if (i - s > 40) lines.push([s, i]); s = i + 1; } }
  const words = [...text.matchAll(/\p{L}{5,}/gu)].map((m) => [m.index!, m.index! + m[0].length] as [number, number]);

  const plan: MutationKind[] = ["value", "value", "delete", "insert", "move", "renumber", "whitespace", "case", "punct", "typo"];
  while (plan.length < n) plan.push(rng.pick(["value", "value", "delete", "insert", "case", "punct", "typo", "whitespace"] as MutationKind[]));
  rng.shuffle(plan);

  for (const kind of plan.slice(0, n)) {
    for (let attempt = 0; attempt < 30; attempt++) {
      const mut = kinds.length;
      if (kind === "value") {
        const toks = [...text.matchAll(NUMBER)].filter((m) => !/^\d+\.\d+$/.test(m[0]) || m[0].includes("%"));
        if (!toks.length) break;
        const t = rng.pick(toks); const a = t.index!, b = a + t[0].length;
        if (!free(a, b) || /[\d.]/.test(text[a - 1] ?? "") || /\d/.test(text[b] ?? "")) continue;
        take(a, b); ops.push({ at: a, del: b - a, ins: newValue(t[0], rng), mut, role: "both" });
      } else if (kind === "delete") {
        if (!sents.length) break;
        // Take the following space; at a line end take the preceding one instead (no trailing space).
        const s = rng.pick(sents);
        const a = text[s.end] === " " || text[s.start - 1] !== " " ? s.start : s.start - 1;
        const b = text[s.end] === " " ? s.end + 1 : s.end;
        if (!free(a, b)) continue;
        take(a, b); ops.push({ at: a, del: b - a, ins: "", mut, role: "both" });
      } else if (kind === "insert") {
        if (!sents.length) break;
        const s = rng.pick(sents); const p = s.end;
        if (!free(p, p)) continue;
        take(p, p); ops.push({ at: p, del: 0, ins: rng.pick(INSERTS), mut, role: "both" });
      } else if (kind === "move") {
        if (lines.length < 4) break;
        const [a, b] = rng.pick(lines);
        const targets = lines.filter(([x]) => Math.abs(x - a) > (b - a) * 3);
        if (!targets.length) continue;
        const [q] = rng.pick(targets); // insert before line q
        if (!free(a, b + 1) || !free(q, q)) continue;
        take(a, b + 1); take(q, q);
        const para = text.slice(a, b + 1); // includes its newline
        ops.push({ at: a, del: b + 1 - a, ins: "", mut, role: "del" });
        ops.push({ at: q, del: 0, ins: para, mut, role: "ins" });
      } else if (kind === "renumber") {
        const numbered = sections.filter((s) => s.number && /^\d+\.\d+$/.test(s.number));
        if (!numbered.length) break;
        const s = rng.pick(numbered);
        const a = text.indexOf(s.number!, s.start); const b = a + s.number!.length;
        if (a < 0 || a > s.start + 40 || !free(a, b)) continue;
        const [maj, min] = s.number!.split(".");
        take(a, b); ops.push({ at: a, del: b - a, ins: `${maj}.${String(Number(min) + 10).padStart(min.length, "0")}`, mut, role: "both" });
      } else if (kind === "whitespace") {
        const spaces = [...text.matchAll(/(?<=\p{L}) (?=\p{L})/gu)];
        const s = rng.pick(spaces); const a = s.index!;
        if (!free(a, a + 1)) continue;
        // A re-wrap: the space becomes a line break (runs of spaces would vanish under normalization).
        take(a, a + 1); ops.push({ at: a, del: 1, ins: "\n", mut, role: "both" });
      } else if (kind === "case") {
        const [a, b] = rng.pick(words); const w = text.slice(a, b);
        if (!free(a, b)) continue;
        const flipped = w[0] === w[0].toUpperCase() ? w[0].toLowerCase() + w.slice(1) : w[0].toUpperCase() + w.slice(1);
        take(a, b); ops.push({ at: a, del: b - a, ins: flipped, mut, role: "both" });
      } else if (kind === "punct") {
        const commas = [...text.matchAll(/(?<=\p{L}),(?= )/gu)];
        if (!commas.length) break;
        const c = rng.pick(commas); const a = c.index!;
        if (!free(a, a + 1)) continue;
        take(a, a + 1); ops.push({ at: a, del: 1, ins: ";", mut, role: "both" });
      } else if (kind === "typo") {
        const [a, b] = rng.pick(words); const w = text.slice(a, b);
        const i = rng.int(1, w.length - 3);
        if (w[i] === w[i + 1] || !free(a, b)) continue;
        take(a, b); ops.push({ at: a, del: b - a, ins: w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2), mut, role: "both" });
      }
      kinds.push(kind);
      break;
    }
  }

  // Apply left to right in v1 order, tracking each op's v2 position.
  ops.sort((x, y) => x.at - y.at || (x.del === 0 ? -1 : 1));
  const oldR: ([number, number] | undefined)[] = [];
  const newR: ([number, number] | undefined)[] = [];
  const oldT: string[] = [];
  const newT: string[] = [];
  let out = "";
  let cur = 0;
  for (const op of ops) {
    out += text.slice(cur, op.at);
    const v2 = out.length;
    if (op.role !== "ins") { oldR[op.mut] = [op.at, op.at + op.del]; oldT[op.mut] = text.slice(op.at, op.at + op.del); }
    if (op.role !== "del") { newR[op.mut] = [v2, v2 + op.ins.length]; newT[op.mut] = op.ins; }
    if (op.role === "both" || op.role === "del") { /* deletion consumes v1 text */ }
    out += op.ins;
    cur = op.at + op.del;
  }
  out += text.slice(cur);
  const log: Mutation[] = kinds.map((kind, i) => ({ kind, old: oldR[i]!, new: newR[i]!, oldText: oldT[i] ?? "", newText: newT[i] ?? "" }));
  return { text: out, log };
}

const titleCase = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

/** How the amendment names its target: "Section 2.06", "Article VII" or "Schedule C". */
export type RefForm = "section" | "article" | "schedule";

/** A short amendment that amends one numbered section, Article or Schedule (for reference watches),
 * named with the word the document itself uses. Null when nothing has a number. */
export function amendment(sections: Section[], rng: Rng): { text: string; section: string; form: RefForm } | null {
  const withNumber = sections.filter((s) => s.number);
  const dotted = withNumber.filter((s) => /^\d+\.\d+$/.test(s.number!));
  const pool = dotted.length ? dotted : withNumber;
  if (pool.length === 0) return null; // nothing a reference could name
  const s = rng.pick(pool);
  const num = s.number!;
  const form: RefForm = s.kind === "article" ? "article" : s.kind === "schedule" ? "schedule" : "section";
  const word = form === "article" ? "Article"
    : form === "schedule" ? titleCase(/^(schedule|exhibit|annex|appendix)/i.exec(s.title)?.[1] ?? "Schedule")
    : "Section";
  return {
    section: num,
    form,
    text: [
      "FIRST AMENDMENT",
      `Section 1. Amendment. ${word} ${num} of the Agreement is hereby amended and restated in its entirety as set forth in Annex A.`,
      "Section 2. Effectiveness. This Amendment shall become effective upon execution by the parties.",
    ].join("\n"),
  };
}
