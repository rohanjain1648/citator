import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { run } from "../../src/cli/commands.js";
import { readBoard } from "../../src/store.js";
import { AGREEMENT } from "../helpers/agreement.js";
import { connect, type Harness } from "../helpers/mcp.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

let p: TmpProject;
let h: Harness | undefined;
let id: string;

const fee = { label: "Agency fee", content: "The agency fee is $50,000 per year.", confidence: 0.9, source: { document: "credit-agreement.txt", evidence: "an annual agency fee of $50,000" } };
const upfront = { label: "Upfront fee", content: "Upfront fee equals 1.00% of the Term Loans.", confidence: 0.9, source: { document: "credit-agreement.txt", evidence: "an upfront fee equal to 1.00% of the Term Loans" } };
const total = { label: "Total fees", content: "Annual fees include the $50,000 agency fee.", confidence: 0.8, derived_from: ["e1"] };

async function setup() {
  p = tmpProject({ "credit-agreement.txt": AGREEMENT });
  h = await connect({ root: p.root });
  id = (await h.call("bb_create", { task: "Fees" })).blackboard_id;
  await h.call("bb_add_document", { blackboard_id: id, name: "credit-agreement.txt", path: "credit-agreement.txt" });
  await h.call("bb_add_entries", { blackboard_id: id, entries: [fee, upfront, total] });
}
const redline = () => writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));

function cli(cwd: string) {
  const o = { out: "", err: "" };
  return {
    o,
    run: (...argv: string[]) => run(argv, { out: (s) => { o.out += s; }, err: (s) => { o.err += s; }, cwd, env: {} }),
  };
}

describe("citator CLI", () => {
  afterEach(async () => { await h?.close(); h = undefined; p?.cleanup(); });

  test("status --json lists counts per board", async () => {
    await setup();
    redline();
    const c = cli(p.root);
    expect(await c.run("status", "--json")).toBe(0);
    const s = JSON.parse(c.o.out);
    expect(s.boards).toHaveLength(1);
    expect(s.boards[0]).toMatchObject({ blackboard_id: id, counts: { red: 1, yellow: 1, green: 1 } });
    expect(s.boards[0].worklist.map((w: { entry_id: string }) => w.entry_id)).toEqual(["e1", "e3"]);
  });

  test("status (text) shows flag counts and the top stale findings", async () => {
    await setup();
    redline();
    const c = cli(p.root);
    await c.run("status");
    expect(c.o.out).toContain("🔴 1");
    expect(c.o.out).toContain("🟡 1");
    expect(c.o.out).toMatch(/e1 .*changed/);
    expect(c.o.out).not.toMatch(/\x1b\[/); // no ANSI without a TTY / FORCE_COLOR
  });

  test("check --fail-on red → 1 when red, 0 when clean; --fail-on yellow", async () => {
    await setup();
    const c = cli(p.root);
    expect(await c.run("check")).toBe(0);
    redline();
    expect(await c.run("check")).toBe(1);
    expect(c.o.out).toContain("e1");
    // Replace e1 with a successor: e1 superseded, e3 held → yellow only.
    await h!.call("bb_reverify", { blackboard_id: id, actions: [{ entry_id: "e1", action: "update", content: "The agency fee is $150,000 per year.", evidence: "an annual agency fee of $150,000" }] });
    expect(await c.run("check", "--fail-on", "red")).toBe(0);
    expect(await c.run("check", "--fail-on", "yellow")).toBe(1);
    expect(await c.run("check", "--fail-on", "any")).toBe(1);
    expect(await c.run("check", "--fail-on", "purple")).toBe(2);
  });

  test("--board narrows to one board; an unknown board exits 2", async () => {
    await setup();
    const c = cli(p.root);
    expect(await c.run("status", "--board", id, "--json")).toBe(0);
    expect(await c.run("status", "--board", "nope")).toBe(2);
    expect(c.o.err).toContain("nope");
  });

  test("--project points at another directory", async () => {
    await setup();
    redline();
    const elsewhere = mkdtempSync(join(tmpdir(), "citator-cwd-"));
    try {
      const c = cli(elsewhere);
      expect(await c.run("check", "--project", p.root)).toBe(1);
    } finally { rmSync(elsewhere, { recursive: true, force: true }); }
  });

  test("report writes HTML with no 'http://' or 'https://' resource references; contains <svg", async () => {
    await setup();
    redline();
    const c = cli(p.root);
    expect(await c.run("report", "--out", "impact.html")).toBe(0);
    const f = join(p.root, "impact.html");
    expect(existsSync(f)).toBe(true);
    const html = readFileSync(f, "utf-8");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain("<svg");
    expect(html).toContain("<del>$50,000</del>");
    expect(html).toContain("<ins>$150,000</ins>");
    expect(c.o.out).toContain("impact.html");
  });

  test("report --out outside the project is refused", async () => {
    await setup();
    const c = cli(p.root);
    expect(await c.run("report", "--out", "../escape.html")).toBe(2);
  });

  test("backfill and import-swarm", async () => {
    p = tmpProject({ "docs/credit-agreement.txt": AGREEMENT });
    mkdirSync(join(p.root, "in"));
    copyFileSync(join(import.meta.dirname, "..", "fixtures", "swarm-mini.json"), join(p.root, "in", "swarm.json"));
    const c = cli(p.root);
    expect(await c.run("import-swarm", "in/swarm.json", "--docs", "docs")).toBe(0);
    expect(c.o.out).toMatch(/6 entries.*2 quote receipts.*1 section receipt/s);
    const boardId = /board (\S+)/.exec(c.o.out)![1];
    expect(readBoard(p.root, boardId)!.entries).toHaveLength(6);
    expect(await c.run("backfill", "--board", boardId)).toBe(0);
    expect(c.o.out).toMatch(/anchored/);
    expect(await c.run("import-swarm", "in/swarm.json")).toBe(2); // --docs is required
  });

  test("demo prints 🔴, 🟡 and 🔵 lines", async () => {
    const dir = mkdtempSync(join(tmpdir(), "citator-demo-"));
    try {
      const c = cli(dir);
      expect(await c.run("demo", "--dir", join(dir, "d"))).toBe(0);
      expect(c.o.out).toMatch(/^\s*🔴 e\d+ .*"\$50,000" → "\$150,000"/m);
      expect(c.o.out).toMatch(/^\s*🟡 e\d+ .*premise e1 changed/m);
      expect(c.o.out).toMatch(/^\s*🔵 e\d+ .*moved to .*§1\.02/m);
      expect(c.o.out).toMatch(/^\s*🟢 e\d+ /m);
      expect(existsSync(join(dir, "d", "citator-report.html"))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("unknown command → exit 2 and usage", async () => {
    const c = cli(tmpdir());
    expect(await c.run("frobnicate")).toBe(2);
    expect(c.o.err).toContain("Unknown command: frobnicate");
    expect(c.o.err).toContain("Usage:");
    const v = cli(tmpdir());
    expect(await v.run("--version")).toBe(0);
    expect(v.o.out).toMatch(/^\d+\.\d+\.\d+/);
    const hp = cli(tmpdir());
    expect(await hp.run("--help")).toBe(0);
    expect(hp.o.out).toContain("import-swarm");
  });
});
