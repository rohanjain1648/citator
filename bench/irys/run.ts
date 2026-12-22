// P2: replay Irys's own credit-agreement blackboard through Citator (plan Task 14).
//
//   import (2,400 swarm entries) → bb_backfill (tuned defaults) → baseline check →
//   business redline of the draft credit agreement + a First Amendment → re-check.
//
// Reports flag counts, the re-read budget, runtime, and a 30-item random sample of the 🔴/🟡
// findings that the builder labels by hand (TP: the finding really needs re-checking after the
// change; FP: it does not), saved in bench/irys/review.json. Also audits the swarm's own
// evidence strings that do not appear in their cited document, on a 20-item hand-labelled sample.
//
//   npx tsx bench/harvey/fetch.ts && npx tsx bench/irys/tune.ts && npx tsx bench/irys/run.ts

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backfillBoard } from "../../src/board/backfill.js";
import { makeCtx } from "../../src/board/context.js";
import { registerDocument, resolveDocRef } from "../../src/board/documents.js";
import { flagOf } from "../../src/board/flags.js";
import { ensureFresh, type FreshnessReport } from "../../src/board/freshness.js";
import { importSwarm } from "../../src/board/swarm-import.js";
import { findQuote } from "../../src/core/anchor.js";
import { DEFAULT_DELTA, DEFAULT_TAU } from "../../src/core/backfill.js";
import { createBoard, withBoard } from "../../src/store.js";
import type { Blackboard, Entry } from "../../src/types.js";
import { manifest } from "../harvey/fetch.js";
import { rng } from "../lib/rng.js";
import { applyRedline } from "./redline.js";
import { DRAFT, prepareRoom, SWARM } from "./room.js";

const here = dirname(fileURLToPath(import.meta.url));
const REVIEW = join(here, "review.json");
const SAMPLE = 30;
const AUDIT = 20;

export interface Review {
  /** cause (TPs only): "shown" if the reason Citator shows names the change that matters, "other" if it names an unrelated one. */
  flagged: Record<string, { label: "TP" | "FP"; note: string; cause?: "shown" | "other" }>;
  unverified: Record<string, { label: "paraphrase" | "contradicts" | "absent"; note: string }>;
}

type Flagged = { entry_id: string; flag: string; status: string; type: string; claim: string; reason: string; old_text?: string; new_text?: string; locator?: string; via_backfill: boolean };
type Unverified = { entry_id: string; document: string; evidence: string; claim: string; closest?: string; closest_score?: number };

