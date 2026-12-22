// P3 changed-facts eval on a local Ollama model (protocol from Stateful Codex #16).
// Usage: npx tsx bench/agent/run.ts [--model qwen3:4b] [--runs 1] [--session1] [--tag name]
//   --runs      repeats per question with seeds 1..n (at temperature 0 the answers are deterministic, so 1 is enough).
//   --session1  re-run session 1 even if bench/agent/frozen/<scenario>.json exists.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { flagOf } from "../../src/board/flags.js";
import { ANSWER_SCHEMA, ANSWER_SYSTEM, answerText, ARMS, context, type Arm } from "./arms.js";
import { chat, ollamaVersion } from "./ollama.js";
import { AGENT_DIR, citatorAfterChange, docs, grade, questions, SCENARIOS, type Frozen, type ScenarioId } from "./scenario.js";
import { session1 } from "./session1.js";

const arg = (name: string, dflt?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? dflt : process.argv[i + 1];
};

interface Answer { scenario: ScenarioId; arm: Arm; run: number; question_id: string; affected: boolean; answer: string; stale: boolean; correct: boolean; prompt_tokens: number }

interface ArmStats { answers: number; correct: number; affected: number; stale: number; affected_correct: number; unaffected: number; unaffected_correct: number; prompt_tokens: number }

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "—");

async function main(): Promise<void> {
  if (process.argv.includes("--render")) {
    // Rebuild the report from the saved answers, without calling the model.
    const base = `agent${arg("tag", "") ? `-${arg("tag", "")}` : ""}`;
    const out = join(AGENT_DIR, "..", "results");
    writeFileSync(join(out, `${base}.md`), render(JSON.parse(readFileSync(join(out, `${base}.json`), "utf-8"))));
    console.log(`Wrote ${join(out, `${base}.md`)}`);
    return;
  }
  const model = arg("model", "qwen3:4b")!;
  const runs = Number(arg("runs", "1"));
  const tag = arg("tag");
  const version = await ollamaVersion();
  if (!version) throw new Error("No Ollama server at 127.0.0.1:11434. Start it with `ollama serve`.");

  const answers: Answer[] = [];
  const perScenario: Record<string, { frozen: Frozen; flags: Record<string, string>; reasons: Record<string, string> }> = {};
  for (const s of SCENARIOS) {
    const path = join(AGENT_DIR, "frozen", `${s}.json`);
    const frozen: Frozen = !process.argv.includes("--session1") && existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : await session1(s, model);
    const { bb } = await citatorAfterChange(s, frozen.findings);
    const flags: Record<string, string> = {};
    const reasons: Record<string, string> = {};
    for (const e of bb.entries) { flags[e.label] = e.freshness ? flagOf(e.freshness.status) : "grey"; reasons[e.label] = e.freshness?.reason ?? ""; }
    perScenario[s] = { frozen, flags, reasons };
    const v2 = docs(s, "v2");
    for (const arm of ARMS) {
      const ctx = context(arm, frozen.findings, bb, v2);
      for (let run = 1; run <= runs; run++) {
        for (const q of questions(s)) {
          const r = await chat(model, [{ role: "system", content: ANSWER_SYSTEM }, { role: "user", content: `${ctx}\n\nQuestion: ${q.question}` }], { seed: run, num_ctx: 8192, json: ANSWER_SCHEMA, num_predict: 120 });
          const answer = answerText(r.text);
          const g = grade(q, answer);
          answers.push({ scenario: s, arm, run, question_id: q.id, affected: q.affected, answer, ...g, prompt_tokens: r.prompt_tokens });
        }
        process.stdout.write(`${s} ${arm} run ${run} done\n`);
      }
    }
  }

  const stats = (filter: (a: Answer) => boolean): ArmStats => {
    const xs = answers.filter(filter);
    return {
      answers: xs.length,
      correct: xs.filter((a) => a.correct).length,
      affected: xs.filter((a) => a.affected).length,
      stale: xs.filter((a) => a.affected && a.stale).length,
      affected_correct: xs.filter((a) => a.affected && a.correct).length,
      unaffected: xs.filter((a) => !a.affected).length,
      unaffected_correct: xs.filter((a) => !a.affected && a.correct).length,
      prompt_tokens: xs.reduce((n, a) => n + a.prompt_tokens, 0),
    };
  };
  const table: Record<string, Record<string, ArmStats>> = {};
  for (const s of [...SCENARIOS, "all"] as const) {
    table[s] = {};
    for (const arm of ARMS) table[s][arm] = stats((a) => a.arm === arm && (s === "all" || a.scenario === s));
  }

  const result = { model, ollama: version, runs, temperature: 0, seeds: Array.from({ length: runs }, (_, i) => i + 1), scenarios: perScenario, table, answers };
  const out = join(AGENT_DIR, "..", "results");
  mkdirSync(out, { recursive: true });
  const base = `agent${tag ? `-${tag}` : ""}`;
  writeFileSync(join(out, `${base}.json`), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(out, `${base}.md`), render(result));
  console.log(`Wrote bench/results/${base}.{json,md}`);
}

