import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { INSTRUCTIONS } from "../../src/mcp/server.js";
import { AGREEMENT } from "../helpers/agreement.js";
import { connect, type Harness } from "../helpers/mcp.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

const UPSTREAM = ["bb_create", "bb_add_document", "bb_add_entries", "bb_add_signal", "bb_get_state", "bb_mark_read", "bb_search",
  "bb_convergence", "bb_synthesis", "bb_iterate", "bb_snapshot", "bb_list", "bb_diagram", "bb_export"];

let p: TmpProject;
let h: Harness;
let id: string;

const fee = { label: "Agency fee", content: "The agency fee is $50,000 per year.", confidence: 0.9, source: { document: "credit-agreement.txt", section: "2.06", evidence: "an annual agency fee of $50,000" } };
const upfront = { label: "Upfront fee", content: "Upfront fee equals 1.00% of the Term Loans.", confidence: 0.9, source: { document: "credit-agreement.txt", evidence: "an upfront fee equal to 1.00% of the Term Loans" } };
const total = { label: "Total fees", content: "Annual fees include the $50,000 agency fee.", confidence: 0.8, derived_from: ["e1"] };

async function setup(entries: unknown[] = [fee, upfront, total]) {
  p = tmpProject({ "credit-agreement.txt": AGREEMENT });
  h = await connect({ root: p.root });
  id = (await h.call("bb_create", { task: "Fees" })).blackboard_id;
  await h.call("bb_add_document", { blackboard_id: id, name: "credit-agreement.txt", path: "credit-agreement.txt" });
  await h.call("bb_add_entries", { blackboard_id: id, entries });
}
const redline = () => writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));

