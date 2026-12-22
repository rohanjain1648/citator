// Derived from @iqidis/blackboard-mcp 0.2.4 (MIT, Copyright (c) 2026 Devansh). See NOTICE.md.
//
// Changes from upstream: the project root is a parameter (no module-level state), there is no
// in-process cache (every call re-reads state.json from disk), ids are allocated per board,
// writes go through a unique temp file + rename, and every read-modify-write holds a per-board
// lock file (upstream's concurrent writers clobbered each other's entries).

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { CitatorError } from "./errors.js";
import type { Blackboard } from "./types.js";

export interface BoardListing {
  blackboard_id: string;
  task: string;
  entries: number;
  open_signals: number;
  documents: string[];
  entry_types: Record<string, number>;
  iteration: number;
  updated_at: string;
  /** Cached flag counts from the last freshness check (no recheck). */
  freshness?: Record<string, number>;
}

const FLAG_OF: Record<string, string> = { current: "green", moved: "blue", changed: "red", removed: "red", suspect: "yellow", unverified: "grey", unanchored: "grey" };

const BOARD_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** Project root: explicit, else CITATOR_PROJECT_DIR, else CLAUDE_PROJECT_DIR, else the cwd. */
export function resolveRoot(explicit?: string): string {
  return resolve(explicit || process.env.CITATOR_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd());
}

export function storeRoot(root: string): string {
  return join(root, ".blackboard");
}

export function isValidBoardId(id: string): boolean {
  return BOARD_ID.test(id);
}

export function boardDir(root: string, id: string): string {
  if (!isValidBoardId(id)) throw new Error(`Invalid blackboard id: ${JSON.stringify(id)}`);
  return join(storeRoot(root), id);
}

function stateFile(root: string, id: string): string {
  return join(boardDir(root, id), "state.json");
}

/** Fills in arrays/objects a hand-edited or truncated state may lack, so tools never crash on them. */
function withDefaults(bb: Blackboard): Blackboard {
  bb.entries ??= [];
  bb.signals ??= [];
  bb.documents ??= [];
  bb.metadata ??= {};
  bb.iteration ??= 0;
  return bb;
}

/** The board's state, or null when it does not exist. Corrupt JSON is a CitatorError("invalid"); the file is left untouched. */
export function readBoard(root: string, id: string): Blackboard | null {
  if (!isValidBoardId(id)) return null;
  const f = stateFile(root, id);
  if (!existsSync(f)) return null;
  const raw = readFileSync(f, "utf-8");
  let data: unknown;
  try {
    data = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (err) {
    throw new CitatorError("invalid", `Blackboard ${id}: state.json is not valid JSON (${(err as Error).message}). It was left untouched; fix or restore it.`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new CitatorError("invalid", `Blackboard ${id}: state.json is not a blackboard object. It was left untouched.`);
  }
  return withDefaults(data as Blackboard);
}

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);

const SLEEP = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms: number): void {
  Atomics.wait(SLEEP, 0, 0, ms);
}

/**
 * Takes `<dir>/state.lock` by exclusive create, retrying with 15–60 ms jitter for up to
 * `timeoutMs` (default 5000). A lock older than `staleMs` (default 30000) is broken.
 * Returns the release function, which removes the lock only if it is still ours.
 */
export function acquireLock(dir: string, opts: { timeoutMs?: number; staleMs?: number } = {}): () => void {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const staleMs = opts.staleMs ?? 30_000;
  const lock = join(dir, "state.lock");
  const token = `${process.pid} ${Date.now()} ${randomBytes(4).toString("hex")}`;
  const deadline = Date.now() + timeoutMs;
  mkdirSync(dir, { recursive: true });
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try { writeSync(fd, token); } finally { closeSync(fd); }
      return () => {
        try {
          if (readFileSync(lock, "utf-8") === token) rmSync(lock, { force: true });
        } catch { /* already gone */ }
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (code !== "EEXIST" && !RETRYABLE.has(code)) throw err;
    }
    try {
      if (Date.now() - statSync(lock).mtimeMs > staleMs) {
        rmSync(lock, { force: true });
        continue;
      }
    } catch { /* released meanwhile: retry at once */ continue; }
    if (Date.now() >= deadline) {
      let holder = "";
      try { holder = readFileSync(lock, "utf-8").split(" ")[0]; } catch { /* ignore */ }
      const who = holder === String(process.pid) ? "this process" : `another process${holder ? ` (pid ${holder})` : ""}`;
      throw new Error(`Blackboard is locked by ${who}; gave up after ${timeoutMs} ms. Delete ${lock} if no Citator process is running.`);
    }
    sleepSync(15 + Math.floor(Math.random() * 46));
  }
}

