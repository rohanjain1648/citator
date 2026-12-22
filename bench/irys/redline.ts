// The P2 business redline on the extracted text of draft-credit-agreement.docx (plan Task 14):
// the kind of turn a borrower's counsel sends back. Every edit is located by an exact anchor that
// must occur exactly once in v1; a missing or repeated anchor fails the run loudly.
//
// The plan named an agency fee "$50,000 → $150,000", but this Harvey draft has no agency fee
// amount (Section 2.06(c) defers to the Fee Letter), so the fee edit changes the commitment fee
// that is in the text, and the new agency-fee section carries the $150,000.

export interface RedlineEdit {
  id: string;
  /** What a lawyer would call the change. */
  label: string;
  apply(text: string): string;
}

/** Replaces the single occurrence of `anchor` (throws when it occurs 0 or 2+ times). */
export function replaceOnce(text: string, anchor: string, replacement: string): string {
  const first = text.indexOf(anchor);
  if (first === -1) throw new Error(`redline anchor not found: ${JSON.stringify(anchor.slice(0, 80))}`);
  if (text.indexOf(anchor, first + 1) !== -1) throw new Error(`redline anchor occurs more than once: ${JSON.stringify(anchor.slice(0, 80))}`);
  return text.slice(0, first) + replacement + text.slice(first + anchor.length);
}

const NEW_SECTION =
  "Section 2.06 - Agency Fee\n" +
  "The Borrower shall pay to the Administrative Agent, for its own account, an annual agency fee of $150,000, payable in advance on the Closing Date and on each anniversary thereof.\n";

export const EDITS: RedlineEdit[] = [
  {
    id: "fee",
    label: "Commitment fee 0.375% → 0.50% (Section 2.06(a))",
    apply: (t) => replaceOnce(t, "a commitment fee (the \"Commitment Fee\") at a rate of 0.375% per annum", "a commitment fee (the \"Commitment Fee\") at a rate of 0.50% per annum"),
  },
  {
    id: "soft-call",
    label: "Soft call shortened to six months (Section 2.08(a))",
    apply: (t) => replaceOnce(t, "on or prior to the date that is twelve (12) months after the Closing Date shall be accompanied by a prepayment premium equal to 1.00%", "on or prior to the date that is six (6) months after the Closing Date shall be accompanied by a prepayment premium equal to 1.00%"),
  },
  {
    id: "margin",
    label: "Term Loan SOFR margin 4.25% → 4.50% (\"Applicable Rate\")",
    apply: (t) => replaceOnce(t, "(a) with respect to Term Loans: (i) for SOFR Loans, 4.25% per annum", "(a) with respect to Term Loans: (i) for SOFR Loans, 4.50% per annum"),
  },
  {
    id: "definition",
    label: "New defined term \"Agency Fee\" (Section 1.01)",
    apply: (t) => replaceOnce(t, "\"Applicable Discount\" means", "\"Agency Fee\" has the meaning set forth in Section 2.06.\n\"Applicable Discount\" means"),
  },
  {
    id: "renumber",
    label: "New Section 2.06 (Agency Fee, $150,000); Sections 2.06–2.17 renumbered 2.07–2.18 throughout",
    apply: (t) => {
      // Every "2.06"–"2.17" in this draft is a section number (75 after "Section", 2 in "Sections" lists).
      const renumbered = t.replace(/\b2\.(0[6-9]|1[0-7])\b/g, (_, n: string) => `2.${String(Number(n) + 1).padStart(2, "0")}`);
      // The defined term just added points at the new section, not at the renumbered old one.
      const fixed = replaceOnce(renumbered, "\"Agency Fee\" has the meaning set forth in Section 2.07.", "\"Agency Fee\" has the meaning set forth in Section 2.06.");
      return replaceOnce(fixed, "Section 2.07 - Commitment Fee; Other Fees\n", `${NEW_SECTION}Section 2.07 - Commitment Fee; Other Fees\n`);
    },
  },
];

/** Applies every edit in order; returns v2 and the edits applied. */
export function applyRedline(v1: string): { text: string; edits: { id: string; label: string }[] } {
  let text = v1;
  for (const e of EDITS) text = e.apply(text);
  return { text, edits: EDITS.map(({ id, label }) => ({ id, label })) };
}
