import { describe, expect, test } from "vitest";
import { detectSections, findSection, sectionAt } from "../../src/core/sections.js";
import { normalize } from "../../src/core/normalize.js";

const AGREEMENT = normalize(
  [
    "CREDIT AGREEMENT",
    "ARTICLE I DEFINITIONS",
    "Section 1.01 Defined Terms. As used in this Agreement, the following terms have the meanings set forth below.",
    "ARTICLE II FEES",
    "Section 2.06 Agency Fee. The Borrower shall pay to the Agent an annual fee of $50,000.",
    "(a) Such fee shall be payable annually in advance.",
    "Section 2.07 Upfront Fee. The Borrower shall pay an upfront fee of 1.00%.",
    "2.5 million dollars shall be paid on the Closing Date.",
    "1. The Borrower shall deliver the notes",
    "Schedule 5.10 Subsidiaries",
    "Section 2.06 of the Credit Agreement is hereby amended.",
  ].join("\n"),
);

describe("detectSections", () => {
  const sections = detectSections(AGREEMENT);

  test("finds ARTICLE, Section and Schedule headings with numbers, levels and lines", () => {
    expect(sections.map(s => [s.title, s.number, s.level, s.line])).toEqual([
      ["ARTICLE I DEFINITIONS", "I", 1, 2],
      ["Section 1.01 Defined Terms", "1.01", 2, 3],
      ["ARTICLE II FEES", "II", 1, 4],
      ["Section 2.06 Agency Fee", "2.06", 2, 5],
      ["Section 2.07 Upfront Fee", "2.07", 2, 7],
      ["Schedule 5.10 Subsidiaries", "5.10", 1, 10],
    ]);
  });

  test("a section spans to the next heading of equal or higher level", () => {
    const s206 = sections.find(s => s.number === "2.06")!;
    const body = AGREEMENT.slice(s206.start, s206.end);
    expect(body.startsWith("Section 2.06 Agency Fee.")).toBe(true);
    expect(body).toContain("(a) Such fee shall be payable");
    expect(body).not.toContain("Section 2.07");
    const art2 = sections.find(s => s.number === "II")!;
    expect(AGREEMENT.slice(art2.start, art2.end)).toContain("Section 2.07 Upfront Fee");
    expect(AGREEMENT.slice(art2.start, art2.end)).not.toContain("Schedule 5.10");
  });

  test("dollar amounts, numbered sentences and cross-references are not headings", () => {
    const titles = sections.map(s => s.title).join("\n");
    expect(titles).not.toContain("2.5 million");
    expect(titles).not.toContain("deliver the notes");
    expect(sections.filter(s => s.number === "2.06")).toHaveLength(1);
  });

  test("markdown headings nest by #-count", () => {
    const md = normalize("# Vendor A Proposal\n\n## Pricing\nAnnual license: $120,000 per year.\n## Support\nIncluded.");
    expect(detectSections(md).map(s => [s.title, s.level])).toEqual([
      ["Vendor A Proposal", 1],
      ["Pricing", 2],
      ["Support", 2],
    ]);
  });

  test("heading hints from docx styles become sections at their level", () => {
    const secs = detectSections(AGREEMENT, [{ line: 1, level: 1, title: "CREDIT AGREEMENT" }]);
    expect(secs[0]).toMatchObject({ title: "CREDIT AGREEMENT", level: 1, line: 1, start: 0 });
  });
});

describe("findSection and sectionAt", () => {
  const sections = detectSections(AGREEMENT);
  const s206 = sections.find(s => s.number === "2.06")!;

  test("resolves the many ways agents cite a section to the same one", () => {
    for (const ref of ["2.06", "Section 2.06", "§2.06", "§ 2.06", "Section 2.06 (Agency Fee)", "section 2.06"]) {
      expect(findSection(sections, ref)).toBe(s206);
    }
    expect(findSection(sections, "Article II")?.title).toBe("ARTICLE II FEES");
    expect(findSection(sections, "Schedule 5.10")?.title).toBe("Schedule 5.10 Subsidiaries");
  });

  test("falls back to a loose title match, and returns undefined for unknown refs", () => {
    expect(findSection(sections, "Subsidiaries")?.number).toBe("5.10");
    expect(findSection(sections, "agency fee")?.number).toBe("2.06");
    expect(findSection(sections, "Section 9.99")).toBeUndefined();
    expect(findSection(sections, "Civil Procedure")).toBeUndefined();
  });

  test("sectionAt returns the innermost section containing an offset", () => {
    expect(sectionAt(sections, AGREEMENT.indexOf("$50,000"))).toBe(s206);
    expect(sectionAt(sections, AGREEMENT.indexOf("CREDIT AGREEMENT"))).toBeUndefined();
  });
});

describe("dash and table-of-contents heading styles (Harvey credit agreement)", () => {
  const DOC = [
    "TABLE OF CONTENTS",
    "ARTICLE I | DEFINITIONS AND ACCOUNTING TERMS",
    "Section 1.01 | Defined Terms",
    "Section 9.08 | Administrative Agent May File Proofs of Claim",
    "ARTICLE I - DEFINITIONS AND ACCOUNTING TERMS",
    "Section 1.01 - Defined Terms",
    "As used in this Agreement, the following terms shall have the meanings set forth below.",
    "ARTICLE IX - THE ADMINISTRATIVE AGENT",
    "Section 9.08 \u2013 Administrative Agent May File Proofs of Claim",
    "In case of the pendency of any proceeding under any Debtor Relief Law, the Administrative Agent shall be entitled to file proofs of claim.",
    "Section 9.09 \u2014 Collateral Matters",
    "The Lenders irrevocably authorize the Administrative Agent to release Liens.",
  ].join("\n");
  const secs = detectSections(DOC);

  test("'Section 1.01 - Defined Terms' (dash, en dash, em dash, bar) is a heading", () => {
    const nums = secs.map((s) => s.number);
    expect(nums.filter((n) => n === "1.01")).toHaveLength(2);
    expect(nums).toContain("9.08");
    expect(nums).toContain("9.09");
    const body = secs.find((s) => s.number === "9.08" && s.start > DOC.indexOf("ARTICLE IX"))!;
    expect(body.title).toBe("Section 9.08 Administrative Agent May File Proofs of Claim");
  });

  test("findSection prefers the body section over its one-line contents entry", () => {
    const s = findSection(secs, "Section 9.08            Administrative Agent May File Proofs of Claim")!;
    expect(DOC.slice(s.start, s.end)).toContain("file proofs of claim");
    expect(findSection(secs, "Article I")!.start).toBe(DOC.indexOf("ARTICLE I - "));
  });

  test("a dash line that is a sentence is still not a heading", () => {
    expect(detectSections("Section 2.06 - the Borrower shall pay the fee on the Closing Date and thereafter as agreed.").map((s) => s.number)).toEqual([]);
  });
});
