import { rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { makeCtx } from "../../src/board/context.js";
import { registerDocument } from "../../src/board/documents.js";
import { ensureFresh, flagOf } from "../../src/board/freshness.js";
import { addEntriesToBb } from "../../src/logic.js";
import type { Blackboard, Entry } from "../../src/types.js";
import { AGREEMENT, S206 } from "../helpers/agreement.js";
import { emptyBoard } from "../helpers/board.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

let p: TmpProject;
const ctxOf = (bb: Blackboard) => makeCtx(p.root, bb);
const byId = (bb: Blackboard, id: string) => bb.entries.find((e) => e.id === id) as Entry;

async function board(files: Record<string, string> = { "credit-agreement.txt": AGREEMENT }): Promise<Blackboard> {
  p = tmpProject(files);
  const bb = emptyBoard();
  for (const f of Object.keys(files)) await registerDocument(ctxOf(bb), bb, { name: f, path: f });
  return bb;
}
const add = (bb: Blackboard, entries: unknown[]) => addEntriesToBb(bb, entries, "agent", ctxOf(bb));
const fee = { content: "Agency fee is $50,000", source: { document: "credit-agreement.txt", section: "2.06", evidence: "an annual agency fee of $50,000" } };
const upfront = { content: "Upfront fee is 1.00%", source: { document: "credit-agreement.txt", evidence: "an upfront fee equal to 1.00% of the Term Loans" } };

describe("ensureFresh", () => {
  afterEach(() => p?.cleanup());

  test("flagOf maps statuses to flags", () => {
    expect([flagOf("current"), flagOf("moved"), flagOf("changed"), flagOf("removed"), flagOf("suspect"), flagOf("unverified"), flagOf("unanchored")])
      .toEqual(["green", "blue", "red", "red", "yellow", "grey", "grey"]);
  });

  test("unchanged files → all green, extract not called", async () => {
    const bb = await board();
    await add(bb, [fee, upfront]);
    const r = await ensureFresh(ctxOf(bb), bb);
    expect(r.counts).toMatchObject({ green: 2, red: 0, yellow: 0 });
    expect(r.work).toEqual({ extracted: 0, verified: 0 });
    expect(byId(bb, "e1").freshness!.status).toBe("current");
    expect(bb.metadata.citator).toMatchObject({ schema: 1 });
  });

  test("a second unchanged check does not modify the board", async () => {
    const bb = await board();
    await add(bb, [fee, { content: "conclusion", derived_from: ["e1"] }]);
    await ensureFresh(ctxOf(bb), bb);
    const before = JSON.stringify(bb);
    await ensureFresh(ctxOf(bb), bb);
    expect(JSON.stringify(bb)).toBe(before);
  });

  test("re-saved with CRLF/BOM → no new version, no flags", async () => {
    const bb = await board();
    await add(bb, [fee]);
    writeFileSync(join(p.root, "credit-agreement.txt"), "\uFEFF" + AGREEMENT.replace(/\n/g, "\r\n") + "\r\n");
    const r = await ensureFresh(ctxOf(bb), bb);
    expect(bb.documents[0].version).toBe(1);
    expect(r.counts.green).toBe(1);
    expect(r.work.extracted).toBe(1);
  });

  test("$50,000→$150,000 → e1 red with old/new; derived e3 yellow caused_by e1; impact 1; signal created", async () => {
    const bb = await board();
    await add(bb, [fee, upfront, { content: "Total fees exceed $50,000", derived_from: ["e1"] }]);
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));
    const r = await ensureFresh(ctxOf(bb), bb);
    const e1 = byId(bb, "e1").freshness!;
    expect(e1).toMatchObject({ status: "changed", old_text: "an annual agency fee of $50,000", impact: 1 });
    expect(e1.new_text).toContain("$150,000");
    expect(byId(bb, "e2").freshness!.status).toBe("current");
    const e3 = byId(bb, "e3").freshness!;
    expect(e3.status).toBe("suspect");
    expect(e3.caused_by![0]).toMatch(/^e1@doc_1v/);
    expect(e3.reason).toMatch(/premise e1 changed/);
    expect(r.changed_docs).toEqual([expect.objectContaining({ doc_id: "doc_1", from: 1, to: 2 })]);
    expect(r.worklist.map((w) => [w.entry_id, w.flag])).toEqual([["e1", "red"], ["e3", "yellow"]]);
    expect(r.worklist[0].dependents).toEqual(["e3"]);
    expect(r.budget.passages).toBeGreaterThan(0);
    expect(r.budget.tokens).toBeLessThan(r.budget.full_tokens);
    const sig = bb.signals.filter((s) => s.type === "source_gap");
    expect(sig).toHaveLength(1);
    expect(sig[0]).toMatchObject({ status: "open", priority: "low", citator_key: expect.stringMatching(/^doc_1:\d+$/) });
    expect(sig[0].content).toMatch(/^Re-verify 2 findings affected by credit-agreement\.txt L13 \(§2\.06\) change$/);
    expect(bb.entries[0].receipt!.doc_version).toBe(1);
  });

  test("red results are cached against the document version", async () => {
    const bb = await board();
    await add(bb, [fee]);
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));
    await ensureFresh(ctxOf(bb), bb);
    const r = await ensureFresh(ctxOf(bb), bb);
    expect(r.work.verified).toBe(0);
    expect(byId(bb, "e1").freshness!.status).toBe("changed");
  });

  test("paragraph moved → blue, receipt re-pinned; second ensureFresh does not call verify", async () => {
    const bb = await board();
    await add(bb, [fee]);
    const moved = AGREEMENT.replace(S206 + "\n", "").replace("Section 9.01 Notices.", S206 + "\nSection 9.01 Notices.");
    writeFileSync(join(p.root, "credit-agreement.txt"), moved);
    const r1 = await ensureFresh(ctxOf(bb), bb);
    expect(r1.work.verified).toBe(1);
    const e1 = byId(bb, "e1");
    expect(e1.freshness!.status).toBe("moved");
    expect(e1.receipt!.doc_version).toBe(2);
    expect(moved.slice(e1.receipt!.start, e1.receipt!.end)).toBe("an annual agency fee of $50,000");
    expect(e1.receipt!.history.map((h) => h.status)).toEqual(["current", "moved"]);
    const r2 = await ensureFresh(ctxOf(bb), bb);
    expect(r2.work.verified).toBe(0);
    expect(r2.counts.blue).toBe(1);
  });

  test("file deleted → removed 'file missing'; same content under new path registered → moved to that doc", async () => {
    const bb = await board();
    await add(bb, [fee]);
    unlinkSync(join(p.root, "credit-agreement.txt"));
    const r = await ensureFresh(ctxOf(bb), bb);
    expect(r.missing_docs).toEqual(["credit-agreement.txt"]);
    expect(byId(bb, "e1").freshness).toMatchObject({ status: "removed", reason: "file missing" });
    p.write("archive/credit-agreement-final.txt", AGREEMENT);
    await registerDocument(ctxOf(bb), bb, { name: "final", path: "archive/credit-agreement-final.txt" });
    await ensureFresh(ctxOf(bb), bb);
    const e1 = byId(bb, "e1");
    expect(e1.freshness!.status).toBe("moved");
    expect(e1.receipt!.doc_id).toBe("doc_2");
  });

  test("file corrupted → findings suspect 'source unreadable'", async () => {
    const bb = await board();
    await add(bb, [fee, { content: "derived", derived_from: ["e1"] }]);
    writeFileSync(join(p.root, "credit-agreement.txt"), new Uint8Array([0xff, 0xfe, 0xff, 0xd8, 0, 0, 1, 2]));
    rmSync(join(p.root, "credit-agreement.txt"));
    p.write("credit-agreement.txt", new Uint8Array(21 * 1024 * 1024));
    const r = await ensureFresh(ctxOf(bb), bb);
    expect(r.unreadable_docs).toEqual(["credit-agreement.txt"]);
    expect(byId(bb, "e1").freshness!.status).toBe("suspect");
    expect(byId(bb, "e1").freshness!.reason).toMatch(/^source unreadable: /);
    expect(byId(bb, "e2").freshness!.status).toBe("suspect");
  });

  test("new amendment-1.txt 'Section 2.06 … is hereby amended' → §2.06 entries suspect, reason quotes sentence", async () => {
    const bb = await board();
    await add(bb, [fee, upfront]);
    await new Promise((r) => setTimeout(r, 5));
    p.write("amendment-1.txt", 'AMENDMENT NO. 1\nSection 2.06 of the Credit Agreement is hereby amended by deleting "$50,000" and inserting "$75,000".\n');
    await registerDocument(ctxOf(bb), bb, { name: "amendment-1.txt", path: "amendment-1.txt" });
    const r = await ensureFresh(ctxOf(bb), bb);
    const f = byId(bb, "e1").freshness!;
    expect(f.status).toBe("suspect");
    expect(f.reason).toContain('Section 2.06 of the Credit Agreement is hereby amended by deleting "$50,000"');
    expect(f.reason).toContain("amendment-1.txt");
    expect(byId(bb, "e2").freshness!.status).toBe("current");
    expect(r.added_docs).toEqual(["amendment-1.txt"]);
  });

  test("a sentence that already referenced the section and was only moved does not trigger the reference watch (RedlineBench)", async () => {
    const note = "Notwithstanding Section 2.06, all fees are payable in dollars.";
    const v1 = AGREEMENT.replace("Section 7.02 Lender Fees.", `${note}\nSection 7.02 Lender Fees.`);
    const bb = await board({ "credit-agreement.txt": v1 });
    await add(bb, [fee]);
    writeFileSync(join(p.root, "credit-agreement.txt"), `${v1.replace(`${note}\n`, "")}\n${note}`);
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e1").freshness!.status).toBe("current");
  });

  test("a sentence whose cross-reference was only renumbered does not trigger the reference watch (Irys replay)", async () => {
    const note = (n: string) => `Notwithstanding Section ${n}, all fees are payable in dollars.`;
    const v1 = AGREEMENT.replace("Section 7.02 Lender Fees.", `${note("2.05")}\nSection 7.02 Lender Fees.`);
    const bb = await board({ "credit-agreement.txt": v1 });
    await add(bb, [fee]);
    writeFileSync(join(p.root, "credit-agreement.txt"), v1.replace(note("2.05"), note("2.06")));
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e1").freshness!.status).toBe("current");
  });

  test("an amendment appended to the same file also triggers the reference watch", async () => {
    const bb = await board();
    await add(bb, [upfront, { content: "Fee", source: { document: "credit-agreement.txt", section: "Section 2.07" } }]);
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT + "\nSection 2.07 is hereby deleted in its entirety.");
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e2").freshness!.status).not.toBe("current");
  });

  test("an amendment saved in the same millisecond as the receipt still triggers the reference watch", async () => {
    const frozen = (bb: Blackboard) => ({ ...ctxOf(bb), now: () => "2026-12-23T04:47:30.123Z" });
    p = tmpProject({ "credit-agreement.txt": AGREEMENT });
    const bb = emptyBoard();
    await registerDocument(frozen(bb), bb, { name: "credit-agreement.txt", path: "credit-agreement.txt" });
    await addEntriesToBb(bb, [{ content: "Fee", source: { document: "credit-agreement.txt", section: "Section 2.07" } }], "agent", frozen(bb));
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT + "\nSection 2.07 is hereby deleted in its entirety.");
    await ensureFresh(frozen(bb), bb);
    expect(bb.documents[0].version).toBe(2);
    expect(byId(bb, "e1").freshness!.status).not.toBe("current");
  });

  test("7 findings hit by one passage → one source_gap signal; after the passage is restored → addressed", async () => {
    const bb = await board();
    await add(bb, Array.from({ length: 7 }, (_, i) => ({ ...fee, content: `finding ${i}` })));
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));
    await ensureFresh(ctxOf(bb), bb);
    let sigs = bb.signals.filter((s) => s.type === "source_gap");
    expect(sigs).toHaveLength(1);
    const budget = (await ensureFresh(ctxOf(bb), bb)).budget;
    expect(budget.passages).toBe(1); // 7 findings, one passage: re-read once
    expect(budget.tokens).toBeLessThanOrEqual(budget.full_tokens);
    expect(sigs[0].content).toMatch(/^Re-verify 7 findings/);
    expect(sigs[0].priority).toBe("medium");
    await ensureFresh(ctxOf(bb), bb);
    expect(bb.signals.filter((s) => s.type === "source_gap")).toHaveLength(1);
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT);
    await ensureFresh(ctxOf(bb), bb);
    sigs = bb.signals.filter((s) => s.type === "source_gap");
    expect(sigs[0]).toMatchObject({ status: "addressed", addressed_by: "citator" });
    expect(byId(bb, "e1").freshness!.status).toBe("current");
  });

  test("a dependent of an edited section receipt names the edit, not an empty before→after", async () => {
    const bb = await board();
    await add(bb, [{ content: "Fee", source: { document: "credit-agreement.txt", section: "Section 2.06" } }, { content: "Fees are low", derived_from: ["e1"] }]);
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));
    await ensureFresh(ctxOf(bb), bb);
    const reason = byId(bb, "e2").freshness!.reason!;
    expect(reason).toMatch(/premise e1 changed \(§2\.06 edited: ".*\$150,000/);
    expect(reason).not.toContain('""→');
  });

  test("acks suppress a cause; holds and retracted premises make dependents suspect", async () => {
    const bb = await board();
    await add(bb, [fee, upfront, { content: "a", derived_from: ["e1"] }, { content: "b", derived_from: ["e2"] }]);
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));
    await ensureFresh(ctxOf(bb), bb);
    byId(bb, "e3").acks = [...byId(bb, "e3").freshness!.caused_by!];
    byId(bb, "e2").status = "retracted";
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e3").freshness!.status).toBe("current");
    expect(byId(bb, "e4").freshness).toMatchObject({ status: "suspect", caused_by: ["e2:retracted"] });
    byId(bb, "e3").hold = { reason: "premise e1 was updated", caused_by: ["e1"], at: "2026-12-22T00:00:00.000Z" };
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e3").freshness).toMatchObject({ status: "suspect", reason: "premise e1 was updated" });
  });

  test("entries without receipts: unanchored, unverified, or current through premises", async () => {
    const bb = await board();
    await add(bb, [fee, { content: "no source at all" }, { content: "bad", source: { document: "credit-agreement.txt", evidence: "nothing like this text exists anywhere" } }, { content: "c", derived_from: ["e1"] }]);
    const r = await ensureFresh(ctxOf(bb), bb);
    expect(bb.entries.map((e) => e.freshness!.status)).toEqual(["current", "unanchored", "unverified", "current"]);
    expect(r.counts.grey).toBe(2);
  });

  test("legacy board doc named 'contract.md' auto-links to ./contract.md", async () => {
    p = tmpProject({ "contract.md": "# Contract\nThe fee is $10.\n" });
    const bb = emptyBoard();
    bb.documents.push({ id: "doc_1", name: "contract.md", text: "# Contract\nThe fee is $10.\n", sections: [], sections_read: [], read_status: "unread" });
    await ensureFresh(ctxOf(bb), bb);
    expect(bb.documents[0]).toMatchObject({ path: "contract.md", version: 1, kind: "markdown" });
    p.write("contract.md", "# Contract\nThe fee is $20.\n");
    await ensureFresh(ctxOf(bb), bb);
    expect(bb.documents[0].version).toBe(2);
  });

  test("legacy doc whose stored text differs a lot from the file keeps it as version 1", async () => {
    p = tmpProject({ "contract.md": "# Contract\nCompletely different content now, rewritten by the drafter.\n" });
    const bb = emptyBoard();
    bb.documents.push({ id: "doc_1", name: "contract.md", text: "# Contract\nThe fee is $10 and payable on demand.\n", sections: [], sections_read: [], read_status: "unread" });
    await ensureFresh(ctxOf(bb), bb);
    expect(bb.documents[0].version).toBe(2);
    expect(bb.documents[0].text).toContain("Completely different");
  });
});
