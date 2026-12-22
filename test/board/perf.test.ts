import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { makeCtx } from "../../src/board/context.js";
import { registerDocument } from "../../src/board/documents.js";
import { ensureFresh } from "../../src/board/freshness.js";
import { addEntriesToBb } from "../../src/logic.js";
import { emptyBoard } from "../helpers/board.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

/** CPU milliseconds used by this process (user + system): unlike wall time, not inflated by other test workers. */
const cpuMs = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

let p: TmpProject;

describe("ensureFresh performance", () => {
afterEach(() => p?.cleanup());

test("2,000 receipts on a 300 KB doc, one edit → ensureFresh < 3000 ms; unchanged pass < 300 ms", async () => {
  const lines = Array.from({ length: 2900 }, (_, i) => `Section ${i + 1}.01 Clause ${i + 1}. The party shall pay a fee of $${(i + 1) * 1000} within ${i % 30 + 1} days of notice number ${i}.`);
  const text = lines.join("\n");
  expect(text.length).toBeGreaterThan(295_000);
  p = tmpProject({ "big.txt": text });
  const bb = emptyBoard();
  const ctx = makeCtx(p.root, bb);
  await registerDocument(ctx, bb, { name: "big.txt", path: "big.txt" });
  const entries = Array.from({ length: 2000 }, (_, i) => ({ content: `fee ${i}`, source: { document: "doc_1", evidence: `a fee of $${(i + 1) * 1000} within ${i % 30 + 1} days of notice number ${i}` } }));
  await addEntriesToBb(bb, entries, "a", ctx);
  expect(bb.entries.filter((e) => e.receipt).length).toBe(2000);
  await ensureFresh(ctx, bb);

  writeFileSync(join(p.root, "big.txt"), text.replace("a fee of $500000 within", "a fee of $550000 within"));
  let t = cpuMs();
  const r = await ensureFresh(ctx, bb);
  const edited = cpuMs() - t;
  expect(r.counts.red).toBe(1);
  expect(edited).toBeLessThan(3000);

  // An unchanged pass re-extracts and re-verifies nothing (deterministic), and its intrinsic cost
  // (best of five, so a GC pause or a contended core under parallel workers is not counted) fits the budget.
  let unchanged = Infinity;
  for (let k = 0; k < 5; k++) {
    t = cpuMs();
    const again = await ensureFresh(ctx, bb);
    unchanged = Math.min(unchanged, cpuMs() - t);
    expect(again.work).toEqual({ extracted: 0, verified: 0 });
  }
  expect(unchanged).toBeLessThan(300);
}, 60_000);

test("2,000 section receipts on a 300 KB doc, one edit → ensureFresh < 3000 ms (Irys replay)", async () => {
  const lines = Array.from({ length: 2900 }, (_, i) => `Section ${i + 1}.01 - Clause ${i + 1}\nThe party shall pay a fee of $${(i + 1) * 1000} within ${i % 30 + 1} days of notice number ${i}.`);
  const text = lines.join("\n");
  p = tmpProject({ "big.txt": text });
  const bb = emptyBoard();
  const ctx = makeCtx(p.root, bb);
  await registerDocument(ctx, bb, { name: "big.txt", path: "big.txt" });
  const entries = Array.from({ length: 2000 }, (_, i) => ({ content: `clause ${i + 1}`, source: { document: "doc_1", section: `Section ${i + 1}.01` } }));
  await addEntriesToBb(bb, entries, "a", ctx);
  expect(bb.entries.filter((e) => e.receipt?.level === "section").length).toBe(2000);
  await ensureFresh(ctx, bb);
  writeFileSync(join(p.root, "big.txt"), `A recital inserted at the top.\n${text.replace("a fee of $500000 within", "a fee of $550000 within")}`);
  const t = cpuMs();
  const r = await ensureFresh(ctx, bb);
  expect(r.counts.red).toBe(1);
  expect(r.counts.blue).toBe(0);
  expect(cpuMs() - t).toBeLessThan(3000);
}, 120_000);
});
