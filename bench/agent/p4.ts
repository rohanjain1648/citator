// P4: update economics on the P2 Irys redline (plan Task 15), on a local Ollama model.
//
// After the business redline of the draft credit agreement and the First Amendment, an agent has
// to learn the deal's new terms. Two ways to do it with the same extractor:
//   full      re-read everything: the whole v2 draft and the amendment, in chunks;
//   targeted  read only what Citator hands back: its worklist passages (each 🔴/🟡 finding's
//             receipt, widened to whole lines) and the documents added since the last check.
// Both runs extract the same six facts and are graded field by field; tokens are Ollama's own
// prompt + completion counts.
//
//   npx tsx bench/agent/p4.ts [--model qwen3:4b]

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backfillBoard } from "../../src/board/backfill.js";
import { makeCtx } from "../../src/board/context.js";
import { registerDocument } from "../../src/board/documents.js";
import { ensureFresh, type FreshnessReport } from "../../src/board/freshness.js";
import { importSwarm } from "../../src/board/swarm-import.js";
import { createBoard, withBoard } from "../../src/store.js";
import type { Blackboard } from "../../src/types.js";
import { applyRedline } from "../irys/redline.js";
import { DRAFT, prepareRoom, SWARM } from "../irys/room.js";
import { chat, ollamaVersion } from "./ollama.js";

const here = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(here, "..", "results");
const AMENDMENT = readFileSync(join(here, "..", "irys", "amendment-1.txt"), "utf-8");
const CHUNK_CHARS = 12_000;

/** The facts the redline and the amendment changed, with what counts as right. */
export const FIELDS = [
  { key: "commitment_fee_rate", ask: "the commitment fee rate (% per annum)", right: /0\.50?\s*%/, was: /0\.375/, source: "at a rate of 0.50% per annum" },
  { key: "soft_call_period", ask: "how long after the Closing Date the soft-call prepayment premium applies", right: /\b(six|6)\b/i, was: /\b(twelve|12)\b/i, source: "six (6) months after the Closing Date" },
  { key: "term_sofr_margin", ask: "the Applicable Rate (margin) for Term Loans that are SOFR Loans", right: /4\.50?\s*%?/, was: /4\.25/, source: "for SOFR Loans, 4.50% per annum" },
  { key: "agency_fee", ask: "the annual agency fee amount payable to the Administrative Agent", right: /150,000|150k|150 thousand/i, was: /$^/, source: "annual agency fee of $150,000" },
  { key: "debt_basket_change", ask: "any change to the general debt basket in Section 6.01 (amount of the increase)", right: /25,000,000|25 million|\$25m/i, was: /$^/, source: "general debt basket set forth therein by $25,000,000" },
  { key: "max_first_lien_net_leverage", ask: "the maximum First Lien Net Leverage Ratio under Section 7.01", right: /5\.25/, was: /$^/, source: "not exceed 5.25 to 1.00" },
] as const;
type Key = (typeof FIELDS)[number]["key"];
type Values = Partial<Record<Key, string | null>>;

const SYSTEM = [
  "You extract deal terms from an excerpt of a credit agreement or of an amendment to it.",
  "Answer with one JSON object with exactly these keys: " + FIELDS.map((f) => f.key).join(", ") + ".",
  "Each value is a short string copied from the excerpt, or null if the excerpt does not state it. Never guess.",
  "",
  ...FIELDS.map((f) => `- ${f.key}: ${f.ask}`),
].join("\n");

/** Every field present, each a short string or null. */
const SCHEMA = {
  type: "object",
  properties: Object.fromEntries(FIELDS.map((f) => [f.key, { anyOf: [{ type: "string", maxLength: 120 }, { type: "null" }] }])),
  required: FIELDS.map((f) => f.key),
};

export function chunk(text: string, size = CHUNK_CHARS): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let j = Math.min(text.length, i + size);
    if (j < text.length) { const nl = text.lastIndexOf("\n", j); if (nl > i + size / 2) j = nl + 1; }
    out.push(text.slice(i, j));
    i = j;
  }
  return out;
}

interface Run { calls: number; prompt_tokens: number; completion_tokens: number; ms: number; values: Values; parse_errors: number }

/** Runs the extractor over each part (amendment parts last); later amendment values override, otherwise the first value found stands. */
async function extract(model: string, parts: { label: string; text: string; amendment: boolean }[]): Promise<Run> {
  const run: Run = { calls: 0, prompt_tokens: 0, completion_tokens: 0, ms: 0, values: {}, parse_errors: 0 };
  const t0 = Date.now();
  for (const p of parts) {
    for (const c of chunk(p.text)) {
      const r = await chat(model, [{ role: "system", content: SYSTEM }, { role: "user", content: `Excerpt from ${p.label}:\n\n${c}` }], { json: SCHEMA, num_ctx: 8192, num_predict: 300 });
      run.calls++;
      run.prompt_tokens += r.prompt_tokens;
      run.completion_tokens += r.completion_tokens;
      let got: Values = {};
      try { got = JSON.parse(r.text); } catch { run.parse_errors++; }
      for (const f of FIELDS) {
        const v = got[f.key];
        if (v === null || v === undefined || String(v).trim() === "" || /^null$/i.test(String(v))) continue;
        if (p.amendment || run.values[f.key] == null) run.values[f.key] = String(v);
      }
    }
  }
  run.ms = Date.now() - t0;
  return run;
}

