import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { makeCtx } from "../../src/board/context.js";
import { registerDocument } from "../../src/board/documents.js";
import { ensureFresh } from "../../src/board/freshness.js";
import { applyReverify } from "../../src/board/reverify.js";
import { addEntriesToBb } from "../../src/logic.js";
import type { Blackboard, Entry } from "../../src/types.js";
import { AGREEMENT } from "../helpers/agreement.js";
import { emptyBoard } from "../helpers/board.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

let p: TmpProject;
const ctxOf = (bb: Blackboard) => makeCtx(p.root, bb);
const byId = (bb: Blackboard, id: string) => bb.entries.find((e) => e.id === id) as Entry;
const fee = { content: "Agency fee is $50,000", source: { document: "credit-agreement.txt", section: "2.06", evidence: "an annual agency fee of $50,000" } };

async function redlined(extra: unknown[] = [{ content: "Total includes the agency fee", derived_from: ["e1"] }]): Promise<Blackboard> {
  p = tmpProject({ "credit-agreement.txt": AGREEMENT });
  const bb = emptyBoard();
  await registerDocument(ctxOf(bb), bb, { name: "credit-agreement.txt", path: "credit-agreement.txt" });
  await addEntriesToBb(bb, [fee, ...extra], "agent", ctxOf(bb));
  writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));
  await ensureFresh(ctxOf(bb), bb);
  return bb;
}

describe("applyReverify", () => {
  afterEach(() => p?.cleanup());

  test("reverify confirm red → green and dependents green", async () => {
    const bb = await redlined();
    expect(byId(bb, "e1").freshness!.status).toBe("changed");
    const r = await applyReverify(ctxOf(bb), bb, [{ entry_id: "e1", action: "confirm" }]);
    expect(r.results[0]).toMatchObject({ entry_id: "e1", ok: true });
    const rep = await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e1").freshness!.status).toBe("current");
    expect(byId(bb, "e1").receipt).toMatchObject({ method: "reverify", doc_version: 2 });
    expect(byId(bb, "e1").receipt!.quote).toContain("$150,000");
    expect(byId(bb, "e2").freshness!.status).toBe("current");
    expect(rep.counts).toMatchObject({ red: 0, yellow: 0 });
    expect(bb.signals.find((s) => s.type === "source_gap")).toMatchObject({ status: "addressed", addressed_by: "citator" });
  });

  test("confirm with explicit evidence re-anchors to it", async () => {
    const bb = await redlined();
    const r = await applyReverify(ctxOf(bb), bb, [{ entry_id: "e1", action: "confirm", evidence: "agency fee of $150,000, payable within ten (10) Business Days" }]);
    expect(r.results[0].ok).toBe(true);
    expect(byId(bb, "e1").receipt!.quote).toBe("agency fee of $150,000, payable within ten (10) Business Days");
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e1").freshness!.status).toBe("current");
  });

  test("confirm with evidence that is not in the current text fails and changes nothing", async () => {
    const bb = await redlined();
    const before = JSON.stringify(byId(bb, "e1").receipt);
    const r = await applyReverify(ctxOf(bb), bb, [{ entry_id: "e1", action: "confirm", evidence: "a sentence that does not appear anywhere" }]);
    expect(r.results[0]).toMatchObject({ ok: false, message: expect.stringMatching(/not found/) });
    expect(JSON.stringify(byId(bb, "e1").receipt)).toBe(before);
  });

  test("update → successor, old superseded, dependents yellow → successor", async () => {
    const bb = await redlined();
    const r = await applyReverify(ctxOf(bb), bb, [{ entry_id: "e1", action: "update", content: "Agency fee is $150,000", evidence: "an annual agency fee of $150,000" }]);
    expect(r.results[0]).toMatchObject({ ok: true, successor: "e3" });
    expect(byId(bb, "e1").status).toBe("superseded");
    expect(byId(bb, "e3")).toMatchObject({ content: "Agency fee is $150,000", supersedes_entries: ["e1"] });
    expect(byId(bb, "e3").receipt).toMatchObject({ doc_version: 2 });
    expect(byId(bb, "e2").derived_from).toEqual(["e3"]);
    expect(byId(bb, "e2").hold!.reason).toBe("premise e1 updated → e3: re-check");
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e3").freshness!.status).toBe("current");
    expect(byId(bb, "e2").freshness).toMatchObject({ status: "suspect", reason: "premise e1 updated → e3: re-check" });
    await applyReverify(ctxOf(bb), bb, [{ entry_id: "e2", action: "confirm" }]);
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e2").freshness!.status).toBe("current");
    expect(byId(bb, "e2").hold).toBeUndefined();
  });

  test("retract → dependents yellow; confirm yellow dependent → green", async () => {
    const bb = await redlined();
    await applyReverify(ctxOf(bb), bb, [{ entry_id: "e1", action: "retract", note: "fee changed" }]);
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e1").status).toBe("retracted");
    expect(byId(bb, "e2").freshness).toMatchObject({ status: "suspect" });
    expect(byId(bb, "e2").freshness!.caused_by).toContain("e1:retracted");
    await applyReverify(ctxOf(bb), bb, [{ entry_id: "e2", action: "confirm" }]);
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e2").freshness!.status).toBe("current");
    expect(byId(bb, "e2").acks).toContain("e1:retracted");
  });

  test("unknown entry and removed passage are reported, not thrown", async () => {
    const bb = await redlined();
    writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.split("\n").filter((l) => !l.startsWith("Section 2.06")).join("\n"));
    await ensureFresh(ctxOf(bb), bb);
    expect(byId(bb, "e1").freshness!.status).toBe("removed");
    const r = await applyReverify(ctxOf(bb), bb, [{ entry_id: "e9", action: "confirm" }, { entry_id: "e1", action: "confirm" }]);
    expect(r.results[0]).toMatchObject({ ok: false, message: "entry e9 not found" });
    expect(r.results[1]).toMatchObject({ ok: false, message: expect.stringMatching(/removed/) });
  });
});
