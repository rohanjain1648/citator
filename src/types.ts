// Derived from @iqidis/blackboard-mcp 0.2.4 (MIT, Copyright (c) 2026 Devansh). See NOTICE.md.
//
// The upstream interfaces are kept field-for-field so existing `.blackboard/<id>/state.json`
// files load unchanged. Everything Citator adds is optional (spec §6.2).

export interface EntrySource {
  document: string;
  section: string;
  evidence: string;
}

export interface Entry {
  id: string;
  type: "observation" | "analysis" | "calculation" | "strategy" | "gap";
  label: string;
  content: string;
  source: EntrySource | null;
  confidence: number;
  status: "active" | "disputed" | "superseded" | "retracted";
  tags: string[];
  created_by: string;
  iteration: number;
  opens_questions: string[];
  supports_entries: string[];
  contradicts_entries: string[];
  supersedes_entries: string[];
  addresses_signals: string[];

  // ── Citator (additive) ──
  /** Premises this entry rests on: the canonical dependency edge. */
  derived_from?: string[];
  /** undefined = legacy entry, never checked; null = write-time check failed (unverified). */
  receipt?: Receipt | null;
  watches?: Watch[];
  /** Last computed freshness (a cache; recomputed at every point of use). */
  freshness?: Freshness;
  /** Root-cause keys this entry was re-verified against (bb_reverify confirm). */
  acks?: string[];
  /** Manual suspicion that persists until the entry is confirmed (e.g. a premise was updated). */
  hold?: Hold;
}

export interface Signal {
  id: string;
  type: "question" | "convergence_gap" | "contradiction_resolution" | "source_gap";
  content: string;
  origin_entry: string;
  priority: "low" | "medium" | "high" | "critical";
  status: "open" | "addressed" | "expired";
  addressed_by: string | null;
  iteration_created: number;

  // ── Citator (additive) ──
  /** Identity of a Citator-managed signal (one per changed passage), used to dedupe and auto-close. */
  citator_key?: string;
}

export type DocKind = "text" | "markdown" | "code" | "docx" | "pdf" | "xlsx" | "eml";

export interface DocVersion {
  version: number;
  content_hash: string;
  captured_at: string;
  /** Project-relative path of the snapshot file: .blackboard/<id>/docs/<doc>.v<n>.txt */
  snapshot: string;
  extractor?: string;
}

export interface Document {
  id: string;
  name: string;
  text: string;
  sections: string[];
  sections_read: string[];
  read_status: "unread" | "partially_read" | "fully_read";

  // ── Citator (additive) ──
  /** Project-relative posix path. No path = "detached" (versions change only on re-registration). */
  path?: string;
  kind?: DocKind;
  /** sha256 of the raw bytes of the current version. */
  bytes_hash?: string;
  /** sha256 of the normalized extracted text of the current version. */
  content_hash?: string;
  version?: number;
  versions?: DocVersion[];
  /** e.g. "docx:mammoth@1.13.1+norm@1" (determinism guard). */
  extractor?: string;
  added_at?: string;
  /** Set when the file at `path` no longer exists. */
  missing?: boolean;
  /** Set (to the error message) when the file exists but can no longer be extracted. */
  unreadable?: string;
}

export interface Blackboard {
  id: string;
  task: string;
  iteration: number;
  entries: Entry[];
  signals: Signal[];
  documents: Document[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface BbSummary {
  iteration: number;
  total_entries: number;
  active_entries: number;
  entry_types: Record<string, number>;
  open_signals: number;
  critical_signals: number;
  documents: number;
  documents_unread: number;
}

// ── Citator types (spec §6.2) ─────────────────────────────────────────

export type Status = "current" | "moved" | "changed" | "removed" | "suspect" | "unverified" | "unanchored";
export type Flag = "green" | "blue" | "red" | "yellow" | "grey";

export interface Locator {
  /** 1-based lines (docx: paragraphs) of the normalized text. */
  line_start: number;
  line_end: number;
  /** pdf: 1-based page, and the line within that page. */
  page?: number;
  page_line?: number;
  /** xlsx: sheet name and 1-based row. */
  sheet?: string;
  row?: number;
  /** Innermost section: its number ("2.06") or, without one, its title. */
  section?: string;
}

export interface ReceiptHistoryItem {
  version: number;
  status: string;
  locator: Locator;
  at: string;
}

export interface Receipt {
  doc_id: string;
  level: "quote" | "section";
  /** Normalized quote (quote receipts) — the exact source text pinned. */
  quote?: string;
  /** Normalized context, at most 64 chars each. */
  prefix?: string;
  suffix?: string;
  /** Offsets into the anchored version's normalized text. */
  start: number;
  end: number;
  locator: Locator;
  /** Section receipts: the heading title and number, used to re-find the section. */
  section_title?: string;
  section_number?: string;
  /** Quote receipts: sha256(quote). Section receipts: sectionHash() (loose text, heading number removed). */
  quote_hash: string;
  doc_version: number;
  doc_content_hash: string;
  method: "write-check" | "fuzzy" | "section" | "backfill" | "reverify";
  match_score?: number;
  occurrences?: number;
  warnings?: string[];
  /** Chain of custody. */
  history: ReceiptHistoryItem[];
  captured_at: string;
}

export interface Freshness {
  status: Status;
  reason?: string;
  checked_at: string;
  old_text?: string;
  new_text?: string;
  new_locator?: Locator;
  /** Premise entry ids, watch ids or doc ids (root-cause keys). */
  caused_by?: string[];
  /** Count of transitive dependents. */
  impact?: number;
  /** "<doc_id>v<version>" a red verdict was computed against (lets later checks reuse it). */
  against?: string;
}

export interface Watch {
  id: string;
  kind: "absent" | "unchanged";
  /** Doc ids or project globs such as "contracts/**\/*.docx". */
  scope: string[];
  /** Case-insensitive regular expression. */
  pattern: string;
  fingerprint: string;
  matches_at_capture: number;
}

export interface Hold {
  reason: string;
  caused_by: string[];
  at: string;
}
