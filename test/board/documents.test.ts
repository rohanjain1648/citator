import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { makeCtx } from "../../src/board/context.js";
import { registerDocument, resolveDocRef, resolveProjectPath, snapshotFile } from "../../src/board/documents.js";
import { CitatorError } from "../../src/errors.js";
import { makeDocx } from "../helpers/fixtures.js";
import { emptyBoard } from "../helpers/board.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

let p: TmpProject;
afterEachCleanup();
function afterEachCleanup() {
  afterEach(() => p?.cleanup());
}

describe("registerDocument", () => {
  test("register by path extracts text; text arg optional", async () => {
    p = tmpProject({ "docs/Credit Agreement.docx": await makeDocx() });
    const bb = emptyBoard();
    const r = await registerDocument(makeCtx(p.root, bb), bb, { name: "Credit Agreement", path: "docs/Credit Agreement.docx" });
    expect(r.created).toBe(true);
    expect(r.doc).toMatchObject({ id: "doc_1", path: "docs/Credit Agreement.docx", kind: "docx", version: 1 });
    expect(r.doc.text).toContain("an annual fee of $50,000");
    expect(r.doc.sections).toContain("Section 2.06 Agency Fee");
    expect(existsSync(join(p.root, snapshotFile(p.root, "b1", "doc_1", 1)))).toBe(true);
  });

  test("agent text differing from the file is ignored with a warning", async () => {
    p = tmpProject({ "a.txt": "real text\n" });
    const bb = emptyBoard();
    const r = await registerDocument(makeCtx(p.root, bb), bb, { name: "a", path: "a.txt", text: "something else" });
    expect(r.doc.text).toBe("real text");
    expect(r.warnings).toContain("using file extraction");
  });

  test("re-register changed file → same doc id, version 2, snapshots v1+v2 exist", async () => {
    p = tmpProject({ "a.txt": "Fee is $50,000.\n" });
    const bb = emptyBoard();
    const ctx = makeCtx(p.root, bb);
    await registerDocument(ctx, bb, { name: "a.txt", path: "a.txt" });
    p.write("a.txt", "Fee is $150,000.\n");
    const r = await registerDocument(ctx, bb, { name: "a.txt", path: "a.txt" });
    expect(r).toMatchObject({ created: false, newVersion: true });
    expect(r.doc.id).toBe("doc_1");
    expect(r.doc.version).toBe(2);
    expect(bb.documents).toHaveLength(1);
    expect(readFileSync(join(p.root, snapshotFile(p.root, "b1", "doc_1", 1)), "utf-8")).toBe("Fee is $50,000.");
    expect(readFileSync(join(p.root, snapshotFile(p.root, "b1", "doc_1", 2)), "utf-8")).toBe("Fee is $150,000.");
  });

  test("same name, different text (no path) → version 2; identical text → no new version", async () => {
    p = tmpProject();
    const bb = emptyBoard();
    const ctx = makeCtx(p.root, bb);
    await registerDocument(ctx, bb, { name: "memo", text: "one\r\ntwo" });
    const same = await registerDocument(ctx, bb, { name: "memo", text: "one\ntwo\n" });
    expect(same).toMatchObject({ created: false, newVersion: false });
    expect(same.doc.version).toBe(1);
    const changed = await registerDocument(ctx, bb, { name: "memo", text: "one\nthree" });
    expect(changed.newVersion).toBe(true);
    expect(changed.doc.version).toBe(2);
    expect(bb.documents).toHaveLength(1);
  });

  test("'docs\\\\Credit Agreement.docx', 'docs/Credit Agreement.docx', absolute path → one document", async () => {
    p = tmpProject({ "docs/Credit Agreement.docx": await makeDocx() });
    const bb = emptyBoard();
    const ctx = makeCtx(p.root, bb);
    await registerDocument(ctx, bb, { name: "x", path: "docs\\Credit Agreement.docx" });
    await registerDocument(ctx, bb, { name: "y", path: "docs/Credit Agreement.docx" });
    await registerDocument(ctx, bb, { name: "z", path: join(p.root, "docs", "Credit Agreement.docx") });
    expect(bb.documents).toHaveLength(1);
    expect(bb.documents[0].path).toBe("docs/Credit Agreement.docx");
  });

  test("'../outside.txt' and absolute path outside root → outside_root; symlink escape refused (skip on EPERM)", async () => {
    p = tmpProject();
    const outside = mkdtempSync(join(tmpdir(), "citator-out-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "secret");
      const code = (f: () => unknown) => { try { f(); return "none"; } catch (e) { return (e as CitatorError).code; } };
      expect(code(() => resolveProjectPath(p.root, "../outside.txt"))).toBe("outside_root");
      expect(code(() => resolveProjectPath(p.root, join(outside, "secret.txt")))).toBe("outside_root");
      let linked = true;
      try { symlinkSync(outside, join(p.root, "link"), "junction"); } catch { linked = false; }
      if (linked) expect(code(() => resolveProjectPath(p.root, "link/secret.txt"))).toBe("outside_root");
      const bb = emptyBoard();
      await expect(registerDocument(makeCtx(p.root, bb), bb, { name: "s", path: "../outside.txt" })).rejects.toMatchObject({ code: "outside_root" });
      expect(bb.documents).toHaveLength(0);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("corrupt .docx / .png → CitatorError and the board is untouched", async () => {
    p = tmpProject({ "bad.docx": "not a zip at all", "pic.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]) });
    const bb = emptyBoard();
    const ctx = makeCtx(p.root, bb);
    await expect(registerDocument(ctx, bb, { name: "bad", path: "bad.docx" })).rejects.toMatchObject({ code: "unreadable" });
    await expect(registerDocument(ctx, bb, { name: "pic", path: "pic.png" })).rejects.toMatchObject({ code: "unsupported" });
    expect(bb.documents).toEqual([]);
  });
});

describe("resolveDocRef", () => {
  test("resolveDocRef order incl. slug and auto-register of a cited project file", async () => {
    p = tmpProject({ "contracts/draft-credit-agreement.txt": "Section 2.06 Agency Fee. Fee is $50,000.\n", "notes.md": "# Notes\nhello\n" });
    const bb = emptyBoard();
    const ctx = makeCtx(p.root, bb);
    const { doc } = await registerDocument(ctx, bb, { name: "Draft Credit Agreement.txt", path: "contracts/draft-credit-agreement.txt" });
    await registerDocument(ctx, bb, { name: "doc_1", text: "a document literally named doc_1" });
    expect((await resolveDocRef(ctx, bb, "doc_1"))!.id).toBe("doc_1");
    expect((await resolveDocRef(ctx, bb, "Draft Credit Agreement.txt"))!.id).toBe(doc.id);
    expect((await resolveDocRef(ctx, bb, "contracts\\draft-credit-agreement.txt"))!.id).toBe(doc.id);
    expect((await resolveDocRef(ctx, bb, "draft credit agreement.TXT"))!.id).toBe(doc.id);
    expect((await resolveDocRef(ctx, bb, "draft credit agreement"))!.id).toBe(doc.id);
    expect(await resolveDocRef(ctx, bb, "nothing like it")).toBeUndefined();
    const auto = await resolveDocRef(ctx, bb, "notes.md");
    expect(auto).toMatchObject({ path: "notes.md", kind: "markdown", version: 1 });
    expect(bb.documents).toHaveLength(3);
    expect(await resolveDocRef(ctx, bb, "../escape.txt")).toBeUndefined();
  });
});

describe("makeCtx", () => {
  test("strict from option, env or board metadata", () => {
    p = tmpProject();
    expect(makeCtx(p.root, emptyBoard()).strict).toBe(false);
    expect(makeCtx(p.root, emptyBoard(), { strict: true }).strict).toBe(true);
    expect(makeCtx(p.root, emptyBoard("b", { strict: true })).strict).toBe(true);
    process.env.CITATOR_STRICT = "1";
    try { expect(makeCtx(p.root, emptyBoard()).strict).toBe(true); } finally { delete process.env.CITATOR_STRICT; }
  });
});

void mkdirSync;
