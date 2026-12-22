import { afterEach, describe, expect, test } from "vitest";
import { makeCtx } from "../../src/board/context.js";
import { registerDocument } from "../../src/board/documents.js";
import { formatLocator, locatorFor } from "../../src/board/locator.js";
import { addEntriesToBb } from "../../src/logic.js";
import type { Blackboard, Document } from "../../src/types.js";
import { AGREEMENT, S206 } from "../helpers/agreement.js";
import { emptyBoard } from "../helpers/board.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

let p: TmpProject;

async function setup(meta: Record<string, unknown> = {}): Promise<{ bb: Blackboard; doc: Document }> {
  p = tmpProject({ "credit-agreement.txt": AGREEMENT });
  const bb = emptyBoard("b1", meta);
  const { doc } = await registerDocument(makeCtx(p.root, bb), bb, { name: "credit-agreement.txt", path: "credit-agreement.txt" });
  return { bb, doc };
}
const add = (bb: Blackboard, entries: unknown[]) => addEntriesToBb(bb, entries, "agent", makeCtx(p.root, bb));

describe("write-time receipts", () => {
  afterEach(() => p?.cleanup());

  test("exact quote → pinned, locator ¶N (§2.06), prefix/suffix ≤ 64", async () => {
    const { bb } = await setup();
    const r = await add(bb, [{ content: "The agency fee is $50,000 per year.", source: { document: "credit-agreement.txt", section: "2.06", evidence: "an annual agency fee of $50,000" } }]);
    expect(r.receipts[0]).toMatchObject({ status: "pinned", line: "✓ pinned credit-agreement.txt L13 (§2.06)" });
    const rc = bb.entries[0].receipt!;
    expect(rc).toMatchObject({ level: "quote", quote: "an annual agency fee of $50,000", doc_version: 1, method: "write-check", occurrences: 1 });
    expect(AGREEMENT.slice(rc.start, rc.end)).toBe(rc.quote);
    expect(rc.prefix!.length).toBeLessThanOrEqual(64);
    expect(rc.suffix!.length).toBeLessThanOrEqual(64);
    expect(rc.locator).toMatchObject({ line_start: 13, line_end: 13, section: "2.06" });
    expect(rc.history).toHaveLength(1);
  });

  test("the ¶ locator is used for docx paragraphs", () => {
    const doc = { id: "d", name: "draft-credit-agreement.docx", kind: "docx" } as Document;
    expect(formatLocator(doc, { line_start: 212, line_end: 212, section: "2.06" })).toBe("draft-credit-agreement.docx ¶212 (§2.06)");
    expect(formatLocator({ id: "c", name: "checker", path: "src/checker.py", kind: "code" } as Document, { line_start: 40, line_end: 42 })).toBe("src/checker.py L40–42");
    expect(formatLocator({ id: "x", name: "fees.xlsx", kind: "xlsx" } as Document, { line_start: 3, line_end: 3, sheet: "Fees", row: 7 } as never)).toBe("fees.xlsx Fees!7");
    expect(formatLocator({ id: "m", name: "memo.pdf", kind: "pdf" } as Document, { line_start: 30, line_end: 30, page: 3, page_line: 5 } as never)).toBe("memo.pdf p.3 L5");
  });

  test("locatorFor reads xlsx rows and pdf pages from the text", () => {
    const xl = "Fees!1: A=Name | B=Amount\nFees!7: A=Agency | B=50000";
    const loc = locatorFor({ id: "x", name: "fees.xlsx", kind: "xlsx" } as Document, xl, xl.indexOf("Agency"), xl.indexOf("Agency") + 6);
    expect(formatLocator({ id: "x", name: "fees.xlsx", kind: "xlsx" } as Document, loc)).toBe("fees.xlsx Fees!7");
    const pdf = "page one\n\f\nline a\nline b\nline c";
    const pl = locatorFor({ id: "m", name: "memo.pdf", kind: "pdf" } as Document, pdf, pdf.indexOf("line c"), pdf.length);
    expect(formatLocator({ id: "m", name: "memo.pdf", kind: "pdf" } as Document, pl)).toBe("memo.pdf p.2 L3");
  });

  test("paraphrase → pinned fuzzy + 'paraphrased'", async () => {
    const { bb } = await setup();
    const r = await add(bb, [{ content: "Agency fee $50,000", source: { document: "doc_1", evidence: "The Borrower will pay the Agent an annual agency fee of $50,000, payable within ten (10) Business Days after the Closing Date" } }]);
    expect(r.receipts[0].status).toBe("pinned");
    expect(r.receipts[0].line).toMatch(/^✓ pinned credit-agreement\.txt L13 \(§2\.06\) · paraphrased \(0\.\d+\)/);
    expect(bb.entries[0].receipt).toMatchObject({ method: "fuzzy" });
    expect(bb.entries[0].receipt!.quote).toContain("shall pay to the Agent");
  });

  test("absent quote → receipt null, unverified, closest shown", async () => {
    const { bb } = await setup();
    const r = await add(bb, [{ content: "Fee", source: { document: "doc_1", evidence: "an annual agency fee of $75,000 payable monthly in arrears" } }]);
    expect(r.receipts[0].status).toBe("unverified");
    expect(r.receipts[0].line).toMatch(/^⚠ evidence not found: stored unverified \(closest L13, 0\.\d+\)$/);
    expect(bb.entries[0].receipt).toBeNull();
    expect(bb.entries).toHaveLength(1);
  });

  test("strict → entry rejected and reported", async () => {
    const { bb } = await setup({ strict: true });
    const r = await add(bb, [
      { content: "ok", source: { document: "doc_1", evidence: "an annual agency fee of $50,000" } },
      { content: "bad", source: { document: "doc_1", evidence: "a quote that is nowhere in the agreement text" } },
    ]);
    expect(bb.entries.map((e) => e.content)).toEqual(["ok"]);
    expect(r.rejected).toEqual([{ index: 1, reason: expect.stringMatching(/evidence not found/) }]);
    expect(r.receipts[1].status).toBe("rejected");
  });

  test("no evidence, section '2.06' → section receipt", async () => {
    const { bb } = await setup();
    const r = await add(bb, [{ content: "Fees are in 2.06", source: { document: "doc_1", section: "Section 2.06" } }]);
    expect(r.receipts[0]).toMatchObject({ status: "section", line: "◐ section receipt credit-agreement.txt L13 (§2.06)" });
    expect(bb.entries[0].receipt).toMatchObject({ level: "section", method: "section", section_number: "2.06", section_title: "Section 2.06 Agency Fee" });
    expect(AGREEMENT.slice(bb.entries[0].receipt!.start, bb.entries[0].receipt!.end).trim()).toBe(S206);
  });

  test("no source → none", async () => {
    const { bb } = await setup();
    const r = await add(bb, [{ content: "A conclusion", derived_from: ["e9"] }]);
    expect(r.receipts[0]).toMatchObject({ status: "none", line: "· no source" });
    expect(bb.entries[0].receipt).toBeUndefined();
    expect(bb.entries[0].derived_from).toEqual(["e9"]);
  });

  test("unknown document → unverified", async () => {
    const { bb } = await setup();
    const r = await add(bb, [{ content: "x", source: { document: "missing.docx", evidence: "an annual agency fee" } }]);
    expect(r.receipts[0].status).toBe("unverified");
    expect(r.receipts[0].line).toBe('⚠ document "missing.docx" not found: stored unverified');
  });

  test("lint warning surfaces in the reply line", async () => {
    const { bb } = await setup();
    const r = await add(bb, [{ content: "The agency fee is $40,686.", source: { document: "doc_1", evidence: "an annual agency fee of $50,000" } }]);
    expect(r.receipts[0].line).toBe("✓ pinned credit-agreement.txt L13 (§2.06) · ⚠ claim says $40,686; cited evidence says $50,000");
    expect(r.receipts[0].warnings).toContain("claim says $40,686; cited evidence says $50,000");
    expect(bb.entries[0].receipt!.warnings).toContain("claim says $40,686; cited evidence says $50,000");
  });

  test("a legacy board document (no version) is upgraded on first receipt", async () => {
    p = tmpProject();
    const bb = emptyBoard();
    bb.documents.push({ id: "doc_1", name: "legacy.txt", text: AGREEMENT.replace(/\n/g, "\r\n"), sections: [], sections_read: [], read_status: "unread" });
    const r = await addEntriesToBb(bb, [{ content: "fee", source: { document: "doc_1", evidence: "an annual agency fee of $50,000" } }], "agent", makeCtx(p.root, bb));
    expect(r.receipts[0].status).toBe("pinned");
    expect(bb.documents[0]).toMatchObject({ version: 1, text: AGREEMENT });
    expect(bb.documents[0].versions).toHaveLength(1);
  });

  test("without a ctx, entries are added as upstream did (no receipts)", async () => {
    const { bb } = await setup();
    const r = await addEntriesToBb(bb, [{ content: "x", source: { document: "doc_1", evidence: "an annual agency fee of $50,000" } }], "agent");
    expect(r.receipts).toEqual([]);
    expect(bb.entries[0].receipt).toBeUndefined();
  });
});
