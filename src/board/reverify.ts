// bb_reverify (spec §6.8.2): confirm, update or retract stale findings.

import { cleanQuote, contextAround, cuts, findQuote } from "../core/anchor.js";
import { sha256 } from "../core/hash.js";
import { findSection } from "../core/sections.js";
import { align, sectionHash, verifyQuote, verifySection } from "../core/verify.js";
import type { Blackboard, Document, Entry } from "../types.js";
import { addEntriesToBb } from "../logic.js";
import type { BoardCtx } from "./context.js";
import { readSnapshot } from "./documents.js";
import { flagOf } from "./freshness.js";
import { locatorFor, sectionsOf } from "./locator.js";

export interface ReverifyAction {
  entry_id: string;
  action: "confirm" | "update" | "retract";
  content?: string;
  evidence?: string;
  note?: string;
}

export interface ReverifyResult {
  entry_id: string;
  ok: boolean;
  message: string;
  successor?: string;
}

function pinQuote(ctx: BoardCtx, entry: Entry, doc: Document, start: number, end: number): void {
  const prev = entry.receipt;
  const text = doc.text;
  const version = doc.version ?? 1;
  const quote = text.slice(start, end);
  const locator = locatorFor(doc, text, start, end);
  const { prefix, suffix } = contextAround(text, start, end, 64);
  const at = ctx.now();
  entry.receipt = {
    doc_id: doc.id,
    level: "quote",
    quote,
    prefix,
    suffix,
    start,
    end,
    locator,
    quote_hash: sha256(quote),
    doc_version: version,
    doc_content_hash: doc.content_hash ?? sha256(text),
    method: "reverify",
    history: [...(prev?.history ?? []), { version, status: "current", locator, at }],
    captured_at: prev?.captured_at ?? at,
  };
}

/** Grows [start,end) so neither edge splits a word or number. */
function toTokens(text: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  let e = end;
  while (s > 0 && cuts(text, s)) s--;
  while (e < text.length && cuts(text, e)) e++;
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  return { start: s, end: e };
}

async function confirm(ctx: BoardCtx, bb: Blackboard, entry: Entry, a: ReverifyAction): Promise<ReverifyResult> {
  const id = entry.id;
  const status = entry.freshness?.status;
  const r = entry.receipt;
  const doc = r ? bb.documents.find((d) => d.id === r.doc_id) : undefined;

  if (a.evidence !== undefined && a.evidence.trim()) {
    const target = doc ?? (entry.source ? bb.documents.find((d) => d.id === entry.source!.document || d.name === entry.source!.document || d.path === entry.source!.document) : undefined);
    if (!target) return { entry_id: id, ok: false, message: `entry ${id} has no registered source document to anchor evidence in` };
    const hit = findQuote(target.text, cleanQuote(a.evidence));
    if (!hit.found) return { entry_id: id, ok: false, message: `evidence not found in the current ${target.name}` };
    pinQuote(ctx, entry, target, hit.start, hit.end);
    if (entry.source) entry.source.evidence = a.evidence;
    delete entry.hold;
    return { entry_id: id, ok: true, message: `re-anchored to the current ${target.name}` };
  }

  const flag = status ? flagOf(status) : undefined;
  if (flag === "red" && r && doc) {
    if (status === "removed") return { entry_id: id, ok: false, message: `${id}'s passage was removed: confirm with evidence from the current text, update, or retract` };
    const old = readSnapshot(ctx.root, bb.id, doc.id, r.doc_version);
    if (old === null) return { entry_id: id, ok: false, message: `baseline snapshot of ${doc.name} v${r.doc_version} is missing: confirm with evidence` };
    if (r.level === "section") {
      const res = verifySection({ start: r.start, end: r.end, title: r.section_title ?? "", number: r.section_number, hash: r.quote_hash }, old, doc.text);
      const sec = res.start !== undefined ? sectionsOf(doc.text).find((s) => s.start === res.start) : (r.section_number ? findSection(sectionsOf(doc.text), r.section_number) : undefined);
      if (!sec) return { entry_id: id, ok: false, message: `section not found in the current ${doc.name}` };
      const locator = { ...locatorFor(doc, doc.text, sec.start, sec.start), section: sec.number ?? sec.title };
      r.start = sec.start;
      r.end = sec.end;
      r.quote_hash = sectionHash(doc.text, sec);
      r.section_title = sec.title;
      if (sec.number) r.section_number = sec.number;
      r.locator = locator;
      r.doc_version = doc.version ?? 1;
      r.doc_content_hash = doc.content_hash ?? sha256(doc.text);
      r.method = "reverify";
      r.history.push({ version: r.doc_version, status: "current", locator, at: ctx.now() });
    } else {
      const res = verifyQuote({ start: r.start, end: r.end, quote: r.quote ?? old.slice(r.start, r.end) }, old, doc.text, align(old, doc.text));
      if (res.start === undefined || res.end === undefined) return { entry_id: id, ok: false, message: `no current passage for ${id}: confirm with evidence` };
      const span = toTokens(doc.text, res.start, res.end);
      pinQuote(ctx, entry, doc, span.start, span.end);
    }
    delete entry.hold;
    return { entry_id: id, ok: true, message: `confirmed against ${doc.name} v${doc.version}` };
  }

  if (flag === "yellow") {
    const causes = entry.freshness?.caused_by ?? [];
    entry.acks = [...new Set([...(entry.acks ?? []), ...causes])];
    delete entry.hold;
    return { entry_id: id, ok: true, message: `acknowledged ${causes.length} cause(s)` };
  }

  if (entry.hold) {
    delete entry.hold;
    return { entry_id: id, ok: true, message: "hold cleared" };
  }
  return { entry_id: id, ok: true, message: "already current" };
}

