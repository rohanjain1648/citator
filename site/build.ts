// Builds site/data.js for the Citator Playground: every flag in it comes from running the real
// engine (no LLM), not from hand-written fixtures.
//   1. "Northwind credit agreement": the `citator demo` project (six findings, a redline, an amendment).
//   2. "Irys credit-agreement swarm": Irys's own blackboard replayed through import → backfill →
//      a business redline and a First Amendment (same pipeline as bench/irys/run.ts; needs the
//      pinned Harvey corpus: `npx tsx bench/harvey/fetch.ts`).
// Run: npx tsx site/build.ts

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backfillBoard } from "../src/board/backfill.js";
import { makeCtx } from "../src/board/context.js";
import { registerDocument } from "../src/board/documents.js";
import { flagOf } from "../src/board/flags.js";
import { ensureFresh, type FreshnessReport } from "../src/board/freshness.js";
import { formatLocator } from "../src/board/locator.js";
import { importSwarm } from "../src/board/swarm-import.js";
import { DEMO_FIXTURE } from "../src/cli/demo.js";
import { addEntriesToBb } from "../src/logic.js";
import { wordDiffHtml } from "../src/render/worddiff.js";
import { createBoard, withBoard } from "../src/store.js";
import type { Blackboard, Entry, Flag } from "../src/types.js";
import { applyRedline } from "../bench/irys/redline.js";
import { DRAFT, prepareRoom, SWARM } from "../bench/irys/room.js";
import { rng } from "../bench/lib/rng.js";

const here = dirname(fileURLToPath(import.meta.url));

export interface SiteFinding {
  id: string;
  label: string;
  claim: string;
  type: string;
  before: Flag;
  after: Flag;
  status: string;
  reason: string;
  where_before: string;
  where_after: string;
  /** Word diff of the cited passage, escaped HTML with <del>/<ins>; or the edited sentence alone. */
  diff?: string;
  edited?: string;
  /** Premises from this finding back to the flagged root, nearest first. */
  chain: { id: string; label: string; flag: Flag }[];
  /** Order in which the flag turns when the redline is applied (0 = the evidence itself changed). */
  wave: number;
}

export interface Scenario {
  id: string;
  title: string;
  summary: string;
  edits: string[];
  counts_before: Record<Flag, number>;
  counts_after: Record<Flag, number>;
  budget: { passages: number; tokens: number; full_tokens: number };
  shown_note?: string;
  findings: SiteFinding[];
}

type Before = Map<string, { flag: Flag; where: string }>;

const FLAGS: Flag[] = ["green", "blue", "red", "yellow", "grey"];
const flagOfEntry = (e: Entry): Flag => (e.freshness ? flagOf(e.freshness.status) : "grey");
const live = (e: Entry) => e.status === "active" || e.status === "disputed";

function counts(bb: Blackboard): Record<Flag, number> {
  const c = Object.fromEntries(FLAGS.map((f) => [f, 0])) as Record<Flag, number>;
  for (const e of bb.entries) if (live(e)) c[flagOfEntry(e)]++;
  return c;
}

function where(bb: Blackboard, e: Entry, after: boolean): string {
  if (!e.receipt) return "";
  const doc = bb.documents.find((d) => d.id === e.receipt!.doc_id);
  if (!doc) return "";
  const loc = after ? (e.freshness?.new_locator ?? e.receipt.locator) : e.receipt.locator;
  return formatLocator(doc, loc);
}

function snapshotBefore(bb: Blackboard): Before {
  return new Map(bb.entries.filter(live).map((e) => [e.id, { flag: flagOfEntry(e), where: where(bb, e, false) }]));
}

