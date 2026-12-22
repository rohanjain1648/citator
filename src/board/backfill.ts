// bb_backfill (spec §6.7): give legacy / unanchored entries a receipt when one sentence of their
// cited document clearly supports them. Ambiguous or weak matches stay unanchored.

import { contextAround } from "../core/anchor.js";
import { bestWindow, buildIdf, candidateWindows, DEFAULT_DELTA, DEFAULT_TAU, type Idf } from "../core/backfill.js";
import { sha256 } from "../core/hash.js";
import { findSection } from "../core/sections.js";
import type { Blackboard, Document, Entry, Receipt } from "../types.js";
import type { BoardCtx } from "./context.js";
import { ensureVersioned, resolveDocRef } from "./documents.js";
import { formatLocator, locatorFor, sectionsOf } from "./locator.js";

export interface BackfillItem {
  entry_id: string;
  status: "anchored" | "skipped";
  locator?: string;
  score?: number;
  reason?: string;
}

export interface BackfillResult {
  anchored: number;
  skipped: number;
  items: BackfillItem[];
}

/** Entries backfill considers: active, never anchored (receipt undefined), with a cited document. */
export function needsBackfill(e: Entry): boolean {
  return (e.status === "active" || e.status === "disputed") && e.receipt === undefined && e.type !== "strategy";
}

export async function backfillBoard(
  ctx: BoardCtx,
  bb: Blackboard,
  opts: { minScore?: number; minMargin?: number } = {},
): Promise<BackfillResult> {
  const tau = opts.minScore ?? DEFAULT_TAU;
  const delta = opts.minMargin ?? DEFAULT_DELTA;
  const idfs = new Map<string, Idf>();
  const idfOf = (doc: Document) => {
    let idf = idfs.get(doc.id);
    if (!idf) {
      idf = buildIdf(candidateWindows(doc.text).map((w) => doc.text.slice(w.start, w.end)));
      idfs.set(doc.id, idf);
    }
    return idf;
  };

  const items: BackfillItem[] = [];
  for (const e of bb.entries) {
    if (!needsBackfill(e)) continue;
    const skip = (reason: string, score?: number) => items.push({ entry_id: e.id, status: "skipped", reason, ...(score !== undefined ? { score: round(score) } : {}) });
    if (!e.source?.document.trim()) { skip("no source document"); continue; }
    const doc = await resolveDocRef(ctx, bb, e.source.document);
    if (!doc) { skip(`document "${e.source.document}" not found`); continue; }
    ensureVersioned(ctx, bb, doc);
    const text = doc.text;
    const section = e.source.section.trim() ? findSection(sectionsOf(text), e.source.section) : undefined;
    const within = section ? { start: section.start, end: section.end } : undefined;
    const best = bestWindow(text, e.content, idfOf(doc), within);
    if (!best || best.score < tau) { skip("no sentence scores above the threshold", best?.score); continue; }
    if (best.margin < delta) { skip(`ambiguous: another passage scores within ${delta}`, best.score); continue; }

    const quote = text.slice(best.start, best.end);
    const locator = locatorFor(doc, text, best.start, best.end);
    const { prefix, suffix } = contextAround(text, best.start, best.end, 64);
    const at = ctx.now();
    const version = doc.version ?? 1;
    const receipt: Receipt = {
      doc_id: doc.id,
      level: "quote",
      quote,
      prefix,
      suffix,
      start: best.start,
      end: best.end,
      locator,
      quote_hash: sha256(quote),
      doc_version: version,
      doc_content_hash: doc.content_hash ?? sha256(text),
      method: "backfill",
      match_score: round(best.score),
      occurrences: 1,
      history: [{ version, status: "current", locator, at }],
      captured_at: at,
    };
    e.receipt = receipt;
    items.push({ entry_id: e.id, status: "anchored", locator: formatLocator(doc, locator), score: round(best.score) });
  }
  const anchored = items.filter((i) => i.status === "anchored").length;
  return { anchored, skipped: items.length - anchored, items };
}

const round = (x: number) => Math.round(x * 1000) / 1000;
