// Import a Python stateful-swarm blackboard (blackboard_iter_*.json) into a Citator board, with
// receipts for every entry whose evidence can be found in the input documents (spec §6.8).
//
// Edge direction: in the swarm, X.supports lists X's premises, so it maps to X.derived_from
// (NOT to supports_entries, whose upstream meaning is the reverse).

import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { findSection } from "../core/sections.js";
import { CitatorError } from "../errors.js";
import type { Blackboard, Entry, Signal } from "../types.js";
import type { BoardCtx } from "./context.js";
import { registerDocument, resolveProjectPath, slug } from "./documents.js";
import { sectionsOf } from "./locator.js";
import { attachReceipt } from "./receipts.js";

export interface SwarmImportStats {
  entries: number;
  quote_receipts: number;
  section_receipts: number;
  unverified: number;
  unanchored: number;
  documents: number;
  warnings: string[];
}

const ENTRY_TYPES = new Set(["observation", "analysis", "calculation", "strategy", "gap"]);
const ENTRY_STATUS = new Set(["active", "disputed", "superseded", "retracted"]);
const SIGNAL_TYPES = new Set(["question", "convergence_gap", "contradiction_resolution", "source_gap"]);
const PRIORITIES = new Set(["low", "medium", "high", "critical"]);
const SIGNAL_STATUS = new Set(["open", "addressed", "expired"]);

const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});

/** "Section 4.01            Conditions (part 3)" → "Section 4.01 Conditions". */
export function cleanSectionLabel(label: string): string {
  return label.replace(/\s*\(part\s+\d+\)\s*$/i, "").replace(/\s+/g, " ").trim();
}

function listFiles(abs: string, rel: string, out: { rel: string; name: string }[], depth = 0): void {
  if (depth > 4) return;
  for (const name of readdirSync(abs)) {
    if (name.startsWith(".") || name === "node_modules") continue;
    const a = join(abs, name);
    const r = rel ? `${rel}/${name}` : name;
    const st = statSync(a);
    if (st.isDirectory()) listFiles(a, r, out, depth + 1);
    else if (st.isFile()) out.push({ rel: r, name });
  }
}