function render(r: { model: string; ollama: string; runs: number; scenarios: Record<string, { frozen: Frozen; flags: Record<string, string>; reasons: Record<string, string> }>; table: Record<string, Record<string, ArmStats>>; answers: Answer[] }): string {
  const L: string[] = [];
  L.push("# Changed-facts eval (P3)", "");
  L.push(`Model: ${r.model} on local Ollama ${r.ollama}; temperature 0, ${r.runs === 1 ? "seed 1" : `seeds 1–${r.runs}`}, no thinking, JSON-constrained answers; one call per question. Session-1 findings are written once by the same model through Citator's receipt path and frozen; every arm sees the same findings. Protocol: Stateful Codex #16.`, "");
  L.push("Arms: **A0** current documents only; **A1** earlier notes only; **A2** earlier notes with Citator's flags (changed findings show the new wording, suspect ones the reason); **A3** earlier notes plus the current documents.", "");
  L.push("A **stale assertion** is an answer to an affected question that states the superseded value and not the current one. Accuracy counts answers that state the current value.", "");
  for (const s of [...SCENARIOS, "all"]) {
    L.push(`## ${s === "all" ? "Both scenarios" : s}`, "");
    L.push("| Arm | Stale assertions ↓ (affected) | Accuracy, affected | Accuracy, unaffected | Accuracy, all | Input tokens per question |", "|---|---|---|---|---|---|");
    for (const arm of ARMS) {
      const t = r.table[s][arm];
      L.push(`| ${arm} | ${pct(t.stale, t.affected)} (${t.stale}/${t.affected}) | ${pct(t.affected_correct, t.affected)} | ${pct(t.unaffected_correct, t.unaffected)} | ${pct(t.correct, t.answers)} | ${t.answers ? Math.round(t.prompt_tokens / t.answers).toLocaleString("en-US") : "—"} |`);
    }
    L.push("");
    if (s !== "all") {
      const sc = r.scenarios[s];
      const pinned = sc.frozen.receipts.filter((x) => x.status === "pinned").length;
      L.push(`Session 1: ${sc.frozen.findings.length} findings written, ${pinned} pinned to a verbatim quote at write time. Citator flags after the change: ${Object.entries(sc.flags).map(([q, f]) => `${q} ${f}`).join(", ")}.`, "");
    }
  }
  const all = r.table.all;
  const met = all.A2.stale <= Math.max(1, Math.round(0.05 * all.A2.affected)) && all.A1.stale > all.A2.stale;
  L.push("## Against the target", "");
  L.push(`Spec target: A2 stale assertions near 0 against high for A1, with A0-level accuracy at a fraction of A0's tokens. Measured: A2 ${pct(all.A2.stale, all.A2.affected)} stale (${all.A2.stale}/${all.A2.affected}) against A1 ${pct(all.A1.stale, all.A1.affected)}; accuracy A2 ${pct(all.A2.correct, all.A2.answers)} against A0 ${pct(all.A0.correct, all.A0.answers)}, at ${pct(all.A2.prompt_tokens, all.A0.prompt_tokens)} of A0's input tokens. **Target ${met ? "met" : "not met"}.**`, "");
  const a2stale = r.answers.filter((x) => x.run === 1 && x.arm === "A2" && x.stale);
  if (a2stale.length) {
    L.push("Where A2 still stated a superseded value, and what Citator showed for that finding:", "");
    for (const a of a2stale) {
      const sc = r.scenarios[a.scenario];
      const rec = sc.frozen.receipts.find((x) => x.question_id === a.question_id);
      const reason = sc.reasons[a.question_id];
      L.push(`- ${a.scenario} ${a.question_id}: flag ${sc.flags[a.question_id]}${reason ? ` (${reason})` : ""}; write-time receipt: ${rec?.line ?? "none"}.`);
    }
    L.push("");
  }
  L.push("Citation accuracy (a spec metric) is not graded here: answers are single sentences without citations.", "");
  L.push("## Failures", "", "Every answer graded stale or wrong, by arm (first run only; later runs at temperature 0 are near-identical).", "");
  for (const a of r.answers.filter((x) => x.run === 1 && (x.stale || !x.correct))) {
    L.push(`- ${a.scenario} ${a.arm} ${a.question_id}${a.affected ? " (affected)" : ""}: ${a.stale ? "stale" : "wrong"}: "${a.answer.replace(/\s+/g, " ").slice(0, 160)}"`);
  }
  L.push("", "Reproduce: `ollama pull qwen3:4b && npx tsx bench/agent/run.ts --model qwen3:4b`.", "");
  return L.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
