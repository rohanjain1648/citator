// The `citator` command line (spec §6.10). `run` is pure apart from the file system: it takes
// argv and an io object and returns the exit code, so it is testable without spawning.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { backfillBoard } from "../board/backfill.js";
import { makeCtx } from "../board/context.js";
import { ensureFresh, type FreshnessReport } from "../board/freshness.js";
import { importSwarm } from "../board/swarm-import.js";
import { CitatorError } from "../errors.js";
import { startStdio } from "../mcp/server.js";
import { FLAG_ICONS, FLAGS } from "../render/flags.js";
import { hunksFrom, renderImpactReport } from "../render/report.js";
import { changeSummary } from "../render/worddiff.js";
import { createBoard, isValidBoardId, listBoards, readBoard, withBoard } from "../store.js";
import type { Blackboard } from "../types.js";
import { VERSION } from "../version.js";
import { runDemo } from "./demo.js";

export interface Io {
  out(s: string): void;
  err(s: string): void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** ANSI colors (default: only when env.FORCE_COLOR is set). */
  color?: boolean;
}

export const USAGE = `citator ${VERSION} — agent memory that knows when it's out of date

Usage:
  citator mcp                                  MCP server on stdio (drop-in for @iqidis/blackboard-mcp)
  citator status [--board ID] [--json]         flag counts and the top red/yellow findings
  citator check  [--board ID] [--fail-on red|yellow|any]
                                               exit 1 when findings are stale (default: red)
  citator report [--board ID] [--out FILE] [--open]
                                               self-contained HTML impact report
  citator backfill [--board ID] [--min-score N]
                                               add receipts to legacy entries (deterministic)
  citator import-swarm <blackboard.json> --docs <dir>
                                               import a Python stateful-swarm blackboard
  citator demo [--dir DIR]                     sample contract + redline, then the flags (~30 s)

Options:
  --project DIR   project root (default: $CITATOR_PROJECT_DIR, $CLAUDE_PROJECT_DIR, or the cwd)
  --help, --version

--fail-on: red = any 🔴; yellow = any 🔴 or 🟡; any = also 🔵 moved and unverified receipts.
Without --board, commands cover every board in .blackboard/.
`;

class UsageError extends Error {}

/** Returned by `mcp`: the server keeps running on stdio; the caller must not exit. */
export const KEEP_RUNNING = -1;

const ANSI: Record<string, string> = { red: "31", yellow: "33", blue: "34", green: "32", grey: "90", bold: "1", dim: "2" };

