// ensureFresh (spec §6.5): byte-hash every path document, version changes, verify stale receipts
// against their pinned snapshot, evaluate watches, propagate suspicion, report. No LLM, no network.

import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import picomatch from "picomatch";
import { CitatorError } from "../errors.js";
import { contextAround, occurrences } from "../core/anchor.js";
import { sha256 } from "../core/hash.js";
import { loose } from "../core/normalize.js";
import { extractNumbers, sameNumber } from "../core/numbers.js";
import { buildPremises, propagate, type PNode } from "../core/propagate.js";
import { detectSections } from "../core/sections.js";
import { align, sectionHash, unnumbered, verifyQuote, verifySection, type Segment, type VerifyResult } from "../core/verify.js";
import { evalWatch, explicitMatches, fingerprint, sectionRefs, type SectionRef } from "../core/watches.js";
import { detectKind, extractBuffer, readSource } from "../extract/index.js";
import type { Blackboard, Document, Entry, Flag, Freshness, Locator, Status } from "../types.js";
import type { BoardCtx } from "./context.js";
import { flagOf } from "./flags.js";
import { addVersion, canonicalText, fromPath, readSnapshot, resolveProjectPath } from "./documents.js";
import { formatLocator, locatorFor, sectionsOf } from "./locator.js";
import { syncStaleSignals, type PassageGroup } from "./signals.js";

export { flagOf };

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export interface DocChange { doc_id: string; name: string; from: number; to: number; changed_chars: number }

export interface WorkItem {
  entry_id: string;
  label: string;
  status: Status;
  flag: Flag;
  locator?: string;
  old_text?: string;
  new_text?: string;
  reason: string;
  impact: number;
  dependents: string[];
}

export interface FreshnessReport {
  checked_at: string;
  counts: Record<Flag, number>;
  statuses: Record<Status, number>;
  changed_docs: DocChange[];
  added_docs: string[];
  missing_docs: string[];
  unreadable_docs: string[];
  worklist: WorkItem[];
  budget: { passages: number; tokens: number; full_tokens: number; docs: number };
  /** Changed passages (one source_gap signal each). */
  passages: PassageGroup[];
  /** Diagnostics: files re-extracted and receipts re-verified in this call. */
  work: { extracted: number; verified: number };
}

const STATUSES: Status[] = ["current", "moved", "changed", "removed", "suspect", "unverified", "unanchored"];
const RED = new Set<Status>(["changed", "removed"]);

interface Verdict {
  status: Status;
  reason: string;
  old_text?: string;
  new_text?: string;
  new_locator?: Locator;
  against?: string;
}

/** Why a cause key exists: its owner entry and a human reason. */
interface KeyInfo { owner: string; kind: "red" | "watch" | "ref" | "hold" | "retracted" | "unreadable"; text: string }

