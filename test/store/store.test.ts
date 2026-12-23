import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { CitatorError } from "../../src/errors.js";
import { acquireLock, boardDir, createBoard, readBoard, withBoard } from "../../src/store.js";
import type { Blackboard } from "../../src/types.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

const run = promisify(execFile);
let p: TmpProject;

function board(id = "b"): Blackboard {
  return { id, task: "t", created_at: "", updated_at: "", iteration: 0, entries: [], signals: [], documents: [], metadata: {} } as unknown as Blackboard;
}

describe("safe store", () => {
  afterEach(() => p?.cleanup());

  test("4 processes × 25 entries → 100 entries, unique ids", async () => {
    p = tmpProject();
    createBoard(p.root, board());
    await Promise.all(["w1", "w2", "w3", "w4"].map((w) =>
      run(process.execPath, ["--import", "tsx", "test/store/writer.ts", p.root, w, "25"], { cwd: process.cwd() })));
    const bb = readBoard(p.root, "b")!;
    expect(bb.entries).toHaveLength(100);
    expect(new Set(bb.entries.map((e) => e.id)).size).toBe(100);
    expect(readdirSync(boardDir(p.root, "b")).filter((f) => f.endsWith(".tmp") || f.endsWith(".lock"))).toEqual([]);
  }, 120_000);

  test("stale lock (mtime −60 s) is broken", () => {
    p = tmpProject();
    createBoard(p.root, board());
    const dir = boardDir(p.root, "b");
    const lock = join(dir, "state.lock");
    writeFileSync(lock, "99999 0");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    const release = acquireLock(dir, { timeoutMs: 500 });
    expect(readFileSync(lock, "utf-8")).toMatch(new RegExp(`^${process.pid} `));
    release();
    expect(existsSync(lock)).toBe(false);
  });

  test("held fresh lock → throws after timeoutMs (200 in test)", () => {
    p = tmpProject();
    createBoard(p.root, board());
    const dir = boardDir(p.root, "b");
    const release = acquireLock(dir);
    const t = Date.now();
    expect(() => acquireLock(dir, { timeoutMs: 200 })).toThrow(/locked/);
    expect(Date.now() - t).toBeGreaterThanOrEqual(180);
    release();
    acquireLock(dir, { timeoutMs: 200 })();
  });

  test("no *.tmp files left after writes", async () => {
    p = tmpProject();
    createBoard(p.root, board());
    for (let i = 0; i < 5; i++) await withBoard(p.root, "b", (bb) => { bb.iteration++; });
    expect(readdirSync(boardDir(p.root, "b"))).toEqual(["state.json"]);
    expect(readBoard(p.root, "b")!.iteration).toBe(5);
  });

  test("corrupt state.json → CitatorError invalid; bytes unchanged", async () => {
    p = tmpProject();
    createBoard(p.root, board());
    const f = join(boardDir(p.root, "b"), "state.json");
    writeFileSync(f, '{"id":"b","entries":[');
    const err = await withBoard(p.root, "b", () => 1).catch((e) => e);
    expect(err).toBeInstanceOf(CitatorError);
    expect((err as CitatorError).code).toBe("invalid");
    expect(readFileSync(f, "utf-8")).toBe('{"id":"b","entries":[');
    expect(existsSync(join(boardDir(p.root, "b"), "state.lock"))).toBe(false);
  });

  test("read-only call does not rewrite state.json", async () => {
    p = tmpProject();
    createBoard(p.root, board());
    const f = join(boardDir(p.root, "b"), "state.json");
    const old = new Date(Date.now() - 10_000);
    utimesSync(f, old, old);
    const bytes = readFileSync(f, "utf-8");
    const mtime = statSync(f).mtimeMs; // as stored: Linux rounds the utimes value
    const r = await withBoard(p.root, "b", (bb) => bb.entries.length);
    expect(r).toEqual({ found: true, value: 0 });
    expect(readFileSync(f, "utf-8")).toBe(bytes);
    expect(statSync(f).mtimeMs).toBe(mtime);
  });

  test("concurrent withBoard calls in one process serialize instead of deadlocking", async () => {
    p = tmpProject();
    createBoard(p.root, board());
    await Promise.all(Array.from({ length: 10 }, () => withBoard(p.root, "b", async (bb) => {
      const n = bb.iteration;
      await new Promise((r) => setTimeout(r, 5));
      bb.iteration = n + 1;
    })));
    expect(readBoard(p.root, "b")!.iteration).toBe(10);
  });

  test("an exception in fn releases the lock and saves nothing", async () => {
    p = tmpProject();
    createBoard(p.root, board());
    await expect(withBoard(p.root, "b", (bb) => { bb.iteration = 9; throw new Error("boom"); })).rejects.toThrow("boom");
    expect(readBoard(p.root, "b")!.iteration).toBe(0);
    expect(existsSync(join(boardDir(p.root, "b"), "state.lock"))).toBe(false);
  });
});
