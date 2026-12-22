import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { makeCtx } from "../../src/board/context.js";
import { ensureFresh } from "../../src/board/freshness.js";
import { renderBlackboardExportHtml } from "../../src/render/html.js";
import { renderMermaidDiagram } from "../../src/render/mermaid.js";
import { hunksFrom, renderImpactReport } from "../../src/render/report.js";
import { wordDiffHtml } from "../../src/render/worddiff.js";
import { readBoard } from "../../src/store.js";
import { AGREEMENT } from "../helpers/agreement.js";
import { connect, type Harness } from "../helpers/mcp.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

let p: TmpProject;
let h: Harness | undefined;

async function staleBoard() {
  p = tmpProject({ "credit-agreement.txt": AGREEMENT });
  h = await connect({ root: p.root });
  const id = (await h.call("bb_create", { task: "Fees <review>" })).blackboard_id;
  await h.call("bb_add_document", { blackboard_id: id, name: "credit-agreement.txt", path: "credit-agreement.txt" });
  await h.call("bb_add_entries", { blackboard_id: id, entries: [
    { content: "The agency fee is $50,000 per year.", source: { document: "credit-agreement.txt", evidence: "an annual agency fee of $50,000" } },
    { content: "Upfront fee equals 1.00% of the Term Loans.", source: { document: "credit-agreement.txt", evidence: "an upfront fee equal to 1.00% of the Term Loans" } },
    { content: "Annual fees include the $50,000 agency fee.", derived_from: ["e1"] },
  ] });
  writeFileSync(join(p.root, "credit-agreement.txt"), AGREEMENT.replace("agency fee of $50,000", "agency fee of $150,000"));
  const bb = readBoard(p.root, id)!;
  const report = await ensureFresh(makeCtx(p.root, bb), bb);
  return { bb, report };
}

describe("impact report and export colors", () => {
  afterEach(async () => { await h?.close(); h = undefined; p?.cleanup(); });

  test("wordDiffHtml marks changed words and escapes HTML", () => {
    const d = wordDiffHtml("a fee of $50,000 <b>", "a fee of $150,000 <b>");
    expect(d).toContain("<del>$50,000</del>");
    expect(d).toContain("<ins>$150,000</ins>");
    expect(d).toContain("&lt;b&gt;");
    expect(d).not.toContain("<b>");
  });

  test("impact report: chips, what changed, findings table, affected-only SVG graph, worklist budget", async () => {
    const { bb, report } = await staleBoard();
    const hunks = hunksFrom(report);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ doc: expect.stringContaining("credit-agreement.txt"), entries: ["e1", "e3"] });
    const html = renderImpactReport(bb, report, hunks);
    expect(html).toContain("Fees &lt;review&gt;");
    expect(html).toMatch(/class="chip red"[^>]*>[^<]*1/);
    expect(html).toContain("What changed");
    expect(html).toContain('data-flag="green"');
    const svg = html.slice(html.indexOf("<svg"), html.indexOf("</svg>"));
    expect(svg).toContain("e1");
    expect(svg).toContain("e3");
    expect(svg).not.toContain(">e2<");
    expect(html).toMatch(/~\d[\d,]* tokens/);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain("<script>"); // inline filter script only
  });

  test("bb_export html contains flag color classes; mermaid has classDef red", async () => {
    const { bb } = await staleBoard();
    const html = renderBlackboardExportHtml(bb).html;
    expect(html).toContain(".flag-red");
    expect(html).toContain("#cf222e");
    expect(html).toContain('"flag":"red"');
    const m = renderMermaidDiagram(bb).mermaid;
    expect(m).toContain("classDef red ");
    expect(m).toMatch(/class e1 red/);
    expect(m).toMatch(/class e3 yellow/);
    expect(m).toMatch(/class e2 green/);
  });
});

describe("wordDiffHtml with a widened new text", () => {
  test("a replacement pairs word-for-word; surrounding sentence is plain context", () => {
    const d = wordDiffHtml("an annual agency fee of $50,000", "The Borrower shall pay an annual agency fee of $150,000, payable within ten days.");
    expect(d).toBe("The Borrower shall pay an annual agency fee of <del>$50,000</del><ins>$150,000</ins>, payable within ten days.");
  });
  test("numbers with decimals and percent signs stay whole", () => {
    expect(wordDiffHtml("equal to 1.00% of", "equal to 1.25% of")).toBe("equal to <del>1.00%</del><ins>1.25%</ins> of");
  });
});