function findings(bb: Blackboard, before: Before, keep: (e: Entry) => boolean): SiteFinding[] {
  const byId = new Map(bb.entries.map((e) => [e.id, e] as const));
  const flagged = (e: Entry | undefined) => !!e && ["red", "yellow", "blue"].includes(flagOfEntry(e));
  const premises = (e: Entry) => (e.derived_from ?? []).map((id) => byId.get(id)).filter((p): p is Entry => flagged(p) && flagOfEntry(p!) !== "blue");
  const waves = new Map<string, number>();
  const wave = (e: Entry, seen = new Set<string>()): number => {
    const known = waves.get(e.id);
    if (known !== undefined) return known;
    if (seen.has(e.id)) return 0;
    seen.add(e.id);
    const ps = flagOfEntry(e) === "yellow" ? premises(e) : [];
    const w = ps.length ? 1 + Math.max(...ps.map((p) => wave(p, seen))) : 0;
    waves.set(e.id, w);
    return w;
  };
  const chain = (e: Entry) => {
    const out: SiteFinding["chain"] = [];
    const seen = new Set([e.id]);
    let cur: Entry | undefined = e;
    while (cur && flagOfEntry(cur) === "yellow") {
      const next: Entry | undefined = premises(cur).find((p) => !seen.has(p.id));
      if (!next) break;
      seen.add(next.id);
      out.push({ id: next.id, label: next.label, flag: flagOfEntry(next) });
      cur = next;
    }
    return out;
  };
  return bb.entries.filter((e) => live(e) && keep(e)).map((e) => {
    const f = e.freshness;
    const after = flagOfEntry(e);
    const old = f?.old_text;
    const neu = f?.new_text;
    return {
      id: e.id,
      label: e.label,
      claim: e.content,
      type: e.type,
      before: before.get(e.id)?.flag ?? "grey",
      after,
      status: f?.status ?? "unanchored",
      reason: f?.reason ?? "",
      where_before: before.get(e.id)?.where ?? "",
      where_after: where(bb, e, true),
      diff: old !== undefined && neu !== undefined ? wordDiffHtml(old, neu) : undefined,
      edited: old === undefined && neu ? neu : undefined,
      chain: chain(e),
      wave: after === "green" || after === "grey" ? 0 : wave(e),
    };
  });
}

const budgetOf = (r: FreshnessReport) => ({ passages: r.budget.passages, tokens: r.budget.tokens, full_tokens: r.budget.full_tokens });

async function inBoard<T>(root: string, id: string, fn: (bb: Blackboard) => Promise<T>): Promise<T> {
  const r = await withBoard(root, id, fn);
  if (!r.found) throw new Error(`board ${id} not found`);
  return r.value;
}

