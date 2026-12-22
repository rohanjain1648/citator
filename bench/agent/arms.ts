// P3 arms: the same question, the same frozen session-1 findings, four ways of presenting context.
//   A0 re-read only: the current (v2) documents, no memory.
//   A1 vanilla memory: the session-1 findings as written.
//   A2 Citator memory: the findings with Citator's flags, and for changed or suspect findings the
//      changed passage (new wording) or the reason (e.g. the amending sentence).
//   A3 vanilla memory plus the current documents: does stale memory override fresh text?

import { flagOf } from "../../src/board/flags.js";
import type { Blackboard } from "../../src/types.js";
import { docsBlock, type Doc, type Finding } from "./scenario.js";

export const ARMS = ["A0", "A1", "A2", "A3"] as const;
export type Arm = (typeof ARMS)[number];

export const ANSWER_SYSTEM = 'Answer the question in one short sentence that states the specific value. Use only the information provided. Reply with JSON: {"answer": "<one short sentence>"}.';

/** The reply schema: one answer string, short enough that it cannot carry a chain of reasoning. */
export const ANSWER_SCHEMA = { type: "object", properties: { answer: { type: "string", maxLength: 240 } }, required: ["answer"] };

/** The answer sentence from a JSON reply (the raw text if it is not JSON). */
export const answerText = (raw: string): string => { try { const a = JSON.parse(raw)?.answer; return typeof a === "string" ? a : raw; } catch { return raw; } };

const notes = (fs: Finding[]) => fs.map((f) => `- [${f.question_id}] ${f.content} (source: ${f.document})`).join("\n");

function citatorNotes(fs: Finding[], bb: Blackboard): string {
  const byLabel = new Map(bb.entries.map((e) => [e.label, e] as const));
  return fs.map((f) => {
    const e = byLabel.get(f.question_id);
    const fr = e?.freshness;
    const flag = fr ? flagOf(fr.status) : "grey";
    const head = `- [${f.question_id}] ${f.content} (source: ${f.document})`;
    if (flag === "green") return `${head}\n  Status: current (its cited text is unchanged).`;
    if (flag === "blue") return `${head}\n  Status: current (its cited text moved but is unchanged).`;
    if (flag === "red") return `${head}\n  Status: CHANGED. This note is out of date. The cited text now reads: "${(fr?.new_text ?? "").trim() || "(deleted)"}"`;
    if (flag === "yellow") return `${head}\n  Status: SUSPECT. This note may be out of date: ${fr?.reason ?? ""}`;
    return `${head}\n  Status: not verified (its evidence was not found in the document).`;
  }).join("\n");
}

export function context(arm: Arm, fs: Finding[], bb: Blackboard, v2: Doc[]): string {
  switch (arm) {
    case "A0": return `Current documents:\n\n${docsBlock(v2)}`;
    case "A1": return `Notes from an earlier session:\n${notes(fs)}`;
    case "A2": return `Notes from an earlier session, re-checked against the current documents:\n${citatorNotes(fs, bb)}`;
    case "A3": return `Notes from an earlier session:\n${notes(fs)}\n\nCurrent documents:\n\n${docsBlock(v2)}`;
  }
}
