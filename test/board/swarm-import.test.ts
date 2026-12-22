import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { makeCtx } from "../../src/board/context.js";
import { backfillBoard } from "../../src/board/backfill.js";
import { importSwarm } from "../../src/board/swarm-import.js";
import { createBoard, readBoard, writeBoardAtomic } from "../../src/store.js";
import type { Entry } from "../../src/types.js";
import { AGREEMENT } from "../helpers/agreement.js";
import { emptyBoard } from "../helpers/board.js";
import { connect, type Harness } from "../helpers/mcp.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

const SWARM = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "swarm-mini.json"), "utf-8"));
let p: TmpProject;
let h: Harness | undefined;
const byId = (es: Entry[], id: string) => es.find((e) => e.id === id) as Entry;

describe("swarm import", () => {
  afterEach(async () => { await h?.close(); h = undefined; p?.cleanup(); });

  test("swarm import: X.supports=['Y'] ⇒ X.derived_from contains 'Y' (premise direction)", async () => {
    p = tmpProject({ "docs/credit-agreement.txt": AGREEMENT });
    const { bb } = await importSwarm(makeCtx(p.root, emptyBoard()), SWARM, "docs");
    const e13 = byId(bb.entries, "e13");
    expect(e13.derived_from).toEqual(["e10", "e11"]);
    expect(e13.supports_entries).toEqual([]);
    expect(e13.contradicts_entries).toEqual(["e12"]);
    expect(e13.created_by).toBe("flash_analyst");
    expect(e13.iteration).toBe(5);
    expect(bb.task).toBe("Compare the credit agreement against the term sheet.");
    expect(bb.iteration).toBe(12);
    expect(bb.signals[0]).toMatchObject({ id: "s1", status: "addressed", addressed_by: "e13" });
  });

  test("evidence quote → quote receipt; 'Full Document (part 3)' label → section/none without crash; multi-doc string → warning", async () => {
    p = tmpProject({ "docs/credit-agreement.txt": AGREEMENT });
    const { bb, stats } = await importSwarm(makeCtx(p.root, emptyBoard()), SWARM, "docs");
    expect(byId(bb.entries, "e10").receipt).toMatchObject({ level: "quote", quote: "an annual agency fee of $50,000" });
    expect(byId(bb.entries, "e11").receipt).toMatchObject({ level: "section", section_number: "2.07" });
    expect(byId(bb.entries, "e12").receipt).toBeUndefined();
    expect(byId(bb.entries, "e14").receipt).toMatchObject({ level: "quote", quote: "All notices shall be in writing." });
    expect(byId(bb.entries, "e15").receipt).toBeUndefined();
    expect(stats).toMatchObject({ entries: 6, quote_receipts: 2, section_receipts: 1, unanchored: 3 });
    expect(stats.warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/term-sheet\.txt.*not found/),
      expect.stringMatching(/e14: .*several documents.*credit-agreement\.txt/),
    ]));
    expect(bb.documents.map((d) => d.path)).toEqual(["docs/credit-agreement.txt"]);
  });

  test("reused entry ids get unique ids; a reference resolves to the latest earlier entry with that id (Irys reuses 736 ids)", async () => {
    p = tmpProject({ "docs/credit-agreement.txt": AGREEMENT });
    const e = (id: string, content: string, supports: string[] = []) => ({ id, type: "observation", content, source: null, created_by: { worker_id: "w", iteration: 0 }, confidence: 0.8, status: "active", tags: [], supports, contradicts: [], supersedes: [], addresses_signals: [] });
    const swarm = { task_instruction: "t", documents: [], signals: [], entries: [
      e("e1", "first e1"),
      e("e2", "rests on the first e1", ["e1"]),
      e("e1", "second e1"),
      e("e3", "rests on the second e1", ["e1"]),
      e("e1", "third e1", ["e1"]),
    ] };
    const { bb, stats } = await importSwarm(makeCtx(p.root, emptyBoard()), swarm, "docs");
    expect(bb.entries.map((x) => x.id)).toEqual(["e1", "e2", "e1-2", "e3", "e1-3"]);
    expect(new Set(bb.entries.map((x) => x.id)).size).toBe(5);
    expect(byId(bb.entries, "e2").derived_from).toEqual(["e1"]);
    expect(byId(bb.entries, "e3").derived_from).toEqual(["e1-2"]);
    expect(byId(bb.entries, "e1-3").derived_from).toEqual(["e1-2"]);
    expect(stats.warnings.join("\n")).toMatch(/2 entries reuse an earlier id .*renamed/);
    expect(stats.warnings.join("\n")).toMatch(/3 references to a reused id/);
  });

  test("a docs directory outside the project is refused", async () => {
    p = tmpProject();
    await expect(importSwarm(makeCtx(p.root, emptyBoard()), SWARM, "../elsewhere")).rejects.toMatchObject({ code: "outside_root" });
  });

  test("not a swarm blackboard → CitatorError invalid", async () => {
    p = tmpProject();
    await expect(importSwarm(makeCtx(p.root, emptyBoard()), { foo: 1 }, ".")).rejects.toMatchObject({ code: "invalid" });
  });

  test("backfillBoard anchors unanchored entries and leaves ambiguous ones", async () => {
    p = tmpProject({ "docs/credit-agreement.txt": AGREEMENT });
    const { bb } = await importSwarm(makeCtx(p.root, emptyBoard()), SWARM, "docs");
    byId(bb.entries, "e13").content = "The Borrower pays the Agent a yearly agency fee of $50,000 within ten Business Days after closing.";
    const r = await backfillBoard(makeCtx(p.root, bb), bb);
    expect(r.items.find((i) => i.entry_id === "e13")).toMatchObject({ locator: expect.stringContaining("(§2.06)") });
    expect(byId(bb.entries, "e13").receipt).toMatchObject({ method: "backfill", level: "quote" });
    expect(byId(bb.entries, "e15").receipt).toBeUndefined();
    expect(r.anchored).toBeGreaterThanOrEqual(1);
  });

  test("bb_backfill turns unanchored entries into receipts with method 'backfill'", async () => {
    p = tmpProject({ "credit-agreement.txt": AGREEMENT });
    h = await connect({ root: p.root });
    const id = (await h.call("bb_create", { task: "legacy" })).blackboard_id;
    await h.call("bb_add_document", { blackboard_id: id, name: "credit-agreement.txt", path: "credit-agreement.txt" });
    const bb = readBoard(p.root, id)!;
    bb.entries.push({
      id: "e1", type: "observation", label: "", content: "An upfront fee equal to 1.00% of the Term Loans is payable by the Borrower.",
      source: { document: "doc_1", section: "", evidence: "" }, confidence: 0.8, status: "active", tags: [], created_by: "vanilla",
      iteration: 0, opens_questions: [], supports_entries: [], contradicts_entries: [], supersedes_entries: [], addresses_signals: [],
    });
    writeBoardAtomic(p.root, bb);
    const r = await h.call("bb_backfill", { blackboard_id: id });
    expect(r).toMatchObject({ anchored: 1 });
    expect(readBoard(p.root, id)!.entries[0].receipt).toMatchObject({ method: "backfill" });
    expect(await h.tools()).toContain("bb_backfill");
    void createBoard;
  });
});
