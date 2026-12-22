// One source_gap signal per changed passage (spec §6.6 "Signals are grouped, not flooded").

import type { Blackboard, Signal } from "../types.js";
import { nextSignalId } from "../store.js";
import type { FreshnessReport } from "./freshness.js";

export interface PassageGroup {
  /** "<doc_id>:<start>" of the old pin. */
  key: string;
  locator: string;
  /** Red entries pinned to the passage. */
  red: string[];
  /** Red entries plus every entry whose suspicion traces back to them. */
  affected: string[];
  impact: number;
}

function priorityOf(impact: number): Signal["priority"] {
  return impact >= 10 ? "high" : impact >= 3 ? "medium" : "low";
}

/** Opens/updates one signal per changed passage; closes (addressed by "citator") those no longer stale. Never "critical". */
export function syncStaleSignals(bb: Blackboard, report: FreshnessReport): void {
  const groups = report.passages ?? [];
  const live = new Set(groups.map((g) => g.key));
  for (const g of groups) {
    const n = g.affected.length;
    const content = `Re-verify ${n} finding${n === 1 ? "" : "s"} affected by ${g.locator} change`;
    const priority = priorityOf(g.affected.length);
    const open = bb.signals.find((s) => s.citator_key === g.key && s.status === "open");
    if (open) {
      if (open.content !== content) open.content = content;
      if (open.priority !== priority) open.priority = priority;
      continue;
    }
    bb.signals.push({
      id: nextSignalId(bb),
      type: "source_gap",
      content,
      origin_entry: g.red[0],
      priority,
      status: "open",
      addressed_by: null,
      iteration_created: bb.iteration,
      citator_key: g.key,
    });
  }
  for (const s of bb.signals) {
    if (s.citator_key && s.status === "open" && !live.has(s.citator_key)) {
      s.status = "addressed";
      s.addressed_by = "citator";
    }
  }
}
