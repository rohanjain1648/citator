// Write-time receipts (spec §6.4): pin the cited evidence to the source text, or say why not.

import { cleanQuote, contextAround, findQuote } from "../core/anchor.js";
import { sha256 } from "../core/hash.js";
import { lintClaim } from "../core/lint.js";
import { findSection } from "../core/sections.js";
import { sectionHash } from "../core/verify.js";
import type { Blackboard, Document, Entry, Receipt } from "../types.js";
import type { BoardCtx } from "./context.js";
import { ensureVersioned, resolveDocRef } from "./documents.js";
import { formatLocator, locatorFor, sectionsOf } from "./locator.js";

export interface ReceiptOutcome {
  status: "pinned" | "section" | "unverified" | "none" | "rejected";
  /** One-line summary for the reply, e.g. "✓ pinned draft-credit-agreement.docx ¶212 (§2.06)". */
  line: string;
  warnings: string[];
}

function knownTerms(doc: Document, sectionTitle?: string): string[] {
  const terms = [doc.name, doc.name.replace(/\.[A-Za-z0-9]{1,5}$/, "")];
  if (doc.path) terms.push(doc.path.split("/").pop()!.replace(/\.[A-Za-z0-9]{1,5}$/, ""));
  if (sectionTitle) terms.push(sectionTitle, sectionTitle.replace(/^(?:section|article|schedule|§)\s*[\w.]+\s*/i, ""));
  return terms;
}

function withWarnings(line: string, lint: string[]): string {
  return lint.length ? `${line} · ${lint.map((w) => `⚠ ${w}`).join(" · ")}` : line;
}

/**
 * Sets `entry.receipt` from `raw.source` (undefined: no source; null: evidence not found) and
 * returns the reply line. Never throws for bad evidence: the entry is stored unverified.
 */
export async function attachReceipt(ctx: BoardCtx, bb: Blackboard, entry: Entry, raw: Record<string, unknown>): Promise<ReceiptOutcome> {
  void raw;
  const src = entry.source;
  if (!src || !src.document.trim()) return { status: "none", line: "· no source", warnings: [] };

  const doc = await resolveDocRef(ctx, bb, src.document);
  if (!doc) {
    entry.receipt = null;
    return { status: "unverified", line: `⚠ document "${src.document}" not found: stored unverified`, warnings: [] };
  }
  ensureVersioned(ctx, bb, doc);
  const text = doc.text;
  const sections = sectionsOf(text);
  const section = src.section.trim() ? findSection(sections, src.section) : undefined;
  const base = {
    doc_id: doc.id,
    doc_version: doc.version ?? 1,
    doc_content_hash: doc.content_hash ?? sha256(text),
    captured_at: ctx.now(),
  };

  const quote = cleanQuote(src.evidence ?? "");
  if (quote) {
    const hit = findQuote(text, quote, section ? { within: { start: section.start, end: section.end } } : {});
    if (!hit.found) {
      entry.receipt = null;
      const lint = lintClaim(entry.content, quote, { knownTerms: knownTerms(doc, section?.title) });
      const closest = hit.closest && hit.closest.score > 0
        ? ` (closest ${formatLocator(doc, { ...locatorFor(doc, text, hit.closest.start, hit.closest.end), section: undefined }, { name: false })}, ${hit.closest.score.toFixed(2)})`
        : "";
      return { status: "unverified", line: withWarnings(`⚠ evidence not found: stored unverified${closest}`, lint), warnings: lint };
    }
    const pinned = text.slice(hit.start, hit.end);
    const locator = locatorFor(doc, text, hit.start, hit.end);
    const lint = lintClaim(entry.content, pinned, { knownTerms: knownTerms(doc, section?.title) });
    const warnings = [...hit.warnings, ...lint];
    const { prefix, suffix } = contextAround(text, hit.start, hit.end, 64);
    const receipt: Receipt = {
      ...base,
      level: "quote",
      quote: pinned,
      prefix,
      suffix,
      start: hit.start,
      end: hit.end,
      locator,
      quote_hash: sha256(pinned),
      method: hit.method === "fuzzy" ? "fuzzy" : "write-check",
      occurrences: hit.occurrences,
      history: [{ version: base.doc_version, status: "current", locator, at: base.captured_at }],
    };
    if (hit.method === "fuzzy") receipt.match_score = hit.score;
    if (warnings.length) receipt.warnings = warnings;
    entry.receipt = receipt;
    const notes = hit.warnings.map((w) => (w === "paraphrased" ? `paraphrased (${hit.score.toFixed(2)})` : w));
    let line = `✓ pinned ${formatLocator(doc, locator)}`;
    if (notes.length) line += ` · ${notes.join(" · ")}`;
    return { status: "pinned", line: withWarnings(line, lint), warnings };
  }

  if (section) {
    const locator = locatorFor(doc, text, section.start, section.start);
    locator.line_end = locatorFor(doc, text, Math.max(section.start, section.end - 1), section.end).line_end;
    const receipt: Receipt = {
      ...base,
      level: "section",
      start: section.start,
      end: section.end,
      locator: { ...locator, section: section.number ?? section.title },
      quote_hash: sectionHash(text, section),
      section_title: section.title,
      method: "section",
      history: [],
    };
    if (section.number) receipt.section_number = section.number;
    receipt.history.push({ version: base.doc_version, status: "current", locator: receipt.locator, at: base.captured_at });
    entry.receipt = receipt;
    const shown = { ...receipt.locator, line_end: receipt.locator.line_start };
    return { status: "section", line: `◐ section receipt ${formatLocator(doc, shown)}`, warnings: [] };
  }

  entry.receipt = null;
  const why = src.section.trim() ? `section "${src.section}" not found` : "no evidence quote or section";
  return { status: "unverified", line: `⚠ ${why}: stored unverified`, warnings: [] };
}
