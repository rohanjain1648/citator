// Section detection (spec §6.3): docx heading styles, markdown `#`, and legal patterns
// (ARTICLE, Section 2.06, §, Schedule 5.10). Each section spans to the next heading of equal or
// higher level.

import { loose } from "./normalize.js";

/** A heading reported by an extractor (e.g. a docx "Heading 1" paragraph); `line` is 1-based. */
export interface HeadingHint {
  line: number;
  level: number;
  title: string;
}

export interface Section {
  title: string;
  number?: string;
  level: number;
  start: number;
  end: number;
  /** 1-based line of the heading. */
  line: number;
  kind?: "article" | "section" | "schedule" | "heading";
}

interface HeadingMatch {
  title: string;
  number?: string;
  level: number;
  kind: NonNullable<Section["kind"]>;
}

const MAX_TITLE = 120;

/** Short, mostly-capitalized text such as "Agency Fee" or "DEFINITIONS" (not a sentence). */
function isTitleLike(s: string): boolean {
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 12) return false;
  if (!/[a-z]/.test(s) && /[A-Z]/.test(s)) return true;
  if (!/^[A-Z0-9("'§]/.test(words[0])) return false;
  const significant = words.filter(w => w.replace(/[^A-Za-z]/g, "").length >= 4);
  if (significant.length === 0) return true;
  const capitalized = significant.filter(w => /^[^A-Za-z]*[A-Z]/.test(w)).length;
  return capitalized / significant.length >= 0.6;
}

/** The title part of a heading line: up to the first sentence break (". ", ":", ";"). */
function titlePart(rest: string): string {
  const cut = rest.search(/\.\s|\.$|:\s|:$|;/);
  return (cut === -1 ? rest : rest.slice(0, cut)).trim().slice(0, 100);
}

/** "- Defined Terms", "| Defined Terms", "– Fees" → the title after the separator. */
function unseparated(rest: string): string {
  return rest.replace(/^[-\u2013\u2014|:]\s+/, "");
}

function dots(n: string): number {
  return (n.match(/\./g) || []).length;
}

/** Recognizes a heading line; `null` for body text, cross-references, amounts and list items. */
export function matchHeading(line: string): HeadingMatch | null {
  let m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
  if (m) {
    if (!m[2]) return null;
    const num = /^(\d+(?:\.\d+)*)\b/.exec(m[2])?.[1] ?? matchHeading(m[2])?.number;
    return { title: m[2].slice(0, MAX_TITLE), number: num, level: m[1].length, kind: "heading" };
  }

  m = /^(ARTICLE|Article)\s+([IVXLCDM]+|\d+)\b\.?\s*(.*)$/.exec(line);
  if (m) {
    m[3] = unseparated(m[3]);
    const rest = titlePart(m[3]);
    if (m[3].trim() && !isTitleLike(rest)) return null;
    return { title: `${m[1]} ${m[2]}${rest ? ` ${rest}` : ""}`, number: m[2], level: 1, kind: "article" };
  }

  m = /^(SECTION|Section|Sec\.|§+)\s*(\d+(?:\.\d+)*)\.?(?=\s|$)\s*(.*)$/.exec(line);
  if (m && (m[1].startsWith("§") || /\s/.test(line.charAt(m[1].length)))) {
    m[3] = unseparated(m[3]);
    const rest = titlePart(m[3]);
    if (m[3].trim() && !isTitleLike(rest)) return null;
    const head = m[1].startsWith("§") ? `§ ${m[2]}` : `${m[1]} ${m[2]}`;
    return { title: `${head}${rest ? ` ${rest}` : ""}`, number: m[2], level: 1 + dots(m[2]), kind: "section" };
  }

  if (line.length >= MAX_TITLE) return null;

  m = /^(SCHEDULE|Schedule|EXHIBIT|Exhibit|ANNEX|Annex|APPENDIX|Appendix)\s+([A-Z0-9][A-Za-z0-9.-]*)\s*(.*)$/.exec(line);
  if (m) {
    const id = m[2].replace(/\.+$/, "");
    const rest = m[3].trim().replace(/\.$/, "");
    if (rest && (!isTitleLike(rest) || titlePart(rest) !== rest)) return null;
    return { title: line.replace(/\.$/, ""), number: id, level: 1, kind: "schedule" };
  }

  m = /^(\d+(?:\.\d+)+)\.?\s+(.+)$/.exec(line) ?? /^(\d+)\.\s+(.+)$/.exec(line);
  if (m) {
    const rest = m[2].replace(/\.$/, "");
    if (!isTitleLike(rest) || titlePart(rest) !== rest) return null;
    return { title: line.replace(/\.$/, ""), number: m[1], level: 1 + dots(m[1]), kind: "heading" };
  }
  return null;
}

export function detectSections(text: string, hints: HeadingHint[] = []): Section[] {
  const hintByLine = new Map(hints.map(h => [h.line, h]));
  const found: Array<Omit<Section, "end">> = [];
  let offset = 0;
  let lineNo = 0;
  for (const line of text.split("\n")) {
    lineNo++;
    const hint = hintByLine.get(lineNo);
    const m = matchHeading(line);
    if (hint) {
      const title = (hint.title || line).slice(0, MAX_TITLE);
      const number = m?.number ?? matchHeading(title)?.number ?? /^(\d+(?:\.\d+)+)\b/.exec(title)?.[1];
      found.push({ title, number, level: Math.max(1, Math.min(6, hint.level)), start: offset, line: lineNo, kind: m?.kind ?? "heading" });
    } else if (m) {
      found.push({ title: m.title, number: m.number, level: m.level, start: offset, line: lineNo, kind: m.kind });
    }
    offset += line.length + 1;
  }
  return found.map((s, i) => {
    let end = text.length;
    for (let j = i + 1; j < found.length; j++) {
      if (found[j].level <= s.level) {
        end = found[j].start;
        break;
      }
    }
    return { ...s, end };
  });
}

/** The innermost (deepest) section containing `offset`. */
export function sectionAt(sections: Section[], offset: number): Section | undefined {
  let best: Section | undefined;
  for (const s of sections) {
    if (s.start <= offset && offset < s.end && (!best || s.level > best.level || (s.level === best.level && s.start > best.start))) {
      best = s;
    }
  }
  return best;
}

/** Extracts the section number (and kind) an agent's reference names, e.g. "§2.06" → "2.06". */
export function parseSectionRef(ref: string): { number?: string; kind?: Section["kind"]; rest: string } {
  const r = ref.trim();
  let m = /\b(article)\s+([IVXLCDM]+|\d+)\b/i.exec(r);
  if (m) return { number: m[2], kind: "article", rest: r.replace(m[0], "") };
  m = /(?:\b(?:section|sec)\b\.?|§+)\s*(\d+(?:\.\d+)*)/i.exec(r);
  if (m) return { number: m[1], kind: "section", rest: r.replace(m[0], "") };
  m = /\b(?:schedule|exhibit|annex|appendix)\s+([A-Z0-9][A-Za-z0-9.-]*)/i.exec(r);
  if (m) return { number: m[1].replace(/\.+$/, ""), kind: "schedule", rest: r.replace(m[0], "") };
  m = /^(\d+(?:\.\d+)*)\b/.exec(r);
  if (m) return { number: m[1], rest: r.slice(m[0].length) };
  return { rest: r };
}

function byTitle(sections: Section[], text: string): Section | undefined {
  const q = loose(text.replace(/[()[\]]/g, " "));
  if (q.length < 3) return undefined;
  const exact = sections.find(s => loose(s.title) === q);
  if (exact) return exact;
  return sections.find(s => ` ${loose(s.title)} `.includes(` ${q} `));
}

/** Resolves "2.06", "Section 2.06", "§2.06", "Section 2.06 (Fees)", "Article II" or a title. */
export function findSection(sections: Section[], ref: string): Section | undefined {
  const { number, kind, rest } = parseSectionRef(ref);
  if (number) {
    const same = sections.filter(s => s.number !== undefined && s.number.toUpperCase() === number.toUpperCase());
    if (same.length > 0) {
      // A contents line repeats the number: prefer the body section, the one that spans the most text.
      const pool = (kind && same.filter(s => s.kind === kind).length ? same.filter(s => s.kind === kind) : same);
      return pool.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
    }
    return byTitle(sections, rest);
  }
  return byTitle(sections, ref);
}
