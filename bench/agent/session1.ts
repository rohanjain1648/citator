// P3 session 1: the model reads the v1 documents and records one finding per question, with a
// verbatim evidence quote, through Citator's receipt path. The findings are frozen to
// bench/agent/frozen/<scenario>.json and shared by every arm, so the only variable in session 2
// is how memory is presented.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chat } from "./ollama.js";
import { AGENT_DIR, citatorAfterChange, docs, docsBlock, questions, type Finding, type Frozen, type ScenarioId } from "./scenario.js";

const SYSTEM = [
  "You are an analyst taking notes on documents for later use.",
  "For each question, write one finding that answers it from the documents, the document path it comes from, and an evidence quote.",
  "The evidence must be copied character for character from that document: one contiguous phrase or sentence, no ellipses, no paraphrase.",
  'Reply with JSON only: {"findings": [{"question_id": "q1", "finding": "...", "document": "path", "evidence": "..."}]}.',
].join(" ");

export async function session1(s: ScenarioId, model: string): Promise<Frozen> {
  const qs = questions(s);
  const user = `${docsBlock(docs(s, "v1"))}\n\nQuestions:\n${qs.map((q) => `${q.id}: ${q.question}`).join("\n")}`;
  const r = await chat(model, [{ role: "system", content: SYSTEM }, { role: "user", content: user }], { json: true, num_ctx: 8192, seed: 1 });
  let parsed: { findings?: { question_id?: string; finding?: string; document?: string; evidence?: string }[] } = {};
  try { parsed = JSON.parse(r.text); } catch { /* recorded below as zero findings */ }
  const byQ = new Map((parsed.findings ?? []).map((f) => [String(f.question_id ?? ""), f] as const));
  const findings: Finding[] = qs.map((q) => {
    const f = byQ.get(q.id);
    return { question_id: q.id, content: String(f?.finding ?? ""), document: String(f?.document ?? ""), evidence: String(f?.evidence ?? "") };
  }).filter((f) => f.content.trim());
  const { receipts } = await citatorAfterChange(s, findings);
  const frozen: Frozen = { scenario: s, model, created: new Date().toISOString(), findings, receipts, tokens: { prompt: r.prompt_tokens, completion: r.completion_tokens } };
  const dir = join(AGENT_DIR, "frozen");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${s}.json`), `${JSON.stringify(frozen, null, 2)}\n`);
  return frozen;
}
