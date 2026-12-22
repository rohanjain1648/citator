import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { AGREEMENT } from "../helpers/agreement.js";
import { connect, type Harness } from "../helpers/mcp.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

describe("MCP receipts", () => {
  let p: TmpProject;
  let h: Harness;
  afterEach(async () => { await h?.close(); p?.cleanup(); });

  test("rich bb_add_entries reply contains '✓ pinned'; json reply has receipts[]", async () => {
    p = tmpProject({ "credit-agreement.txt": AGREEMENT });
    h = await connect({ root: p.root });
    const id = (await h.call("bb_create", { task: "t" })).blackboard_id;
    const doc = await h.call("bb_add_document", { blackboard_id: id, name: "Credit Agreement", path: "credit-agreement.txt" });
    expect(doc).toMatchObject({ doc_id: "doc_1", path: "credit-agreement.txt", version: 1, created: true });
    const json = await h.call("bb_add_entries", { blackboard_id: id, entries: [{ content: "fee", source: { document: "doc_1", evidence: "an annual agency fee of $50,000" } }] });
    expect(json.receipts[0]).toMatchObject({ entry_id: "e1", status: "pinned", line: "✓ pinned credit-agreement.txt L13 (§2.06)" });
    const rich = await h.text("bb_add_entries", { blackboard_id: id, entries: [{ content: "fee again", derived_from: ["e1"], source: { document: "doc_1", evidence: "an annual agency fee of $50,000" } }] });
    expect(rich).toContain("✓ pinned credit-agreement.txt L13 (§2.06)");
  });

  test("bb_add_document with neither text nor path → error", async () => {
    p = tmpProject();
    h = await connect({ root: p.root });
    const id = (await h.call("bb_create", { task: "t" })).blackboard_id;
    expect(await h.call("bb_add_document", { blackboard_id: id, name: "x" })).toEqual({ error: "Provide text or path" });
  });

  test("corrupt .docx → error result; state.json bytes unchanged", async () => {
    p = tmpProject({ "bad.docx": "garbage" });
    h = await connect({ root: p.root });
    const id = (await h.call("bb_create", { task: "t" })).blackboard_id;
    const f = join(p.root, ".blackboard", id, "state.json");
    const before = readFileSync(f, "utf-8");
    const r = await h.call("bb_add_document", { blackboard_id: id, name: "bad", path: "bad.docx" });
    expect(r.error).toMatch(/bad\.docx/);
    expect(readFileSync(f, "utf-8")).toBe(before);
  });
});
