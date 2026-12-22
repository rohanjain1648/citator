// The point-of-use banner (spec §6.6) and its JSON twin.

import type { FreshnessReport } from "../board/freshness.js";

function docParts(r: FreshnessReport): string[] {
  return [
    ...r.changed_docs.map((d) => `${d.name} v${d.from}→v${d.to}`),
    ...r.added_docs.map((n) => `${n} added`),
    ...r.missing_docs.map((n) => `${n} missing`),
    ...r.unreadable_docs.map((n) => `${n} unreadable`),
  ];
}

/**
 * "⚖ Citator: 41 red · 12 yellow · 17 moved (citations updated) · draft.docx v1→v2, amendment-1.docx added. Don't present…"
 * Empty when every finding is green (or unanchored legacy) and no document changed.
 */
export function renderBanner(r: FreshnessReport): string {
  const parts: string[] = [];
  if (r.counts.red) parts.push(`${r.counts.red} red`);
  if (r.counts.yellow) parts.push(`${r.counts.yellow} yellow`);
  if (r.counts.blue) parts.push(`${r.counts.blue} moved (citations updated)`);
  if (r.statuses.unverified) parts.push(`${r.statuses.unverified} unverified`);
  const docs = docParts(r);
  if (!parts.length && !docs.length) return "";
  if (docs.length) parts.push(docs.join(", "));
  return `⚖ Citator: ${parts.join(" · ")}. Don't present red/yellow as current; call bb_freshness for the worklist.`;
}

export function freshnessJson(r: FreshnessReport): Record<string, unknown> {
  const stale = r.counts.red + r.counts.yellow;
  return {
    counts: r.counts,
    statuses: r.statuses,
    changed_docs: r.changed_docs,
    added_docs: r.added_docs,
    missing_docs: r.missing_docs,
    unreadable_docs: r.unreadable_docs,
    worklist_size: r.worklist.length,
    hint: stale
      ? "Don't present red/yellow findings as current. Call bb_freshness for the worklist, then bb_reverify (confirm, update or retract)."
      : "All receipted findings are current.",
  };
}
