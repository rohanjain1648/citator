// Word-level diff as HTML (<del>/<ins>), escaped. Used by the impact report.

import { diffArrays } from "diff";

export function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Whitespace, trailing punctuation, and words: "$50,000" and "1.00%" stay whole, while the
 * comma in "$150,000, payable" is its own token.
 */
export const tokenize = (s: string): string[] => s.match(/\s+|[.,;:!?)\]]+(?=\s|$)|\S+?(?=[.,;:!?)\]]*(?:\s|$))/g) ?? [];

const isWord = (t: string) => /\S/.test(t);

/**
 * `newText` is usually wider than `oldText` (the pinned quote vs the sentence that now stands in
 * its place). Insertions before the first and after the last shared token are shown as plain
 * context, except that a trailing insertion right after a deletion first pairs with it
 * word-for-word (the replacement), e.g. "<del>$50,000</del><ins>$150,000</ins>, payable…".
 */
export function wordDiffHtml(oldText: string, newText: string): string {
  const parts = diffArrays(tokenize(oldText), tokenize(newText)).map((p) => ({ ...p, value: [...p.value] }));
  const out: string[] = [];
  const hasCommon = parts.some((p) => !p.added && !p.removed);
  parts.forEach((p, i) => {
    const text = p.value.join("");
    if (p.added) {
      const leading = i === 0 && hasCommon;
      const trailing = i === parts.length - 1 && i > 0;
      if (leading) { out.push(escHtml(text)); return; }
      if (trailing) {
        const prev = parts[i - 1];
        if (prev.removed) {
          let k = prev.value.filter(isWord).length;
          let j = 0;
          while (j < p.value.length && k > 0) { if (isWord(p.value[j])) k--; j++; }
          out.push(`<ins>${escHtml(p.value.slice(0, j).join(""))}</ins>${escHtml(p.value.slice(j).join(""))}`);
        } else {
          out.push(escHtml(text));
        }
        return;
      }
      out.push(`<ins>${escHtml(text)}</ins>`);
    } else if (p.removed) {
      out.push(`<del>${escHtml(text)}</del>`);
    } else {
      out.push(escHtml(text));
    }
  });
  return out.join("");
}

/** The changed words only, e.g. '"$50,000" → "$150,000"' (or '"x" removed' / '"y" added'). */
export function changeSummary(oldText: string, newText: string, max = 80): string {
  const parts = diffArrays(tokenize(oldText), tokenize(newText));
  const hasCommon = parts.some((p) => !p.added && !p.removed);
  const del: string[] = [];
  const ins: string[] = [];
  parts.forEach((p, i) => {
    if (p.removed) del.push(p.value.join("").trim());
    else if (p.added) {
      if (i === 0 && hasCommon) return;
      if (i === parts.length - 1 && i > 0) {
        const prev = parts[i - 1];
        if (!prev.removed) return;
        let k = prev.value.filter(isWord).length;
        let j = 0;
        while (j < p.value.length && k > 0) { if (isWord(p.value[j])) k--; j++; }
        ins.push(p.value.slice(0, j).join("").trim());
        return;
      }
      ins.push(p.value.join("").trim());
    }
  });
  const cut = (s: string) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
  const a = cut(del.filter(Boolean).join(" … "));
  const b = cut(ins.filter(Boolean).join(" … "));
  if (a && b) return `"${a}" → "${b}"`;
  if (a) return `"${a}" removed`;
  if (b) return `"${b}" added`;
  return "reworded";
}