const grade = (v: Values) => Object.fromEntries(FIELDS.map((f) => {
  const s = v[f.key];
  return [f.key, s == null ? "missing" : f.right.test(s) ? "right" : f.was.test(s) ? "stale" : "wrong"];
})) as Record<Key, "right" | "stale" | "wrong" | "missing">;

/** Line-widened, merged spans of the worklist's receipts in one document. */
function worklistPassages(bb: Blackboard, report: FreshnessReport, docId: string, text: string): string[] {
  const spans: [number, number][] = [];
  for (const w of report.worklist) {
    const e = bb.entries.find((x) => x.id === w.entry_id);
    if (!e?.receipt || e.receipt.doc_id !== docId) continue;
    const a = text.lastIndexOf("\n", Math.max(0, e.receipt.start - 1)) + 1;
    const nl = text.indexOf("\n", e.receipt.end);
    spans.push([a, nl < 0 ? text.length : nl + 1]);
  }
  spans.sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const s of spans) { const last = merged.at(-1); if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]); else merged.push([...s]); }
  return merged.map(([a, b]) => text.slice(a, b));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const model = args.includes("--model") ? args[args.indexOf("--model") + 1] : "qwen3:4b";
  const version = await ollamaVersion();
  if (!version && !args.includes("--render")) throw new Error("No Ollama server at 127.0.0.1:11434: start `ollama serve` first.");

  const root = mkdtempSync(join(tmpdir(), "citator-p4-"));
  try {
    const { docsRel, draftText } = await prepareRoom(root);
    const { bb: imported } = await importSwarm(makeCtx(root, { metadata: {} } as Blackboard), JSON.parse(readFileSync(SWARM, "utf-8")), docsRel, { id: "irys" });
    createBoard(root, imported);
    const board = async <T>(fn: (bb: Blackboard) => Promise<T>): Promise<T> => {
      const r = await withBoard(root, "irys", fn);
      if (!r.found) throw new Error("board irys not found");
      return r.value;
    };
    await board(async (bb) => { const ctx = makeCtx(root, bb); await backfillBoard(ctx, bb); await ensureFresh(ctx, bb); });

    const { text: v2 } = applyRedline(draftText);
    writeFileSync(join(root, docsRel, `${DRAFT}.txt`), v2);
    writeFileSync(join(root, docsRel, "amendment-1.txt"), AMENDMENT);
    const { passages, added, budget } = await board(async (bb) => {
      const ctx = makeCtx(root, bb);
      await registerDocument(ctx, bb, { name: "amendment-1.txt", path: `${docsRel}/amendment-1.txt` });
      const report = await ensureFresh(ctx, bb);
      const draft = bb.documents.find((d) => d.name.startsWith(DRAFT))!;
      return { passages: worklistPassages(bb, report, draft.id, v2), added: report.added_docs, budget: report.budget };
    });

    const targetedText = passages.join("\n...\n");
    const inContext = Object.fromEntries(FIELDS.map((f) => [f.key, (targetedText + AMENDMENT).includes(f.source)])) as Record<Key, boolean>;
    if (args.includes("--render")) {
      // Rebuild the report from the saved run, without calling the model.
      const saved = JSON.parse(readFileSync(join(RESULTS, "p4.json"), "utf-8"));
      saved.targeted.in_context = inContext;
      writeFileSync(join(RESULTS, "p4.json"), JSON.stringify(saved, null, 2) + "\n");
      writeFileSync(join(RESULTS, "p4.md"), markdown(saved));
      console.log(`Wrote ${join(RESULTS, "p4.md")}`);
      return;
    }
    const amendmentPart = { label: "amendment-1.txt (added since the last check)", text: AMENDMENT, amendment: true };
    console.log(`P4 on ${model} (Ollama ${version}): full = ${v2.length.toLocaleString("en-US")} + ${AMENDMENT.length} chars; targeted = ${passages.length} passages, ${passages.join("").length.toLocaleString("en-US")} chars + added ${added.join(", ")}`);
    const full = await extract(model, [{ label: `${DRAFT}.txt`, text: v2, amendment: false }, amendmentPart]);
    console.log(`  full: ${full.calls} calls, ${full.prompt_tokens + full.completion_tokens} tokens, ${full.ms} ms`);
    const targeted = await extract(model, [{ label: `${DRAFT}.txt (changed passages only)`, text: targetedText, amendment: false }, amendmentPart]);
    console.log(`  targeted: ${targeted.calls} calls, ${targeted.prompt_tokens + targeted.completion_tokens} tokens, ${targeted.ms} ms`);

    const result = {
      model, ollama: version ?? "unknown", options: { temperature: 0, seed: 1, num_ctx: 8192, think: false, chunk_chars: CHUNK_CHARS },
      citator_budget: budget,
      full: { ...full, grade: grade(full.values) },
      targeted: { ...targeted, grade: grade(targeted.values), passages: passages.length, added_docs: added, in_context: inContext },
    };
    writeFileSync(join(RESULTS, "p4.json"), JSON.stringify(result, null, 2) + "\n");
    writeFileSync(join(RESULTS, "p4.md"), markdown(result));
    console.log(`Wrote ${join(RESULTS, "p4.md")}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** What the field table says, worked out from it rather than written in advance. */
function reading(r: { full: { grade: Record<Key, string>; values: Values; calls?: number }; targeted: { grade: Record<Key, string>; in_context: Record<Key, boolean> } }): string[] {
  const out: string[] = [];
  const gaps = FIELDS.filter((f) => !r.targeted.in_context[f.key]).map((f) => f.key);
  out.push(gaps.length
    ? `Coverage: the worklist text lacked the current value for ${gaps.join(", ")}. Citator hands back the passages that existing findings cite, so new text that no finding rests on is not in it; that is the price of the token saving, and why \`bb_freshness\` also lists changed and added documents.`
    : "Coverage: every current value was inside the worklist text. The new Section 2.06 (agency fee) came in only because it was inserted inside a passage that existing findings cite; Citator does not look for new text that no finding rests on, so a term added elsewhere would not reach the targeted run.");
  const bothMissed = FIELDS.filter((f) => r.full.grade[f.key] !== "right" && r.targeted.grade[f.key] !== "right" && r.targeted.in_context[f.key]).map((f) => f.key);
  if (bothMissed.length) out.push("", `Model misses: both runs had the text for ${bothMissed.join(", ")} and neither extracted it: a miss by the model or the prompt, not a coverage gap.`);
  const fullOnlyWrong = FIELDS.filter((f) => r.full.grade[f.key] !== "right" && r.targeted.grade[f.key] === "right").map((f) => `${f.key} (${JSON.stringify(r.full.values[f.key] ?? null)})`);
  if (fullOnlyWrong.length) out.push("", `Full re-read errors the targeted run avoided: ${fullOnlyWrong.join(", ")}. The merge keeps the first chunk's answer, so with ${r.full.calls ?? "many"} chunks an early one can win with the wrong thing; here, the defined term (\"Agency Fee\" is now defined in Section 1.01) instead of the amount. Fewer, more relevant chunks leave less room for that.`);
  return out;
}