async function demoScenario(): Promise<Scenario> {
  const root = mkdtempSync(join(tmpdir(), "citator-site-demo-"));
  try {
    const { V1, V2, AMENDMENT, FINDINGS } = DEMO_FIXTURE;
    mkdirSync(join(root, "contracts"), { recursive: true });
    writeFileSync(join(root, "contracts", "credit-agreement.txt"), `${V1}\n`);
    const now = new Date().toISOString();
    createBoard(root, { id: "demo", task: "Review the Northwind credit agreement fees and terms", iteration: 0, entries: [], signals: [], documents: [], metadata: {}, created_at: now, updated_at: now });
    const { before, countsBefore } = await inBoard(root, "demo", async (bb) => {
      const ctx = makeCtx(root, bb);
      await registerDocument(ctx, bb, { name: "credit-agreement.txt", path: "contracts/credit-agreement.txt" });
      await addEntriesToBb(bb, structuredClone(FINDINGS), "demo-agent", ctx);
      await ensureFresh(ctx, bb);
      return { before: snapshotBefore(bb), countsBefore: counts(bb) };
    });
    writeFileSync(join(root, "contracts", "credit-agreement.txt"), `${V2}\n`);
    writeFileSync(join(root, "contracts", "first-amendment.txt"), `${AMENDMENT}\n`);
    return await inBoard(root, "demo", async (bb) => {
      const ctx = makeCtx(root, bb);
      await registerDocument(ctx, bb, { name: "first-amendment.txt", path: "contracts/first-amendment.txt" });
      const report = await ensureFresh(ctx, bb);
      return {
        id: "northwind",
        title: "Northwind credit agreement",
        summary: "A fictional credit agreement and six findings an agent recorded from it, two of them calculations built on the others.",
        edits: ["Agency fee $50,000 → $150,000", "Governing-law clause moved from Section 9.05 up to Section 1.02", "A First Amendment amends Section 7.02 (the debt cap)"],
        counts_before: countsBefore,
        counts_after: counts(bb),
        budget: budgetOf(report),
        findings: findings(bb, before, () => true),
      };
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function irysScenario(): Promise<Scenario> {
  const root = mkdtempSync(join(tmpdir(), "citator-site-irys-"));
  try {
    const { docsRel, draftText } = await prepareRoom(root);
    const swarm = JSON.parse(readFileSync(SWARM, "utf-8"));
    const { bb: imported } = await importSwarm(makeCtx(root, { metadata: {} } as Blackboard), swarm, docsRel, { id: "irys" });
    createBoard(root, imported);
    const { before, countsBefore } = await inBoard(root, "irys", async (bb) => {
      const ctx = makeCtx(root, bb);
      await backfillBoard(ctx, bb);
      await ensureFresh(ctx, bb);
      return { before: snapshotBefore(bb), countsBefore: counts(bb) };
    });
    const { text: v2, edits } = applyRedline(draftText);
    writeFileSync(join(root, docsRel, `${DRAFT}.txt`), v2);
    writeFileSync(join(root, docsRel, "amendment-1.txt"), readFileSync(join(here, "..", "bench", "irys", "amendment-1.txt"), "utf-8"));
    return await inBoard(root, "irys", async (bb) => {
      const ctx = makeCtx(root, bb);
      await registerDocument(ctx, bb, { name: "amendment-1.txt", path: `${docsRel}/amendment-1.txt` });
      const report = await ensureFresh(ctx, bb);
      // Every flagged finding, plus a fixed random sample of the unchanged ones for contrast.
      const green = bb.entries.filter((e) => live(e) && flagOfEntry(e) === "green" && e.receipt).map((e) => e.id).sort();
      const sample = new Set(rng(3).shuffle(green).slice(0, 40));
      const keep = (e: Entry) => ["red", "yellow", "blue"].includes(flagOfEntry(e)) || sample.has(e.id);
      const list = findings(bb, before, keep);
      const c = counts(bb);
      return {
        id: "irys",
        title: "Irys credit-agreement swarm",
        summary: "Irys's own swarm blackboard from comparing a draft credit agreement to its commitment letter: 2,400 findings, imported and anchored by Citator, then put through a business redline.",
        edits: [...edits.map((e) => e.label), "A First Amendment amends Sections 6.01 and 7.01"],
        counts_before: countsBefore,
        counts_after: c,
        budget: budgetOf(report),
        shown_note: `Showing all ${c.red + c.yellow + c.blue} findings that changed flag and a random 40 of the ${c.green.toLocaleString("en-US")} still current; ${c.grey} findings without a pinned citation stay grey and are not listed.`,
        findings: list,
      };
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const scenarios = [await demoScenario(), await irysScenario()];
  // A script, not JSON: the page then works opened straight from disk (file://), where fetch() is blocked.
  const out = join(here, "data.js");
  const json = JSON.stringify({ generated: "npx tsx site/build.ts", scenarios }).replace(/</g, "\\u003c");
  writeFileSync(out, `// Generated by \`npx tsx site/build.ts\`; do not edit.\nwindow.CITATOR_DATA = ${json};\n`);
  for (const s of scenarios) console.log(`${s.id}: ${s.findings.length} findings, after ${JSON.stringify(s.counts_after)}`);
  console.log(`Wrote ${out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
