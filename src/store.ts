// Derived from @iqidis/blackboard-mcp 0.2.4 (MIT, Copyright (c) 2026 Devansh). See NOTICE.md.
//
// Changes from upstream: the project root is a parameter (no module-level state), there is no
// in-process cache (every call re-reads state.json from disk), ids are allocated per board, and
// writes go through a unique temp file + rename.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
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
}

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

export function readBoard(root: string, id: string): Blackboard | null {
  if (!isValidBoardId(id)) return null;
  const f = stateFile(root, id);
  if (!existsSync(f)) return null;
  return withDefaults(JSON.parse(readFileSync(f, "utf-8")) as Blackboard);
}

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);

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
  if (existsSync(stateFile(root, bb.id))) throw new Error(`Blackboard ${bb.id} already exists`);
  writeBoardAtomic(root, bb);
}

/**
 * Runs `fn` against the board's current on-disk state and saves it afterwards if `fn` changed it.
 * Returns `{ found: false }` when the board does not exist.
 */
export async function withBoard<T>(
  root: string,
  id: string,
  fn: (bb: Blackboard) => T | Promise<T>,
): Promise<{ found: false } | { found: true; value: T }> {
  const bb = readBoard(root, id);
  if (!bb) return { found: false };
  const before = JSON.stringify(bb);
  const value = await fn(bb);
  if (JSON.stringify(bb) !== before) writeBoardAtomic(root, bb);
  return { found: true, value };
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
      });
    } catch {
      /* skip corrupt */
    }
  }
  return results;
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
