import { describe, expect, test } from "vitest";
import { lintClaim } from "../../src/core/lint.js";

describe("lintClaim", () => {
  test("a number in the claim that the evidence doesn't contain is reported with both values", () => {
    expect(lintClaim("Fee is $40,686", "a fee of $117,282")[0]).toMatch(/40,686.*117,282/);
  });

  test("equivalent amounts written differently produce no warning", () => {
    expect(lintClaim("$350 million facility", "aggregate $350,000,000")).toEqual([]);
    expect(lintClaim("payable within ten Business Days", "within 10 Business Days")).toEqual([]);
  });

  test("evidence with no number at all is called out", () => {
    expect(lintClaim("The fee is $50,000", "the fee is payable annually")).toEqual(["claim says $50,000; cited evidence has no number"]);
  });

  test("a capitalized multi-word term missing from the evidence is reported", () => {
    const w = lintClaim("The Applicable Margin is 4.25%", "margin of 4.25% per annum");
    expect(w).toEqual(['term "Applicable Margin" not in cited evidence']);
  });

  test("section references in the claim are not treated as amounts", () => {
    expect(lintClaim("Section 2.06 sets a $50,000 fee", "an annual fee of $50,000")).toEqual([]);
  });
});