async function update(ctx: BoardCtx, bb: Blackboard, entry: Entry, a: ReverifyAction): Promise<ReverifyResult> {
  const raw: Record<string, unknown> = {
    type: entry.type,
    label: entry.label,
    content: a.content ?? entry.content,
    confidence: entry.confidence,
    tags: entry.tags,
    supports_entries: entry.supports_entries,
    supersedes_entries: [entry.id],
  };
  if (entry.derived_from?.length) raw.derived_from = entry.derived_from;
  if (entry.source) raw.source = { ...entry.source, evidence: a.evidence ?? entry.source.evidence };
  const r = await addEntriesToBb(bb, [raw], entry.created_by, ctx);
  if (r.rejected.length || !r.newEntries.length) {
    return { entry_id: entry.id, ok: false, message: `successor rejected: ${r.rejected[0]?.reason ?? "not created"}` };
  }
  const succ = r.newEntries[0];
  const hold = { reason: `premise ${entry.id} updated → ${succ.id}: re-check`, caused_by: [entry.id, succ.id], at: ctx.now() };
  for (const d of bb.entries) {
    if (d.id === succ.id || d.id === entry.id) continue;
    const viaDerived = d.derived_from?.includes(entry.id);
    const viaSupports = entry.supports_entries.includes(d.id);
    if (!viaDerived && !viaSupports) continue;
    if (viaDerived) d.derived_from = [...new Set(d.derived_from!.map((x) => (x === entry.id ? succ.id : x)))];
    d.hold = hold;
  }
  return { entry_id: entry.id, ok: true, message: `superseded by ${succ.id} (${r.receipts[0]?.line ?? "no receipt"})`, successor: succ.id };
}

export async function applyReverify(ctx: BoardCtx, bb: Blackboard, actions: ReverifyAction[]): Promise<{ results: ReverifyResult[] }> {
  const results: ReverifyResult[] = [];
  for (const a of actions) {
    const entry = bb.entries.find((e) => e.id === a.entry_id);
    if (!entry) { results.push({ entry_id: a.entry_id, ok: false, message: `entry ${a.entry_id} not found` }); continue; }
    if (entry.status === "superseded" || entry.status === "retracted") {
      results.push({ entry_id: entry.id, ok: false, message: `entry ${entry.id} is ${entry.status}` });
      continue;
    }
    switch (a.action) {
      case "confirm": results.push(await confirm(ctx, bb, entry, a)); break;
      case "update": results.push(await update(ctx, bb, entry, a)); break;
      case "retract":
        entry.status = "retracted";
        delete entry.hold;
        results.push({ entry_id: entry.id, ok: true, message: `retracted${a.note ? `: ${a.note}` : ""}` });
        break;
      default:
        results.push({ entry_id: a.entry_id, ok: false, message: `unknown action ${String((a as { action: unknown }).action)}` });
    }
  }
  return { results };
}
