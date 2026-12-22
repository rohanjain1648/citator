import { describe, expect, test } from "vitest";
import { evalWatch, explicitMatches, fingerprint, sectionRefs } from "../../src/core/watches.js";
import type { Watch } from "../../src/types.js";

describe("sectionRefs", () => {
  test("amending reference", () => {
    expect(sectionRefs('Section 2.06 of the Credit Agreement is hereby amended by deleting "$50,000"')[0]).toMatchObject({ number: "2.06", amending: true });
  });
  test("plain reference is not amending", () => {
    expect(sectionRefs("as defined in Section 2.06")[0].amending).toBe(false);
  });
  test("notwithstanding with a subsection", () => {
    expect(sectionRefs("Notwithstanding Section 2.06(b), the Borrower shall pay.")[0]).toMatchObject({ number: "2.06(b)", amending: true });
  });
  test("§ and Sec. forms; sentence is the enclosing sentence only", () => {
    const r = sectionRefs("The fee is due. Sec. 7.01 is waived for 2027. Other text here.");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ number: "7.01", amending: true, sentence: "Sec. 7.01 is waived for 2027." });
    expect(sectionRefs("See § 9.01.")[0].number).toBe("9.01");
  });
  test("Sections lists yield every number", () => {
    expect(sectionRefs("Sections 2.06 and 2.07 are hereby deleted.").map((r) => r.number)).toEqual(["2.06", "2.07"]);
  });
  test("a section's own heading is not a reference to it, even when its title says 'Waiver' (RedlineBench)", () => {
    expect(sectionRefs("Section 10.22 - WAIVER OF JURY TRIAL\nEach party waives trial by jury.")).toHaveLength(0);
    expect(sectionRefs("prior text\nSection 9.02. Amendments and Waivers.\nNo amendment shall be effective.")).toHaveLength(0);
    expect(sectionRefs("§ 4.01 Modifications\n")).toHaveLength(0);
  });
  test("an amending sentence that starts a line is still a reference", () => {
    expect(sectionRefs("FIRST AMENDMENT\nSection 2.06 of the Agreement is hereby amended and restated.")[0]).toMatchObject({ number: "2.06", amending: true });
    expect(sectionRefs("Section 7.02 is hereby deleted in its entirety.")[0]).toMatchObject({ number: "7.02", amending: true });
  });
  test("offsets point at the number", () => {
    const t = "as defined in Section 2.06";
    const r = sectionRefs(t)[0];
    expect(t.slice(r.start, r.end)).toBe("2.06");
  });
});

describe("explicit watches", () => {
  const w = (kind: Watch["kind"], pattern: string, corpus: { key: string; text: string }[]): Watch => {
    const m = explicitMatches(pattern, corpus);
    return { id: "w1", kind, scope: [], pattern, fingerprint: fingerprint(m), matches_at_capture: m.length };
  };

  test("explicitMatches is case-insensitive and sorted", () => {
    expect(explicitMatches("governing law", [{ key: "b", text: "GOVERNING LAW" }, { key: "a", text: "Governing Law and governing law" }]))
      .toEqual(["a:Governing Law", "a:governing law", "b:GOVERNING LAW"]);
  });

  test("absent watch violated by a new 'Governing Law' match (case-insensitive)", () => {
    const watch = w("absent", "governing law", [{ key: "a.docx", text: "nothing here" }]);
    expect(evalWatch(watch, [{ key: "a.docx", text: "nothing here" }]).violated).toBe(false);
    const r = evalWatch(watch, [{ key: "a.docx", text: "nothing here" }, { key: "side-letter.docx", text: "GOVERNING LAW. New York." }]);
    expect(r).toMatchObject({ violated: true, matches: 1, sample: "side-letter.docx:GOVERNING LAW" });
  });

  test("unchanged watch violated after edit", () => {
    const before = [{ key: "a", text: "Agency Fee: $50,000 per annum" }];
    const watch = w("unchanged", "agency fee: \\$[\\d,]+", before);
    expect(evalWatch(watch, before).violated).toBe(false);
    const r = evalWatch(watch, [{ key: "a", text: "Agency Fee: $150,000 per annum" }]);
    expect(r.violated).toBe(true);
    expect(r.sample).toBe("a:Agency Fee: $150,000");
  });

  test("an empty-match pattern does not loop", () => {
    expect(explicitMatches("x*", [{ key: "a", text: "abc" }])).toEqual([]);
  });

  test("an invalid pattern is a CitatorError", () => {
    expect(() => explicitMatches("(", [])).toThrow(/invalid watch pattern/);
  });
});
