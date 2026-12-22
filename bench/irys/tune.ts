// P2 step 1: tune bb_backfill's thresholds on Irys's own blackboard (spec §6.12, plan Task 14).
//
// The 227 swarm entries that carry an evidence string are imported with the real pipeline; those
// whose evidence pins in its document give a ground-truth span. Their quotes are then hidden: the
// backfill scorer sees only the entry's claim text (and its cited section, as bb_backfill does).
// Split 50/50 into dev and held-out (seed 1); grid-search τ (min score) and δ (min margin) on dev
// for the best precision at ≥ 50% coverage; report held-out precision and coverage; write the
// chosen defaults into src/core/backfill.ts.
//
//   npx tsx bench/irys/tune.ts [--dry-run]

import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCtx } from "../../src/board/context.js";
import { resolveDocRef } from "../../src/board/documents.js";
import { sectionsOf } from "../../src/board/locator.js";
import { importSwarm } from "../../src/board/swarm-import.js";
import { bestWindow, buildIdf, candidateWindows, type Idf } from "../../src/core/backfill.js";
import { findSection } from "../../src/core/sections.js";
import type { Blackboard } from "../../src/types.js";
import { rng } from "../lib/rng.js";
import { prepareRoom, SWARM } from "./room.js";

const here = dirname(fileURLToPath(import.meta.url));
const TAUS = Array.from({ length: 11 }, (_, i) => +(0.3 + 0.05 * i).toFixed(2));
const DELTAS = Array.from({ length: 11 }, (_, i) => +(0.02 * i).toFixed(2));
const MIN_COVERAGE = 0.5;
/** The spec's pre-tuning defaults (§6.12), kept as the comparison point after tuning rewrites the live ones. */
export const UNTUNED = { tau: 0.55, delta: 0.08 };

/** One hidden-quote trial: the scorer's best window for the claim, and whether it hits the truth. */
export interface Trial { id: string; doc: string; score: number; margin: number; hit: boolean }
export interface Cell { tau: number; delta: number; anchored: number; hits: number; n: number; precision: number; coverage: number }

export function evaluate(trials: Trial[], tau: number, delta: number): Cell {
  const kept = trials.filter((t) => t.score >= tau && t.margin >= delta);
  const hits = kept.filter((t) => t.hit).length;
  return { tau, delta, anchored: kept.length, hits, n: trials.length, precision: kept.length ? hits / kept.length : NaN, coverage: trials.length ? kept.length / trials.length : 0 };
}

/** Best precision with coverage ≥ MIN_COVERAGE; ties → more coverage, then closer to the old defaults. */
export function choose(cells: Cell[]): Cell | undefined {
  const ok = cells.filter((c) => c.coverage >= MIN_COVERAGE && Number.isFinite(c.precision));
  const dist = (c: Cell) => Math.abs(c.tau - UNTUNED.tau) + Math.abs(c.delta - UNTUNED.delta);
  return ok.sort((a, b) => b.precision - a.precision || b.coverage - a.coverage || dist(a) - dist(b))[0];
}

export async function trials(): Promise<{ trials: Trial[]; quoted: number; pinned: number }> {
  const root = mkdtempSync(join(tmpdir(), "citator-irys-tune-"));
  try {
    const { docsRel } = await prepareRoom(root);
    const swarm = JSON.parse(readFileSync(SWARM, "utf-8"));
    const quoted = (swarm.entries as { source?: { evidence?: string } | null }[]).filter((e) => e.source?.evidence?.trim()).length;
    const ctx = makeCtx(root, { metadata: {} } as Blackboard);
    const { bb } = await importSwarm(ctx, swarm, docsRel, { id: "irys-tune" });
    const bctx = makeCtx(root, bb);
    const idfs = new Map<string, Idf>();
    const out: Trial[] = [];
    for (const e of bb.entries) {
      const r = e.receipt;
      if (!r || r.level !== "quote" || !e.source?.evidence?.trim()) continue;
      const doc = await resolveDocRef(bctx, bb, r.doc_id);
      if (!doc) continue;
      let idf = idfs.get(doc.id);
      if (!idf) { idf = buildIdf(candidateWindows(doc.text).map((w) => doc.text.slice(w.start, w.end))); idfs.set(doc.id, idf); }
      const sec = e.source.section.trim() ? findSection(sectionsOf(doc.text), e.source.section) : undefined;
      const best = bestWindow(doc.text, e.content, idf, sec ? { start: sec.start, end: sec.end } : undefined);
      out.push({ id: e.id, doc: doc.name, score: best?.score ?? 0, margin: best?.margin ?? 0, hit: !!best && best.start < r.end && r.start < best.end });
    }
    return { trials: out, quoted, pinned: out.length };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const dry = process.argv.includes("--dry-run");
  const t0 = Date.now();
  const { trials: all, quoted, pinned } = await trials();
  const shuffled = rng(1).shuffle([...all].sort((a, b) => a.id.localeCompare(b.id)));
  const half = Math.ceil(shuffled.length / 2);
  const dev = shuffled.slice(0, half);
  const held = shuffled.slice(half);
  const grid = TAUS.flatMap((tau) => DELTAS.map((delta) => evaluate(dev, tau, delta)));
  const best = choose(grid);
  if (!best) throw new Error("no (τ, δ) reaches 50% coverage on dev");
  const heldBest = evaluate(held, best.tau, best.delta);
  const heldOld = evaluate(held, UNTUNED.tau, UNTUNED.delta);
  const result = {
    swarm_quoted_entries: quoted,
    ground_truth: pinned,
    dev: dev.length,
    held_out: held.length,
    grid: { tau: [TAUS[0], TAUS[TAUS.length - 1], 0.05], delta: [DELTAS[0], DELTAS[DELTAS.length - 1], 0.02], min_coverage: MIN_COVERAGE },
    previous: { tau: UNTUNED.tau, delta: UNTUNED.delta, held_out: heldOld },
    chosen: { tau: best.tau, delta: best.delta, dev: best, held_out: heldBest },
    ms: Date.now() - t0,
  };
  const outDir = join(here, "..", "results");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "irys-tune.json"), `${JSON.stringify(result, null, 2)}\n`);
  const p = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : "—");
  console.log(`ground truth: ${pinned} of ${quoted} quoted entries pin in their document; dev ${dev.length}, held-out ${held.length}`);
  console.log(`chosen τ=${best.tau} δ=${best.delta}: dev precision ${p(best.precision)} (${best.hits}/${best.anchored}), coverage ${p(best.coverage)}`);
  console.log(`held-out: precision ${p(heldBest.precision)} (${heldBest.hits}/${heldBest.anchored}), coverage ${p(heldBest.coverage)} (${heldBest.anchored}/${heldBest.n})`);
  console.log(`untuned defaults τ=${UNTUNED.tau} δ=${UNTUNED.delta} on held-out: precision ${p(heldOld.precision)} (${heldOld.hits}/${heldOld.anchored}), coverage ${p(heldOld.coverage)}`);
  if (!dry) {
    const file = join(here, "..", "..", "src", "core", "backfill.ts");
    const src = readFileSync(file, "utf-8");
    const next = src
      .replace(/export const DEFAULT_TAU = [\d.]+;/, `export const DEFAULT_TAU = ${best.tau};`)
      .replace(/export const DEFAULT_DELTA = [\d.]+;/, `export const DEFAULT_DELTA = ${best.delta};`);
    if (next !== src) { writeFileSync(file, next); console.log("wrote the chosen defaults into src/core/backfill.ts"); }
    else console.log("src/core/backfill.ts already has these defaults");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