function renameWithRetry(from: string, to: string): void {
  const deadline = Date.now() + 1000;
  for (;;) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (!RETRYABLE.has(code) || Date.now() > deadline) throw err;
      const until = Date.now() + 10;
      while (Date.now() < until) { /* brief spin: Windows releases the handle within milliseconds */ }
    }
  }
}

export function writeBoardAtomic(root: string, bb: Blackboard): void {
  const dir = boardDir(root, bb.id);
  mkdirSync(dir, { recursive: true });
  bb.updated_at = new Date().toISOString();
  const tmp = join(dir, `state.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  writeFileSync(tmp, JSON.stringify(bb, null, 2), "utf-8");
  try {
    renameWithRetry(tmp, join(dir, "state.json"));
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function createBoard(root: string, bb: Blackboard): void {
  const release = acquireLock(boardDir(root, bb.id));
  try {
    if (existsSync(stateFile(root, bb.id))) throw new Error(`Blackboard ${bb.id} already exists`);
    writeBoardAtomic(root, bb);
  } finally {
    release();
  }
}

/** Tail of the in-process queue per board directory: calls in one process take turns. */
const queues = new Map<string, Promise<unknown>>();

/**
 * Lock, re-read state.json, run `fn`, save only if `fn` changed the state, unlock.
 * Calls on the same board within one process are queued first (a synchronous file lock held
 * across `await` would otherwise block the event loop against itself).
 * Returns `{ found: false }` when the board does not exist.
 */
export async function withBoard<T>(
  root: string,
  id: string,
  fn: (bb: Blackboard) => T | Promise<T>,
): Promise<{ found: false } | { found: true; value: T }> {
  if (!isValidBoardId(id) || !existsSync(stateFile(root, id))) return { found: false };
  const dir = boardDir(root, id);
  const prev = queues.get(dir) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(async () => {
    const release = acquireLock(dir);
    try {
      const bb = readBoard(root, id);
      if (!bb) return { found: false } as const;
      const before = JSON.stringify(bb);
      const value = await fn(bb);
      if (JSON.stringify(bb) !== before) writeBoardAtomic(root, bb);
      return { found: true, value } as const;
    } finally {
      release();
    }
  });
  queues.set(dir, run);
  try {
    return await run;
  } finally {
    if (queues.get(dir) === run) queues.delete(dir);
  }
}

export function listBoards(root: string): BoardListing[] {
  const results: BoardListing[] = [];
  const store = storeRoot(root);
  if (!existsSync(store)) return results;
  for (const name of readdirSync(store)) {
    if (!isValidBoardId(name)) continue;
    const f = join(store, name, "state.json");
    if (!existsSync(f)) continue;
    try {
      const data = JSON.parse(readFileSync(f, "utf-8"));
      const entries: Array<Record<string, unknown>> = data.entries || [];
      const signals: Array<Record<string, unknown>> = data.signals || [];
      const docs: Array<Record<string, unknown>> = data.documents || [];
      const typeCounts: Record<string, number> = {};
      for (const e of entries) {
        if (e.status === "active") typeCounts[String(e.type)] = (typeCounts[String(e.type)] || 0) + 1;
      }
      results.push({
        blackboard_id: name,
        task: String(data.task || "").slice(0, 200),
        entries: entries.length,
        open_signals: signals.filter(s => s.status === "open").length,
        documents: docs.map(d => String(d.name)).slice(0, 10),
        entry_types: typeCounts,
        iteration: data.iteration || 0,
        updated_at: data.updated_at || "",
        ...freshnessCounts(entries),
      });
    } catch {
      /* skip corrupt */
    }
  }
  return results;
}

function freshnessCounts(entries: Array<Record<string, unknown>>): { freshness?: Record<string, number> } {
  const counts: Record<string, number> = {};
  let any = false;
  for (const e of entries) {
    if (e.status === "superseded" || e.status === "retracted") continue;
    const f = e.freshness as { status?: string } | undefined;
    if (!f?.status) continue;
    any = true;
    const flag = FLAG_OF[f.status] ?? "grey";
    counts[flag] = (counts[flag] || 0) + 1;
  }
  return any ? { freshness: counts } : {};
}

function nextId(ids: Iterable<string>, prefix: string): string {
  const re = new RegExp(`^${prefix}(\\d+)$`);
  let max = 0;
  for (const id of ids) {
    const m = re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}

/** Next entry id for this board: highest existing numeric suffix + 1 (never reused across boards). */
export function nextEntryId(bb: Blackboard): string {
  return nextId(bb.entries.map(e => e.id), "e");
}

export function nextSignalId(bb: Blackboard): string {
  return nextId(bb.signals.map(s => s.id), "s");
}
