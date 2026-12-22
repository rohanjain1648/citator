// `citator demo`: a throwaway project with a sample credit agreement, findings, a scripted
// redline and an amendment, then the flags. "See it in 30 seconds." Fictional parties only.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { makeCtx } from "../board/context.js";
import { registerDocument } from "../board/documents.js";
import { flagOf } from "../board/flags.js";
import { ensureFresh } from "../board/freshness.js";
import { formatLocator } from "../board/locator.js";
import { addEntriesToBb } from "../logic.js";
import { FLAG_ICONS } from "../render/flags.js";
import { changeSummary } from "../render/worddiff.js";
import { hunksFrom, renderImpactReport } from "../render/report.js";
import { createBoard, readBoard, withBoard } from "../store.js";
import type { Blackboard } from "../types.js";

const GOV_LAW = "Section 9.05 Governing Law. This Agreement shall be governed by, and construed in accordance with, the law of the State of New York.";

const filler = (tag: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${tag} ${i + 1}. The parties shall act in good faith and in a commercially reasonable manner in connection with this Agreement.`);

const V1 = [
  "CREDIT AGREEMENT among Northwind Holdings, Inc., as Borrower, the Lenders party hereto, and Harbor Bank, N.A., as Administrative Agent.",
  "ARTICLE I DEFINITIONS",
  "Section 1.01 Defined Terms. Capitalized terms used herein have the meanings set forth in this Section 1.01.",
  ...filler("Definitions clause", 4),
  "ARTICLE II FEES",
  "Section 2.05 Commitment Fee. The Borrower shall pay a commitment fee of 0.375% per annum on the daily unused amount of the Commitments.",
  "Section 2.06 Agency Fee. The Borrower shall pay to the Administrative Agent an annual agency fee of $50,000, payable within ten (10) Business Days after the Closing Date.",
  "Section 2.07 Upfront Fee. The Borrower shall pay an upfront fee equal to 1.00% of the aggregate principal amount of the Term Loans.",
  "ARTICLE VII COVENANTS",
  "Section 7.02 Indebtedness. The Borrower shall not incur Indebtedness in excess of $25,000,000 in the aggregate at any time outstanding.",
  ...filler("Covenant clause", 4),
  "ARTICLE IX MISCELLANEOUS",
  "Section 9.04 Notices. All notices hereunder shall be in writing and delivered to the addresses set forth on Schedule 9.04.",
  GOV_LAW,
  "Section 9.06 Counterparts. This Agreement may be executed in counterparts.",
].join("\n");

/** The redline: the agency fee triples, and the governing-law clause moves up into Article I. */
const V2 = V1
  .replace("annual agency fee of $50,000", "annual agency fee of $150,000")
  .replace(`${GOV_LAW}\n`, "")
  .replace("ARTICLE II FEES", `${GOV_LAW.replace("Section 9.05", "Section 1.02")}\nARTICLE II FEES`);

const AMENDMENT = [
  "FIRST AMENDMENT TO CREDIT AGREEMENT",
  "Section 1. Amendment. Section 7.02 of the Credit Agreement is hereby amended by replacing \"$25,000,000\" with \"$40,000,000\".",
  "Section 2. Effectiveness. This Amendment is effective upon execution by the Required Lenders.",
].join("\n");

const FINDINGS = [
  { label: "Agency fee", content: "The Borrower pays the Agent an annual agency fee of $50,000.", confidence: 0.95, source: { document: "contracts/credit-agreement.txt", evidence: "an annual agency fee of $50,000" } },
  { label: "Upfront fee", content: "The upfront fee is 1.00% of the Term Loans.", confidence: 0.95, source: { document: "contracts/credit-agreement.txt", evidence: "an upfront fee equal to 1.00% of the aggregate principal amount of the Term Loans" } },
  { label: "Governing law", content: "The agreement is governed by New York law.", confidence: 0.95, source: { document: "contracts/credit-agreement.txt", evidence: "governed by, and construed in accordance with, the law of the State of New York" } },
  { label: "Debt cap", content: "Indebtedness is capped at $25,000,000.", confidence: 0.9, source: { document: "contracts/credit-agreement.txt", evidence: "Indebtedness in excess of $25,000,000" } },
  { label: "Year-one fees", type: "calculation", content: "Year-one fees: $50,000 agency fee plus the 1.00% upfront fee.", confidence: 0.85, derived_from: ["e1", "e2"] },
  { label: "Budget memo", type: "analysis", content: "Total financing costs fit the client's $1.2M fee budget.", confidence: 0.8, derived_from: ["e5"] },
];

export async function runDemo(dir?: string): Promise<{ dir: string; text: string }> {
  const t0 = Date.now();
  const root = dir ? resolve(dir) : mkdtempSync(join(tmpdir(), "citator-demo-"));
  mkdirSync(join(root, "contracts"), { recursive: true });
  const contract = join(root, "contracts", "credit-agreement.txt");
  writeFileSync(contract, `${V1}\n`);

  const now = new Date().toISOString();
  const bb: Blackboard = { id: "demo", task: "Review the Northwind credit agreement fees and terms", iteration: 0, entries: [], signals: [], documents: [], metadata: {}, created_at: now, updated_at: now };
  createBoard(root, bb);
  const out: string[] = [];
  const say = (s = "") => out.push(s);

  say(`Citator demo in ${root}`);
  say("");
  say("1. An agent reads contracts/credit-agreement.txt and records six findings with receipts:");
  await withBoard(root, "demo", async (b) => {
    const ctx = makeCtx(root, b);
    await registerDocument(ctx, b, { name: "credit-agreement.txt", path: "contracts/credit-agreement.txt" });
    const res = await addEntriesToBb(b, FINDINGS, "demo-agent", ctx);
    for (const r of res.receipts) say(`   ${r.entry_id}  ${r.line}`);
  });

  say("");
  say("2. Opposing counsel sends a redline (agency fee $50,000 → $150,000; governing law moved up to Section 1.02)");
  say("   and a First Amendment that amends Section 7.02.");
  writeFileSync(contract, `${V2}\n`);
  writeFileSync(join(root, "contracts", "first-amendment.txt"), `${AMENDMENT}\n`);

  say("");
  say("3. The next time the agent touches its memory, Citator re-checks every receipt (no LLM):");
  let html = "";
  await withBoard(root, "demo", async (b) => {
    const ctx = makeCtx(root, b);
    await registerDocument(ctx, b, { name: "first-amendment.txt", path: "contracts/first-amendment.txt" });
    const report = await ensureFresh(ctx, b);
    for (const e of b.entries) {
      if (!e.freshness) continue;
      const f = flagOf(e.freshness.status);
      const doc = e.receipt ? b.documents.find((d) => d.id === e.receipt!.doc_id) : undefined;
      const where = doc && e.receipt ? formatLocator(doc, e.freshness.new_locator ?? e.receipt.locator) : "";
      let why = e.freshness.reason ?? e.freshness.status;
      if (f === "blue") why = `moved to ${where}`;
      if (f === "red" && e.freshness.old_text !== undefined) why = `${changeSummary(e.freshness.old_text, e.freshness.new_text ?? "")}  (${where})`;
      say(`   ${FLAG_ICONS[f]} ${e.id} ${e.label.padEnd(14)} ${e.freshness.status.padEnd(8)} ${why}`);
    }
    const c = report.counts;
    say("");
    say(`   ${FLAG_ICONS.red} ${c.red}  ${FLAG_ICONS.yellow} ${c.yellow}  ${FLAG_ICONS.blue} ${c.blue}  ${FLAG_ICONS.green} ${c.green}  ·  re-verify ${report.budget.passages} passage(s), ~${report.budget.tokens} tokens instead of ~${report.budget.full_tokens}`);
    html = renderImpactReport(b, report, hunksFrom(report));
  });
  const reportFile = join(root, "citator-report.html");
  writeFileSync(reportFile, html);
  say("");
  say(`Impact report: ${reportFile}`);
  say(`Try:  citator status --project "${root}"   ·   citator check --project "${root}"`);
  say(`(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  void readBoard;
  return { dir: root, text: `${out.join("\n")}\n` };
}

/** The demo's agreement, redline, amendment and findings, for the playground build (site/build.ts). */
export const DEMO_FIXTURE = { V1, V2, AMENDMENT, FINDINGS } as const;
