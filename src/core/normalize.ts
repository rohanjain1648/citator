// Text normalization for matching (spec §6.3). Every text Citator compares (document versions,
// quotes, claims) goes through `normalize` first, so offsets always refer to normalized text.

const SINGLE_QUOTES = /[\u2018\u2019\u201A\u201B\u2032]/g; // ‘ ’ ‚ ‛ ′
const DOUBLE_QUOTES = /[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g; // “ ” „ ‟ ″ « »
const DASHES = /[\u2010-\u2015\u2212]/g;
const SPACES = /[\t\v\u00A0\u2000-\u200A\u202F\u205F\u3000\u0085\u2028\u2029]/g;
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

/**
 * NFKC, ASCII quotes and dashes, plain spaces, no zero-width characters or soft hyphens, runs of
 * spaces collapsed and each line trimmed. Line breaks are kept (so line N of a text file stays
 * line N) and so is `\f`, the pdf page marker.
 */
export function normalize(raw: string): string {
  let s = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  s = s.replace(/\r\n?/g, "\n").normalize("NFKC");
  s = s
    .replace(SINGLE_QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(DASHES, "-")
    .replace(SPACES, " ")
    .replace(INVISIBLE, "");
  return s
    .split("\n")
    .map(line => line.replace(/ {2,}/g, " ").replace(/^ +| +$/g, ""))
    .join("\n");
}

/** Offsets at which each line starts (line 1 starts at 0). */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/** 1-based line containing `offset` (a newline belongs to the line it ends). */
export function lineAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

// Letters, combining marks (Devanagari vowel signs carry meaning), digits, and $ % .
const KEEP = /^[\p{L}\p{M}\p{N}$%.]$/u;
const SPACE = /^\s$/u;

/**
 * The "loose" form decides whether a change is only reformatting: lowercase, punctuation removed
 * (except `$ % .`), whitespace collapsed to single spaces and trimmed. `map[i]` is the offset in
 * `text` of loose character `i`; `map[loose.length] === text.length`.
 */
export function looseIndex(text: string): { loose: string; map: Int32Array } {
  const out: string[] = [];
  const map: number[] = [];
  let pendingSpace = -1;
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    if (SPACE.test(ch)) {
      if (out.length > 0 && pendingSpace < 0) pendingSpace = i;
    } else {
      for (const c of ch.toLowerCase()) {
        if (!KEEP.test(c)) continue;
        if (pendingSpace >= 0) {
          out.push(" ");
          map.push(pendingSpace);
          pendingSpace = -1;
        }
        out.push(c);
        for (let k = 0; k < c.length; k++) map.push(i);
      }
    }
    i += ch.length;
  }
  map.push(text.length);
  return { loose: out.join(""), map: Int32Array.from(map) };
}

export function loose(text: string): string {
  return looseIndex(text).loose;
}
