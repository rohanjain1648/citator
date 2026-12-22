import { describe, expect, test } from "vitest";
import { align, mapSpan, sectionHash, verifyQuote, verifySection, widenToSentence } from "../../src/core/verify.js";
import { lineAt, lineStarts } from "../../src/core/normalize.js";
import { detectSections } from "../../src/core/sections.js";
import { AGREEMENT, QUOTE, QUOTE_START, S206, receipt } from "../helpers/agreement.js";

const r = receipt();

describe("align", () => {
  test("segments tile both texts exactly", () => {
    const edited = AGREEMENT.replace("annual agency fee", "yearly agency fee").replace("ARTICLE I ", "ARTICLE ONE ");
    const segs = align(AGREEMENT, edited);
    let o = 0;
    let n = 0;
    for (const s of segs) {
      expect([s.o0, s.n0]).toEqual([o, n]);
      if (s.eq) expect(AGREEMENT.slice(s.o0, s.o1)).toBe(edited.slice(s.n0, s.n1));
      o = s.o1;
      n = s.n1;
    }
    expect([o, n]).toEqual([AGREEMENT.length, edited.length]);
  });

  test("mapSpan reports a zero-width insertion inside the window as not intact", () => {
    const edited = AGREEMENT.replace("annual agency fee", "annual agency late fee");
    expect(mapSpan(align(AGREEMENT, edited), r.start, r.end).intact).toBe(false);
  });
});

