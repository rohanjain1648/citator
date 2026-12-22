import { normalize } from "../../src/core/normalize.js";

const filler = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => `${tag} paragraph ${i + 1} sets out general terms that apply to the parties and their permitted assigns.`);

export const S206 =
  "Section 2.06 Agency Fee. The Borrower shall pay to the Agent an annual agency fee of $50,000, payable within ten (10) Business Days after the Closing Date.";
export const S702 = "Section 7.02 Lender Fees. Each Lender shall receive a closing fee of $50,000 on the Closing Date.";

/** A ~40-line credit agreement with §2.06 ($50,000 agency fee) and §7.02 (a look-alike $50,000 fee). */
export const AGREEMENT = normalize(
  [
    "ARTICLE I DEFINITIONS",
    "Section 1.01 Defined Terms. As used in this Agreement, the following terms have the meanings specified below.",
    ...filler(8, "Definitions"),
    "ARTICLE II FEES",
    "Section 2.05 Commitment Fee. The Borrower shall pay a commitment fee of 0.50% per annum on the unused Commitments.",
    S206,
    "Section 2.07 Upfront Fee. The Borrower shall pay an upfront fee equal to 1.00% of the Term Loans.",
    ...filler(6, "Fees"),
    "ARTICLE VII LENDERS",
    "Section 7.01 Appointment. Each Lender appoints the Agent as its agent.",
    S702,
    ...filler(14, "Miscellaneous"),
    "Section 9.01 Notices. All notices shall be in writing.",
  ].join("\n"),
);

export const QUOTE = "an annual agency fee of $50,000";
export const QUOTE_START = AGREEMENT.indexOf(QUOTE);
export const receipt = (quote = QUOTE, start = AGREEMENT.indexOf(quote)) => ({ start, end: start + quote.length, quote });
