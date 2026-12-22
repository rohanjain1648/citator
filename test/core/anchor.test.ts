import { describe, expect, test } from "vitest";
import { extractNumbers } from "../../src/core/numbers.js";
import { cleanQuote, contextAround, findQuote } from "../../src/core/anchor.js";
import { normalize } from "../../src/core/normalize.js";
import { detectSections } from "../../src/core/sections.js";

const DOC = normalize(
  [
    "ARTICLE II FEES",
    "Section 2.06 Agency Fee. The Borrower shall pay to the Agent an annual agency fee of $50,000, payable within ten (10) Business Days.",
    "Section 2.07 Upfront Fee. The Borrower shall pay an upfront fee equal to 1.00% of the Term Loans.",
    "Section 7.02 Fees. Each Lender shall receive a fee of $50,000 on the Closing Date.",
    "Section 9.01 Notices. All notices shall be in writing. A fee of $50,000 applies to late notices.",
  ].join("\n"),
);
const S206 = detectSections(DOC).find(s => s.number === "2.06")!;

describe("extractNumbers", () => {
  test("canonicalizes amounts written with scale words or digits", () => {
    expect(extractNumbers("$350 million")[0]).toMatchObject({ value: 350_000_000, unit: "$" });
    expect(extractNumbers("$350,000,000")[0]).toMatchObject({ value: 350_000_000, unit: "$" });
    expect(extractNumbers("a fee of $2.5m")[0].value).toBe(2_500_000);
  });

  test("collapses a 'word (digits)' pair into one number", () => {
    expect(extractNumbers("ten (10) Business Days").map(n => n.value)).toEqual([10]);
    expect(extractNumbers("twenty-five (25) days and five hundred dollars").map(n => n.value)).toEqual([25, 500]);
  });

  test("reads percentages and multiples, and skips standalone 'one' and entry ids", () => {
    expect(extractNumbers("margin of 4.25% or 4.25 percent, leverage 5.0x").map(n => [n.value, n.unit])).toEqual([
      [4.25, "%"],
      [4.25, "%"],
      [5, "x"],
    ]);
    expect(extractNumbers("one of the Lenders noted e12")).toEqual([]);
  });

  test("ignoreRefs drops section, schedule and paragraph references", () => {
    expect(extractNumbers("Section 2.06 fee 2.5%", { ignoreRefs: true }).map(n => n.value)).toEqual([2.5]);
    expect(extractNumbers("see § 5.10, Schedule 1.1 and ¶212; total 50", { ignoreRefs: true }).map(n => n.value)).toEqual([50]);
  });
});

describe("cleanQuote", () => {
  test("strips wrapping quotes and ellipses", () => {
    expect(cleanQuote('  "…the Borrower shall pay..."  ')).toBe("the Borrower shall pay");
    expect(cleanQuote("“$50,000”")).toBe("$50,000");
  });
});

describe("findQuote", () => {
  test("exact unique quote: slice equals the quote", () => {
    const q = "The Borrower shall pay an upfront fee equal to 1.00%";
    const r = findQuote(DOC, q);
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r).toMatchObject({ method: "exact", occurrences: 1, warnings: [] });
    expect(DOC.slice(r.start, r.end)).toBe(q);
  });

  test("three occurrences: `within` picks the one in §2.06; without it the match is flagged ambiguous", () => {
    const inSection = findQuote(DOC, "fee of $50,000", { within: S206 });
    expect(inSection.found && inSection.occurrences).toBe(3);
    if (!inSection.found) return;
    expect(inSection.start).toBeGreaterThanOrEqual(S206.start);
    expect(inSection.end).toBeLessThanOrEqual(S206.end);
    expect(inSection.warnings).toEqual([]);
    const loose = findQuote(DOC, "fee of $50,000");
    expect(loose.found && loose.warnings).toContain("ambiguous (3 occurrences)");
  });

  test("loose match: different case and punctuation still pins the source wording", () => {
    const r = findQuote(DOC, "the borrower SHALL pay, to the Agent, an annual agency fee of $50000");
    expect(r.found && r.method).toBe("loose");
    if (!r.found) return;
    expect(DOC.slice(r.start, r.end)).toBe("The Borrower shall pay to the Agent an annual agency fee of $50,000");
  });

  test("fuzzy paraphrase (F1 ≥ 0.8) pins the actual source text with a 'paraphrased' warning", () => {
    const r = findQuote(DOC, "The Borrower must pay the Agent an annual agency fee of $50,000 within ten Business Days");
    expect(r.found && r.method).toBe("fuzzy");
    if (!r.found) return;
    expect(r.score).toBeGreaterThanOrEqual(0.8);
    expect(r.warnings).toContain("paraphrased");
    const pinned = DOC.slice(r.start, r.end);
    expect(pinned.startsWith("The Borrower shall pay")).toBe(true);
    expect(pinned).toContain("Business Days");
  });

  test("a paraphrase whose number differs from the source is not anchored", () => {
    const r = findQuote(DOC, "The Borrower shall pay to the Agent an annual agency fee of $5,000, payable within ten (10) Business Days");
    expect(r.found).toBe(false);
    if (r.found) return;
    expect(r.closest?.text).toContain("$50,000");
  });

  test("a quote that is a prefix of a longer number is not matched loosely", () => {
    expect(findQuote(DOC, "agency fee of $5,000").found).toBe(false);
  });

  test("unrelated quote: not found, closest passage scores below 0.8", () => {
    const r = findQuote(DOC, "The Lender may assign its rights to any Affiliate without consent");
    expect(r.found).toBe(false);
    if (r.found) return;
    expect(r.closest!.score).toBeLessThan(0.8);
  });

  test("elided quote: segments found in order", () => {
    const r = findQuote(DOC, "the Borrower shall pay to the Agent ... payable within ten (10) Business Days");
    expect(r.found && r.method).toBe("elided");
    if (!r.found) return;
    const pinned = DOC.slice(r.start, r.end);
    expect(pinned.startsWith("The Borrower shall pay to the Agent")).toBe(true);
    expect(pinned.endsWith("ten (10) Business Days")).toBe(true);
  });

  test("short quote: anchored but flagged low_specificity", () => {
    const r = findQuote(DOC, "$50,000");
    expect(r.found && r.warnings).toContain("low_specificity");
  });
});

describe("contextAround", () => {
  test("returns up to n characters either side", () => {
    expect(contextAround("abcdefghij", 4, 6, 3)).toEqual({ prefix: "bcd", suffix: "ghi" });
    expect(contextAround("abcdefghij", 1, 9, 64)).toEqual({ prefix: "a", suffix: "j" });
  });
});