const counts = (bb: Blackboard) => {
  const c: Record<string, number> = { green: 0, blue: 0, red: 0, yellow: 0, grey: 0 };
  for (const e of bb.entries) if (e.status === "active" || e.status === "disputed") c[e.freshness ? flagOf(e.freshness.status) : "grey"]++;
  return c;
};

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "citator-irys-"));
  const board = async <T>(fn: (bb: Blackboard) => Promise<T>): Promise<T> => {
    const r = await withBoard(root, "irys", fn);
    if (!r.found) throw new Error("board irys not found");
    return r.value;
  };
  const t0 = Date.now();
  try {
    const { docsRel, draftText } = await prepareRoom(root);
    const swarm = JSON.parse(readFileSync(SWARM, "utf-8"));

    // 1. Import.
    const tImport = Date.now();
    const { bb: imported, stats } = await importSwarm(makeCtx(root, { metadata: {} } as Blackboard), swarm, docsRel, { id: "irys" });
    createBoard(root, imported);
    const importMs = Date.now() - tImport;

    // 2. Backfill + baseline check, and the audit of evidence that did not pin.
    const tBackfill = Date.now();
    const { backfill, baseline, unverified, viaBackfill } = await board(async (bb) => {
      const ctx = makeCtx(root, bb);
      const backfill = await backfillBoard(ctx, bb);
      const baseline = await ensureFresh(ctx, bb);
      const unverified: Unverified[] = [];
      for (const e of bb.entries) {
        if (e.receipt !== null || !e.source?.evidence?.trim()) continue;
        const doc = await resolveDocRef(ctx, bb, e.source.document);
        const near = doc ? findQuote(doc.text, e.source.evidence) : undefined;
        const closest = near && !near.found ? near.closest : undefined;
        unverified.push({ entry_id: e.id, document: e.source.document, evidence: e.source.evidence, claim: e.content, closest: closest?.text, closest_score: closest?.score });
      }
      const viaBackfill = new Set(bb.entries.filter((e) => e.receipt?.method === "backfill").map((e) => e.id));
      return { backfill, baseline, unverified, viaBackfill };
    });
    const backfillMs = Date.now() - tBackfill;
    const baselineCounts = await board(async (bb) => counts(bb));

    // 3. The redline and the amendment.
    const { text: v2, edits } = applyRedline(draftText);
    writeFileSync(join(root, docsRel, `${DRAFT}.txt`), v2);
    writeFileSync(join(root, docsRel, "amendment-1.txt"), readFileSync(join(here, "amendment-1.txt"), "utf-8"));

    // 4. Re-check.
    const tCheck = Date.now();
    const { report, after, flagged } = await board(async (bb) => {
      const ctx = makeCtx(root, bb);
      await registerDocument(ctx, bb, { name: "amendment-1.txt", path: `${docsRel}/amendment-1.txt` });
      const report: FreshnessReport = await ensureFresh(ctx, bb);
      const work = new Map(report.worklist.map((w) => [w.entry_id, w] as const));
      const flagged: Flagged[] = bb.entries
        .filter((e: Entry) => e.freshness && ["red", "yellow"].includes(flagOf(e.freshness.status)))
        .map((e) => {
          const w = work.get(e.id);
          return { entry_id: e.id, flag: flagOf(e.freshness!.status), status: e.freshness!.status, type: e.type, claim: e.content, reason: e.freshness!.reason ?? "", old_text: w?.old_text, new_text: w?.new_text, locator: w?.locator, via_backfill: viaBackfill.has(e.id) };
        });
      return { report, after: counts(bb), flagged };
    });
    const checkMs = Date.now() - tCheck;

    // 5. Samples for hand review.
    const byId = (a: { entry_id: string }, b: { entry_id: string }) => a.entry_id.localeCompare(b.entry_id, "en", { numeric: true });
    const sample = rng(1).shuffle([...flagged].sort(byId)).slice(0, SAMPLE).sort(byId);
    const audit = rng(2).shuffle([...unverified].sort(byId)).slice(0, AUDIT).sort(byId);
    const review: Review = existsSync(REVIEW) ? JSON.parse(readFileSync(REVIEW, "utf-8")) : { flagged: {}, unverified: {} };
    const labelled = sample.filter((s) => review.flagged[s.entry_id]);
    const tp = labelled.filter((s) => review.flagged[s.entry_id].label === "TP").length;
    const tpShown = labelled.filter((s) => review.flagged[s.entry_id].label === "TP" && review.flagged[s.entry_id].cause === "shown").length;
    const auditLabelled = audit.filter((a) => review.unverified[a.entry_id]);
    const auditTally: Record<string, number> = {};
    for (const a of auditLabelled) auditTally[review.unverified[a.entry_id].label] = (auditTally[review.unverified[a.entry_id].label] ?? 0) + 1;

    const tune = existsSync(join(here, "..", "results", "irys-tune.json")) ? JSON.parse(readFileSync(join(here, "..", "results", "irys-tune.json"), "utf-8")) : undefined;
    const result = {
      corpus: `harvey-labs@${manifest().sha} (compare-credit-agreement-to-commitment-letter) + Irys swarm blackboard_iter_12_final.json`,
      import: { ...stats, warnings: stats.warnings },
      tune,
      backfill: { tau: DEFAULT_TAU, delta: DEFAULT_DELTA, anchored: backfill.anchored, skipped: backfill.skipped },
      baseline: { counts: baselineCounts },
      redline: edits,
      after: { counts: after, report_counts: report.counts, budget: report.budget, changed_docs: report.changed_docs.map((d) => d.name), added_docs: report.added_docs },
      sample: { size: sample.length, labelled: labelled.length, tp, tp_cause_shown: tpShown, items: sample.map((s) => ({ ...s, review: review.flagged[s.entry_id] })) },
      unverified_audit: { total: unverified.length, size: audit.length, labelled: auditLabelled.length, tally: auditTally, items: audit.map((a) => ({ ...a, review: review.unverified[a.entry_id] })) },
      runtime_ms: { import: importMs, backfill_and_baseline: backfillMs, recheck: checkMs, total: Date.now() - t0 },
    };
    const outDir = join(here, "..", "results");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "irys.json"), `${JSON.stringify(result, null, 2)}\n`);
    writeFileSync(join(outDir, "irys.md"), renderMd(result));
    console.log(`import: ${stats.entries} entries, ${stats.quote_receipts} quote receipts, ${stats.unverified} unverified evidence, ${stats.unanchored} unanchored`);
    console.log(`backfill (τ=${DEFAULT_TAU}, δ=${DEFAULT_DELTA}): ${backfill.anchored} anchored, ${backfill.skipped} left unanchored`);
    console.log(`baseline: ${JSON.stringify(baselineCounts)}`);
    console.log(`after redline + amendment: ${JSON.stringify(after)} · budget ${report.budget.passages} passages, ~${report.budget.tokens} of ~${report.budget.full_tokens} tokens · re-check ${checkMs} ms`);
    console.log(`sample: ${labelled.length}/${sample.length} labelled, ${tp} TP · unverified audit: ${auditLabelled.length}/${audit.length} labelled ${JSON.stringify(auditTally)}`);
    console.log(`Wrote ${join(outDir, "irys.md")}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "—");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function renderMd(r: any): string {
  const c = r.after.counts;
  const b = r.after.budget;
  const t = r.tune;
  const red = c.red, yellow = c.yellow;
  const lines = [
    "# Irys credit-agreement replay",
    "",
    `Corpus: ${r.corpus}. The draft credit agreement is used as its extracted text (${DRAFT}.txt) so the redline can be applied as exact text edits; the other four inputs are the original files.`,
    "",
    "## Import",
    "",
    `${r.import.entries} swarm entries imported. ${r.import.quote_receipts} got a quote receipt from their evidence string; ${r.import.unverified} carry an evidence string that Citator could not find in the cited document (⚪ unverified); ${r.import.unanchored} cite a document or section but carry no evidence. Warnings: ${r.import.warnings.length}.`,
    "",
    `Audit of the unverified evidence, hand-labelled random sample (${r.unverified_audit.labelled}/${r.unverified_audit.size} of ${r.unverified_audit.total}): ${Object.entries(r.unverified_audit.tally).map(([k, v]) => `${k} ${v}`).join(" · ") || "not labelled yet"}. *paraphrase*: the evidence restates the document correctly in other words; *contradicts*: it states a value or term that differs from the cited document; *absent*: nothing in the cited document corresponds to it (a note, a summary, or a different document).`,
    "",
    "## Backfill",
    "",
    t
      ? `Thresholds tuned on the swarm's own quoted entries: ${t.ground_truth} of ${t.swarm_quoted_entries} evidence strings pin in their document and serve as ground truth; the quote is hidden and the scorer sees only the entry's claim. Dev ${t.dev} / held-out ${t.held_out} (seed 1). Grid τ ${t.grid.tau[0]}–${t.grid.tau[1]}, δ ${t.grid.delta[0]}–${t.grid.delta[1]}; best dev precision at ≥ ${100 * t.grid.min_coverage}% coverage: τ = ${t.chosen.tau}, δ = ${t.chosen.delta} (dev ${pct(t.chosen.dev.hits, t.chosen.dev.anchored)} precision, ${pct(t.chosen.dev.anchored, t.chosen.dev.n)} coverage). **Held-out: ${pct(t.chosen.held_out.hits, t.chosen.held_out.anchored)} precision (${t.chosen.held_out.hits}/${t.chosen.held_out.anchored}) at ${pct(t.chosen.held_out.anchored, t.chosen.held_out.n)} coverage (${t.chosen.held_out.anchored}/${t.chosen.held_out.n}).** The previous defaults (τ = ${t.previous.tau}, δ = ${t.previous.delta}) score ${pct(t.previous.held_out.hits, t.previous.held_out.anchored)} (${t.previous.held_out.hits}/${t.previous.held_out.anchored}) at ${pct(t.previous.held_out.anchored, t.previous.held_out.n)} coverage on the same held-out set: with ${t.held_out} held-out items the two are not distinguishable. A hit means the chosen sentence overlaps the evidence span; a claim supported equally well by another passage counts as a miss.`
      : "Thresholds: not tuned (run bench/irys/tune.ts).",
    "",
    `Applied to the ${r.import.unanchored} entries without evidence: ${r.backfill.anchored} anchored, ${r.backfill.skipped} left unanchored (⚪) because no sentence cleared τ or another passage scored within δ.`,
    "",
    "## Redline",
    "",
    ...r.redline.map((e: { label: string }) => `- ${e.label}`),
    "- `amendment-1.txt` added: a First Amendment amending Sections 6.01 and 7.01.",
    "",
    "## After the redline",
    "",
    "| | 🟢 current | 🔵 moved | 🔴 changed/removed | 🟡 suspect | ⚪ unverified/unanchored |",
    "|---|---|---|---|---|---|",
    `| Before | ${r.baseline.counts.green} | ${r.baseline.counts.blue} | ${r.baseline.counts.red} | ${r.baseline.counts.yellow} | ${r.baseline.counts.grey} |`,
    `| After | ${c.green} | ${c.blue} | ${red} | ${yellow} | ${c.grey} |`,
    "",
    `${red + yellow} findings to re-check (${red} 🔴, ${yellow} 🟡). Re-read budget: ${b.passages} passage(s) in ${b.docs} document(s), ~${b.tokens.toLocaleString("en-US")} tokens, versus ~${b.full_tokens.toLocaleString("en-US")} tokens to re-read the data room (${pct(b.tokens, b.full_tokens)}).`,
    "",
    `Sampled precision of the flags, hand-labelled (${r.sample.labelled}/${r.sample.size} labelled, random sample of the ${red + yellow} 🔴/🟡 findings, seed 1): **${pct(r.sample.tp, r.sample.labelled)} (${r.sample.tp}/${r.sample.labelled})**; for ${r.sample.tp_cause_shown ?? 0} of the ${r.sample.tp} true positives the reason shown names the change that matters, for the others it names an unrelated change in the same section or premise chain. TP: a careful reviewer has to re-check whether the finding still holds after the change; FP: the change cannot affect it (an unrelated part of a long section or schedule, or a premise that changed in a part the finding does not use). Labels and notes: \`bench/irys/review.json\`.`,
    "",
    `Runtime: import ${r.runtime_ms.import} ms · backfill and baseline ${r.runtime_ms.backfill_and_baseline} ms · re-check after the redline ${r.runtime_ms.recheck} ms.`,
    "",
    "### Sample",
    "",
    "| Entry | Flag | Claim | Why flagged | Label |",
    "|---|---|---|---|---|",
    ...r.sample.items.map((s: Flagged & { review?: { label: string; note: string } }) => `| ${s.entry_id} | ${s.flag === "red" ? "🔴" : "🟡"} | ${cell(s.claim, 110)} | ${cell(s.reason, 140)} | ${s.review ? `${s.review.label}: ${cell(s.review.note, 100)}` : "—"} |`),
    "",
    "### Unverified evidence, audit sample",
    "",
    "| Entry | Document | Evidence | Label |",
    "|---|---|---|---|",
    ...r.unverified_audit.items.map((a: { entry_id: string; document: string; evidence: string; review?: { label: string; note: string } }) => `| ${a.entry_id} | ${a.document} | ${cell(a.evidence, 120)} | ${a.review ? `${a.review.label}: ${cell(a.review.note, 110)}` : "—"} |`),
    "",
    "Reproduce: `npx tsx bench/harvey/fetch.ts && npx tsx bench/irys/tune.ts && npx tsx bench/irys/run.ts`.",
    "",
  ];
  return lines.join("\n");
}

const cell = (s: string, n: number) => {
  const one = s.replace(/\s+/g, " ").replace(/\|/g, "\\|");
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
