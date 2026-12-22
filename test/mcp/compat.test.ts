import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect, type Harness } from "../helpers/mcp.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

const UPSTREAM_TOOLS = [
  "bb_create", "bb_add_document", "bb_add_entries", "bb_add_signal", "bb_get_state", "bb_mark_read", "bb_search",
  "bb_convergence", "bb_synthesis", "bb_iterate", "bb_snapshot", "bb_list", "bb_diagram", "bb_export",
];

const FIXTURE = join(import.meta.dirname, "..", "fixtures", "legacy-state.json");

describe("Blackboard MCP 0.2.4 compatibility", () => {
  let p: TmpProject;
  let h: Harness;

  beforeEach(async () => {
    p = tmpProject();
    h = await connect({ root: p.root });
  });
  afterEach(async () => {
    await h.close();
    p.cleanup();
  });

  test("exposes every Blackboard MCP tool", async () => {
    expect(await h.tools()).toEqual(expect.arrayContaining(UPSTREAM_TOOLS));
  });

  test("round trip create → add_document → add_entries → get_state → search → convergence → synthesis", async () => {
    const created = await h.call("bb_create", { task: "Compare Project Alpha and Beta" });
    const id = created.blackboard_id;
    expect(id).toMatch(/^[0-9a-f]{8}$/);

    const doc = await h.call("bb_add_document", {
      blackboard_id: id,
      name: "alpha.txt",
      text: "# Alpha Report\nProject Alpha revenue grew 12% year over year.\n",
    });
    expect(doc.doc_id).toBe("doc_1");

    const added = await h.call("bb_add_entries", {
      blackboard_id: id,
      entries: [{ content: "A", source: { document: "doc_1" } }, { content: "B" }],
    });
    expect(added.created_entries.map((e: { id: string }) => e.id)).toEqual(["e1", "e2"]);

    const state = await h.call("bb_get_state", { blackboard_id: id });
    expect(state.entries).toHaveLength(2);

    const search = await h.call("bb_search", { blackboard_id: id, query: "alpha" });
    expect(search.document_results.length).toBeGreaterThan(0);

    const conv = await h.call("bb_convergence", { blackboard_id: id });
    expect(conv.converged).toBe(false);
    expect(conv.blockers).toContain("1 document(s) completely unread");

    const synth = await h.call("bb_synthesis", { blackboard_id: id });
    expect(synth.must_include_entries).toHaveLength(2);
  });

  test("entry ids are allocated per board", async () => {
    const a = (await h.call("bb_create", { task: "board A" })).blackboard_id;
    const b = (await h.call("bb_create", { task: "board B" })).blackboard_id;
    const ea = await h.call("bb_add_entries", { blackboard_id: a, entries: [{ content: "x" }] });
    const eb = await h.call("bb_add_entries", { blackboard_id: b, entries: [{ content: "y" }] });
    expect(ea.created_entries[0].id).toBe("e1");
    expect(eb.created_entries[0].id).toBe("e1");
  });

  test("loads Blackboard MCP 0.2.4 state unchanged", async () => {
    const fixture = JSON.parse(readFileSync(FIXTURE, "utf-8"));
    const dir = join(p.root, ".blackboard", "abc12345");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "state.json"), JSON.stringify(fixture, null, 2));

    const state = await h.call("bb_get_state", { blackboard_id: "abc12345" });
    expect(state.entries.map((e: { id: string }) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(state.signals.map((s: { id: string }) => s.id)).toEqual(["s1"]);

    const after = JSON.parse(readFileSync(join(dir, "state.json"), "utf-8"));
    for (const [i, legacy] of fixture.entries.entries()) {
      for (const key of Object.keys(legacy)) expect(after.entries[i][key]).toEqual(legacy[key]);
    }
    for (const [i, legacy] of fixture.documents.entries()) {
      for (const key of Object.keys(legacy)) expect(after.documents[i][key]).toEqual(legacy[key]);
    }
    expect(after.signals).toEqual(fixture.signals);
    expect(after.task).toBe(fixture.task);
  });

  test("a legacy board keeps allocating ids after its highest existing id", async () => {
    const fixture = JSON.parse(readFileSync(FIXTURE, "utf-8"));
    const dir = join(p.root, ".blackboard", "abc12345");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "state.json"), JSON.stringify(fixture, null, 2));
    const added = await h.call("bb_add_entries", { blackboard_id: "abc12345", entries: [{ content: "new" }] });
    expect(added.created_entries[0].id).toBe("e4");
    const sig = await h.call("bb_add_signal", { blackboard_id: "abc12345", signal_type: "question", content: "Fresh question?" });
    expect(sig.signal.id).toBe("s2");
  });

  test("rich mode renders the upstream box output", async () => {
    const text = await h.text("bb_create", { task: "Analyze widget supply chain" });
    expect(text).toContain("Analyze widget supply chain");
    expect(text).toContain("bb_create");
    expect(text).toContain("╭─");
  });

  test("unknown blackboard returns the upstream error payload", async () => {
    const res = await h.call("bb_get_state", { blackboard_id: "nope0000" });
    expect(res).toEqual({ error: "Blackboard not found" });
  });
});

describe("hardening beyond upstream", () => {
  let p: TmpProject;
  let h: Harness;
  beforeEach(async () => {
    p = tmpProject();
    h = await connect({ root: p.root });
  });
  afterEach(async () => {
    await h.close();
    p.cleanup();
  });

  test("bb_export refuses a path outside the project directory", async () => {
    const id = (await h.call("bb_create", { task: "t" })).blackboard_id;
    const res = await h.call("bb_export", { blackboard_id: id, path: "../escape.html" });
    expect(res).toEqual({ error: "Export path must be inside the project directory" });
  });

  test("bb_export writes a relative path inside the project", async () => {
    const id = (await h.call("bb_create", { task: "t" })).blackboard_id;
    const res = await h.call("bb_export", { blackboard_id: id, path: "out/graph.html" });
    expect(res.path).toBe(join(p.root, "out", "graph.html"));
  });

  test("a board id containing path separators is treated as not found", async () => {
    const res = await h.call("bb_get_state", { blackboard_id: "../../etc" });
    expect(res).toEqual({ error: "Blackboard not found" });
  });
});
