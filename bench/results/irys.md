# Irys credit-agreement replay

Corpus: harvey-labs@5f5ff55d1cf8d90bed61d290561912efa453da44 (compare-credit-agreement-to-commitment-letter) + Irys swarm blackboard_iter_12_final.json. The draft credit agreement is used as its extracted text (draft-credit-agreement.txt) so the redline can be applied as exact text edits; the other four inputs are the original files.

## Import

2400 swarm entries imported. 79 got a quote receipt from their evidence string; 148 carry an evidence string that Citator could not find in the cited document (⚪ unverified); 451 cite a document or section but carry no evidence. Warnings: 3.

Audit of the unverified evidence, hand-labelled random sample (20/20 of 148): contradicts 10 · absent 8 · paraphrase 2. *paraphrase*: the evidence restates the document correctly in other words; *contradicts*: it states a value or term that differs from the cited document; *absent*: nothing in the cited document corresponds to it (a note, a summary, or a different document).

## Backfill

Thresholds tuned on the swarm's own quoted entries: 79 of 227 evidence strings pin in their document and serve as ground truth; the quote is hidden and the scorer sees only the entry's claim. Dev 40 / held-out 39 (seed 1). Grid τ 0.3–0.8, δ 0–0.2; best dev precision at ≥ 50% coverage: τ = 0.75, δ = 0.1 (dev 90.0% precision, 50.0% coverage). **Held-out: 80.0% precision (12/15) at 38.5% coverage (15/39).** The previous defaults (τ = 0.55, δ = 0.08) score 80.0% (16/20) at 51.3% coverage on the same held-out set: with 39 held-out items the two are not distinguishable. A hit means the chosen sentence overlaps the evidence span; a claim supported equally well by another passage counts as a miss.

Applied to the 451 entries without evidence: 113 anchored, 320 left unanchored (⚪) because no sentence cleared τ or another passage scored within δ.

## Redline

- Commitment fee 0.375% → 0.50% (Section 2.06(a))
- Soft call shortened to six months (Section 2.08(a))
- Term Loan SOFR margin 4.25% → 4.50% ("Applicable Rate")
- New defined term "Agency Fee" (Section 1.01)
- New Section 2.06 (Agency Fee, $150,000); Sections 2.06–2.17 renumbered 2.07–2.18 throughout
- `amendment-1.txt` added: a First Amendment amending Sections 6.01 and 7.01.

## After the redline

| | 🟢 current | 🔵 moved | 🔴 changed/removed | 🟡 suspect | ⚪ unverified/unanchored |
|---|---|---|---|---|---|
| Before | 1961 | 0 | 0 | 0 | 439 |
| After | 1801 | 48 | 44 | 68 | 439 |

112 findings to re-check (44 🔴, 68 🟡). Re-read budget: 10 passage(s) in 1 document(s), ~21,899 tokens, versus ~74,451 tokens to re-read the data room (29.4%).

Sampled precision of the flags, hand-labelled (30/30 labelled, random sample of the 112 🔴/🟡 findings, seed 1): **50.0% (15/30)**; for 9 of the 15 true positives the reason shown names the change that matters, for the others it names an unrelated change in the same section or premise chain. TP: a careful reviewer has to re-check whether the finding still holds after the change; FP: the change cannot affect it (an unrelated part of a long section or schedule, or a premise that changed in a part the finding does not use). Labels and notes: `bench/irys/review.json`.

Runtime: import 5290 ms · backfill and baseline 5195 ms · re-check after the redline 2542 ms.

### Sample

