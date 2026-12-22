// Path-aware documents with versions and snapshots (spec §6.6 bb_add_document, §6.4.1 resolution).

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { CitatorError } from "../errors.js";
import { sha256 } from "../core/hash.js";
import { loose, normalize } from "../core/normalize.js";
import { detectSections } from "../core/sections.js";
import { detectKind, extractBuffer, readSource } from "../extract/index.js";
import type { Blackboard, DocVersion, Document } from "../types.js";
import { boardDir } from "../store.js";
import type { BoardCtx } from "./context.js";

const toPosix = (p: string) => p.split(sep).join("/").replace(/\\/g, "/");

function realOf(abs: string): string {
  // Nearest existing ancestor's realpath + the remaining (missing) parts.
  const missing: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = realpathSync.native(cur);
      return missing.length ? join(real, ...missing.reverse()) : real;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      missing.push(basename(cur));
      cur = parent;
    }
  }
}

/** Resolves a user path (either slash, relative or absolute) inside the project root; symlink escapes are refused. */
export function resolveProjectPath(root: string, p: string): { abs: string; rel: string } {
  const cleaned = p.trim().replace(/\\/g, "/");
  if (!cleaned) throw new CitatorError("invalid", "Empty path");
  const abs = isAbsolute(cleaned) || /^[A-Za-z]:\//.test(cleaned) ? resolve(cleaned) : resolve(root, cleaned);
  const realRoot = realOf(resolve(root));
  const real = realOf(abs);
  const rel = relative(realRoot, real);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new CitatorError("outside_root", `${p} is outside the project root; Citator only reads files inside it`);
  }
  return { abs: real, rel: toPosix(rel) };
}

/**
 * The canonical stored text of a document version: normalized, with trailing blank lines and
 * spaces dropped (so pasted text that differs only in a final newline is the same version).
 * Every ingestion point (registration, freshness re-extraction) must use this.
 */
export function canonicalText(text: string): string {
  return normalize(text).replace(/\s+$/u, "");
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "_");

/** Project-relative posix path of a version snapshot: .blackboard/<bb>/docs/<doc>.v<n>.txt */
export function snapshotFile(root: string, bbId: string, docId: string, version: number): string {
  return toPosix(relative(root, join(boardDir(root, bbId), "docs", `${safeName(docId)}.v${version}.txt`)));
}

export function writeSnapshot(root: string, bbId: string, docId: string, version: number, text: string): string {
  const rel = snapshotFile(root, bbId, docId, version);
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text, "utf-8");
  return rel;
}

/** The text of a stored version, or null when the snapshot is missing. */
export function readSnapshot(root: string, bbId: string, docId: string, version: number): string | null {
  const abs = join(root, snapshotFile(root, bbId, docId, version));
  return existsSync(abs) ? readFileSync(abs, "utf-8") : null;
}

