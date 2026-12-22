// Derived from @iqidis/blackboard-mcp 0.2.4 (MIT, Copyright (c) 2026 Devansh). See NOTICE.md.
//
// Changes from upstream: the server is built by a factory (`createServer`) that takes the project
// root and output mode as options instead of module-level globals; every tool runs against the
// board's on-disk state via `withBoard` (no in-process cache); ids are allocated per board.
// Tool names, descriptions and argument schemas are unchanged, so existing clients keep working.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import type { Blackboard, Document, Signal } from "../types.js";
import { boardDir, createBoard, listBoards, nextSignalId, withBoard } from "../store.js";
import { bbSummary, addEntriesToBb, entryDict, signalDict, docDict } from "../logic.js";
import {
  renderCreate, renderList, renderAddDocument, renderAddEntries,
  renderAddSignal, renderGetState, renderMarkRead, renderSearch,
  renderConvergence, renderSynthesis, renderIterate, renderSnapshot,
  renderExportConfirmation, renderDiagramConfirmation,
  renderFreshness, renderReverify, renderWatch, renderBackfill, synthesisSets, entryFlag, isStale,
} from "../render/fmt.js";
import { renderMermaidDiagram } from "../render/mermaid.js";
import { renderBlackboardExportHtml } from "../render/html.js";
import { VERSION } from "../version.js";
import { CitatorError } from "../errors.js";
import { makeCtx, type BoardCtx } from "../board/context.js";
import { ensureFresh, watchCorpus, type FreshnessReport } from "../board/freshness.js";
import { applyReverify } from "../board/reverify.js";
import { backfillBoard } from "../board/backfill.js";
import { explicitMatches, fingerprint } from "../core/watches.js";
import { freshnessJson, renderBanner } from "../render/banner.js";
import { registerDocument } from "../board/documents.js";

export interface ServerOptions {
  /** Project root; boards live in <root>/.blackboard/. */
  root: string;
  /** Output mode. Default: CITATOR_OUTPUT or BLACKBOARD_MCP_OUTPUT, else "rich". */
  output?: "rich" | "json";
  /** Reject entries whose evidence cannot be found. Default: CITATOR_STRICT=1. */
  strict?: boolean;
}

export function envOutput(env: NodeJS.ProcessEnv = process.env): "rich" | "json" {
  return (env.CITATOR_OUTPUT || env.BLACKBOARD_MCP_OUTPUT) === "json" ? "json" : "rich";
}

export const INSTRUCTIONS = `Citator is a drop-in superset of Blackboard MCP: every finding carries a receipt (a pin to the exact source text) that is re-checked deterministically on every call, and stale findings are flagged — 🟢 current, 🔵 moved (citation updated), 🔴 changed/removed, 🟡 suspect (a premise or governing source changed), ⚪ unverified.

Citator rules:
- Register documents BY PATH (bb_add_document with path): Citator extracts the text itself and detects later edits.
- Quote evidence VERBATIM in source.evidence (a short exact quote) — paraphrases are pinned as "paraphrased", misquotes are stored unverified.
- Link conclusions to the findings they rest on with derived_from, so a changed premise flags its conclusions.
- At session start run bb_list → bb_get_state → bb_freshness → bb_reverify (confirm / update / retract) before relying on old findings.
- Never present 🔴 or 🟡 findings as current. bb_synthesis already excludes them.
- Use bb_watch for "this must stay true" facts (e.g. no governing-law clause appears, a definition stays unchanged).

Blackboard MCP provides persistent structured reasoning for complex tasks.

Blackboards persist across sessions in the project's .blackboard/ directory. When you start working, ALWAYS call bb_list first to check for existing blackboards — previous sessions may have built relevant knowledge you can read and extend instead of starting from scratch.

USE THIS when the task involves:
- Analyzing, comparing, or synthesizing information from multiple sources
- Multi-step reasoning where intermediate findings matter
- Any task where accuracy, provenance, or contradiction tracking matter
- Building understanding of a codebase, system, or domain over time
- Continuing work started in a previous session

DO NOT USE for simple questions with obvious answers.

Workflow — new analysis:
1. Call bb_list to check for existing blackboards on this topic.
2. If none exist, call bb_create with your task description.
3. Read documents with your file tools, then call bb_add_document to register text.
4. Call bb_add_entries to record findings (observation, analysis, calculation, strategy, gap).
5. Connect entries: supports_entries, contradicts_entries, opens_questions, addresses_signals.
6. Call bb_convergence before your final answer — resolve blockers first.
7. Call bb_synthesis to assemble the answer from blackboard state.

Workflow — continuing from existing blackboard:
1. Call bb_list and find the relevant blackboard.
2. Call bb_get_state to see what was already recorded.
3. Build on existing entries — add new findings, resolve open signals, address gaps.
4. Call bb_convergence and bb_synthesis when ready.

Visualization tools:
- Call bb_diagram to generate a Mermaid graph of the reasoning topology.
- Call bb_export to create a self-contained interactive HTML visualization.

Entry types: observation (source-grounded fact), analysis (interpretation), calculation (derived work), strategy (framing decision), gap (missing evidence).

Every entry SHOULD include a short label (3-6 words) — this is what appears on graph nodes and cross-reference buttons in the visualization. Good labels: "Revenue growth decelerating", "Auth middleware race condition", "Missing test coverage for edge cases". Bad labels: "e4", "finding 1", "observation".

The blackboard automatically tracks contradictions, creates signals from open questions, and computes convergence. Your answer should be assembled from blackboard state — this ensures provenance and surfaces contradictions.`;

