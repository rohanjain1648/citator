// docx → one line per non-empty paragraph, heading or list item (¶N = line N); table rows become
// one line with cells joined by " | ". Text comes from mammoth's HTML, whose headings (h1–h6,
// from Word heading styles) become HeadingHints.

// mammoth is loaded on first use: importing it costs ~0.8 s, which would delay MCP server startup.
type Mammoth = typeof import("mammoth");
let mammothLoad: Promise<Mammoth> | undefined;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loadMammoth = (): Promise<Mammoth> => (mammothLoad ??= import("mammoth").then((m: any) => (m.default ?? m) as Mammoth));
import { normalize } from "../core/normalize.js";
import type { HeadingHint } from "../core/sections.js";
import { decodeEntities } from "./html.js";

const TOKEN = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|([^<]+)/g;

export function htmlToLines(html: string): { lines: string[]; headings: HeadingHint[] } {
  const lines: string[] = [];
  const headings: HeadingHint[] = [];
  let block: string[] = [];
  let headingLevel = 0;
  let tableDepth = 0;
  let row: string[] | null = null;
  let cell: string[] | null = null;

  const push = (text: string, level = 0) => {
    const line = normalize(text.replace(/\s+/g, " "));
    if (!line) return;
    lines.push(line);
    if (level) headings.push({ line: lines.length, level, title: line });
  };
  const flush = () => {
    if (block.length) push(block.join(""), headingLevel);
    block = [];
    headingLevel = 0;
  };
  const append = (s: string) => {
    if (tableDepth > 0) cell?.push(s);
    else block.push(s);
  };

  for (const m of html.matchAll(TOKEN)) {
    if (m[3] !== undefined) {
      append(decodeEntities(m[3]));
      continue;
    }
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (tag === "table") {
      if (!closing) {
        if (tableDepth === 0) flush();
        tableDepth++;
      } else {
        tableDepth = Math.max(0, tableDepth - 1);
      }
    } else if (tableDepth > 0) {
      if (tableDepth === 1 && tag === "tr") {
        if (!closing) row = [];
        else if (row) {
          const cells = row.map(c => c.replace(/\s+/g, " ").trim()).filter(Boolean);
          if (cells.length) push(cells.join(" | "));
          row = null;
        }
      } else if (tableDepth === 1 && (tag === "td" || tag === "th")) {
        if (!closing) cell = [];
        else if (cell) {
          row?.push(cell.join(""));
          cell = null;
        }
      } else if (/^(p|h[1-6]|li|br|tr|td|th)$/.test(tag)) {
        cell?.push(" ");
      }
    } else if (/^h[1-6]$/.test(tag)) {
      flush();
      if (!closing) headingLevel = Number(tag[1]);
    } else if (tag === "p" || tag === "li" || tag === "ul" || tag === "ol") {
      flush();
    } else if (tag === "br") {
      append(" ");
    }
  }
  flush();
  return { lines, headings };
}

export async function extractDocx(buf: Uint8Array): Promise<{ lines: string[]; headings: HeadingHint[] }> {
  const mammoth = await loadMammoth();
  const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength) });
  return htmlToLines(value);
}