| Entry | Flag | Claim | Why flagged | Label |
|---|---|---|---|---|
| e204-3 | 🔴 | The schedule lists entities designated as Closing Date Subsidiaries and Guarantors. | section edited | FP: The swarm cited §1.01 (Definitions) for a schedule claim; a new "Agency Fee" definition there canno… |
| e209-3 | 🔴 | The schedule is referenced in Section 1.01 of the credit agreement. | section edited | FP: §1.01 gained an unrelated definition; the schedule is still referenced there. |
| e211-3 | 🔴 | The schedule defines the scope of the initial guarantee package. | section edited | FP: §1.01 gained an unrelated definition; the guarantee package is unaffected. |
| e214-3 | 🔴 | The schedule lists entities that must provide perfection certificates. | section edited | FP: §1.01 gained an unrelated definition; perfection-certificate parties unaffected. |
| e218-2 | 🔴 | The schedule lists entities that must provide solvency certificates. | section edited | FP: §1.01 gained an unrelated definition; solvency-certificate parties unaffected. |
| e221-2 | 🔴 | The schedule lists entities that must provide intellectual property filings. | section edited | FP: §1.01 gained an unrelated definition; IP-filing parties unaffected. |
| e222-2 | 🔴 | The schedule lists entities that must provide stock certificates and powers. | section edited | FP: §1.01 gained an unrelated definition; stock-certificate parties unaffected. |
| e252 | 🔴 | The Borrower shall pay to the Administrative Agent for the account of each Lender an upfront fee. | section edited | FP: Old §2.06 (Commitment Fee; Other Fees) changed only in its commitment fee rate; it says nothing abo… |
| e255 | 🔴 | The Borrower shall pay to the Administrative Agent for the account of each Lender an arrangement fee. | section edited | FP: §2.06(b) (arrangement fee per the Fee Letter) is unchanged; only the commitment fee rate in (a) cha… |
| e256 | 🔴 | The arrangement fee is $250,000. | section edited | FP: Arrangement fee amount is not in §2.06 at all; the commitment fee edit cannot affect it. |
| e257 | 🔴 | The arrangement fee is payable in two equal installments of $125,000. | section edited | FP: Arrangement fee instalments are not in §2.06; the commitment fee edit cannot affect it. |
| e258 | 🔴 | The first installment of the arrangement fee is due on the Closing Date. | section edited | FP: Arrangement fee timing is not in §2.06; the commitment fee edit cannot affect it. |
| e260 | 🔴 | The Borrower shall pay to the Administrative Agent an annual agency fee of $50,000. | section edited | TP: Needs re-checking: the redline adds a dedicated Agency Fee section at $150,000. Flagged for the com… |
| e405-2 | 🔴 | The 'Applicable Rate' in the draft credit agreement is set at 4.25% for Term SOFR Loans and 3.25% for ABR Loa… | edited | TP: Its quoted Applicable Rate changed from 4.25% to 4.50%; the claim states 4.25%. |
| e791-2 | 🟡 | Item 8: $3,500,000 industrial revenue bond issued by the State of Texas, 3.25% interest, maturing July 1, 203… | premise e357-4: §6.01 referenced by docs/amendment-1.txt: "Section 6.01 of the Credit Agreement is hereby amended by increasing the general… | FP: A scheduled existing-debt item; raising the general debt basket in §6.01 does not change the item. |
| e800-2 | 🟡 | Item 17: $300,000 credit card facility with American Express, variable interest rate, due monthly. | premise e357-4: §6.01 referenced by docs/amendment-1.txt: "Section 6.01 of the Credit Agreement is hereby amended by increasing the general… | FP: A scheduled existing-debt item; raising the general debt basket in §6.01 does not change the item. |
| e808-2 | 🟡 | The negotiation team must reject the 30% Revolver utilization trigger ($22,500,000) in Section 7.01(a) of the… | premise e215-3 changed (§1.01 edited: ""Agency Fee" has the meaning set forth in Section 2.06. "Applicable Discount"…") via e859-2 | TP: Needs re-checking: amendment-1 restates §7.01 in its entirety, so the springing trigger it attacks … |
| e814-3 | 🟡 | Seed question q4 partial: What are the Revolver terms (commitment amount, interest rate margin, SOFR floor, c… | premise e206-3 changed (§1.01 edited: ""Agency Fee" has the meaning set forth in Section 2.06. "Applicable Discount"…") | TP: Needs re-checking: the Revolver commitment fee changed (0.375% → 0.50%). Shown cause is the §1.01 i… |
| e815-2 | 🟡 | The draft credit agreement sets the ECF sweep stepdown thresholds at First Lien Net Leverage Ratios of 4.00x … | premise e212-3 changed (§1.01 edited: ""Agency Fee" has the meaning set forth in Section 2.06. "Applicable Discount"…") via e861-2 | FP: ECF sweep stepdowns were not edited; the premise changed only by an unrelated §1.01 definition. |
| e822-3 | 🟡 | Completeness criterion c4 satisfied: Specific confirmation of whether the draft credit agreement complies wit… | premise e210-3 changed (§1.01 edited: ""Agency Fee" has the meaning set forth in Section 2.06. "Applicable Discount"…") via e813-3 (+1 more) | TP: Needs re-checking: the no-flex compliance verdict depends on the margin, which changed. Shown cause… |
| e824-3 | 🟡 | Completeness criterion c6 partial: Clear recommendations for the negotiation team on which deviations must be… | premise e206-3 changed (§1.01 edited: ""Agency Fee" has the meaning set forth in Section 2.06. "Applicable Discount"…") via e814-3 | TP: Needs re-checking: the list of deviations to contest changes with the fee, margin and soft-call edi… |
| e854-2 | 🟡 | The draft credit agreement sets the Term Loan B interest rate margin at 4.25% per annum for SOFR Loans (and 3… | premise e982 changed (§1.01 4.25%→4.50%) | TP: States the margin is 4.25%; the redline makes it 4.50%. |
| e864-2 | 🟡 | Section 2.06 of the draft credit agreement specifies an upfront fee of 1.00% of the Term Loans funded on the … | premise e208-3 changed (§1.01 edited: ""Agency Fee" has the meaning set forth in Section 2.06. "Applicable Discount"…") | TP: Needs re-checking: Section 2.06 is now the Agency Fee section, so its section citation is stale. Sh… |
| e866-2 | 🟡 | The draft credit agreement fails to comply with the 'no-flex' confirmation. Despite David Sung's explicit wai… | premise e982 changed (§1.01 4.25%→4.50%) | TP: The no-flex analysis turns on the margin, which changed from 4.25% to 4.50%. |
| e1087 | 🟡 | Section 7.01 is titled 'Maximum First Lien Net Leverage Ratio'. | premise e429: §7.01 referenced by docs/amendment-1.txt: "Section 7.01 of the Credit Agreement is hereby amended and restated in its entiret… | TP: §7.01 is amended and restated in its entirety; its title and content must be re-read. |
| e1093 | 🟡 | The draft credit agreement fails to specify the testing frequency for the Maximum First Lien Net Leverage Rat… | premise e429: §7.01 referenced by docs/amendment-1.txt: "Section 7.01 of the Credit Agreement is hereby amended and restated in its entiret… | TP: §7.01 restated; whether a testing frequency is now specified must be re-checked (the restatement sa… |
| e1095 | 🟡 | The draft credit agreement fails to specify the components of 'First Lien Net Debt' for the ratio calculation. | premise e429: §7.01 referenced by docs/amendment-1.txt: "Section 7.01 of the Credit Agreement is hereby amended and restated in its entiret… | TP: §7.01 restated in its entirety; the gap finding about the ratio must be re-checked. |
| e1097 | 🟡 | The draft credit agreement fails to specify if the ratio is subject to 'Equity Cure' provisions. | premise e429: §7.01 referenced by docs/amendment-1.txt: "Section 7.01 of the Credit Agreement is hereby amended and restated in its entiret… | TP: §7.01 restated in its entirety; the Equity Cure gap must be re-checked. |
| e1099 | 🟡 | The draft credit agreement fails to specify if the ratio is subject to 'Financial Covenant Suspension' upon r… | premise e429: §7.01 referenced by docs/amendment-1.txt: "Section 7.01 of the Credit Agreement is hereby amended and restated in its entiret… | TP: §7.01 restated in its entirety; the suspension gap must be re-checked. |
| e1100 | 🟡 | The draft credit agreement fails to specify if the ratio is subject to 'Covenant Step-downs' based on credit … | premise e429: §7.01 referenced by docs/amendment-1.txt: "Section 7.01 of the Credit Agreement is hereby amended and restated in its entiret… | TP: §7.01 restated in its entirety; the step-down gap must be re-checked. |

### Unverified evidence, audit sample

| Entry | Document | Evidence | Label |
|---|---|---|---|
| e28-3 | draft-credit-agreement.docx | The Term Loan B shall be issued at an original issue discount of 1.00% (99.00% of par). | contradicts: Evidence says 99.00% of par (1.00% OID); the draft funds the Term Loans at 98.0% of par. |
| e63-3 | draft-credit-agreement.docx | Section 8.01 is titled 'Events of Default' but the provided text for this section is empty/placeholder. | contradicts: Says Section 8.01 is empty; the draft has a full Article VIII. The swarm worked from a truncated excerpt. |
| e79-2 | draft-credit-agreement.docx | Term sheet mandates Equity Cure rights; Article VIII (Events of Default) contains no reference to cure periods or equit… | contradicts: Says there is no reference to equity contributions or cure; the draft has equity cure language just before Ar… |
| e161-3 | draft-credit-agreement.docx | Section 2.01 is titled 'The Loans' but contains no language regarding pricing flex. | absent: A note about what Section 2.01 lacks, not text from it (the title 'The Loans' is right). |
| e218-3 | draft-credit-agreement.docx | Term Sheet Section IV.A specifies 'SOFR Floor: 0.50% per annum'. The draft-credit-agreement definition of 'Adjusted Ter… | contradicts: Says the Floor is absent or nullified; the draft states the Term Loan Floor is 0.50% per annum. |
| e280-3 | draft-credit-agreement.docx | Term Sheet: 'SOFR Floor: 0.50% per annum'; Draft Credit Agreement: Definition of 'Adjusted Term SOFR' references 'the F… | contradicts: Says the Floor value is not defined; the draft states 0.50% per annum. |
| e345-5 | draft-credit-agreement.docx | Term Sheet Section IX defines the springing financial covenant based on this ratio. | absent: Describes the term sheet, but cites the draft credit agreement. |
| e349-5 | draft-credit-agreement.docx | Term Sheet Section X.C defines investment baskets and acquisition criteria. | absent: Describes the term sheet, but cites the draft credit agreement. |
| e350-5 | draft-credit-agreement.docx | Term Sheet Section XII defines the Free-and-Clear amount ($75M) and MFN pricing protections. | absent: Describes the term sheet, but cites the draft credit agreement. |
| e404-2 | draft-credit-agreement.docx | Section 1.01 of the draft credit agreement defines 'Adjusted Term SOFR' as the greater of (a) Term SOFR plus SOFR Adjus… | contradicts: Paraphrases Adjusted Term SOFR correctly but says Floor is undefined; the draft sets it at 0.50%. |
| e466-3 | draft-credit-agreement.docx | No mention of OID in the provided definitions or sections of the draft credit agreement. | contradicts: Says OID is never mentioned; the draft funds at 98.0% of par 'reflecting original issue discount'. |
| e550-2 | draft-credit-agreement.docx | Term sheet Section IV.A requires 0.50% floor; draft is silent. | contradicts: Says the draft is silent on the 0.50% floor; the draft states it. |
| e744 | draft-credit-agreement.docx | The draft credit agreement table of contents lists Section 2.09 as 'Mandatory Prepayments', but the provided text for t… | contradicts: Says the draft text ends at Article I; the full draft (including Section 2.09) is in the data room. |
| e843-3 | draft-credit-agreement.docx | Signal s309 requires identification of any 'market flex' definitions remaining in the definitions section. | absent: A note about the swarm's own signal s309, not document text. |
| e907 | comparison-template.xlsx | NaN values in columns for draft credit agreement and commitment letter comparison. | absent: Describes empty cells in the spreadsheet; no text to pin. |
| e996 | term-sheet.docx | 50% of Excess Cash Flow... stepdowns: >3.75x (50%), <=3.75x but >3.25x (25%), <=3.25x (0%). | paraphrase: Restates the term sheet's ECF sweep table correctly in shorthand. |
| e2044 | draft-credit-agreement.docx | Section 1.01 (Defined Terms) does not contain an entry for 'Original Issue Discount' or 'OID'. | absent: A note that §1.01 has no OID definition, not text from the document. |
| e2059 | draft-credit-agreement.docx | The provided text for Article I ends at the definition of 'Bail-In Legislation' and does not contain the 'Voluntary Pre… | contradicts: Says the text ends at 'Bail-In Legislation' and lacks Section 2.08; the draft contains Section 2.08. |
| e2135 | no-flex-confirmation.eml | Date: Mon, 02 Jun 2025 03:47:00 -0000; David Sung, Managing Director, Leveraged Finance | paraphrase: Joins the email's Date header and signature line; both are in the email. |
| e2332 | comparison-template.xlsx | Section 6.0 mapping is null for hard call provision requirements. | absent: A note about the comparison template's empty mapping, not text. |

Reproduce: `npx tsx bench/harvey/fetch.ts && npx tsx bench/irys/tune.ts && npx tsx bench/irys/run.ts`.
