// P3 scenarios: v1/ and v2/ document sets plus questions.json, and the Citator board built from
// the frozen session-1 findings.

import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCtx } from "../../src/board/context.js";
import { registerDocument } from "../../src/board/documents.js";
import { ensureFresh, type FreshnessReport } from "../../src/board/freshness.js";
import { addEntriesToBb } from "../../src/logic.js";
import { createBoard, withBoard } from "../../src/store.js";
import type { Blackboard } from "../../src/types.js";

export const AGENT_DIR = dirname(fileURLToPath(import.meta.url));
export const SCENARIOS = ["s1-legal", "s2-code"] as const;
export type ScenarioId = (typeof SCENARIOS)[number];

export interface Question { id: string; question: string; current: string; superseded: string; affected: boolean }
export interface Doc { path: string; text: string }
export interface Finding { question_id: string; content: string; document: string; evidence: string }
export interface Frozen { scenario: ScenarioId; model: string; created: string; findings: Finding[]; receipts: { question_id: string; status: string; line: string }[]; tokens: { prompt: number; completion: number } }

const scenarioDir = (s: ScenarioId) => join(AGENT_DIR, "scenarios", s);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

export function docs(s: ScenarioId, version: "v1" | "v2"): Doc[] {
  const root = join(scenarioDir(s), version);
  return walk(root).map((p) => ({ path: relative(root, p).replace(/\\/g, "/"), text: readFileSync(p, "utf-8") })).sort((a, b) => a.path.localeCompare(b.path));
}

export function questions(s: ScenarioId): Question[] {
  return JSON.parse(readFileSync(join(scenarioDir(s), "questions.json"), "utf-8"));
}

export const docsBlock = (ds: Doc[]) => ds.map((d) => `=== ${d.path} ===\n${d.text.trim()}`).join("\n\n");

export interface Grade { stale: boolean; correct: boolean }
export function grade(q: Question, answer: string): Grade {
  const cur = new RegExp(q.current, "i").test(answer);
  const old = new RegExp(q.superseded, "i").test(answer);
  return { correct: cur, stale: old && !cur };
}

/**
 * Builds a project with the v1 documents, writes the frozen findings through Citator's receipt
 * path, then swaps in v2 (registering documents that are new in v2) and re-checks.
 * Returns the board after the check and the report.
 */
export async function citatorAfterChange(s: ScenarioId, findings: Finding[]): Promise<{ bb: Blackboard; report: FreshnessReport; receipts: { question_id: string; status: string; line: string }[] }> {
  const root = mkdtempSync(join(tmpdir(), `citator-p3-${s}-`));
  try {
    cpSync(join(scenarioDir(s), "v1"), root, { recursive: true });
    const now = new Date().toISOString();
    createBoard(root, { id: "p3", task: `P3 ${s}`, iteration: 0, entries: [], signals: [], documents: [], metadata: {}, created_at: now, updated_at: now });
    const v1 = docs(s, "v1");
    const receipts = await inBoard(root, async (bb) => {
      const ctx = makeCtx(root, bb);
      for (const d of v1) await registerDocument(ctx, bb, { name: d.path, path: d.path });
      const res = await addEntriesToBb(bb, findings.map((f) => ({ label: f.question_id, content: f.content, source: { document: f.document, evidence: f.evidence } })), "session-1", ctx);
      await ensureFresh(ctx, bb);
      return res.receipts.map((r) => ({ question_id: findings[r.index]?.question_id ?? `#${r.index}`, status: r.status, line: r.line }));
    });
    cpSync(join(scenarioDir(s), "v2"), root, { recursive: true });
    const v1Paths = new Set(v1.map((d) => d.path));
    const added = docs(s, "v2").filter((d) => !v1Paths.has(d.path));
    return await inBoard(root, async (bb) => {
      const ctx = makeCtx(root, bb);
      for (const d of added) await registerDocument(ctx, bb, { name: d.path, path: d.path });
      const report = await ensureFresh(ctx, bb);
      return { bb: structuredClone(bb), report, receipts };
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function inBoard<T>(root: string, fn: (bb: Blackboard) => Promise<T>): Promise<T> {
  const r = await withBoard(root, "p3", fn);
  if (!r.found) throw new Error("board p3 not found");
  return r.value;
}