function nextDocId(bb: Blackboard): string {
  let max = bb.documents.length;
  for (const d of bb.documents) {
    const m = /^doc_(\d+)$/.exec(d.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `doc_${max + 1}`;
}

export interface Content {
  text: string;
  kind?: Document["kind"];
  extractor?: string;
  bytes_hash?: string;
  headings: { line: number; level: number; title: string }[];
}

export async function fromPath(root: string, p: string): Promise<Content & { rel: string }> {
  const { abs, rel } = resolveProjectPath(root, p);
  const { bytes, kind } = readSource(abs);
  const ex = await extractBuffer(bytes, kind, basename(abs));
  return { rel, text: canonicalText(ex.text), kind: ex.kind, extractor: ex.extractor, bytes_hash: sha256(bytes), headings: ex.headings };
}

function sectionTitles(text: string, headings: Content["headings"]): string[] {
  return detectSections(text, headings).map((s) => s.title);
}

/** Appends a version (and its snapshot) and makes it current. */
export function addVersion(ctx: BoardCtx, bb: Blackboard, doc: Document, c: Content): void {
  const version = (doc.version ?? 0) + 1;
  const content_hash = sha256(c.text);
  const snapshot = writeSnapshot(ctx.root, bb.id, doc.id, version, c.text);
  const v: DocVersion = { version, content_hash, captured_at: ctx.now(), snapshot };
  if (c.extractor) v.extractor = c.extractor;
  doc.versions = [...(doc.versions ?? []), v];
  doc.version = version;
  doc.text = c.text;
  doc.content_hash = content_hash;
  if (c.kind) doc.kind = c.kind;
  if (c.extractor) doc.extractor = c.extractor;
  if (c.bytes_hash) doc.bytes_hash = c.bytes_hash;
  delete doc.missing;
  delete doc.unreadable;
}

/**
 * Gives a document registered by vanilla Blackboard MCP (no version) a normalized text, version 1
 * and its snapshot, so receipts always have a version to be verified against.
 */
export function ensureVersioned(ctx: BoardCtx, bb: Blackboard, doc: Document): void {
  if (doc.version && doc.versions?.length) return;
  const text = canonicalText(doc.text ?? "");
  doc.version = 0;
  doc.versions = [];
  addVersion(ctx, bb, doc, { text, headings: [] });
  doc.added_at ??= ctx.now();
}

export interface RegisterResult {
  doc: Document;
  created: boolean;
  newVersion: boolean;
  warnings: string[];
}

export async function registerDocument(
  ctx: BoardCtx,
  bb: Blackboard,
  args: { name: string; text?: string; path?: string; sections?: string[] },
): Promise<RegisterResult> {
  const warnings: string[] = [];
  let content: Content;
  let rel: string | undefined;
  if (args.path) {
    const c = await fromPath(ctx.root, args.path);
    rel = c.rel;
    content = c;
    if (args.text !== undefined && args.text.trim() && loose(args.text) !== loose(c.text)) warnings.push("using file extraction");
  } else if (args.text !== undefined) {
    content = { text: canonicalText(args.text), headings: [] };
  } else {
    throw new CitatorError("invalid", "Provide text or path");
  }

  // Identity: the path when there is one, else the name. A detached document with the same name
  // gains the path when it is registered by path.
  let doc = rel !== undefined
    ? bb.documents.find((d) => d.path === rel) ?? bb.documents.find((d) => !d.path && d.name === args.name)
    : bb.documents.find((d) => !d.path && d.name === args.name);

  const sections = args.sections?.length ? [...args.sections] : sectionTitles(content.text, content.headings);

  if (!doc) {
    doc = {
      id: nextDocId(bb),
      name: args.name,
      text: "",
      sections,
      sections_read: [],
      read_status: "unread",
      added_at: ctx.now(),
      version: 0,
      versions: [],
    };
    if (rel !== undefined) doc.path = rel;
    addVersion(ctx, bb, doc, content);
    bb.documents.push(doc);
    return { doc, created: true, newVersion: false, warnings };
  }

  ensureVersioned(ctx, bb, doc);
  if (rel !== undefined && !doc.path) doc.path = rel;
  if (sha256(content.text) === doc.content_hash) {
    if (content.bytes_hash) doc.bytes_hash = content.bytes_hash;
    if (args.sections?.length) doc.sections = sections;
    return { doc, created: false, newVersion: false, warnings };
  }
  addVersion(ctx, bb, doc, content);
  doc.sections = sections;
  return { doc, created: false, newVersion: true, warnings };
}

/** Lowercase, extension dropped, non-alphanumerics → "-": "Draft Credit Agreement.docx" → "draft-credit-agreement". */
export function slug(s: string): string {
  const base = basename(s.replace(/\\/g, "/")).replace(/\.[A-Za-z0-9]{1,5}$/, "");
  return base.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
}

/**
 * id → exact name → path → case-insensitive name → slug → auto-register a cited project file.
 * Returns undefined when nothing matches (or the file can't be registered).
 */
export async function resolveDocRef(ctx: BoardCtx, bb: Blackboard, ref: string): Promise<Document | undefined> {
  const r = ref.trim();
  if (!r) return undefined;
  const docs = bb.documents;
  let hit = docs.find((d) => d.id === r) ?? docs.find((d) => d.name === r);
  if (hit) return hit;

  let resolved: { abs: string; rel: string } | undefined;
  try { resolved = resolveProjectPath(ctx.root, r); } catch { /* not a project path */ }
  const posix = r.replace(/\\/g, "/");
  hit = docs.find((d) => d.path !== undefined && (d.path === posix || d.path === resolved?.rel));
  if (hit) return hit;

  const lower = r.toLowerCase();
  hit = docs.find((d) => d.name.toLowerCase() === lower || d.path?.toLowerCase() === posix.toLowerCase());
  if (hit) return hit;

  const s = slug(r);
  if (s) {
    hit = docs.find((d) => slug(d.name) === s || (d.path !== undefined && slug(d.path) === s));
    if (hit) return hit;
  }

  if (resolved && existsSync(resolved.abs) && detectKind(resolved.abs) !== null) {
    try {
      return (await registerDocument(ctx, bb, { name: resolved.rel, path: resolved.rel })).doc;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
