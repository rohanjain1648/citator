import { describe, expect, test } from "vitest";
import { buildIdf, candidateWindows, DEFAULT_DELTA, DEFAULT_TAU, pickWindow, scoreWindow } from "../../src/core/backfill.js";
import { AGREEMENT, S206 } from "../helpers/agreement.js";

const idfOf = (text: string) => buildIdf(candidateWindows(text).map((w) => text.slice(w.start, w.end)));

describe("backfill scoring", () => {
  test("candidate windows are sentences and two-sentence spans, optionally restricted", () => {
    const t = "First sentence here. Second one follows. Third ends it.";
    const ws = candidateWindows(t).map((w) => t.slice(w.start, w.end));
    expect(ws).toContain("First sentence here.");
    expect(ws).toContain("First sentence here. Second one follows.");
    expect(ws).not.toContain("First sentence here. Second one follows. Third ends it.");
    const within = { start: t.indexOf("Second"), end: t.length };
    expect(candidateWindows(t, within).map((w) => t.slice(w.start, w.end))).not.toContain("First sentence here.");
  });

  test("paraphrased claim anchors the right sentence", () => {
    const claim = "The Borrower must pay the Agent a yearly agency fee of $50,000 within ten Business Days of closing.";
    const pick = pickWindow(AGREEMENT, claim, idfOf(AGREEMENT));
    expect(pick).not.toBeNull();
    expect(S206).toContain(AGREEMENT.slice(pick!.start, pick!.end).replace(/^Section 2\.06 Agency Fee\. /, ""));
    expect(pick!.score).toBeGreaterThanOrEqual(DEFAULT_TAU);
  });

  test("two near-identical sentences (margin < δ) → left unanchored", () => {
    const t = [
      "The Lender shall deliver the notice to the Borrower within five Business Days in writing.",
      "Unrelated filler about insurance policies and casualty events.",
      "The Lender shall deliver the notice to the Borrower within five Business Days by email.",
    ].join("\n");
    const pick = pickWindow(t, "Lender delivers the notice to the Borrower within five Business Days", idfOf(t));
    expect(pick).toBeNull();
  });

  test("number bonus prefers the sentence with the claim's number", () => {
    const t = [
      "The commitment fee is 0.50% per annum on the unused Commitments.",
      "Other filler text about reporting covenants and delivery of statements.",
      "The commitment fee is 0.375% per annum on the unused Commitments.",
    ].join("\n");
    const idf = idfOf(t);
    const claim = "Commitment fee of 0.375% on unused Commitments";
    expect(scoreWindow(t.split("\n")[2], claim, idf)).toBeGreaterThan(scoreWindow(t.split("\n")[0], claim, idf) + DEFAULT_DELTA);
    const pick = pickWindow(t, claim, idf);
    expect(t.slice(pick!.start, pick!.end)).toContain("0.375%");
  });

  test("an unrelated claim scores below τ", () => {
    expect(pickWindow(AGREEMENT, "The software license renews automatically every March.", idfOf(AGREEMENT))).toBeNull();
  });
});
