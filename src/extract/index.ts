// File → normalized text (spec §6.3). The same pinned extractor always produces the text being
// compared, so Citator snapshots its own extraction, never text an agent pasted.

import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { createRequire } from "node:module";
import type { DocKind } from "../types.js";
import { CitatorError } from "../errors.js";
import { normalize } from "../core/normalize.js";
import type { HeadingHint } from "../core/sections.js";
import { extractDocx } from "./docx.js";
import { extractEml } from "./eml.js";
import { extractXlsx } from "./xlsx.js";
import { extractPdf } from "./pdf.js";

export type { DocKind, HeadingHint };

export const MAX_BYTES = 20 * 1024 * 1024;
const NORM = "norm@1";

export interface Extracted {
  kind: DocKind;
  /** Normalized text. */
  text: string;
  /** Extractor identity, e.g. "docx:mammoth@1.13.1+norm@1" (determinism guard). */
  extractor: string;
  headings: HeadingHint[];
}

const EXTENSIONS: Record<string, DocKind> = {};
const add = (kind: DocKind, exts: string) => exts.split(" ").forEach(e => (EXTENSIONS[`.${e}`] = kind));
add("text", "txt text log csv tsv rst adoc org tex");
add("markdown", "md markdown mdx mkd");
add(
  "code",
  "ts tsx js jsx mjs cjs py pyi rb go rs java kt kts scala c h cc cpp cxx hpp hh cs swift m mm php sh bash zsh fish ps1 psm1 bat cmd sql r lua pl pm dart vue svelte astro json jsonc json5 yaml yml toml ini cfg conf properties xml xsd html htm css scss sass less gradle tf hcl proto graphql gql ex exs erl hrl clj cljs elm hs ml mli nim zig sol",
);
add("docx", "docx");
add("xlsx", "xlsx");
add("eml", "eml");
add("pdf", "pdf");

const BINARY = new Set(
  "png jpg jpeg gif bmp webp ico tif tiff heic psd zip gz tgz bz2 xz 7z rar tar exe dll so dylib bin o a lib obj class jar war pyc pyo wasm doc xls ppt pptx odt ods odp rtf mp3 mp4 m4a mov avi mkv wav flac ogg woff woff2 ttf otf eot sqlite db mdb pdb dmg iso"
    .split(" ")
    .map(e => `.${e}`),
);

function hasUtf16Bom(b: Uint8Array): boolean {
  return b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff));
}

function looksLikeText(head: Uint8Array): boolean {
  if (hasUtf16Bom(head)) return true;
  if (head.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/** Kind by extension; for unknown extensions, sniff the first bytes for UTF-8 text. */
export function detectKind(path: string, head?: Uint8Array): DocKind | null {
  const ext = extname(path).toLowerCase();
  if (Object.hasOwn(EXTENSIONS, ext)) return EXTENSIONS[ext];
  if (BINARY.has(ext) || !head) return null;
  return looksLikeText(head) ? "text" : null;
}

function decodeText(buf: Uint8Array): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2));
  return new TextDecoder("utf-8").decode(buf);
}

const requireFromHere = createRequire(import.meta.url);
function pkgVersion(name: string): string {
  try {
    return (requireFromHere(`${name}/package.json`) as { version: string }).version;
  } catch {
    return "unknown";
  }
}
const EXTRACTORS: Record<DocKind, string> = {
  text: `text:utf8+${NORM}`,
  markdown: `markdown:utf8+${NORM}`,
  code: `code:utf8+${NORM}`,
  docx: `docx:mammoth@${pkgVersion("mammoth")}+${NORM}`,
  xlsx: `xlsx:jszip@${pkgVersion("jszip")}+${NORM}`,
  eml: `eml:citator@1+${NORM}`,
  pdf: `pdf:unpdf+${NORM}`,
};

/** Reads a file with the 20 MB cap and kind detection; throws CitatorError on any refusal. */
export function readSource(abs: string): { bytes: Uint8Array; kind: DocKind } {
  const name = basename(abs);
  let size: number;
  try {
    const st = statSync(abs);
    if (st.isDirectory()) throw new CitatorError("unreadable", `${name} is a directory, not a file`);
    if (!st.isFile()) throw new CitatorError("unreadable", `${name} is not a regular file`);
    size = st.size;
  } catch (err) {
    if (err instanceof CitatorError) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new CitatorError("not_found", `File not found: ${name}`);
    throw new CitatorError("unreadable", `Cannot read ${name}: ${(err as Error).message}`);
  }
  if (size > MAX_BYTES) {
    throw new CitatorError("too_large", `${name} is ${(size / 1024 / 1024).toFixed(1)} MB; Citator reads files up to 20 MB`);
  }
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(abs);
  } catch (err) {
    throw new CitatorError("unreadable", `Cannot read ${name}: ${(err as Error).message}`);
  }
  const kind = detectKind(abs, bytes.subarray(0, 8192));
  if (!kind) throw new CitatorError("unsupported", `${name}: unsupported file type (binary, no text extractor)`);
  return { bytes, kind };
}

export async function extractBuffer(buf: Uint8Array, kind: DocKind, name = "document"): Promise<Extracted> {
  try {
    switch (kind) {
      case "text":
      case "markdown":
      case "code":
        return { kind, text: normalize(decodeText(buf)), extractor: EXTRACTORS[kind], headings: [] };
      case "docx": {
        const { lines, headings } = await extractDocx(buf);
        return { kind, text: lines.join("\n"), extractor: EXTRACTORS.docx, headings };
      }
      case "xlsx":
        return { kind, text: normalize((await extractXlsx(buf)).join("\n")), extractor: EXTRACTORS.xlsx, headings: [] };
      case "eml":
        return { kind, text: normalize(extractEml(buf)), extractor: EXTRACTORS.eml, headings: [] };
      case "pdf":
        return { kind, text: normalize(await extractPdf(buf)), extractor: EXTRACTORS.pdf, headings: [] };
    }
  } catch (err) {
    if (err instanceof CitatorError) throw err;
    throw new CitatorError("unreadable", `Could not read ${name} as ${kind}: ${(err as Error).message}`);
  }
}

export async function extractFile(abs: string): Promise<Extracted> {
  const { bytes, kind } = readSource(abs);
  return extractBuffer(bytes, kind, basename(abs));
}
