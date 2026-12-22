// RedlineBench (P1): seeded findings on real agreements, scripted redlines with an exact log,
// and Citator vs baselines B0–B3. Ground truth comes only from the mutation log.
//
//   npx tsx bench/redline/run.ts [--seeds 5] [--corpus DIR] [--n 40] [--derived 10] [--mutations 12]
//
// Default corpus: the pinned Harvey LAB agreements (run bench/harvey/fetch.ts first).

import { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCtx as boardCtx } from "../../src/board/context.js";
import { fromPath, registerDocument } from "../../src/board/documents.js";
import { ensureFresh } from "../../src/board/freshness.js";
import { detectSections } from "../../src/core/sections.js";
import { addEntriesToBb } from "../../src/logic.js";
import { createBoard, withBoard } from "../../src/store.js";
import type { Blackboard } from "../../src/types.js";
import { DEFAULT_CACHE, localPath, manifest } from "../harvey/fetch.js";
import { rng } from "../lib/rng.js";
import { BASELINES, makeCtx } from "./baselines.js";
import { seedDerived, seedFindings, type SeedFinding } from "./findings.js";
import { amendment, mutate, type Mutation } from "./mutate.js";
import { expectedSpan, truthOf, type Truth } from "./truth.js";

const here = dirname(fileURLToPath(import.meta.url));

/** Citator only: trivial-edit findings by edit kind → [findings, flagged red]. */
const trivialKinds: Record<string, [number, number]> = {};

interface Counts {
  must_flag: number; missed: number;
  must_not: number; false_alarm: number;
  trivial: number; trivial_flagged: number;
  derived_pos: number; derived_tp: number; derived_fp: number;
  moved: number; moved_exact: number;
  unaffected: number; unaffected_exact: number;
  amended: number; amended_yellow: number; amended_other: number; amended_other_yellow: number; outside: number; outside_yellow: number;
  pinned: number; findings: number; ms: number;
}
const zero = (): Counts => ({ must_flag: 0, missed: 0, must_not: 0, false_alarm: 0, trivial: 0, trivial_flagged: 0, derived_pos: 0, derived_tp: 0, derived_fp: 0, moved: 0, moved_exact: 0, unaffected: 0, unaffected_exact: 0, amended: 0, amended_yellow: 0, amended_other: 0, amended_other_yellow: 0, outside: 0, outside_yellow: 0, pinned: 0, findings: 0, ms: 0 });
const add = (a: Counts, b: Counts) => { for (const k of Object.keys(a) as (keyof Counts)[]) a[k] += b[k]; };

function score(c: Counts, obs: SeedFinding[], truth: Map<string, Truth>, pred: Map<string, boolean>, derived: { id: string; premises: string[] }[], dpred: Map<string, boolean>) {
  for (const f of obs) {
    const t = truth.get(f.id)!, p = pred.get(f.id)!;
    if (t === "must_flag") { c.must_flag++; if (!p) c.missed++; }
    else if (t === "must_not_flag") { c.must_not++; if (p) c.false_alarm++; }
    else { c.trivial++; if (p) c.trivial_flagged++; }
  }
  for (const d of derived) {
    const t = d.premises.some((p) => truth.get(p) === "must_flag");
    const p = dpred.get(d.id)!;
    if (t) { c.derived_pos++; if (p) c.derived_tp++; } else if (p) c.derived_fp++;
  }
}