function tokenJaccard(a: string, b: string): number {
  const ta = new Set(loose(a).split(" ").filter(Boolean));
  const tb = new Set(loose(b).split(" ").filter(Boolean));
  if (ta.size === 0 && tb.size === 0) return 1;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

// ── watch corpus ─────────────────────────────────────────────────────────

const SKIP_DIRS = new Set(["node_modules", ".git", ".blackboard"]);
const MAX_WALK = 20_000;
const extractCache = new Map<string, string>();

function walk(root: string): string[] {
  const out: string[] = [];
  const stack = [""];
  while (stack.length && out.length < MAX_WALK) {
    const rel = stack.pop()!;
    let items;
    try { items = readdirSync(join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const it of items) {
      const r = rel ? `${rel}/${it.name}` : it.name;
      if (it.isDirectory()) { if (!SKIP_DIRS.has(it.name)) stack.push(r); }
      else if (it.isFile()) out.push(r);
    }
  }
  return out;
}

async function fileText(root: string, rel: string): Promise<string | null> {
  try {
    const { bytes, kind } = readSource(join(root, rel));
    const h = sha256(bytes);
    const hit = extractCache.get(h);
    if (hit !== undefined) return hit;
    const text = canonicalText((await extractBuffer(bytes, kind, basename(rel))).text);
    if (extractCache.size >= 64) extractCache.delete(extractCache.keys().next().value!);
    extractCache.set(h, text);
    return text;
  } catch {
    return null;
  }
}

/**
 * The texts an explicit watch scans: registered documents named in `scope` (id, name or path),
 * plus project files matching the glob entries (files created later included). Empty scope =
 * every registered document. Keys are the document path (or name) / project-relative file path.
 */
export async function watchCorpus(ctx: BoardCtx, bb: Blackboard, scope: string[]): Promise<{ key: string; text: string }[]> {
  const out = new Map<string, string>();
  const live = bb.documents.filter((d) => !d.missing);
  const globs: string[] = [];
  if (scope.length === 0) for (const d of live) out.set(d.path ?? d.name, d.text);
  for (const s of scope) {
    const posix = s.replace(/\\/g, "/");
    const doc = live.find((d) => d.id === s || d.name === s || d.path === posix);
    if (doc) out.set(doc.path ?? doc.name, doc.text);
    else globs.push(posix);
  }
  if (globs.length) {
    const isMatch = picomatch(globs, { dot: false, nocase: process.platform === "win32" });
    for (const rel of walk(ctx.root)) {
      if (!isMatch(rel) || out.has(rel)) continue;
      const doc = live.find((d) => d.path === rel);
      const text = doc ? doc.text : await fileText(ctx.root, rel);
      if (text !== null) out.set(rel, text);
    }
  }
  return [...out].map(([key, text]) => ({ key, text })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// ── main ─────────────────────────────────────────────────────────────────

export async function ensureFresh(ctx: BoardCtx, bb: Blackboard): Promise<FreshnessReport> {
  const before = JSON.stringify(bb);
  const work = { extracted: 0, verified: 0 };
  const meta = (bb.metadata.citator ?? {}) as { schema?: number; last_check_at?: string };
  const versionBefore = new Map(bb.documents.map((d) => [d.id, d.version ?? 0]));
  const linked = new Set<string>();

  // 1. Auto-link legacy (path-less) documents whose name is a project file.
  for (const doc of bb.documents) {
    if (doc.path) continue;
    let rp: { abs: string; rel: string };
    try { rp = resolveProjectPath(ctx.root, doc.name); } catch { continue; }
    if (!existsSync(rp.abs) || detectKind(rp.abs) === null || bb.documents.some((d) => d.path === rp.rel)) continue;
    let c;
    try { c = await fromPath(ctx.root, rp.rel); } catch { continue; }
    work.extracted++;
    const stored = canonicalText(doc.text ?? "");
    if (!doc.versions?.length) {
      doc.version = 0;
      doc.versions = [];
      if (stored && tokenJaccard(stored, c.text) < 0.9) addVersion(ctx, bb, doc, { text: stored, headings: [] });
    }
    if (sha256(c.text) !== doc.content_hash) addVersion(ctx, bb, doc, c);
    doc.path = rp.rel;
    doc.kind = c.kind;
    doc.extractor = c.extractor;
    doc.bytes_hash = c.bytes_hash;
    doc.added_at ??= ctx.now();
    linked.add(doc.id);
  }

  // 2. Byte-hash every path document; re-extract only when the bytes differ.
  for (const doc of bb.documents) {
    if (!doc.path || linked.has(doc.id)) continue;
    let src: { bytes: Uint8Array; kind: NonNullable<Document["kind"]> };
    try {
      const { abs } = resolveProjectPath(ctx.root, doc.path);
      src = readSource(abs);
    } catch (err) {
      if (err instanceof CitatorError && err.code === "not_found") {
        doc.missing = true;
        if (doc.unreadable !== undefined) delete doc.unreadable;
      } else {
        const msg = (err as Error).message;
        if (doc.unreadable !== msg) doc.unreadable = msg;
        if (doc.missing) delete doc.missing;
      }
      continue;
    }
    if (doc.missing) delete doc.missing;
    const bytesHash = sha256(src.bytes);
    if (bytesHash === doc.bytes_hash) {
      if (doc.unreadable !== undefined) delete doc.unreadable;
      continue;
    }
    work.extracted++;
    let ex;
    try {
      ex = await extractBuffer(src.bytes, src.kind, basename(doc.path));
    } catch (err) {
      const msg = (err as Error).message;
      if (doc.unreadable !== msg) doc.unreadable = msg;
      continue;
    }
    if (doc.unreadable !== undefined) delete doc.unreadable;
    const text = canonicalText(ex.text);
    if (sha256(text) === doc.content_hash) {
      doc.bytes_hash = bytesHash;
      continue;
    }
    addVersion(ctx, bb, doc, { text, kind: ex.kind, extractor: ex.extractor, bytes_hash: bytesHash, headings: ex.headings });
    doc.sections = detectSections(text, ex.headings).map((s) => s.title);
  }

  const docById = new Map(bb.documents.map((d) => [d.id, d]));
  const baselines = new Map<string, { old: string; segs: Segment[] } | null>();
  const baseline = (doc: Document, version: number) => {
    const key = `${doc.id}:${version}`;
    if (!baselines.has(key)) {
      const old = readSnapshot(ctx.root, bb.id, doc.id, version);
      baselines.set(key, old === null ? null : { old, segs: align(old, doc.text) });
    }
    return baselines.get(key)!;
  };

  const verdicts = new Map<string, Verdict>();
  const keyInfo = new Map<string, KeyInfo>();
  const seeds = new Map<string, string[]>();
  const addSeed = (entry: Entry, key: string, info: Omit<KeyInfo, "owner">) => {
    keyInfo.set(key, { owner: entry.id, ...info });
    const list = seeds.get(entry.id);
    if (list) list.push(key);
    else seeds.set(entry.id, [key]);
  };
  const live = (e: Entry) => e.status !== "superseded" && e.status !== "retracted";

  const repin = (entry: Entry, doc: Document, res: { start: number; end: number }, status: "current" | "moved") => {
    const r = entry.receipt!;
    const text = doc.text;
    const loc = locatorFor(doc, text, res.start, res.end);
    r.doc_id = doc.id;
    r.start = res.start;
    r.end = res.end;
    if (r.level === "quote") {
      const quote = text.slice(res.start, res.end);
      const { prefix, suffix } = contextAround(text, res.start, res.end, 64);
      r.quote = quote;
      r.quote_hash = sha256(quote);
      r.prefix = prefix;
      r.suffix = suffix;
      r.locator = loc;
    } else {
      const sec = sectionsOf(text).find((s) => s.start === res.start);
      if (sec) {
        r.quote_hash = sectionHash(text, sec);
        r.section_title = sec.title;
        if (sec.number) r.section_number = sec.number;
        loc.section = sec.number ?? sec.title;
      }
      r.locator = loc;
    }
    r.doc_version = doc.version ?? 1;
    r.doc_content_hash = doc.content_hash ?? sha256(text);
    r.history.push({ version: r.doc_version, status, locator: loc, at: ctx.now() });
  };

  // 3. Verify receipts pinned to an older version of their document.
  for (const entry of bb.entries) {
    const r = entry.receipt;
    if (!r || !live(entry)) continue;
    const doc = docById.get(r.doc_id);
    if (!doc) {
      verdicts.set(entry.id, { status: "removed", reason: "document no longer registered" });
      continue;
    }
    if (doc.missing) {
      const hits: { doc: Document; start: number }[] = [];
      if (r.level === "quote" && r.quote) {
        for (const o of bb.documents) {
          if (o.id === doc.id || o.missing || o.unreadable) continue;
          for (const s of occurrences(o.text, r.quote)) hits.push({ doc: o, start: s });
          if (hits.length > 1) break;
        }
      }
      if (hits.length === 1) {
        repin(entry, hits[0].doc, { start: hits[0].start, end: hits[0].start + r.quote!.length }, "moved");
        verdicts.set(entry.id, { status: "moved", reason: `document relocated to ${hits[0].doc.path ?? hits[0].doc.name}` });
      } else {
        verdicts.set(entry.id, { status: "removed", reason: "file missing", old_text: r.quote });
      }
      continue;
    }
    if (doc.unreadable) {
      const key = `${entry.id}@${doc.id}:unreadable`;
      addSeed(entry, key, { kind: "unreadable", text: `source unreadable: ${doc.unreadable}` });
      continue;
    }
    const version = doc.version ?? 1;
    if (r.doc_version >= version) {
      const last = r.history[r.history.length - 1]?.status;
      verdicts.set(entry.id, { status: last === "moved" ? "moved" : "current", reason: last === "moved" ? "citation updated" : "unchanged" });
      continue;
    }
    const against = `${doc.id}v${version}`;
    const prev = entry.freshness;
    if (prev && prev.against === against && RED.has(prev.status)) {
      verdicts.set(entry.id, { status: prev.status, reason: prev.reason ?? "", old_text: prev.old_text, new_text: prev.new_text, new_locator: prev.new_locator, against });
      continue;
    }
    const base = baseline(doc, r.doc_version);
    if (!base) {
      addSeed(entry, `${entry.id}@${doc.id}:nosnapshot`, { kind: "unreadable", text: `baseline snapshot v${r.doc_version} is missing` });
      continue;
    }
    work.verified++;
    const res: VerifyResult = r.level === "quote"
      ? verifyQuote({ start: r.start, end: r.end, quote: r.quote ?? base.old.slice(r.start, r.end) }, base.old, doc.text, base.segs)
      : verifySection({ start: r.start, end: r.end, title: r.section_title ?? "", number: r.section_number, hash: r.quote_hash }, base.old, doc.text, base.segs);
    if ((res.status === "current" || res.status === "moved") && res.start !== undefined && res.end !== undefined) {
      repin(entry, doc, { start: res.start, end: res.end }, res.status);
      verdicts.set(entry.id, { status: res.status, reason: res.reason });
    } else {
      const v: Verdict = { status: res.status === "removed" ? "removed" : "changed", reason: res.reason, against };
      v.old_text = res.old_text ?? (r.level === "quote" ? r.quote : undefined);
      if (res.new_text !== undefined) v.new_text = res.new_text;
      if (res.start !== undefined && res.end !== undefined) v.new_locator = locatorFor(doc, doc.text, res.start, res.end);
      verdicts.set(entry.id, v);
    }
  }

  // Red entries seed propagation.
  for (const entry of bb.entries) {
    const v = verdicts.get(entry.id);
    if (!v || !RED.has(v.status) || !entry.receipt) continue;
    const doc = docById.get(entry.receipt.doc_id);
    addSeed(entry, `${entry.id}@${entry.receipt.doc_id}v${doc?.version ?? entry.receipt.doc_version}`, { kind: "red", text: redDetail(entry, v) });
  }

  // 4a. Reference watches: an amending reference to the receipt's section in text added after capture.
  const refCache = new Map<string, SectionRef[]>();
  // The receipt's own document: the version it was captured against is the baseline. Other documents: the last
  // version saved strictly before the receipt (a version saved in the same millisecond counts as
  // new, so a tie errs toward a yellow flag, never toward silence); the first version may tie.
  const refsSince = (doc: Document, capturedAt: string, knownVersion?: number): SectionRef[] => {
    const versions = doc.versions ?? [];
    let base: number | undefined = knownVersion;
    if (base === undefined) {
      for (const v of versions) if (v.captured_at < capturedAt) base = v.version;
      if (base === undefined && versions.length && versions[0].captured_at <= capturedAt) base = versions[0].version;
    }
    if (base === doc.version) return [];
    const key = `${doc.id}:${base ?? "full"}:${doc.version}`;
    let refs = refCache.get(key);
    if (!refs) {
      const all = sectionRefs(doc.text).filter((x) => x.amending);
      if (base === undefined) refs = all;
      else {
        const b = baseline(doc, base);
        // Only text added since capture counts: a referencing sentence that was already in the
        // baseline (moved, re-aligned by the diff, or with only its cross-references renumbered)
        // is not a new amendment.
        const oldWords = b ? unnumbered(b.old) : "";
        refs = b ? all.filter((x) => b.segs.some((s) => !s.eq && s.n1 > s.n0 && s.n0 < x.end && x.start < s.n1) && !oldWords.includes(unnumbered(x.sentence))) : [];
      }
      refCache.set(key, refs);
    }
    return refs;
  };
  for (const entry of bb.entries) {
    const r = entry.receipt;
    if (!r || !live(entry)) continue;
    const sec = r.section_number ?? (r.locator.section && /^\d+(?:\.\d+)*$/.test(r.locator.section) ? r.locator.section : undefined);
    if (!sec) continue;
    const acks = new Set(entry.acks ?? []);
    // doc_version moves forward as the receipt is re-checked; the history item stamped at
    // captured_at records the version the finding was written against.
    const captureVersion = r.history?.find((h) => h.at === r.captured_at)?.version;
    for (const doc of bb.documents) {
      if (doc.missing || doc.unreadable) continue;
      const hit = refsSince(doc, r.captured_at, doc.id === r.doc_id ? captureVersion : undefined).find((x) => x.number === sec || x.number.startsWith(`${sec}(`));
      if (!hit) continue;
      const key = `ref:${sec}@${doc.id}v${doc.version ?? 1}`;
      if (acks.has(key)) continue;
      const sentence = hit.sentence.length > 300 ? `${hit.sentence.slice(0, 297)}…` : hit.sentence;
      addSeed(entry, key, { kind: "ref", text: `§${sec} referenced by ${doc.path ?? doc.name}: "${sentence}"` });
      break;
    }
  }

  // 4b. Explicit watches.
  const corpusCache = new Map<string, { key: string; text: string }[]>();
  for (const entry of bb.entries) {
    if (!entry.watches?.length || !live(entry)) continue;
    for (const w of entry.watches) {
      const ck = JSON.stringify(w.scope);
      let corpus = corpusCache.get(ck);
      if (!corpus) { corpus = await watchCorpus(ctx, bb, w.scope); corpusCache.set(ck, corpus); }
      let res;
      try { res = evalWatch(w, corpus); } catch { continue; }
      if (!res.violated) continue;
      const key = `${w.id}@${fingerprint(explicitMatches(w.pattern, corpus)).slice(0, 12)}`;
      if ((entry.acks ?? []).includes(key)) continue;
      addSeed(entry, key, { kind: "watch", text: `watch ${w.id} (${w.kind} /${w.pattern}/) violated${res.sample ? `: ${res.sample}` : ""}` });
    }
  }

  // Holds and retracted premises.
  for (const entry of bb.entries) {
    if (entry.hold && live(entry)) addSeed(entry, `hold:${entry.id}@${entry.hold.at}`, { kind: "hold", text: entry.hold.reason });
    if (entry.status === "retracted") addSeed(entry, `${entry.id}:retracted`, { kind: "retracted", text: "retracted" });
  }

  // 5. Propagation: each cause key is a virtual seed node that its owner rests on.
  const premises = buildPremises(bb.entries);
  const nodes: PNode[] = [];
  const virtual = new Set<string>();
  for (const entry of bb.entries) {
    const own = seeds.get(entry.id) ?? [];
    const v = verdicts.get(entry.id);
    nodes.push({
      id: entry.id,
      premises: [...(premises.get(entry.id) ?? []), ...own.map((k) => `\u0000${k}`)],
      red: !!v && RED.has(v.status),
      acks: entry.acks ?? [],
    });
    for (const k of own) {
      if (virtual.has(k)) continue;
      virtual.add(k);
      nodes.push({ id: `\u0000${k}`, premises: [], red: false, seedKey: k, acks: [] });
    }
  }
  const { suspect } = propagate(nodes);

  const dependents = new Map<string, string[]>();
  for (const [id, ps] of premises) for (const p of ps) {
    const l = dependents.get(p);
    if (l) l.push(id);
    else dependents.set(p, [id]);
  }
  const transitive = (id: string): string[] => {
    const seen = new Set<string>([id]);
    const out: string[] = [];
    const stack = [...(dependents.get(id) ?? [])];
    while (stack.length) {
      const x = stack.pop()!;
      if (seen.has(x)) continue;
      seen.add(x);
      out.push(x);
      stack.push(...(dependents.get(x) ?? []));
    }
    return out.sort(byEntryId);
  };

  // 6. Statuses.
  const now = ctx.now();
  const counts: Record<Flag, number> = { green: 0, blue: 0, red: 0, yellow: 0, grey: 0 };
  const statuses = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  const worklist: WorkItem[] = [];
  for (const entry of bb.entries) {
    if (!live(entry)) continue;
    const v = verdicts.get(entry.id);
    const sus = suspect.get(entry.id);
    let f: Omit<Freshness, "checked_at">;
    if (v && RED.has(v.status)) {
      f = { status: v.status, reason: v.reason };
      if (v.old_text !== undefined) f.old_text = v.old_text;
      if (v.new_text !== undefined) f.new_text = v.new_text;
      if (v.new_locator) f.new_locator = v.new_locator;
      if (v.against) f.against = v.against;
    } else if (sus) {
      f = { status: "suspect", reason: describe(entry.id, sus.causes, sus.via, keyInfo), caused_by: sus.causes };
    } else if (v) {
      f = { status: v.status, reason: v.reason };
    } else if (entry.receipt === null) {
      f = { status: "unverified", reason: "evidence not found at write time" };
    } else if (entry.receipt === undefined) {
      f = (premises.get(entry.id) ?? []).length ? { status: "current", reason: "premises current" } : { status: "unanchored", reason: "no source receipt" };
    } else {
      f = { status: "current", reason: "unchanged" };
    }
    const flag = flagOf(f.status);
    let deps: string[] = [];
    if (flag === "red" || flag === "yellow") {
      deps = transitive(entry.id);
      if (deps.length) f.impact = deps.length;
    }
    setFreshness(entry, f, now);
    counts[flag]++;
    statuses[f.status]++;
    if (flag === "red" || flag === "yellow") {
      const doc = entry.receipt ? docById.get(entry.receipt.doc_id) : undefined;
      const loc = doc && entry.receipt ? formatLocator(doc, f.new_locator ?? entry.receipt.locator) : undefined;
      const item: WorkItem = {
        entry_id: entry.id,
        label: entry.label || (entry.content.length > 80 ? `${entry.content.slice(0, 77)}…` : entry.content),
        status: f.status,
        flag,
        reason: f.reason ?? "",
        impact: deps.length,
        dependents: deps.slice(0, 50),
      };
      if (loc) item.locator = loc;
      if (f.old_text !== undefined) item.old_text = f.old_text;
      if (f.new_text !== undefined) item.new_text = f.new_text;
      worklist.push(item);
    }
  }
  worklist.sort((a, b) => (a.flag === b.flag ? 0 : a.flag === "red" ? -1 : 1) || b.impact - a.impact || byEntryId(a.entry_id, b.entry_id));

  // 7. Report.
  const lastCheck = meta.last_check_at ?? earliestReceipt(bb);
  const changedDocs: DocChange[] = [];
  for (const doc of bb.documents) {
    const froms: number[] = [];
    const prevVersion = versionBefore.get(doc.id);
    if (prevVersion !== undefined && prevVersion > 0 && (doc.version ?? 0) > prevVersion) froms.push(prevVersion);
    for (const e of bb.entries) {
      const v = verdicts.get(e.id);
      if (v && RED.has(v.status) && e.receipt?.doc_id === doc.id && e.receipt.doc_version < (doc.version ?? 1)) froms.push(e.receipt.doc_version);
    }
    if (!froms.length) continue;
    const from = Math.min(...froms);
    const b = baseline(doc, from);
    const changed_chars = b ? b.segs.reduce((n, s) => n + (s.eq ? 0 : Math.max(s.o1 - s.o0, s.n1 - s.n0)), 0) : 0;
    changedDocs.push({ doc_id: doc.id, name: doc.name, from, to: doc.version ?? 1, changed_chars });
  }

  const passages = new Map<string, PassageGroup>();
  const redKeyToGroup = new Map<string, PassageGroup>();
  for (const entry of bb.entries) {
    const v = verdicts.get(entry.id);
    if (!v || !RED.has(v.status) || !entry.receipt || !live(entry)) continue;
    const doc = docById.get(entry.receipt.doc_id);
    const key = `${entry.receipt.doc_id}:${entry.receipt.start}`;
    let g = passages.get(key);
    if (!g) {
      g = { key, locator: doc ? formatLocator(doc, entry.receipt.locator) : entry.receipt.doc_id, red: [], affected: [], impact: 0 };
      passages.set(key, g);
    }
    g.red.push(entry.id);
    g.affected.push(entry.id);
    for (const k of seeds.get(entry.id) ?? []) if (keyInfo.get(k)?.kind === "red") redKeyToGroup.set(k, g);
  }
  for (const [id, sus] of suspect) {
    if (id.startsWith("\u0000")) continue;
    const groups = new Set(sus.causes.map((c) => redKeyToGroup.get(c)).filter((g): g is PassageGroup => !!g));
    for (const g of groups) if (!g.affected.includes(id)) g.affected.push(id);
  }
  for (const g of passages.values()) { g.affected.sort(byEntryId); g.impact = g.affected.length; }

  // Re-read budget: each passage once. Findings citing the same or overlapping text share it, and
  // the old wording of a changed passage is read once next to the new.
  const involved = new Set<string>();
  const spans = new Map<string, [number, number][]>();
  const oldTexts = new Set<string>();
  for (const w of worklist) {
    const e = bb.entries.find((x) => x.id === w.entry_id)!;
    if (!e.receipt) continue;
    involved.add(e.receipt.doc_id);
    const list = spans.get(e.receipt.doc_id) ?? [];
    list.push([e.receipt.start, e.receipt.end]);
    spans.set(e.receipt.doc_id, list);
    if (w.old_text) oldTexts.add(w.old_text);
  }
  let tokens = 0;
  let passagesCount = 0;
  for (const [id, list] of spans) {
    const text = docById.get(id)?.text ?? "";
    list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cur: [number, number] | undefined;
    const flush = () => { if (cur) { passagesCount++; tokens += estimateTokens(text.slice(cur[0], cur[1])); } };
    for (const [a, b] of list) {
      if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
      else { flush(); cur = [a, b]; }
    }
    flush();
  }
  for (const t of oldTexts) tokens += estimateTokens(t);
  let fullTokens = 0;
  for (const id of involved) fullTokens += estimateTokens(docById.get(id)?.text ?? "");
  tokens = Math.min(tokens, fullTokens);

  const report: FreshnessReport = {
    checked_at: now,
    counts,
    statuses,
    changed_docs: changedDocs,
    added_docs: lastCheck ? bb.documents.filter((d) => d.added_at && d.added_at > lastCheck).map((d) => d.name) : [],
    missing_docs: bb.documents.filter((d) => d.missing).map((d) => d.name),
    unreadable_docs: bb.documents.filter((d) => d.unreadable).map((d) => d.name),
    worklist,
    budget: { passages: passagesCount, tokens, full_tokens: fullTokens, docs: involved.size },
    passages: [...passages.values()],
    work,
  };
  syncStaleSignals(bb, report);

  if (!meta.schema || JSON.stringify(bb) !== before || report.added_docs.length) {
    bb.metadata.citator = { ...meta, schema: 1, last_check_at: now };
  }
  return report;
}

function earliestReceipt(bb: Blackboard): string | undefined {
  let min: string | undefined;
  for (const e of bb.entries) if (e.receipt?.captured_at && (!min || e.receipt.captured_at < min)) min = e.receipt.captured_at;
  return min;
}

function byEntryId(a: string, b: string): number {
  const na = /^e(\d+)$/.exec(a);
  const nb = /^e(\d+)$/.exec(b);
  if (na && nb) return Number(na[1]) - Number(nb[1]);
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameFreshness(a: Freshness | undefined, b: Omit<Freshness, "checked_at">): boolean {
  if (!a) return false;
  const { checked_at: _c, ...rest } = a;
  void _c;
  return JSON.stringify(rest, Object.keys(rest).sort()) === JSON.stringify(b, Object.keys(b).sort())
    && JSON.stringify(a.new_locator ?? null) === JSON.stringify(b.new_locator ?? null)
    && JSON.stringify(a.caused_by ?? null) === JSON.stringify(b.caused_by ?? null);
}

/** Replaces entry.freshness only when something other than the timestamp changed. */
function setFreshness(entry: Entry, f: Omit<Freshness, "checked_at">, now: string): void {
  if (sameFreshness(entry.freshness, f)) return;
  entry.freshness = { ...f, checked_at: now };
}

/** "§2.06 $50,000→$150,000" when a number changed, else a short old→new. */
function redDetail(entry: Entry, v: Verdict): string {
  const sec = entry.receipt?.locator.section;
  const where = sec ? (/^\d/.test(sec) ? `§${sec}` : sec) : "";
  if (v.status === "removed") return [where, v.reason === "file missing" ? "file missing" : "deleted"].filter(Boolean).join(" ");
  const oldN = extractNumbers(v.old_text ?? "", { ignoreRefs: true });
  const newN = extractNumbers(v.new_text ?? "", { ignoreRefs: true });
  const gone = oldN.find((o) => !newN.some((n) => sameNumber(o, n)));
  const came = newN.find((n) => !oldN.some((o) => sameNumber(o, n)));
  const clip = (s: string) => (s.length > 40 ? `${s.slice(0, 37)}…` : s);
  // A section receipt keeps no quote: name the edited sentence instead of an empty before→after.
  const edited = (s: string) => `edited: "${s.length > 80 ? `${s.slice(0, 77)}…` : s}"`;
  const change = gone && came ? `${gone.raw}→${came.raw}` : !v.old_text && v.new_text ? edited(v.new_text) : `"${clip(v.old_text ?? "")}"→"${clip(v.new_text ?? "")}"`;
  return [where, change].filter(Boolean).join(" ");
}

function describe(id: string, causes: string[], via: string[], info: Map<string, KeyInfo>): string {
  const first = causes[0];
  const k = info.get(first);
  const more = causes.length > 1 ? ` (+${causes.length - 1} more)` : "";
  if (!k) return `suspect: ${first}${more}`;
  if (k.owner === id) return `${k.text}${more}`;
  const direct = via.includes(k.owner);
  const hop = direct ? "" : ` via ${via[0]}`;
  switch (k.kind) {
    case "red": return `premise ${k.owner} changed (${k.text})${hop}${more}`.replace("changed (file missing)", "removed (file missing)");
    case "retracted": return `premise ${k.owner} retracted${hop}${more}`;
    default: return `premise ${k.owner}: ${k.text}${hop}${more}`;
  }
}