export async function importSwarm(
  ctx: BoardCtx,
  swarm: unknown,
  docsDir: string,
  opts: { id?: string } = {},
): Promise<{ bb: Blackboard; stats: SwarmImportStats }> {
  const s = obj(swarm);
  if (!Array.isArray(s.entries) || typeof s.task_instruction !== "string") {
    throw new CitatorError("invalid", "not a swarm blackboard: expected task_instruction and entries[]");
  }
  const dir = resolveProjectPath(ctx.root, docsDir);
  const now = ctx.now();
  const bb: Blackboard = {
    id: opts.id ?? "swarm-import",
    task: s.task_instruction,
    iteration: typeof s.iteration === "number" ? s.iteration : 0,
    entries: [],
    signals: [],
    documents: [],
    metadata: { imported_from: "irys-stateful-swarms", total_tokens_used: s.total_tokens_used ?? null },
    created_at: now,
    updated_at: now,
  };
  const warnings: string[] = [];

  // Documents: match each swarm document to a file in docsDir by slug.
  const files: { rel: string; name: string }[] = [];
  try { listFiles(dir.abs, dir.rel === "." ? "" : dir.rel, files); } catch { throw new CitatorError("not_found", `documents directory not found: ${docsDir}`); }
  const bySlug = new Map(files.map((f) => [slug(f.name), f] as const));
  for (const d of Array.isArray(s.documents) ? s.documents : []) {
    const name = str(obj(d).name);
    if (!name) continue;
    const f = bySlug.get(slug(name));
    if (!f) { warnings.push(`document ${name} not found in ${docsDir}`); continue; }
    try {
      const { doc } = await registerDocument(ctx, bb, { name, path: f.rel });
      bySlug.delete(slug(name));
      void doc;
    } catch (err) {
      warnings.push(`document ${name} could not be read: ${(err as Error).message}`);
    }
  }
  const resolveName = (ref: string) => {
    const k = slug(ref);
    return bb.documents.find((d) => slug(d.name) === k || (d.path !== undefined && slug(d.path) === k));
  };

  // Entries.
  const ids = new Set(s.entries.map((e: unknown) => str(obj(e).id)).filter(Boolean));
  const stats: SwarmImportStats = { entries: 0, quote_receipts: 0, section_receipts: 0, unverified: 0, unanchored: 0, documents: bb.documents.length, warnings };
  for (const raw of s.entries) {
    const r = obj(raw);
    const id = str(r.id);
    if (!id) { warnings.push("skipped an entry without an id"); continue; }
    const by = obj(r.created_by);
    const keep = (field: string, list: string[]) => {
      const missing = list.filter((x) => !ids.has(x));
      if (missing.length) warnings.push(`${id}: ${field} names unknown entr${missing.length > 1 ? "ies" : "y"} ${missing.join(", ")}`);
      return [...new Set(list.filter((x) => ids.has(x) && x !== id))];
    };
    const entry: Entry = {
      id,
      type: (ENTRY_TYPES.has(r.type) ? r.type : "observation") as Entry["type"],
      label: str(r.label),
      content: str(r.content),
      source: null,
      confidence: typeof r.confidence === "number" ? r.confidence : 0.5,
      status: (ENTRY_STATUS.has(r.status) ? r.status : "active") as Entry["status"],
      tags: strs(r.tags),
      created_by: str(by.worker_id, "swarm"),
      iteration: typeof by.iteration === "number" ? by.iteration : 0,
      opens_questions: [],
      supports_entries: [],
      contradicts_entries: keep("contradicts", strs(r.contradicts)),
      supersedes_entries: keep("supersedes", strs(r.supersedes)),
      addresses_signals: strs(r.addresses_signals),
    };
    const premises = keep("supports", strs(r.supports));
    if (premises.length) entry.derived_from = premises;
    bb.entries.push(entry);
    stats.entries++;

    const src = r.source && typeof r.source === "object" ? obj(r.source) : null;
    const docRef = src ? str(src.document).trim() : "";
    if (!src || !docRef) { stats.unanchored++; continue; }

    // A source naming several documents: use the first one we have.
    const parts = docRef.split(/\s*[;,]\s*|\s+and\s+/).filter(Boolean);
    const doc = parts.map(resolveName).find((d) => d !== undefined);
    if (parts.length > 1) warnings.push(`${id}: source names several documents (${docRef}); using ${doc?.name ?? "none found"}`);
    const section = cleanSectionLabel(str(src.section));
    const evidence = str(src.evidence).trim();
    entry.source = { document: doc?.name ?? docRef, section, evidence };
    if (!doc) {
      if (evidence) { entry.receipt = null; stats.unverified++; } else stats.unanchored++;
      continue;
    }
    // Without evidence, only a section that resolves earns a (section) receipt.
    if (!evidence && !(section && findSection(sectionsOf(doc.text), section))) { stats.unanchored++; continue; }
    const out = await attachReceipt(ctx, bb, entry, {});
    if (out.status === "pinned") stats.quote_receipts++;
    else if (out.status === "section") stats.section_receipts++;
    else if (out.status === "unverified") stats.unverified++;
    else stats.unanchored++;
  }

  // Signals.
  for (const raw of Array.isArray(s.signals) ? s.signals : []) {
    const r = obj(raw);
    if (!str(r.id)) continue;
    const sig: Signal = {
      id: str(r.id),
      type: (SIGNAL_TYPES.has(r.type) ? r.type : "question") as Signal["type"],
      content: str(r.content),
      origin_entry: str(r.origin_entry),
      priority: (PRIORITIES.has(r.priority) ? r.priority : "medium") as Signal["priority"],
      status: (SIGNAL_STATUS.has(r.status) ? r.status : "open") as Signal["status"],
      addressed_by: typeof r.addressed_by === "string" ? r.addressed_by : null,
      iteration_created: typeof r.iteration_created === "number" ? r.iteration_created : 0,
    };
    bb.signals.push(sig);
  }
  return { bb, stats };
}