describe("enforcement at the point of use", () => {
  afterEach(async () => { await h?.close(); p?.cleanup(); });

  test("tools/list = 14 upstream + bb_freshness, bb_reverify, bb_watch, bb_backfill", async () => {
    await setup([]);
    const tools = await h.tools();
    expect(tools).toEqual(expect.arrayContaining([...UPSTREAM, "bb_freshness", "bb_reverify", "bb_watch", "bb_backfill"]));
  });

  test("banner in rich output after change; absent when all green", async () => {
    await setup();
    expect(await h.text("bb_get_state", { blackboard_id: id })).not.toContain("⚖ Citator");
    redline();
    const text = await h.text("bb_get_state", { blackboard_id: id });
    expect(text.split("\n")[0]).toBe("⚖ Citator: 1 red · 1 yellow · credit-agreement.txt v1→v2. Don't present red/yellow as current; call bb_freshness for the worklist.");
  });

  test("json payload has freshness.counts", async () => {
    await setup();
    redline();
    const s = await h.call("bb_get_state", { blackboard_id: id });
    expect(s.freshness.counts).toMatchObject({ red: 1, yellow: 1, green: 1 });
    expect(s.freshness.changed_docs[0]).toMatchObject({ name: "credit-agreement.txt", from: 1, to: 2 });
    const e1 = s.entries.find((e: { id: string }) => e.id === "e1");
    expect(e1).toMatchObject({ flag: "red", freshness_status: "changed" });
  });

  test("get_state groups; synthesis excludes red/yellow into excluded_as_stale; convergence blocks on stale", async () => {
    await setup();
    redline();
    const rich = await h.text("bb_get_state", { blackboard_id: id });
    const cur = rich.indexOf("Current");
    const stale = rich.indexOf("Needs re-verification");
    expect(cur).toBeGreaterThan(-1);
    expect(stale).toBeGreaterThan(-1);
    expect(rich.slice(stale)).toContain("e1");
    const syn = await h.call("bb_synthesis", { blackboard_id: id });
    expect(syn.must_include_entries.map((e: { id: string }) => e.id)).toEqual(["e2"]);
    expect(syn.excluded_as_stale.map((e: { id: string }) => e.id)).toEqual(["e1", "e3"]);
    expect(await h.text("bb_synthesis", { blackboard_id: id })).toContain("Excluded as stale");
    const conv = await h.call("bb_convergence", { blackboard_id: id });
    expect(conv.converged).toBe(false);
    expect(conv.blockers).toEqual(expect.arrayContaining(["1 stale finding(s) (red)", "1 suspect finding(s) (yellow)"]));
  });

  test("synthesis keeps unanchored legacy entries, marked unverified", async () => {
    await setup([{ content: "A legacy finding with no source", confidence: 0.9 }]);
    const syn = await h.call("bb_synthesis", { blackboard_id: id });
    expect(syn.must_include_entries[0]).toMatchObject({ id: "e1", flag: "grey" });
    expect(await h.text("bb_synthesis", { blackboard_id: id })).toMatch(/e1 .*unverified|unverified.*e1/);
  });

  test("search ranks stale entries after green", async () => {
    await setup([{ ...fee, content: "fee A: agency fee is $50,000" }, { ...upfront, content: "fee B: upfront fee 1.00%" }]);
    redline();
    const r = await h.call("bb_search", { blackboard_id: id, query: "fee" });
    expect(r.entry_results.map((e: { entry_id: string }) => e.entry_id)).toEqual(["e2", "e1"]);
    expect(r.entry_results[1].flag).toBe("red");
  });

  test("add_entries deriving from red warns", async () => {
    await setup();
    redline();
    const r = await h.call("bb_add_entries", { blackboard_id: id, entries: [{ content: "builds on the fee", derived_from: ["e1"] }] });
    expect(r.warnings).toEqual([expect.stringMatching(/e4 derives from e1, which is red \(changed\)/)]);
    expect(await h.text("bb_add_entries", { blackboard_id: id, entries: [{ content: "more", supports_entries: ["e3"] }] })).toMatch(/supports e3, which is yellow/);
  });

  test("bb_freshness: worklist sorted by impact; budget.tokens < budget.full_tokens", async () => {
    await setup([fee, upfront, total, { content: "x", derived_from: ["e3"] }]);
    redline();
    const r = await h.call("bb_freshness", { blackboard_id: id });
    expect(r.worklist.map((w: { entry_id: string; impact: number }) => [w.entry_id, w.impact])).toEqual([["e1", 2], ["e3", 1], ["e4", 0]]);
    expect(r.worklist[0]).toMatchObject({ old_text: "an annual agency fee of $50,000", locator: "credit-agreement.txt L13 (§2.06)" });
    expect(r.budget.tokens).toBeLessThan(r.budget.full_tokens);
    const rich = await h.text("bb_freshness", { blackboard_id: id });
    expect(rich).toMatch(/re-read 1 passage .* instead of 1 document/);
    const all = await h.call("bb_freshness", { blackboard_id: id, include: "all" });
    expect(all.entries).toHaveLength(4);
  });

  test("bb_watch absent + new matching doc → suspect", async () => {
    await setup([fee]);
    const w = await h.call("bb_watch", { blackboard_id: id, entry_id: "e1", kind: "absent", pattern: "governing law", scope: ["**/*.txt"] });
    expect(w.watch).toMatchObject({ id: "w1", kind: "absent", matches_at_capture: 0 });
    expect((await h.call("bb_freshness", { blackboard_id: id })).counts.yellow).toBe(0);
    p.write("side-letter.txt", "GOVERNING LAW. This letter is governed by the laws of England.");
    const r = await h.call("bb_freshness", { blackboard_id: id });
    expect(r.worklist[0]).toMatchObject({ entry_id: "e1", flag: "yellow" });
    expect(r.worklist[0].reason).toMatch(/watch w1 .*violated: side-letter\.txt:GOVERNING LAW/);
  });

  test("bb_watch with an invalid regex → error result", async () => {
    await setup([fee]);
    const r = await h.call("bb_watch", { blackboard_id: id, entry_id: "e1", kind: "absent", pattern: "(" });
    expect(r.error).toMatch(/invalid watch pattern/);
  });

  test("bb_list shows cached freshness counts", async () => {
    await setup();
    redline();
    await h.call("bb_get_state", { blackboard_id: id });
    const list = await h.call("bb_list");
    expect(list.blackboards[0].freshness).toMatchObject({ red: 1, yellow: 1 });
  });

  test("instructions teach the Citator loop", () => {
    expect(INSTRUCTIONS).toContain("bb_list → bb_get_state → bb_freshness → bb_reverify");
    expect(INSTRUCTIONS).toMatch(/BY PATH/);
    expect(INSTRUCTIONS).toMatch(/VERBATIM/);
    expect(INSTRUCTIONS).toContain("derived_from");
    expect(INSTRUCTIONS).toContain("Blackboard MCP provides persistent structured reasoning");
  });
});
