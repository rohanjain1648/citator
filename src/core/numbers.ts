// Canonical numbers (spec §6.4 step 5): "$350 million" and "$350,000,000" are the same amount,
// "ten (10) Business Days" is one number, and "Section 2.06" is a reference, not an amount.

export type NumberUnit = "$" | "%" | "€" | "£" | "₹" | "x";

export interface CanonNumber {
  value: number;
  unit?: NumberUnit;
  /** The text as written, including a currency prefix or unit word. */
  raw: string;
  start: number;
  end: number;
}

// US grouping (350,000,000), Indian grouping (3,50,00,000), or plain digits, with decimals.
const DIGITS = String.raw`\d{1,3}(?:,\d{2,3})*,\d{3}(?:\.\d+)?|\d+(?:\.\d+)?`;
// Single letters only when attached ("$2.5m", "10k", "5.0x"); words after one space.
const NUMBER = new RegExp(
  String.raw`(?<![\p{L}\p{N}_.])(${DIGITS})` +
    String.raw`(?:(k|mm|mn|m|bn|x)|\s?(%)|\s(thousand|million|billion|trillion|lakh|crore|bn|percent|per cent|basis points|bps|dollars|euros|pounds|rupees))?` +
    String.raw`(?![\p{L}\p{N}])`,
  "giu",
);

const SCALE: Record<string, number> = {
  k: 1e3, thousand: 1e3, lakh: 1e5, crore: 1e7,
  m: 1e6, mm: 1e6, mn: 1e6, million: 1e6,
  bn: 1e9, billion: 1e9, trillion: 1e12,
};
const UNIT_WORD: Record<string, NumberUnit> = {
  "%": "%", percent: "%", "per cent": "%", x: "x",
  dollars: "$", euros: "€", pounds: "£", rupees: "₹",
};
const PREFIX = /(?:([$€£₹])\s?|\b(USD|EUR|GBP|INR|Rs\.?)\s?)$/;
const PREFIX_UNIT: Record<string, NumberUnit> = { $: "$", "€": "€", "£": "£", "₹": "₹", USD: "$", EUR: "€", GBP: "£", INR: "₹", Rs: "₹", "Rs.": "₹" };

const SMALL: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const WORD_SCALE: Record<string, number> = { thousand: 1e3, lakh: 1e5, million: 1e6, crore: 1e7, billion: 1e9, trillion: 1e12 };
const WORD_SUFFIX = /^(?:\s?(%)|\s(percent|per cent|basis points|bps|dollars|euros|pounds|rupees)\b)/i;

// A number right after one of these is a cross-reference ("Section 2.06", "¶212", "L14").
const REF_BEFORE = /(?:\b(?:sections?|secs?\.?|articles?|art\.|schedules?|exhibits?|annex(?:es)?|appendix|appendices|clauses?|paragraphs?|paras?\.?)|§§?|¶¶?)\s*$/i;
const LINE_REF_BEFORE = /\bL\s*$/;
// "Sections 2.06 and 2.07", "§§ 5.1-5.3": a reference list continues through these.
const REF_CHAIN = /^(?:\([a-z0-9]+\))*(?:,\s*|\s+(?:and|or|through|to)\s+|\s*-\s*)$/i;

/** Rounds away float noise: 1.1 * 1e6 must equal the 1,100,000 written elsewhere. */
function clean(n: number): number {
  return Number(n.toPrecision(15));
}

function digitNumbers(text: string): CanonNumber[] {
  const out: CanonNumber[] = [];
  for (const m of text.matchAll(NUMBER)) {
    let value = parseFloat(m[1].replace(/,/g, ""));
    let unit: NumberUnit | undefined;
    const suffix = (m[2] ?? m[3] ?? m[4] ?? "").toLowerCase();
    if (suffix === "basis points" || suffix === "bps") {
      value = value / 100;
      unit = "%";
    } else if (suffix in SCALE) value = value * SCALE[suffix];
    else if (suffix in UNIT_WORD) unit = UNIT_WORD[suffix];

    let start = m.index;
    const prefix = PREFIX.exec(text.slice(Math.max(0, start - 5), start));
    if (prefix) {
      start -= prefix[0].length;
      unit ??= PREFIX_UNIT[prefix[1] ?? prefix[2]];
    }
    const end = m.index + m[0].length;
    out.push({ value: clean(value), unit, raw: text.slice(start, end), start, end });
  }
  return out;
}

type WordKind = "small" | "tens" | "hundred" | "scale";

function wordKind(w: string): WordKind | null {
  if (w in SMALL) return "small";
  if (w in TENS) return "tens";
  if (w === "hundred") return "hundred";
  if (w in WORD_SCALE) return "scale";
  return null;
}

