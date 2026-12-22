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