describe("verifyQuote", () => {
  test("unchanged → current, same offsets", () => {
    expect(verifyQuote(r, AGREEMENT, AGREEMENT)).toMatchObject({ status: "current", reason: "unchanged", start: r.start, end: r.end });
  });

  test("edit elsewhere → current; new.slice(start,end) === quote", () => {
    const edited = AGREEMENT.replace("Miscellaneous paragraph 3 sets out", "Miscellaneous paragraph 3 now sets out");
    const v = verifyQuote(r, AGREEMENT, edited);
    expect(v.status).toBe("current");
    expect(edited.slice(v.start, v.end)).toBe(QUOTE);
  });

  test("insertion above → current; line number shifted", () => {
    const edited = "PREAMBLE\nThis Agreement is dated as of January 1, 2027.\n" + AGREEMENT;
    const v = verifyQuote(r, AGREEMENT, edited);
    expect(v).toMatchObject({ status: "current", reason: "shifted" });
    expect(edited.slice(v.start, v.end)).toBe(QUOTE);
    expect(lineAt(lineStarts(edited), v.start!)).toBe(lineAt(lineStarts(AGREEMENT), r.start) + 2);
  });

  test("value change inside quote → changed with old_text/new_text ($150,000)", () => {
    const edited = AGREEMENT.replace("fee of $50,000, payable", "fee of $150,000, payable");
    const v = verifyQuote(r, AGREEMENT, edited);
    expect(v.status).toBe("changed");
    expect(v.old_text).toBe(QUOTE);
    expect(v.new_text).toContain("$150,000");
  });

  test("token-adjacent insertion $50,000→$50,000,000 → changed", () => {
    const edited = AGREEMENT.replace("fee of $50,000, payable", "fee of $50,000,000, payable");
    const v = verifyQuote(r, AGREEMENT, edited);
    expect(v.status).toBe("changed");
    expect(v.new_text).toContain("$50,000,000");
  });

  test("whitespace-only and case/punctuation-only edits inside quote → current 'reformatted'", () => {
    for (const edited of [
      AGREEMENT.replace("annual agency fee of", "annual agency\nfee of"),
      AGREEMENT.replace("an annual agency fee of $50,000", "an Annual Agency Fee of $50,000"),
      AGREEMENT.replace("an annual agency fee of $50,000", "an annual agency fee, of $50,000"),
    ]) {
      const v = verifyQuote(r, AGREEMENT, edited);
      expect(v).toMatchObject({ status: "current", reason: "reformatted" });
    }
  });

  test("an operator change in code is a change, not reformatting (P3 code scenario)", () => {
    const v1 = "def backoff_seconds(attempt):\n    return 2.0 * attempt\n";
    const quote = "return 2.0 * attempt";
    const start = v1.indexOf(quote);
    for (const v2 of [v1.replace("2.0 * attempt", "2.0 ** attempt"), v1.replace("2.0 * attempt", "2.0 / attempt"), v1.replace("2.0 * attempt", "2.0 *attempt + 1"), v1.replace("2.0 * attempt", "2.0 * attempt + 1")]) {
      expect(verifyQuote({ start, end: start + quote.length, quote }, v1, v2).status).toBe("changed");
    }
    expect(verifyQuote({ start, end: start + quote.length, quote }, v1, v1.replace("2.0 * attempt", "2.0*attempt")).status).toBe("current");
    // Trailing spaces on the line are not an extension.
    expect(verifyQuote({ start, end: start + quote.length, quote }, v1, v1.replace("2.0 * attempt", "2.0 * attempt  ")).status).toBe("current");
  });

  test("typo fix inside quote → changed (conservative)", () => {
    const old = AGREEMENT.replace("annual agency fee", "anual agency fee");
    const rr = receipt("an anual agency fee of $50,000", old.indexOf("an anual agency fee of $50,000"));
    expect(verifyQuote(rr, old, AGREEMENT).status).toBe("changed");
  });

  test("sentence deleted → removed", () => {
    const edited = AGREEMENT.replace(
      " The Borrower shall pay to the Agent an annual agency fee of $50,000, payable within ten (10) Business Days after the Closing Date.",
      "",
    );
    expect(verifyQuote(r, AGREEMENT, edited)).toMatchObject({ status: "removed", reason: "deleted" });
  });

  test("paragraph moved → moved; new.slice(start,end) === quote", () => {
    const edited = AGREEMENT.replace(S206 + "\n", "") + "\n" + S206;
    const v = verifyQuote(r, AGREEMENT, edited);
    expect(v.status).toBe("moved");
    expect(edited.slice(v.start, v.end)).toBe(QUOTE);
  });

  test("look-alike: §2.06 $50,000 changed while §7.02 $50,000 untouched → changed, never moved", () => {
    const short = "fee of $50,000";
    const start = AGREEMENT.indexOf(short, AGREEMENT.indexOf("Section 2.06"));
    const edited = AGREEMENT.replace("agency fee of $50,000", "agency fee of $75,000");
    const v = verifyQuote(receipt(short, start), AGREEMENT, edited);
    expect(v.status).toBe("changed");
    expect(v.new_text).toContain("$75,000");
  });

  test("boilerplate line moved next to a re-wrapped look-alike → moved to the exact place (RedlineBench seed 3)", () => {
    const q = "Definitions paragraph 8 sets out general terms that apply to the parties and their permitted assigns.";
    const f1 = "Fees paragraph 1 sets out general terms that apply to the parties and their permitted assigns.";
    const edited = AGREEMENT.replace(`${q}\n`, "").replace(`${f1}\n`, `${f1.replace("the parties", "the\nparties")}\n${q}\n`);
    const start = AGREEMENT.indexOf(q);
    const v = verifyQuote({ start, end: start + q.length, quote: q }, AGREEMENT, edited);
    expect(v).toMatchObject({ status: "moved", start: edited.indexOf(q), end: edited.indexOf(q) + q.length });
  });

  test("boilerplate sentence with a new sentence appended right after it → current, not moved", () => {
    const q = "Fees paragraph 2 sets out general terms that apply to the parties and their permitted assigns.";
    const f1 = "Fees paragraph 1 sets out general terms that apply to the parties and their permitted assigns.";
    const edited = AGREEMENT.replace(q, `${q} The foregoing shall not apply to any Permitted Lien.`).replace(f1, f1.replace("the parties", "the\nparties"));
    const start = AGREEMENT.indexOf(q);
    const v = verifyQuote({ start, end: start + q.length, quote: q }, AGREEMENT, edited);
    expect(v).toMatchObject({ status: "current", start: edited.indexOf(q), end: edited.indexOf(q) + q.length });
  });

  test("quote re-wrapped next to a moved look-alike line → current (reformatted), not red", () => {
    const q8 = "Definitions paragraph 8 sets out general terms that apply to the parties and their permitted assigns.";
    const f1 = "Fees paragraph 1 sets out general terms that apply to the parties and their permitted assigns.";
    const quote = "Fees paragraph 1 sets out general terms that apply to the parties and their permitted";
    const edited = AGREEMENT.replace(`${q8}\n`, "").replace(`${f1}\n`, `${f1.replace("the parties", "the\nparties")}\n${q8}\n`);
    const start = AGREEMENT.indexOf(quote);
    const v = verifyQuote({ start, end: start + quote.length, quote }, AGREEMENT, edited);
    expect(v.status).toBe("current");
    expect(edited.slice(v.start, v.end).replace(/\s+/g, " ")).toBe(quote);
  });

  test("deleted heading with an upper-case table-of-contents look-alike → not moved to the TOC line (RedlineBench dense seed 2)", () => {
    const toc = "SECTION 8.02 REMEDIES UPON EVENT OF DEFAULT";
    const q = "Section 8.02 - Remedies Upon Event of Default";
    const v1 = `TABLE OF CONTENTS\n${toc}\n\n${AGREEMENT}\n${q}\nUpon an Event of Default the Agent may accelerate the Loans.\n`;
    const v2 = v1.replace(`${q}\n`, "");
    const start = v1.indexOf(q);
    const v = verifyQuote({ start, end: start + q.length, quote: q }, v1, v2);
    expect(v.status).not.toBe("moved");
    expect(v.status).not.toBe("current");
  });

  test("contents row that is exactly unique, with a loose look-alike body heading, keeps its exact fallback (RedlineBench dense seed 1)", () => {
    const rows = Array.from({ length: 8 }, (_, i) => `Section 11.0${i + 1} | Covenant number ${i + 1}`);
    const q = "Section 11.05 | Preservation of Existence";
    rows[4] = q;
    const v1 = `${rows.join("\n")}\n\n${AGREEMENT}\nSection 11.05 - Preservation of Existence\nThe Borrower shall preserve its existence.\n`;
    // a near-duplicate row inserted right before the quoted row makes the aligner mis-pair rows
    const v2 = v1.replace(`${rows[3]}\n`, `${rows[3]}\nSection 11.04A | Covenant number 4A Any such amount shall be payable\n`);
    const start = v1.indexOf(q);
    const v = verifyQuote({ start, end: start + q.length, quote: q }, v1, v2);
    expect(v.status === "current" || v.status === "moved").toBe(true);
    expect(v.start).toBe(v2.indexOf(q));
  });

  test("value edited in an address that also appears re-wrapped elsewhere → changed, not moved to the other copy", () => {
    const q = "International, Inc. 225 Lakeview Industrial Boulevard, Unit 12 Mississauga, Ontario";
    const other = "Acme International, Inc.\n225 Lakeview Industrial Boulevard, Unit 12\nMississauga, Ontario";
    const v1 = `${AGREEMENT}\nNotices to Supplier: Acme ${q} L4W 5K6.\nCopies to: ${other}\n`;
    const v2 = v1.replace(`Acme ${q}`, `Acme ${q.replace("225", "675")}`);
    const start = v1.indexOf(q);
    const v = verifyQuote({ start, end: start + q.length, quote: q }, v1, v2);
    expect(v.status).toBe("changed");
  });

  test("moved and edited inside quote → changed with new passage", () => {
    const edited = AGREEMENT.replace(S206 + "\n", "") + "\n" + S206.replace("$50,000", "$60,000");
    const v = verifyQuote(r, AGREEMENT, edited);
    expect(v).toMatchObject({ status: "changed", reason: "moved and edited" });
    expect(v.new_text).toContain("$60,000");
  });
});