export async function run(argv: string[], io: Io): Promise<number> {
  const color = io.color ?? Boolean(io.env.FORCE_COLOR && io.env.FORCE_COLOR !== "0");
  const paint = (c: string, s: string) => (color ? `\x1b[${ANSI[c]}m${s}\x1b[0m` : s);
  const line = (s = "") => io.out(`${s}\n`);

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        project: { type: "string" },
        board: { type: "string" },
        json: { type: "boolean" },
        "fail-on": { type: "string" },
        out: { type: "string" },
        open: { type: "boolean" },
        "min-score": { type: "string" },
        docs: { type: "string" },
        dir: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (err) {
    io.err(`${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (v.version) { line(VERSION); return 0; }
  if (v.help || command === undefined || command === "help") { io.out(USAGE); return 0; }

  const root = resolve(io.cwd, v.project ?? io.env.CITATOR_PROJECT_DIR ?? io.env.CLAUDE_PROJECT_DIR ?? ".");

  const boards = (): string[] => {
    if (v.board !== undefined) {
      if (!isValidBoardId(v.board) || !readBoard(root, v.board)) throw new UsageError(`Blackboard ${v.board} not found in ${root}`);
      return [v.board];
    }
    return listBoards(root).map((b) => b.blackboard_id).sort();
  };
  /** Lock, re-read, ensureFresh, then `fn` (as at every MCP point of use). */
  const fresh = async <T>(id: string, fn: (bb: Blackboard, r: FreshnessReport) => T | Promise<T>): Promise<T> => {
    const res = await withBoard(root, id, async (bb) => {
      const r = await ensureFresh(makeCtx(root, bb), bb);
      return fn(bb, r);
    });
    if (!res.found) throw new UsageError(`Blackboard ${id} not found`);
    return res.value;
  };
  const counts = (r: FreshnessReport) => FLAGS.map((f) => paint(f, `${FLAG_ICONS[f]} ${r.counts[f] ?? 0}`)).join("  ");
  const staleLines = (r: FreshnessReport, max: number) => {
    const stale = r.worklist.filter((w) => w.flag === "red" || w.flag === "yellow");
    for (const w of stale.slice(0, max)) {
      const why = w.flag === "red" && w.old_text !== undefined ? changeSummary(w.old_text, w.new_text ?? "") : w.reason;
      line(`  ${FLAG_ICONS[w.flag]} ${paint(w.flag, w.entry_id)} ${w.status}${w.locator ? `  ${w.locator}` : ""}  ${paint("dim", why.length > 120 ? `${why.slice(0, 119)}…` : why)}`);
    }
    if (stale.length > max) line(paint("dim", `  … ${stale.length - max} more (citator report for the full list)`));
  };
  const insideRoot = (p: string): string => {
    const abs = isAbsolute(p) ? resolve(p) : resolve(root, p);
    const rel = relative(root, abs);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new UsageError(`${p} is outside the project (${root})`);
    return abs;
  };

  try {
    switch (command) {
      case "mcp":
        await startStdio({ root });
        return KEEP_RUNNING;

      case "status": {
        const ids = boards();
        const out = [];
        for (const id of ids) {
          out.push(await fresh(id, (bb, r) => ({ bb: { id: bb.id, task: bb.task, entries: bb.entries.length }, r })));
        }
        if (v.json) {
          line(JSON.stringify({
            project: root,
            boards: out.map(({ bb, r }) => ({ blackboard_id: bb.id, task: bb.task, entries: bb.entries, checked_at: r.checked_at, counts: r.counts, statuses: r.statuses, changed_docs: r.changed_docs, added_docs: r.added_docs, missing_docs: r.missing_docs, worklist: r.worklist, budget: r.budget })),
          }, null, 2));
          return 0;
        }
        if (!out.length) { line(`No blackboards in ${root}`); return 0; }
        for (const { bb, r } of out) {
          line(`${paint("bold", bb.id)}  ${bb.task}  ${paint("dim", `(${bb.entries} entries)`)}`);
          line(`  ${counts(r)}`);
          for (const d of r.changed_docs) line(`  ${d.name} v${d.from}→v${d.to}`);
          for (const d of r.missing_docs) line(`  ${d} missing`);
          staleLines(r, 5);
          line();
        }
        return 0;
      }

      case "check": {
        const failOn = v["fail-on"] ?? "red";
        if (!["red", "yellow", "any"].includes(failOn)) throw new UsageError(`--fail-on must be red, yellow or any (got ${failOn})`);
        let failed = false;
        const ids = boards();
        for (const id of ids) {
          await fresh(id, (_bb, r) => {
            const c = r.counts;
            const bad = c.red + (failOn !== "red" ? c.yellow : 0) + (failOn === "any" ? c.blue + (r.statuses.unverified ?? 0) : 0);
            if (bad > 0) {
              failed = true;
              line(`${paint("red", "✗")} ${id}: ${counts(r)}`);
              staleLines(r, 20);
            } else {
              line(`${paint("green", "✓")} ${id}: ${counts(r)}`);
            }
          });
        }
        if (!ids.length) line(`No blackboards in ${root}`);
        return failed ? 1 : 0;
      }

      case "report": {
        const ids = boards();
        if (!ids.length) throw new UsageError(`No blackboards in ${root}`);
        const target = (id: string) => {
          const base = v.out ?? "citator-report.html";
          return insideRoot(ids.length > 1 ? base.replace(/(\.html?)?$/i, `-${id}$1`) : base);
        };
        for (const p of ids.map(target)) void p; // validate every path before writing any
        const files: string[] = [];
        for (const id of ids) {
          const file = target(id);
          const html = await fresh(id, (bb, r) => renderImpactReport(bb, r, hunksFrom(r)));
          writeFileSync(file, html, "utf-8");
          files.push(file);
          line(`Wrote ${file}`);
        }
        if (v.open) for (const f of files) openFile(f);
        return 0;
      }

      case "backfill": {
        const minScore = v["min-score"] !== undefined ? Number(v["min-score"]) : undefined;
        if (minScore !== undefined && !Number.isFinite(minScore)) throw new UsageError("--min-score must be a number");
        for (const id of boards()) {
          const r = await fresh(id, async (bb) => {
            const res = await backfillBoard(makeCtx(root, bb), bb, { minScore });
            await ensureFresh(makeCtx(root, bb), bb);
            return res;
          });
          line(`${id}: ${r.anchored} anchored, ${r.skipped} left unanchored`);
          for (const i of r.items.filter((x) => x.status === "anchored").slice(0, 10)) line(`  ✓ ${i.entry_id} → ${i.locator} (${i.score})`);
        }
        return 0;
      }

      case "import-swarm": {
        const file = rest[0];
        if (!file) throw new UsageError("import-swarm needs a blackboard JSON file");
        if (!v.docs) throw new UsageError("import-swarm needs --docs <dir> (the swarm's input documents)");
        const abs = resolve(io.cwd, file);
        if (!existsSync(abs)) throw new UsageError(`${file} not found`);
        let json: unknown;
        try { json = JSON.parse(readFileSync(abs, "utf-8").replace(/^\uFEFF/, "")); } catch (err) { throw new UsageError(`${file} is not valid JSON: ${(err as Error).message}`); }
        let id = "";
        do { id = `swarm-${randomUUID().slice(0, 8)}`; } while (readBoard(root, id));
        const docsRel = relative(root, resolve(io.cwd, v.docs)) || ".";
        const ctx = makeCtx(root, { metadata: {} } as Blackboard);
        const { bb, stats } = await importSwarm(ctx, json, docsRel, { id });
        bb.metadata = { ...bb.metadata, imported_file: basename(abs) };
        createBoard(root, bb);
        const r = await fresh(id, (_bb, rep) => rep);
        line(`Imported board ${id} with ${stats.entries} entries: ${stats.quote_receipts} quote receipts, ${stats.section_receipts} section receipt${stats.section_receipts === 1 ? "" : "s"}, ${stats.unverified} unverified, ${stats.unanchored} unanchored (${stats.documents} document${stats.documents === 1 ? "" : "s"}).`);
        line(`  ${counts(r)}`);
        for (const w of stats.warnings.slice(0, 10)) line(paint("yellow", `  ⚠ ${w}`));
        if (stats.warnings.length > 10) line(paint("dim", `  … ${stats.warnings.length - 10} more warnings`));
        if (stats.unanchored) line(`Next: citator backfill --board ${id}`);
        return 0;
      }

      case "demo": {
        const { text } = await runDemo(v.dir !== undefined ? resolve(io.cwd, v.dir) : undefined);
        io.out(text);
        return 0;
      }

      default:
        io.err(`Unknown command: ${command}\n\n${USAGE}`);
        return 2;
    }
  } catch (err) {
    if (err instanceof UsageError) { io.err(`${err.message}\n`); return 2; }
    if (err instanceof CitatorError) { io.err(`citator: ${err.message}\n`); return 2; }
    throw err;
  }
}

function openFile(file: string): void {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : process.platform === "darwin" ? ["open", [file]] : ["xdg-open", [file]];
  try { spawn(cmd, args as string[], { detached: true, stdio: "ignore" }).unref(); } catch { /* best effort */ }
}