async function citatorRun(v1: string, v2: string, obs: SeedFinding[], derived: { id: string; premises: string[]; content: string }[], log: Mutation[], amend: { text: string; section: string; form: string } | null, truth: Map<string, Truth>): Promise<Counts> {
  const c = zero();
  const root = mkdtempSync(join(tmpdir(), "redline-"));
  try {
    writeFileSync(join(root, "doc.txt"), v1);
    const now = new Date().toISOString();
    const bb0: Blackboard = { id: "bench", task: "RedlineBench", iteration: 0, entries: [], signals: [], documents: [], metadata: {}, created_at: now, updated_at: now };
    createBoard(root, bb0);
    const idOf = new Map<string, string>();
    /** Citator's own write-time pin (cleanQuote may trim e.g. an unbalanced trailing quote mark). */
    const pinOf = new Map<string, { start: number; end: number }>();
    await withBoard(root, "bench", async (bb) => {
      const ctx = boardCtx(root, bb);
      await registerDocument(ctx, bb, { name: "doc.txt", path: "doc.txt" });
      const raw = obs.map((f) => ({ content: f.content, confidence: 0.9, source: { document: "doc.txt", evidence: f.quote } }));
      const r1 = await addEntriesToBb(bb, raw, "bench", ctx);
      obs.forEach((f, i) => {
        const e = r1.newEntries[i];
        idOf.set(f.id, e.id);
        pinOf.set(f.id, e.receipt ? { start: e.receipt.start, end: e.receipt.end } : f);
      });
      c.pinned += r1.receipts.filter((r) => r.status === "pinned").length;
      const rawD = derived.map((d) => ({ type: "analysis", content: d.content, confidence: 0.8, derived_from: d.premises.map((p) => idOf.get(p)!) }));
      const r2 = await addEntriesToBb(bb, rawD, "bench", ctx);
      derived.forEach((d, i) => idOf.set(d.id, r2.newEntries[i].id));
    });
    writeFileSync(join(root, "doc.txt"), v2);
    const pred = new Map<string, boolean>(), dpred = new Map<string, boolean>();
    await withBoard(root, "bench", async (bb) => {
      const ctx = boardCtx(root, bb);
      const t0 = performance.now();
      await ensureFresh(ctx, bb);
      c.ms += performance.now() - t0;
      const byId = new Map(bb.entries.map((e) => [e.id, e] as const));
      for (const f of obs) {
        const e = byId.get(idOf.get(f.id)!)!;
        const st = e.freshness?.status;
        pred.set(f.id, st === "changed" || st === "removed");
        const t = truth.get(f.id)!;
        if (t === "trivial") {
          for (const k of new Set(log.filter((m) => m.old[0] < f.end && m.old[1] > f.start && m.kind !== "move").map((m) => m.kind))) {
            const cell = (trivialKinds[k] ??= [0, 0]);
            cell[0]++;
            if (st === "changed" || st === "removed") cell[1]++;
            if (process.env.REDLINE_DEBUG && k === "whitespace" && (st === "changed" || st === "removed")) console.log("WS-FLAG", JSON.stringify({ quote: f.quote, reason: e.freshness?.reason, new_text: e.freshness?.new_text, edits: log.filter((m) => m.old[1] >= f.start - 2 && m.old[0] <= f.end + 2).map((m) => [m.kind, m.old, m.oldText.slice(0, 40), m.newText.slice(0, 40)]) }));
          }
        }
        if (t === "must_flag" && !(st === "changed" || st === "removed")) {
          const edit = log.find((m) => m.old[1] >= f.start - 1 && m.old[0] <= f.end + 1 && m.kind !== "move");
          missLog.push({ quote: f.quote, status: `${st ?? "none"} (${e.freshness?.reason ?? ""})`, edit: edit ? `${edit.kind} [${edit.old[0]}, ${edit.old[1]}) vs quote [${f.start}, ${f.end}): ${JSON.stringify(edit.oldText.slice(-60))} → ${JSON.stringify(edit.newText.slice(0, 60))}` : "?" });
        }
        if (process.env.REDLINE_DEBUG && t === "must_flag" && !(st === "changed" || st === "removed")) {
          console.log("MISSED", JSON.stringify({ quote: f.quote, span: [f.start, f.end], pin: pinOf.get(f.id), st, reason: e.freshness?.reason, near: log.filter((m) => m.old[1] >= f.start - 2 && m.old[0] <= f.end + 2).map((m) => ({ k: m.kind, old: m.old, o: m.oldText.slice(0, 80), n: m.newText.slice(0, 80) })) }, null, 1));
        }
        if (process.env.REDLINE_DEBUG && t === "must_not_flag") {
          const exp = expectedSpan(pinOf.get(f.id)!, log);
          const bad = st === "changed" || st === "removed" || (e.receipt && (e.receipt.start !== exp.start || e.receipt.end !== exp.end));
          if (bad) console.log("MISMATCH", JSON.stringify({ quote: f.quote, st, reason: e.freshness?.reason, got: e.receipt && [e.receipt.start, e.receipt.end], exp, v2at: v2.slice(exp.start, exp.end), near: log.filter((m) => m.old[1] >= f.start - 40 && m.old[0] <= f.end + 40).map((m) => ({ k: m.kind, old: m.old, o: m.oldText.slice(0, 60), n: m.newText.slice(0, 60) })) }, null, 1));
        }
        if (t === "must_not_flag" && (st === "current" || st === "moved") && e.receipt) {
          const exp = expectedSpan(pinOf.get(f.id)!, log);
          const exact = e.receipt.start === exp.start && e.receipt.end === exp.end;
          const isMoved = log.some((m) => m.kind === "move" && f.start >= m.old[0] && f.end <= m.old[1]);
          if (isMoved) { c.moved++; if (exact) c.moved_exact++; }
          c.unaffected++; if (exact) c.unaffected_exact++;
        } else if (t === "must_not_flag" && log.some((m) => m.kind === "move" && f.start >= m.old[0] && f.end <= m.old[1])) {
          c.moved++; // flagged or lost: not exact
          c.unaffected++;
        } else if (t === "must_not_flag") {
          if (process.env.REDLINE_DEBUG) console.log("NOT-CURRENT", JSON.stringify({ st, reason: e.freshness?.reason, quote: f.quote.slice(0, 70) }));
          c.unaffected++;
        }
      }
      for (const d of derived) dpred.set(d.id, byId.get(idOf.get(d.id)!)!.freshness?.status === "suspect");
    });
    score(c, obs, truth, pred, derived, dpred);
    c.findings += obs.length + derived.length;

    // Amendment scenario: a later document amends one section → findings in it turn 🟡.
    // Skipped for documents with no numbered section (nothing a reference could name).
    if (amend) {
    writeFileSync(join(root, "amendment.txt"), amend.text);
    await withBoard(root, "bench", async (bb) => {
      const ctx = boardCtx(root, bb);
      const before = new Map(bb.entries.map((e) => [e.id, e.freshness?.status] as const));
      await registerDocument(ctx, bb, { name: "amendment.txt", path: "amendment.txt" });
      await ensureFresh(ctx, bb);
      const s2 = detectSections(v2);
      for (const f of obs) {
        const e = bb.entries.find((x) => x.id === idOf.get(f.id))!;
        if (!e.receipt || before.get(e.id) !== "current" && before.get(e.id) !== "moved") continue;
        const sec = s2.find((s) => s.start <= e.receipt!.start && e.receipt!.start < s.end && s.number === amend.section);
        const yellow = e.freshness?.status === "suspect";
        if (sec && !yellow && process.env.REDLINE_DEBUG) console.log("AMEND-MISS", amend.section, JSON.stringify({ sec: [sec.number, sec.title, sec.start, sec.end], rs: e.receipt!.start, label: (e.receipt as any).section ?? (e as any).section, fr: e.freshness, q: f.quote.slice(0, 60) }));
        if (sec && amend.form !== "section") { c.amended_other++; if (yellow) c.amended_other_yellow++; }
        else if (sec) { c.amended++; if (yellow) c.amended_yellow++; } else { c.outside++; if (yellow) c.outside_yellow++; }
      }
    });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return c;
}

function baselineRun(b: (typeof BASELINES)[number], v1: string, v2: string, obs: SeedFinding[], derived: { id: string; premises: string[] }[], truth: Map<string, Truth>): Counts {
  const c = zero();
  const ctx = makeCtx(v1, v2);
  const t0 = performance.now();
  const pred = new Map(obs.map((f) => [f.id, b.predict(f, ctx) === "flag"] as const));
  const dpred = new Map(derived.map((d) => [d.id, d.premises.some((p) => pred.get(p))] as const));
  c.ms += performance.now() - t0;
  score(c, obs, truth, pred, derived, dpred);
  c.findings += obs.length + derived.length;
  return c;
}

async function corpus(dir?: string): Promise<{ name: string; text: string }[]> {
  const files: string[] = [];
  if (dir) {
    for (const f of readdirSync(dir)) if (/\.(docx|txt|md|pdf)$/i.test(f)) files.push(join(dir, f));
  } else {
    for (const t of manifest().tasks) for (const n of t.redline) files.push(localPath(DEFAULT_CACHE, t.task, n));
    const missing = files.filter((f) => !existsSync(f));
    if (missing.length) throw new Error(`${missing.length} corpus file(s) missing: run "npx tsx bench/harvey/fetch.ts" first`);
  }
  const out = [];
  for (const f of files) out.push({ name: basename(f), text: (await fromPath(dirname(f), basename(f))).text });
  return out;
}

/** Every must-flag finding Citator did not flag, for the report (all seeds). */
const missLog: { quote: string; status: string; edit: string }[] = [];

const pct = (a: number, b: number) => (b ? (100 * a) / b : NaN);

export function metrics(c: Counts) {
  return {
    missed_stale: pct(c.missed, c.must_flag),
    false_alarm: pct(c.false_alarm, c.must_not),
    trivial_flag: pct(c.trivial_flagged, c.trivial),
    relocation_moved: pct(c.moved_exact, c.moved),
    relocation_all: pct(c.unaffected_exact, c.unaffected),
    prop_precision: pct(c.derived_tp, c.derived_tp + c.derived_fp),
    prop_recall: pct(c.derived_tp, c.derived_pos),
    amend_recall: pct(c.amended_yellow, c.amended),
    amend_false: pct(c.outside_yellow, c.outside),
    amend_other_recall: pct(c.amended_other_yellow, c.amended_other),
    pin_rate: pct(c.pinned, c.must_flag + c.must_not + c.trivial),
    ms_per_1k: (c.ms / Math.max(1, c.findings)) * 1000,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k: string, d: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const seeds = Number(opt("--seeds", "5"));
  const n = Number(opt("--n", "40")), nd = Number(opt("--derived", "10")), nm = Number(opt("--mutations", "12"));
  const corpusDir = args.includes("--corpus") ? resolve(opt("--corpus", "")) : undefined;
  const outDir = resolve(opt("--out", join(here, "..", "results")));
  const docs = await corpus(corpusDir);
  console.log(`RedlineBench: ${docs.length} documents × ${seeds} seeds, ${n} findings + ${nd} derived, ${nm} mutations each`);

  const systems = ["Citator", ...BASELINES.map((b) => b.id)];
  const perSeed: Record<string, Counts[]> = Object.fromEntries(systems.map((s) => [s, []]));
  for (let seed = 1; seed <= seeds; seed++) {
    const totals: Record<string, Counts> = Object.fromEntries(systems.map((s) => [s, zero()]));
    for (const [di, doc] of docs.entries()) {
      const r = rng(seed * 1000 + di);
      const sections = detectSections(doc.text);
      const obs = seedFindings(doc.text, sections, r, n);
      const derived = seedDerived(obs, r, nd);
      const { text: v2, log } = mutate(doc.text, r, sections, nm);
      const amend = amendment(detectSections(v2), r);
      const truth = new Map(obs.map((f) => [f.id, truthOf(f, log)] as const));
      add(totals.Citator, await citatorRun(doc.text, v2, obs, derived, log, amend, truth));
      for (const b of BASELINES) add(totals[b.id], baselineRun(b, doc.text, v2, obs, derived, truth));
    }
    for (const s of systems) perSeed[s].push(totals[s]);
    const m = metrics(totals.Citator);
    console.log(`  seed ${seed}: Citator missed ${m.missed_stale.toFixed(1)}% · false alarms ${m.false_alarm.toFixed(1)}% · relocation ${m.relocation_moved.toFixed(1)}% (${totals.Citator.moved} moved)`);
  }

  const summary: Record<string, Record<string, { mean: number; min: number; max: number }>> = {};
  for (const s of systems) {
    const ms = perSeed[s].map(metrics);
    summary[s] = {};
    for (const k of Object.keys(ms[0]) as (keyof ReturnType<typeof metrics>)[]) {
      const xs = ms.map((m) => m[k]).filter((x) => Number.isFinite(x));
      summary[s][k] = xs.length ? { mean: xs.reduce((a, b) => a + b, 0) / xs.length, min: Math.min(...xs), max: Math.max(...xs) } : { mean: NaN, min: NaN, max: NaN };
    }
  }
  const totalsAll = Object.fromEntries(systems.map((s) => { const t = zero(); perSeed[s].forEach((c) => add(t, c)); return [s, t]; }));
  mkdirSync(outDir, { recursive: true });
  const config = { seeds, findings_per_doc: n, derived_per_doc: nd, mutations_per_doc: nm, documents: docs.map((d) => d.name), corpus: corpusDir ? "local" : `harvey-labs@${manifest().sha}` };
  const tag = opt("--tag", "");
  const base = `${corpusDir ? "redline-local" : "redline"}${tag ? `-${tag}` : ""}`;
  writeFileSync(join(outDir, `${base}.json`), `${JSON.stringify({ config, summary, totals: totalsAll }, null, 2)}\n`);
  writeFileSync(join(outDir, `${base}.md`), renderMd(config, summary, totalsAll));
  console.log(`Wrote ${join(outDir, `${base}.md`)}`);
}

function renderMd(config: Record<string, unknown>, s: Record<string, Record<string, { mean: number; min: number; max: number }>>, totals: Record<string, Counts>): string {
  const f = (x: { mean: number; min: number; max: number } | undefined, digits = 1) =>
    !x || !Number.isFinite(x.mean) ? "—" : x.min === x.max ? `${x.mean.toFixed(digits)}` : `${x.mean.toFixed(digits)} (${x.min.toFixed(digits)}–${x.max.toFixed(digits)})`;
  const names: Record<string, string> = { Citator: "**Citator**", ...Object.fromEntries(BASELINES.map((b) => [b.id, `${b.id} ${b.name}`])) };
  const rows = Object.keys(s).map((k) => `| ${names[k]} | ${f(s[k].missed_stale)} | ${f(s[k].false_alarm)} | ${f(s[k].trivial_flag)} | ${f(s[k].prop_precision)} | ${f(s[k].prop_recall)} | ${k === "Citator" ? f(s[k].relocation_moved) : "n/a"} |`);
  const c = totals.Citator;
  return `# RedlineBench results

Corpus: ${config.corpus} · ${(config.documents as string[]).length} documents · seeds 1–${config.seeds} · ${config.findings_per_doc} findings + ${config.derived_per_doc} derived per document · ${config.mutations_per_doc} scripted edits per document.

Values are mean over seeds (min–max), in %. Lower is better for missed-stale, false alarms and trivial flags; higher for the rest.

| System | Missed-stale ↓ | False alarms ↓ | Trivial-edit flags | Propagation precision ↑ | Propagation recall ↑ | Relocation exact ↑ |
|---|---|---|---|---|---|---|
${rows.join("\n")}

Citator, all seeds pooled: ${c.must_flag} must-flag findings (${c.missed} missed), ${c.must_not} must-not-flag (${c.false_alarm} red), ${c.trivial} trivial-edit (${c.trivial_flagged} flagged), ${c.moved} in moved paragraphs (${c.moved_exact} re-pinned to the exact expected offsets; ${c.unaffected_exact}/${c.unaffected} exact over all unaffected findings). Write-time pin rate ${f(s.Citator.pin_rate)}%.

Trivial edits inside a quote, by kind (findings → flagged 🔴; a finding with several edits counts under each): ${Object.entries(trivialKinds).sort().map(([k, [n, r]]) => `${k} ${n} → ${r}`).join(" · ") || "none"}. Citator flags an edit red whenever the quoted characters no longer appear (ignoring case, quotes/dashes and whitespace), so a transposed-letter typo inside a quote is flagged; derived findings resting on it then turn 🟡, which counts against propagation precision above.

Amendment scenario (a later document amends one section, Article or Schedule, named the way the document names it; reference watch), all seeds pooled: "Section N" references — ${c.amended_yellow}/${c.amended} findings in the amended section turned 🟡; "Article"/"Schedule" references (documents with no numbered sections) — ${c.amended_other_yellow}/${c.amended_other}; findings elsewhere — ${c.outside_yellow}/${c.outside} turned 🟡. The reference watch covers numbered "Section N" references only (spec §6.7); an Article- or Schedule-level amendment needs an explicit \`bb_watch\`.

Missed must-flag findings, all seeds (${missLog.length}): ${missLog.length ? "\n\n" + missLog.map((m) => `- "${m.quote}" — Citator: ${m.status}; edit: ${m.edit}`).join("\n") : "none."}

Runtime: Citator ${f(s.Citator.ms_per_1k, 0)} ms per 1,000 findings for the re-check (one edited document).

## Method

- Findings: verbatim quotes of 6–30 words, stratified across each document and weighted toward sentences with numbers or defined terms; derived findings rest on 2–4 of them.
- Edits: value changes, sentence deletions and insertions, paragraph moves, section renumbering, and trivial edits (case, punctuation, whitespace, transposed letters), logged with exact offsets.
- Ground truth comes only from the edit log: a value change, deletion or renumbering touching a quote or its edge characters must flag it, as must an insertion strictly inside it; a sentence appended right after an unchanged quote, and a moved paragraph, must not; case/punctuation/whitespace/typo edits are reported separately as trivial. A derived finding must turn 🟡 when any premise must flag. The edge rule is deliberately strict: a deletion that ends exactly at a quote's first character counts as must-flag even when every quoted character survives (a deleted "not " right before a quote would change its meaning), and Citator, which checks the quoted characters, does not flag the case where a whole preceding sentence was removed; any such miss is listed below.
- Relocation exactness compares the re-pinned offsets with the offsets predicted by mapping Citator's own write-time pin through the edit log.
- All systems see the same extracted text (each .docx extracted once to text; v1 and v2 are text files). Extraction is tested separately.
- Baselines: B0 never flags; B1 flags everything when the file hash changes; B2 flags when the line at the same index differs; B3 flags when the containing section's hash differs or the section is gone. Baselines propagate a flag to derived findings when any premise is flagged.
- Reproduce: \`npx tsx bench/harvey/fetch.ts && npx tsx bench/redline/run.ts --seeds 5\`.
`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