describe("verifySection", () => {
  const sec = (text: string, number: string) => detectSections(text).find(s => s.number === number)!;
  const ref = (text: string, number: string) => {
    const s = sec(text, number);
    return { start: s.start, end: s.end, title: s.title, number: s.number, hash: sectionHash(text, s) };
  };

  test("same text → current; body edit → changed with the edited sentence", () => {
    expect(verifySection(ref(AGREEMENT, "2.06"), AGREEMENT, AGREEMENT).status).toBe("current");
    const edited = AGREEMENT.replace("fee of $50,000, payable", "fee of $55,000, payable");
    const v = verifySection(ref(AGREEMENT, "2.06"), AGREEMENT, edited);
    expect(v.status).toBe("changed");
    expect(v.new_text).toContain("$55,000");
  });

  test("section renumbered 2.06→2.07 with same body → section receipt moved; quote receipt inside → current", () => {
    const edited = AGREEMENT.replace("Section 2.07 Upfront Fee.", "Section 2.08 Upfront Fee.").replace("Section 2.06 Agency Fee.", "Section 2.07 Agency Fee.");
    const v = verifySection(ref(AGREEMENT, "2.06"), AGREEMENT, edited);
    expect(v.status).toBe("moved");
    expect(edited.slice(v.start, v.end)).toContain("Section 2.07 Agency Fee.");
    expect(verifyQuote(r, AGREEMENT, edited).status).toBe("current");
  });

  test("a contents line repeating the number, and text inserted above → still current, not moved (Irys replay)", () => {
    const v1 = `CONTENTS\nSection 2.06 | Agency Fee\nSection 2.07 | Upfront Fee\n\n${AGREEMENT}`;
    const body = detectSections(v1).filter(s => s.number === "2.06").sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
    const r206 = { start: body.start, end: body.end, title: body.title, number: body.number, hash: sectionHash(v1, body) };
    const v2 = v1.replace("CONTENTS\n", "CONTENTS\nA new recital is inserted above every section.\n");
    const v = verifySection(r206, v1, v2);
    expect(v.status).toBe("current");
    expect(v2.slice(v.start, v.end)).toContain("an annual agency fee of $50,000");
  });

  describe("sections renumbered by an inserted section (Irys replay)", () => {
    const V1 = [
      "ARTICLE II THE CREDITS",
      "Section 2.06 Agency Fee. The Borrower shall pay to the Agent an annual agency fee of $50,000.",
      "Section 2.07 Upfront Fee. The Borrower shall pay an upfront fee of 1.00%, as provided in this Section 2.07 and in Section 2.08.",
      "Section 2.08 Prepayments. The Borrower may prepay the Loans at any time.",
      "ARTICLE VI NEGATIVE COVENANTS",
      "Section 6.10 Sale and Leaseback. Permitted if the Net Cash Proceeds are applied under Section 2.08.",
    ].join("\n");
    const V2 = V1
      .replace("Section 2.08 Prepayments.", "Section 2.09 Prepayments.")
      .replace("this Section 2.07 and in Section 2.08.", "this Section 2.08 and in Section 2.09.")
      .replace("Section 2.07 Upfront Fee.", "Section 2.08 Upfront Fee.")
      .replace("Section 2.06 Agency Fee.", "Section 2.06 Commitment Fee. The Borrower shall pay a commitment fee of 0.50%.\nSection 2.07 Agency Fee.")
      .replace("applied under Section 2.08.", "applied under Section 2.09.");
    const refOf = (text: string, number: string) => ref(text, number);

    test("body changed only in its own and cross-reference numbers → moved to its successor", () => {
      const v = verifySection(refOf(V1, "2.07"), V1, V2);
      expect(v).toMatchObject({ status: "moved", reason: "renumbered" });
      expect(V2.slice(v.start, v.end)).toContain("Section 2.08 Upfront Fee.");
    });

    test("its number now names a new section and its own body changed → changed, diffed against its successor", () => {
      const V2b = V2.replace("agency fee of $50,000", "agency fee of $75,000");
      const v = verifySection(refOf(V1, "2.06"), V1, V2b);
      expect(v.status).toBe("changed");
      expect(V2b.slice(v.start, v.end)).toContain("Agency Fee");
      expect(v.new_text).toContain("$75,000");
    });

    test("only a cross-reference inside the body was renumbered → current", () => {
      const v = verifySection(refOf(V1, "6.10"), V1, V2);
      expect(v.status).toBe("current");
      expect(V2.slice(v.start, v.end)).toContain("Section 6.10 Sale and Leaseback.");
    });

    test("a rate edited alongside the renumbering is a change, not a renumbered cross-reference", () => {
      const V2c = V2.replace("an upfront fee of 1.00%", "an upfront fee of 1.25%");
      const v = verifySection(refOf(V1, "2.07"), V1, V2c);
      expect(v.status).toBe("changed");
      expect(v.new_text).toContain("1.25%");
    });

    test("a quoted heading whose only change is its section number → moved (renumbered)", () => {
      const quote = "Section 2.07 Upfront Fee.";
      const start = V1.indexOf(quote);
      const v = verifyQuote({ start, end: start + quote.length, quote }, V1, V2);
      expect(v).toMatchObject({ status: "moved", reason: "renumbered" });
      expect(V2.slice(v.start, v.end)).toBe("Section 2.08 Upfront Fee.");
    });

    test("a lone heading renumbered with nothing shifting into its old number → changed (RedlineBench)", () => {
      const quote = "Section 2.08 Prepayments.";
      const start = V1.indexOf(quote);
      const V1b = V1.replace("Section 2.08 Prepayments.", "Section 2.80 Prepayments.");
      expect(verifyQuote({ start, end: start + quote.length, quote }, V1, V1b).status).toBe("changed");
    });

    test("a cross-reference pointed at a different section is a change, even though both numbers exist", () => {
      const quote = "applied under Section 2.08.";
      const start = V1.indexOf(quote);
      const V1c = V1.replace("applied under Section 2.08.", "applied under Section 2.07.");
      expect(verifyQuote({ start, end: start + quote.length, quote }, V1, V1c).status).toBe("changed");
      expect(verifySection(refOf(V1, "6.10"), V1, V1c).status).toBe("changed");
    });
  });

  test("section deleted → removed", () => {
    const edited = AGREEMENT.replace(S206 + "\n", "");
    expect(verifySection(ref(AGREEMENT, "2.06"), AGREEMENT, edited).status).toBe("removed");
  });
});

test("widenToSentence stops at sentence ends and line breaks", () => {
  const i = AGREEMENT.indexOf("$50,000");
  const w = widenToSentence(AGREEMENT, i, i + 7);
  expect(AGREEMENT.slice(w.start, w.end)).toBe(
    "The Borrower shall pay to the Agent an annual agency fee of $50,000, payable within ten (10) Business Days after the Closing Date.",
  );
  expect(QUOTE_START).toBeGreaterThan(0);
});