type ToolResult = { content: Array<{ type: "text"; text: string }> };

function errorResult(msg: string): ToolResult {
  return { content: [{ type: "text" as const, text: JSON.stringify({ error: msg }) }] };
}

const NOT_FOUND = "Blackboard not found";

/** Expected failures (CitatorError: bad path, unsupported or corrupt file, corrupt state) become error results. */
async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CitatorError) return errorResult(err.message);
    throw err;
  }
}

export function createServer(opts: ServerOptions): McpServer {
  const root = resolve(opts.root);
  const output = opts.output ?? envOutput();

  function toolResult(jsonPayload: unknown, richText: string): ToolResult {
    const text = output === "json" ? JSON.stringify(jsonPayload, null, 2) : richText;
    return { content: [{ type: "text" as const, text }] };
  }

  interface Fresh {
    ctx: BoardCtx;
    /** The freshness check run before the tool body. */
    report: FreshnessReport;
    /** Re-runs the check (after a mutation) and returns the new report. */
    refresh(): Promise<FreshnessReport>;
  }

  /** Prefixes the banner (rich) or adds `freshness` (json). Error results pass through. */
  function decorate(res: ToolResult, report: FreshnessReport): ToolResult {
    const item = res.content[0];
    if (!item || item.type !== "text") return res;
    if (output === "json") {
      try {
        const obj = JSON.parse(item.text);
        if (obj && typeof obj === "object" && !Array.isArray(obj) && !("error" in obj)) {
          obj.freshness = freshnessJson(report);
          return { content: [{ type: "text" as const, text: JSON.stringify(obj, null, 2) }] };
        }
      } catch { /* not JSON */ }
      return res;
    }
    if (item.text.startsWith('{"error"')) return res;
    const banner = renderBanner(report);
    return banner ? { content: [{ type: "text" as const, text: `${banner}\n${item.text}` }] } : res;
  }

  /**
   * Runs a tool body against a board: lock + re-read (withBoard), ensureFresh, the body, then
   * (for mutating tools) a recheck so the banner reflects the result. "Not found" as upstream.
   */
  async function onBoard(
    id: string,
    fn: (bb: Blackboard, f: Fresh) => ToolResult | Promise<ToolResult>,
    o: { recheck?: boolean } = {},
  ): Promise<ToolResult> {
    const r = await withBoard(root, id, async bb => {
      const ctx = makeCtx(root, bb, { strict: opts.strict });
      const f: Fresh = {
        ctx,
        report: await ensureFresh(ctx, bb),
        refresh: async () => (f.report = await ensureFresh(ctx, bb)),
      };
      const res = await fn(bb, f);
      if (o.recheck) await f.refresh();
      return decorate(res, f.report);
    });
    return r.found ? r.value : errorResult(NOT_FOUND);
  }

  /** Resolves a user-supplied output path; refuses anything outside the project root. */
  function insideRoot(p: string): string | null {
    const abs = isAbsolute(p) ? resolve(p) : resolve(root, p);
    const rel = relative(root, abs);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
    return abs;
  }

  const server = new McpServer({ name: "citator", version: VERSION }, { instructions: INSTRUCTIONS });

  // ── Tool: bb_create ───────────────────────────────────────────────────

  server.registerTool(
    "bb_create",
    {
      description: "Create a new blackboard for structured reasoning. Returns the blackboard ID for subsequent calls.",
      inputSchema: {
        task: z.string().describe("What you want to analyze, investigate, or reason about."),
        metadata: z.string().optional().describe("Optional JSON metadata string."),
      },
    },
    async ({ task, metadata }) => {
      const bbId = randomUUID().slice(0, 8);
      let meta: Record<string, unknown> = {};
      if (metadata) {
        try { meta = JSON.parse(metadata); } catch { /* ignore */ }
      }
      const now = new Date().toISOString();
      const bb: Blackboard = {
        id: bbId,
        task,
        iteration: 0,
        entries: [],
        signals: [],
        documents: [],
        metadata: meta,
        created_at: now,
        updated_at: now,
      };
      createBoard(root, bb);

      const summary = bbSummary(bb);
      const payload = {
        blackboard_id: bbId,
        task,
        summary,
        entry_template: {
          type: "observation",
          content: "Concise source-grounded finding.",
          source: { document: "doc_id", section: "section name", evidence: "short quote" },
          confidence: 0.8,
          tags: [],
          opens_questions: [],
          supports_entries: [],
          contradicts_entries: [],
          addresses_signals: [],
        },
        next_steps: [
          "Read your source documents and call bb_add_document to register them.",
          "Call bb_add_entries with typed findings as you read and reason.",
          "Use opens_questions to flag unresolved issues (they become signals).",
          "Call bb_convergence before finalizing — resolve critical blockers first.",
          "Call bb_synthesis to assemble your final answer from blackboard state.",
        ],
      };

      return toolResult(payload, renderCreate(bbId, task, summary));
    },
  );

  // ── Tool: bb_add_document ─────────────────────────────────────────────

  server.registerTool(
    "bb_add_document",
    {
      description: "Register a document on the blackboard for provenance tracking. Prefer `path` (a project file): Citator extracts the text itself and detects later changes. Re-registering the same path or name adds a new version.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        name: z.string().describe("Document name or file path."),
        text: z.string().optional().describe("The full document text (optional when `path` is given)."),
        path: z.string().optional().describe("Project-relative or absolute path of the file; Citator extracts its text (docx, xlsx, eml, pdf, text, code)."),
        sections: z.array(z.string()).optional().describe("Section headings found in the document."),
      },
    },
    async ({ blackboard_id, name, text, path, sections }) => {
      if (text === undefined && !path) return errorResult("Provide text or path");
      return guarded(() => onBoard(blackboard_id, async (bb, f) => {
        const r = await registerDocument(f.ctx, bb, { name, text, path, sections });
        const doc = r.doc;
        const payload: Record<string, unknown> = {
          doc_id: doc.id,
          name: doc.name,
          text_length: doc.text.length,
          sections: doc.sections,
          summary: bbSummary(bb),
          version: doc.version,
          created: r.created,
          new_version: r.newVersion,
        };
        if (doc.path) payload.path = doc.path;
        if (doc.kind) payload.kind = doc.kind;
        if (r.warnings.length) payload.warnings = r.warnings;
        const extra = [
          `Version: v${doc.version}${r.created ? "" : r.newVersion ? " (new version)" : " (unchanged)"}${doc.path ? `  ·  path: ${doc.path}` : "  ·  detached (no path)"}`,
          ...r.warnings.map(w => `⚠ ${w}`),
        ];
        return toolResult(payload, renderAddDocument(doc.id, doc.name, doc.text.length, doc.sections, bb.documents, bbSummary(bb), bb, extra));
      }, { recheck: true }));
    },
  );

  // ── Tool: bb_add_entries ──────────────────────────────────────────────

  server.registerTool(
    "bb_add_entries",
    {
      description: `Add structured findings to the blackboard. The blackboard automatically: creates signals from opens_questions, marks contradictions as disputed, resolves signals from addresses_signals, and propagates confidence.`,
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        entries: z.union([
          z.array(z.object({
            type: z.enum(["observation", "analysis", "calculation", "strategy", "gap"]).optional().describe("Entry type (default: observation)."),
            label: z.string().optional().describe("Short human-readable label (3-6 words). Shown on graph nodes and cross-references. Example: 'Revenue growth slowing', 'Memory leak in worker pool'."),
            content: z.string().describe("The finding text."),
            source: z.object({
              document: z.string().describe("Document ID."),
              section: z.string().optional().describe("Section heading."),
              evidence: z.string().optional().describe("Short quote or source locator."),
            }).optional().describe("Source provenance."),
            confidence: z.number().min(0).max(1).optional().describe("Confidence 0.0-1.0 (default: 0.7)."),
            tags: z.array(z.string()).optional(),
            opens_questions: z.array(z.string()).optional().describe("Questions raised — become signals."),
            supports_entries: z.array(z.string()).optional().describe("Entry IDs this supports."),
            contradicts_entries: z.array(z.string()).optional().describe("Entry IDs this contradicts."),
            supersedes_entries: z.array(z.string()).optional().describe("Entry IDs this supersedes."),
            addresses_signals: z.array(z.string()).optional().describe("Signal IDs this resolves."),
            derived_from: z.array(z.string()).optional().describe("Entry IDs this finding rests on (its premises). If a premise goes stale, this entry is flagged suspect."),
          })),
          z.string().describe("JSON array of entry objects (legacy string format)."),
        ]).describe("Array of entry objects, or a JSON string encoding such an array."),
        worker_id: z.string().optional().describe("Who created these entries (default: agent)."),
      },
    },
    async ({ blackboard_id, entries, worker_id }) => {
      let rawEntries: unknown[];
      if (typeof entries === "string") {
        try {
          rawEntries = JSON.parse(entries);
        } catch (e) {
          return errorResult(`Invalid entries JSON: ${e}`);
        }
        if (!Array.isArray(rawEntries)) {
          return errorResult("entries must be a JSON array");
        }
      } else {
        rawEntries = entries;
      }

      return guarded(() => onBoard(blackboard_id, async (bb, f) => {
        const staleBefore = new Map(bb.entries.filter(isStale).map(e => [e.id, e]));
        const r = await addEntriesToBb(bb, rawEntries, worker_id || "agent", f.ctx);
        const warnings: string[] = [];
        for (const e of r.newEntries) {
          for (const p of e.derived_from ?? []) {
            const s = staleBefore.get(p);
            if (s) warnings.push(`${e.id} derives from ${p}, which is ${entryFlag(s)} (${s.freshness!.status}): re-verify ${p} first`);
          }
          for (const p of e.supports_entries) {
            const s = staleBefore.get(p);
            if (s) warnings.push(`${e.id} supports ${p}, which is ${entryFlag(s)} (${s.freshness!.status}): re-verify ${p} first`);
          }
        }
        const payload: Record<string, unknown> = {
          created_entries: r.newEntries.map(entryDict),
          new_signals: r.newSignals.map(signalDict),
          summary: bbSummary(bb),
          receipts: r.receipts.map(({ index, entry_id, status, line, warnings }) => ({ index, entry_id, status, line, warnings })),
        };
        if (r.rejected.length) payload.rejected = r.rejected;
        if (warnings.length) payload.warnings = warnings;
        const lines = new Map(r.receipts.filter(x => x.entry_id).map(x => [x.entry_id!, x.line]));
        return toolResult(payload, renderAddEntries(r.newEntries, r.newSignals, bb, lines, r.rejected, warnings));
      }, { recheck: true }));
    },
  );

  // ── Tool: bb_add_signal ───────────────────────────────────────────────

  server.registerTool(
    "bb_add_signal",
    {
      description: "Add a signal (question, gap, or issue) to the blackboard. Signals are deduplicated.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        signal_type: z.enum(["question", "convergence_gap", "contradiction_resolution", "source_gap"]).describe("Type of signal."),
        content: z.string().describe("Description of the question or gap."),
        priority: z.enum(["low", "medium", "high", "critical"]).optional().describe("Signal priority (default: medium)."),
        origin_entry: z.string().optional().describe("Entry ID that raised this signal."),
      },
    },
    async ({ blackboard_id, signal_type, content, priority, origin_entry }) =>
      onBoard(blackboard_id, bb => {
        const exists = bb.signals.some(
          s => s.status === "open" && s.content.toLowerCase() === content.toLowerCase(),
        );
        if (exists) {
          const payload = { deduped: true, summary: bbSummary(bb) };
          const fakeSig: Signal = { id: "", type: signal_type, content, origin_entry: origin_entry || "", priority: priority || "medium", status: "open", addressed_by: null, iteration_created: bb.iteration };
          return toolResult(payload, renderAddSignal(fakeSig, true, bb));
        }

        const sig: Signal = {
          id: nextSignalId(bb),
          type: signal_type,
          content,
          origin_entry: origin_entry || "",
          priority: priority || "medium",
          status: "open",
          addressed_by: null,
          iteration_created: bb.iteration,
        };
        bb.signals.push(sig);

        const payload = {
          signal: signalDict(sig),
          deduped: false,
          summary: bbSummary(bb),
        };
        return toolResult(payload, renderAddSignal(sig, false, bb));
      }),
  );

  // ── Tool: bb_get_state ────────────────────────────────────────────────

  server.registerTool(
    "bb_get_state",
    {
      description: "Inspect the current blackboard state: entries, signals, documents, and reasoning graph.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        entry_status: z.string().optional().describe("Comma-separated entry statuses to include (default: active,disputed)."),
        max_entries: z.number().optional().describe("Maximum entries to return (default: 100)."),
      },
    },
    async ({ blackboard_id, entry_status, max_entries }) =>
      onBoard(blackboard_id, bb => {
        const statuses = new Set((entry_status || "active,disputed").split(","));
        const filtered = bb.entries.filter(e => statuses.has(e.status)).slice(0, max_entries || 100);
        const openSigs = bb.signals.filter(s => s.status === "open");

        const payload = {
          blackboard_id: bb.id,
          task: bb.task,
          summary: bbSummary(bb),
          entries: filtered.map(entryDict),
          signals: openSigs.map(signalDict),
          documents: bb.documents.map(docDict),
        };
        return toolResult(payload, renderGetState(bb, filtered, openSigs));
      }),
  );

  // ── Tool: bb_mark_read ────────────────────────────────────────────────

  server.registerTool(
    "bb_mark_read",
    {
      description: "Mark document sections as read. Call this after you've read parts of a document to track coverage.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        doc_id: z.string().describe("Document ID."),
        sections: z.array(z.string()).optional().describe("Section names to mark as read. If omitted, marks entire document as read."),
      },
    },
    async ({ blackboard_id, doc_id, sections }) =>
      onBoard(blackboard_id, bb => {
        const doc = bb.documents.find(d => d.id === doc_id);
        if (!doc) return errorResult("Document not found");

        if (sections) {
          for (const s of sections) {
            if (!doc.sections_read.includes(s)) doc.sections_read.push(s);
          }
          if (doc.sections.length > 0 && doc.sections.every(s => doc.sections_read.includes(s))) {
            doc.read_status = "fully_read";
          } else if (doc.sections_read.length > 0) {
            doc.read_status = "partially_read";
          }
        } else {
          doc.sections_read = [...doc.sections];
          doc.read_status = "fully_read";
        }

        const payload = {
          doc_id: doc.id,
          read_status: doc.read_status,
          sections_read: doc.sections_read,
          summary: bbSummary(bb),
        };
        return toolResult(payload, renderMarkRead(doc, sections, bb));
      }),
  );

  // ── Tool: bb_search ───────────────────────────────────────────────────

  server.registerTool(
    "bb_search",
    {
      description: "Search documents AND entries on the blackboard for a pattern (case-insensitive).",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        query: z.string().describe("Text pattern to search for."),
        max_results: z.number().optional().describe("Maximum results (default: 20)."),
        context_chars: z.number().optional().describe("Characters of context around each match (default: 500)."),
      },
    },
    async ({ blackboard_id, query, max_results, context_chars }) =>
      onBoard(blackboard_id, bb => {
        const maxR = max_results || 20;
        const ctxChars = context_chars || 500;
        const results: Array<{ doc_id: string; name: string; start: number; end: number; snippet: string }> = [];
        const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        if (escaped.length > 0) {
          const pattern = new RegExp(escaped, "gi");
          for (const doc of bb.documents) {
            if (results.length >= maxR) break;
            pattern.lastIndex = 0;
            let match;
            while ((match = pattern.exec(doc.text)) !== null && results.length < maxR) {
              const start = Math.max(0, match.index - Math.floor(ctxChars / 2));
              const end = Math.min(doc.text.length, match.index + match[0].length + Math.floor(ctxChars / 2));
              results.push({ doc_id: doc.id, name: doc.name, start, end, snippet: doc.text.slice(start, end) });
            }
          }
        }

        type EntryMatch = { entry_id: string; type: string; content: string; confidence: number; status: string; flag?: string; freshness_reason?: string };
        const allMatches: EntryMatch[] = [];
        const ep = new RegExp(escaped, "i");
        for (const e of bb.entries) {
          if (ep.test(e.content)) {
            const m: EntryMatch = { entry_id: e.id, type: e.type, content: e.content, confidence: e.confidence, status: e.status };
            const fl = entryFlag(e);
            if (fl) m.flag = fl;
            if (fl === "red" || fl === "yellow") m.freshness_reason = e.freshness!.reason;
            allMatches.push(m);
          }
        }
        // Stale (red/yellow) results rank after the others; order is otherwise preserved.
        const staleRank = (m: EntryMatch) => (m.flag === "red" || m.flag === "yellow" ? 1 : 0);
        const entryMatches = allMatches.map((m, i) => ({ m, i })).sort((a, b) => staleRank(a.m) - staleRank(b.m) || a.i - b.i).map(x => x.m).slice(0, maxR);

        const payload = { query, document_results: results, entry_results: entryMatches, total_documents: results.length, total_entries: entryMatches.length };
        return toolResult(payload, renderSearch(query, results, entryMatches));
      }),
  );

  // ── Tool: bb_convergence ──────────────────────────────────────────────

  server.registerTool(
    "bb_convergence",
    {
      description: "Check if the blackboard analysis is complete. Returns blockers: critical signals, disputed entries, unread documents. Do NOT present a final answer while blockers exist.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
      },
    },
    async ({ blackboard_id }) =>
      onBoard(blackboard_id, bb => {
        const openSigs = bb.signals.filter(s => s.status === "open");
        const critical = openSigs.filter(s => s.priority === "critical");
        const high = openSigs.filter(s => s.priority === "high");
        const disputed = bb.entries.filter(e => e.status === "disputed");
        const unread = bb.documents.filter(d => d.read_status === "unread");
        const partial = bb.documents.filter(d => d.read_status === "partially_read");

        const liveEntries = bb.entries.filter(e => e.status === "active" || e.status === "disputed");
        const red = liveEntries.filter(e => entryFlag(e) === "red");
        const yellow = liveEntries.filter(e => entryFlag(e) === "yellow");

        const blockers: string[] = [];
        if (critical.length) blockers.push(`${critical.length} critical signal(s) unresolved`);
        if (disputed.length) blockers.push(`${disputed.length} disputed entry/entries`);
        if (unread.length) blockers.push(`${unread.length} document(s) completely unread`);
        if (red.length) blockers.push(`${red.length} stale finding(s) (red)`);
        if (yellow.length) blockers.push(`${yellow.length} suspect finding(s) (yellow)`);

        const payload = {
          converged: blockers.length === 0,
          blockers,
          critical_signals: critical.map(signalDict),
          high_signals: high.map(signalDict),
          disputed_entries: disputed.map(entryDict),
          unread_documents: unread.map(docDict),
          partially_read_documents: partial.map(docDict),
          stale_entries: [...red, ...yellow].map(entryDict),
          summary: bbSummary(bb),
        };
        return toolResult(payload, renderConvergence(bb));
      }),
  );

  // ── Tool: bb_synthesis ────────────────────────────────────────────────

  server.registerTool(
    "bb_synthesis",
    {
      description: "Get everything needed to synthesize a final answer. Returns must-include entries, disputed entries, and open signals. Base your answer on THIS, not on memory.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
      },
    },
    async ({ blackboard_id }) =>
      onBoard(blackboard_id, bb => {
        const { mustInclude, excluded } = synthesisSets(bb);
        const disputed = bb.entries.filter(e => e.status === "disputed");
        const openSigs = bb.signals.filter(s => s.status === "open");

        const payload = {
          task: bb.task,
          must_include_entries: mustInclude.map(entryDict),
          excluded_as_stale: excluded.map(entryDict),
          disputed_entries: disputed.map(entryDict),
          open_signals: openSigs.map(signalDict),
          documents: bb.documents.map(d => ({ name: d.name, read_status: d.read_status })),
          summary: bbSummary(bb),
        };
        return toolResult(payload, renderSynthesis(bb));
      }),
  );

  // ── Tool: bb_iterate ──────────────────────────────────────────────────

  server.registerTool(
    "bb_iterate",
    {
      description: "Advance the blackboard iteration. Optionally expires stale low/medium signals.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        expire_stale: z.boolean().optional().describe("Expire stale low/medium signals (default: true)."),
      },
    },
    async ({ blackboard_id, expire_stale }) =>
      onBoard(blackboard_id, bb => {
        const prevIteration = bb.iteration;
        bb.iteration++;
        const expired: Signal[] = [];
        if (expire_stale !== false) {
          const threshold = bb.iteration - 3;
          for (const s of bb.signals) {
            if (s.status === "open" && (s.priority === "low" || s.priority === "medium") && s.iteration_created < threshold) {
              s.status = "expired";
              expired.push(s);
            }
          }
        }

        const payload = {
          iteration: bb.iteration,
          expired_signals: expired.map(signalDict),
          summary: bbSummary(bb),
        };
        return toolResult(payload, renderIterate(bb, prevIteration, expired));
      }),
  );

  // ── Tool: bb_snapshot ─────────────────────────────────────────────────

  server.registerTool(
    "bb_snapshot",
    {
      description: "Save a named snapshot of the current blackboard state.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        label: z.string().optional().describe("Label for the snapshot."),
      },
    },
    async ({ blackboard_id, label }) =>
      onBoard(blackboard_id, bb => {
        const d = join(boardDir(root, blackboard_id), "snapshots");
        mkdirSync(d, { recursive: true });
        const ts = new Date().toISOString().replace(/[:.]/g, "-");
        const safeLabel = (label || "").replace(/[^\w-]/g, "_").slice(0, 50);
        const suffix = safeLabel ? `_${safeLabel}` : "";
        const path = join(d, `${ts}${suffix}.json`);
        writeFileSync(path, JSON.stringify(bb, null, 2), "utf-8");

        const payload = { path, summary: bbSummary(bb) };
        return toolResult(payload, renderSnapshot(path, bb));
      }),
  );

  // ── Tool: bb_freshness (Citator) ──────────────────────────────────────

  server.registerTool(
    "bb_freshness",
    {
      description: "Citator impact report: which findings went stale since their sources changed (🔴 changed/removed, 🟡 suspect), with old→new text, exact locators, dependents, and a re-read budget. Call at session start and whenever the banner appears.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        include: z.enum(["stale", "all"]).optional().describe("stale (default): the worklist only; all: also every entry's flag."),
        max_items: z.number().optional().describe("Maximum worklist items (default: 50)."),
      },
    },
    async ({ blackboard_id, include, max_items }) =>
      onBoard(blackboard_id, (bb, f) => {
        const r = f.report;
        const max = Math.max(1, max_items || 50);
        const payload: Record<string, unknown> = {
          counts: r.counts,
          statuses: r.statuses,
          changed_docs: r.changed_docs,
          added_docs: r.added_docs,
          missing_docs: r.missing_docs,
          unreadable_docs: r.unreadable_docs,
          worklist: r.worklist.slice(0, max),
          worklist_total: r.worklist.length,
          budget: r.budget,
        };
        if (include === "all") {
          payload.entries = bb.entries
            .filter(e => e.status !== "superseded" && e.status !== "retracted")
            .map(e => ({ entry_id: e.id, label: e.label, flag: entryFlag(e), status: e.freshness?.status, reason: e.freshness?.reason }));
        }
        return toolResult(payload, renderFreshness(r, max));
      }),
  );

  // ── Tool: bb_reverify (Citator) ───────────────────────────────────────

  server.registerTool(
    "bb_reverify",
    {
      description: "Resolve stale findings. confirm: the claim still holds (re-pins it to the current text, or to `evidence` if given; for 🟡 acknowledges the causes). update: creates a successor with new content/evidence and supersedes the old entry (dependents are asked to re-check). retract: withdraws it (dependents turn 🟡).",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        actions: z.array(z.object({
          entry_id: z.string().describe("Entry ID."),
          action: z.enum(["confirm", "update", "retract"]),
          content: z.string().optional().describe("update: the corrected finding text."),
          evidence: z.string().optional().describe("Verbatim quote from the CURRENT source text."),
          note: z.string().optional().describe("Why (kept in the reply)."),
        })).describe("Actions to apply, in order."),
      },
    },
    async ({ blackboard_id, actions }) =>
      guarded(() => onBoard(blackboard_id, async (bb, f) => {
        const { results } = await applyReverify(f.ctx, bb, actions);
        const after = await f.refresh();
        const payload = { results, remaining_worklist: after.worklist.slice(0, 50), counts: after.counts };
        return toolResult(payload, renderReverify(results, after));
      })),
  );

  // ── Tool: bb_watch (Citator) ──────────────────────────────────────────

  server.registerTool(
    "bb_watch",
    {
      description: "Watch a fact that must stay true. kind=absent: flag the entry 🟡 if the case-insensitive regex gains a new match (e.g. a governing-law clause appears in a new side letter). kind=unchanged: flag it if the set of matches changes. scope: doc ids/names/paths or project globs like contracts/**/*.docx (files created later are included).",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        entry_id: z.string().describe("Entry the watch protects."),
        kind: z.enum(["absent", "unchanged"]),
        pattern: z.string().describe("Case-insensitive regular expression."),
        scope: z.array(z.string()).optional().describe("Doc ids/names/paths or project globs (default: all registered documents)."),
      },
    },
    async ({ blackboard_id, entry_id, kind, pattern, scope }) =>
      guarded(() => onBoard(blackboard_id, async (bb, f) => {
        const entry = bb.entries.find(e => e.id === entry_id);
        if (!entry) return errorResult(`Entry ${entry_id} not found`);
        const sc = scope ?? [];
        const corpus = await watchCorpus(f.ctx, bb, sc);
        const items = explicitMatches(pattern, corpus);
        const n = bb.entries.reduce((k, e) => k + (e.watches?.length ?? 0), 0);
        const watch = { id: `w${n + 1}`, kind, scope: sc, pattern, fingerprint: fingerprint(items), matches_at_capture: items.length };
        entry.watches = [...(entry.watches ?? []), watch];
        const payload = { entry_id, watch, matches: items.slice(0, 20), corpus: corpus.map(c => c.key) };
        return toolResult(payload, renderWatch(entry_id, watch));
      }, { recheck: true })),
  );

  // ── Tool: bb_backfill (Citator) ───────────────────────────────────────

  server.registerTool(
    "bb_backfill",
    {
      description: "Give legacy or unanchored findings a receipt, deterministically (no LLM): for each active entry without one, find the single sentence of its cited document that clearly supports it. Weak or ambiguous matches are left unanchored rather than guessed.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        min_score: z.number().min(0).max(2).optional().describe("Minimum match score (default 0.55)."),
        min_margin: z.number().min(0).max(1).optional().describe("Minimum lead over the next-best passage (default 0.08)."),
      },
    },
    async ({ blackboard_id, min_score, min_margin }) =>
      guarded(() => onBoard(blackboard_id, async (bb, f) => {
        const r = await backfillBoard(f.ctx, bb, { minScore: min_score, minMargin: min_margin });
        return toolResult(r, renderBackfill(r));
      }, { recheck: true })),
  );

  // ── Tool: bb_list ─────────────────────────────────────────────────────

  server.registerTool(
    "bb_list",
    {
      description: "List all blackboards in this project. Call this FIRST to check for existing analysis you can build on.",
      inputSchema: {},
    },
    async () => {
      const results = listBoards(root);
      const payload = {
        blackboards: results,
        hint: results.length > 0
          ? "Existing blackboards found. Call bb_get_state on a relevant one to see its entries and continue the analysis."
          : "No existing blackboards. Call bb_create to start a new analysis.",
      };
      return toolResult(payload, renderList(results as unknown as Array<Record<string, unknown>>));
    },
  );

  // ── Tool: bb_diagram ──────────────────────────────────────────────────

  server.registerTool(
    "bb_diagram",
    {
      description: "Generate a Mermaid diagram of the blackboard reasoning graph. Copy the output into any Mermaid renderer for an interactive visual.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        entry_status: z.string().optional().describe("Comma-separated entry statuses to include (default: active,disputed)."),
        max_entries: z.number().optional().describe("Maximum entries in the diagram (default: 100)."),
        include_signals: z.boolean().optional().describe("Include signal nodes (default: true)."),
        direction: z.enum(["TD", "LR"]).optional().describe("Graph direction: TD (top-down) or LR (left-right). Default: TD."),
      },
    },
    async ({ blackboard_id, entry_status, max_entries, include_signals, direction }) =>
      onBoard(blackboard_id, bb => {
        const statusFilter = new Set((entry_status || "active,disputed").split(","));
        const { mermaid, counts } = renderMermaidDiagram(bb, {
          maxEntries: max_entries,
          includeSignals: include_signals,
          direction: direction as "TD" | "LR" | undefined,
          entryStatus: statusFilter,
        });

        const payload = { blackboard_id: bb.id, nodes: counts.nodes, edges: counts.edges, mermaid };
        const richText = renderDiagramConfirmation(counts.nodes, counts.edges) + "\n\n```mermaid\n" + mermaid + "\n```";
        return toolResult(payload, richText);
      }),
  );

  // ── Tool: bb_export ───────────────────────────────────────────────────

  server.registerTool(
    "bb_export",
    {
      description: "Export an interactive HTML visualization of the blackboard. Creates a self-contained file you can open in any browser — no server required.",
      inputSchema: {
        blackboard_id: z.string().describe("The blackboard ID."),
        path: z.string().optional().describe("Output file path. Default: .blackboard/<id>/exports/<timestamp>.html"),
      },
    },
    async ({ blackboard_id, path }) =>
      onBoard(blackboard_id, bb => {
        let outPath: string;
        if (path) {
          const safe = insideRoot(path);
          if (!safe) return errorResult("Export path must be inside the project directory");
          outPath = safe;
          mkdirSync(dirname(outPath), { recursive: true });
        } else {
          const exportDir = join(boardDir(root, blackboard_id), "exports");
          mkdirSync(exportDir, { recursive: true });
          const ts = new Date().toISOString().replace(/[:.]/g, "-");
          outPath = join(exportDir, `${ts}-blackboard.html`);
        }

        const { html, counts } = renderBlackboardExportHtml(bb);
        writeFileSync(outPath, html, "utf-8");

        const payload = { path: outPath, blackboard_id: bb.id, nodes: counts.nodes, edges: counts.edges };
        return toolResult(payload, renderExportConfirmation(outPath, bb, counts.nodes, counts.edges));
      }),
  );

  return server;
}

/** Serves the MCP protocol on stdin/stdout until the client disconnects. */
export async function startStdio(opts: ServerOptions): Promise<void> {
  const server = createServer(opts);
  await server.connect(new StdioServerTransport());
}