function wordNumbers(text: string): CanonNumber[] {
  const toks = [...text.matchAll(/[A-Za-z]+/g)].map(m => ({ w: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
  const out: CanonNumber[] = [];
  let i = 0;
  while (i < toks.length) {
    if (wordKind(toks[i].w) !== "small" && wordKind(toks[i].w) !== "tens") {
      i++;
      continue;
    }
    let total = 0;
    let cur = 0;
    let last: WordKind | "none" = "none";
    let lastScale = Infinity;
    let endTok = i;
    let k = i;
    while (k < toks.length) {
      if (k > i) {
        const gap = text.slice(toks[k - 1].end, toks[k].start);
        if (toks[k].w === "and" && gap === " " && (last === "hundred" || last === "scale")) {
          k++;
          continue;
        }
        if (!/^(?: |-| - )$/.test(gap)) break;
      }
      const w = toks[k].w;
      const kind = wordKind(w);
      if (kind === "small") {
        const afterTens = last === "tens" && SMALL[w] >= 1 && SMALL[w] <= 9;
        if (last !== "none" && !afterTens && last !== "hundred" && last !== "scale") break;
        if (w === "zero" && last !== "none") break;
        cur += SMALL[w];
      } else if (kind === "tens") {
        if (last !== "none" && last !== "hundred" && last !== "scale") break;
        cur += TENS[w];
      } else if (kind === "hundred") {
        if (last !== "small" || cur === 0 || cur >= 100) break;
        cur *= 100;
      } else if (kind === "scale") {
        if (last === "none" || WORD_SCALE[w] >= lastScale || cur === 0) break;
        total += cur * WORD_SCALE[w];
        cur = 0;
        lastScale = WORD_SCALE[w];
      } else break;
      last = kind;
      endTok = k;
      k++;
    }
    // "one" on its own is almost never an amount ("one of the Lenders").
    if (!(endTok === i && toks[i].w === "one")) {
      const start = toks[i].start;
      let end = toks[endTok].end;
      let unit: NumberUnit | undefined;
      let value = total + cur;
      const suffix = WORD_SUFFIX.exec(text.slice(end));
      if (suffix) {
        const s = (suffix[1] ?? suffix[2]).toLowerCase();
        if (s === "basis points" || s === "bps") {
          value = value / 100;
          unit = "%";
        } else unit = UNIT_WORD[s];
        end += suffix[0].length;
      }
      out.push({ value: clean(value), unit, raw: text.slice(start, end), start, end });
    }
    i = endTok + 1;
  }
  return out;
}

/** "ten (10)" and "10 (ten)" are one number written twice. */
function mergeParentheticals(text: string, nums: CanonNumber[]): CanonNumber[] {
  const out: CanonNumber[] = [];
  for (let i = 0; i < nums.length; i++) {
    const a = nums[i];
    const b = nums[i + 1];
    if (
      b &&
      /^ ?\($/.test(text.slice(a.end, b.start)) &&
      text[b.end] === ")" &&
      a.value === b.value &&
      (!a.unit || !b.unit || a.unit === b.unit)
    ) {
      out.push({ value: a.value, unit: a.unit ?? b.unit, raw: text.slice(a.start, b.end + 1), start: a.start, end: b.end + 1 });
      i++;
    } else out.push(a);
  }
  return out;
}

function dropReferences(text: string, nums: CanonNumber[]): CanonNumber[] {
  const out: CanonNumber[] = [];
  let prevRef: CanonNumber | null = null;
  for (const n of nums) {
    const before = text.slice(Math.max(0, n.start - 24), n.start);
    const dotted = (x: CanonNumber) => /^\d+(?:\.\d+)+$/.test(x.raw);
    const chained =
      prevRef !== null &&
      !n.unit &&
      dotted(n) === dotted(prevRef) &&
      REF_CHAIN.test(text.slice(prevRef.end, n.start));
    if (REF_BEFORE.test(before) || LINE_REF_BEFORE.test(before) || chained) {
      prevRef = n;
      continue;
    }
    prevRef = null;
    out.push(n);
  }
  return out;
}

/**
 * Every number in `text`, in order, with its canonical value. `ignoreRefs` drops section,
 * article, schedule, exhibit, clause, paragraph and line references.
 */
export function extractNumbers(text: string, opts: { ignoreRefs?: boolean } = {}): CanonNumber[] {
  const all = [...digitNumbers(text), ...wordNumbers(text)].sort((a, b) => a.start - b.start);
  const merged = mergeParentheticals(text, all);
  return opts.ignoreRefs ? dropReferences(text, merged) : merged;
}

/** Same amount: values equal within float noise, and units agree when both are known. */
export function sameNumber(a: CanonNumber, b: CanonNumber): boolean {
  const tol = 1e-9 * Math.max(1, Math.abs(a.value), Math.abs(b.value));
  return Math.abs(a.value - b.value) <= tol && (!a.unit || !b.unit || a.unit === b.unit);
}