function markdown(r: { model: string; ollama: string; full: Run & { grade: Record<Key, string> }; targeted: Run & { grade: Record<Key, string>; passages: number; added_docs: string[]; in_context: Record<Key, boolean> }; citator_budget: FreshnessReport["budget"] }): string {
  const tok = (x: Run) => x.prompt_tokens + x.completion_tokens;
  const right = (g: Record<Key, string>) => Object.values(g).filter((v) => v === "right").length;
  const mark = (s: string) => ({ right: "✅ right", stale: "❌ stale", wrong: "❌ wrong", missing: "— missing" })[s] ?? s;
  return [
    "# P4: update economics (local model)",
    "",
    `After the P2 redline of the Irys draft credit agreement and the First Amendment, ${r.model} (Ollama ${r.ollama}, temperature 0, no thinking) extracts the six changed terms twice: from a full re-read, and from only what Citator hands back (${r.targeted.passages} worklist passages, widened to whole lines, plus the added ${r.targeted.added_docs.join(", ")}).`,
    "",
    "| Run | Calls | Tokens (prompt + completion) | Time | Fields right |",
    "|---|---|---|---|---|",
    `| Full re-read | ${r.full.calls} | ${tok(r.full).toLocaleString("en-US")} | ${(r.full.ms / 1000).toFixed(0)} s | ${right(r.full.grade)}/6 |`,
    `| Citator worklist | ${r.targeted.calls} | ${tok(r.targeted).toLocaleString("en-US")} (${((100 * tok(r.targeted)) / tok(r.full)).toFixed(0)}%) | ${(r.targeted.ms / 1000).toFixed(0)} s | ${right(r.targeted.grade)}/6 |`,
    "",
    "| Field | Full re-read | Citator worklist | Current value in the worklist text |",
    "|---|---|---|---|",
    ...FIELDS.map((f) => `| ${f.key} | ${mark(r.full.grade[f.key])}: ${JSON.stringify(r.full.values[f.key] ?? null)} | ${mark(r.targeted.grade[f.key])}: ${JSON.stringify(r.targeted.values[f.key] ?? null)} | ${r.targeted.in_context[f.key] ? "yes" : "**no**"} |`),
    "",
    ...reading(r),
    "",
    `Citator's own estimate of the re-read budget for this change: ${r.citator_budget.passages} passages, ~${r.citator_budget.tokens.toLocaleString("en-US")} of ~${r.citator_budget.full_tokens.toLocaleString("en-US")} tokens (characters / 4).`,
    "",
    "Reproduce: `ollama serve`, `ollama pull " + r.model + "`, then `npx tsx bench/agent/p4.ts --model " + r.model + "`.",
    "",
  ].join("\n");
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("p4.ts")) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
