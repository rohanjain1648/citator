// Claim/evidence lint (spec §6.4 step 5): warnings, never blocking. A claim's numbers and key
// terms should be visible in the evidence it cites.

import { loose, normalize } from "./normalize.js";
import { extractNumbers, sameNumber, type CanonNumber } from "./numbers.js";

// Capitalized only because they start a sentence or a run: never the head of a defined term.
const LEADING_STOPWORDS = new Set(
  (
    "the a an this that these those each every any all some such no our its his her their your my i " +
    "if when whereas where while under per in on at for to and or but as by with from of upon after before " +
    "during which who what there here it we you they he she is are was were be not also both either neither " +
    "only then thus however therefore see note unless until so since because although though " +
    "notwithstanding pursuant subject except"
  ).split(" "),
);

const isCapitalized = (w: string) => /^\p{Lu}/u.test(w);

/** Quoted phrases and runs of two or more Capitalized words ("Applicable Margin", "Event of Default"). */
function keyTerms(text: string): string[] {
  const terms: string[] = [];
  for (const m of text.matchAll(/"([^"\n]{2,80})"/g)) {
    if (/\p{L}/u.test(m[1])) terms.push(m[1].trim());
  }
  type W = { w: string; start: number; end: number };
  const words: W[] = [...text.matchAll(/\p{L}[\p{L}\p{M}\p{N}'-]*/gu)].map(m => ({ w: m[0], start: m.index, end: m.index + m[0].length }));
  let run: W[] = [];
  const flush = () => {
    while (run.length > 0 && !isCapitalized(run[run.length - 1].w)) run.pop();
    while (run.length > 0 && (LEADING_STOPWORDS.has(run[0].w.toLowerCase()) || !isCapitalized(run[0].w))) run.shift();
    if (run.filter(x => isCapitalized(x.w)).length >= 2) terms.push(text.slice(run[0].start, run[run.length - 1].end));
    run = [];
  };
  for (const cur of words) {
    const prev = run[run.length - 1];
    const joined = prev !== undefined && text.slice(prev.end, cur.start) === " ";
    if (isCapitalized(cur.w)) {
      if (!joined) flush();
      run.push(cur);
    } else if (cur.w === "of" && joined && isCapitalized(prev.w)) {
      run.push(cur);
    } else flush();
  }
  flush();
  return terms;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `term` (loose form) occurs in `hay` (loose form) as whole words, plurals allowed. */
function containsTerm(hay: string, term: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?:s|es)?(?![\\p{L}\\p{N}])`, "u").test(hay);
}

/** Evidence numbers to show next to a mismatch: same unit first, at most three. */
function describe(evidence: CanonNumber[], n: CanonNumber): string {
  const sorted = [...evidence].sort((a, b) => Number(b.unit === n.unit) - Number(a.unit === n.unit));
  const raws = [...new Set(sorted.map(x => x.raw))];
  return raws.length > 3 ? `${raws.slice(0, 3).join(", ")}, …` : raws.join(", ");
}

/**
 * Warnings for numbers and key terms in `claim` that `evidence` doesn't contain. `knownTerms`
 * (document names, section titles) are terms the claim may use without the quote repeating them.
 */
export function lintClaim(claim: string, evidence: string, opts: { knownTerms?: string[] } = {}): string[] {
  const c = normalize(claim);
  const e = normalize(evidence);
  const warnings: string[] = [];

  const evNums = extractNumbers(e, { ignoreRefs: true });
  const seenNums = new Set<string>();
  for (const n of extractNumbers(c, { ignoreRefs: true })) {
    const key = `${n.value}|${n.unit ?? ""}`;
    if (seenNums.has(key)) continue;
    seenNums.add(key);
    if (evNums.some(m => sameNumber(n, m))) continue;
    warnings.push(
      evNums.length === 0
        ? `claim says ${n.raw}; cited evidence has no number`
        : `claim says ${n.raw}; cited evidence says ${describe(evNums, n)}`,
    );
  }

  const evLoose = loose(e);
  const known = (opts.knownTerms ?? []).map(t => loose(normalize(t).replace(/[-_.]+/g, " ")));
  const seenTerms = new Set<string>();
  for (const term of keyTerms(c)) {
    const lt = loose(term);
    if (!lt || seenTerms.has(lt)) continue;
    seenTerms.add(lt);
    if (containsTerm(evLoose, lt) || known.some(k => containsTerm(k, lt))) continue;
    warnings.push(`term "${term}" not in cited evidence`);
  }
  return warnings;
}
