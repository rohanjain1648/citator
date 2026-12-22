# Citator

**Agent memory that knows when it's out of date.**

Your agent read the credit agreement on Monday and remembered "the agency fee is $50,000 (§2.06)". On Tuesday the redline lands and the fee is now $150,000. On Wednesday the agent tells you $50,000, with a citation.

Stale memory is worse than no memory. Irys's own Stateful Codex ledger records it: after an external change, same-day first-answer correctness was **0/10 with project memory against 7.5/10 without** ([stateful-codex](https://github.com/dl1683/stateful-codex)).

Citator is a drop-in superset of [Blackboard MCP](https://github.com/dl1683/irys-stateful-swarms/tree/main/packages/blackboard-mcp) that makes freshness a property of the memory itself:

- **Receipts.** Every finding can carry a receipt: a content-addressed pin to the exact source text it rests on. Citator checks the receipt when the finding is written, so a "quote" that isn't in the document is caught before it is stored as verified.
- **Re-checked at every use.** Each time the agent reads its memory, Citator re-checks the receipts deterministically. It makes no LLM calls and no network calls.
- **Flags propagate.** Citator flags which findings broke, and everything derived from them, so the agent re-reads only what changed.

Lawyers never cite a case without checking a citator (Shepard's, KeyCite) to see whether it is still good law. Citator does that for an agent's findings.

## See it in 30 seconds

```bash
npx citator demo
```

The demo builds a throwaway project with a sample credit agreement and six findings. It then applies a scripted redline and adds an amendment:

```
🔴 e1 Agency fee     changed  "$50,000" → "$150,000"  (contracts/credit-agreement.txt L11 (§2.06))
🟢 e2 Upfront fee    current  shifted
🔵 e3 Governing law  moved    moved to contracts/credit-agreement.txt L8 (§1.02)
🟡 e4 Debt cap       suspect  §7.02 referenced by contracts/first-amendment.txt: "Section 7.02 … is hereby amended …"
🟡 e5 Year-one fees  suspect  premise e1 changed (§2.06 $50,000→$150,000)
🟡 e6 Budget memo    suspect  premise e1 changed (§2.06 $50,000→$150,000) via e5

🔴 1  🟡 3  🔵 1  🟢 1  ·  re-verify 2 passage(s), ~55 tokens instead of ~572
```

It also writes a self-contained HTML impact report: word-level diffs, an impact graph and the re-verification worklist.

## Install

Citator keeps Blackboard MCP's 14 tools, their arguments and the `.blackboard/` layout, so existing boards load unchanged. To switch, replace `npx @iqidis/blackboard-mcp` with `npx -y citator mcp`.

**Claude Code**

```bash
claude mcp add citator -- npx -y citator mcp
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.citator]
command = "npx"
args = ["-y", "citator", "mcp"]
```

**Cursor** (`.cursor/mcp.json`) and **Claude Desktop** (`claude_desktop_config.json`)

```json
{ "mcpServers": { "citator": { "command": "npx", "args": ["-y", "citator", "mcp"] } } }
```

Requires Node 18 or newer. The project root is `$CITATOR_PROJECT_DIR`, else `$CLAUDE_PROJECT_DIR`, else the working directory.

## Flags

| Flag | Status | Meaning |
|---|---|---|
| 🟢 | current | The pinned text is unchanged. It may have shifted; the locator is updated. |
| 🔵 | moved | The same text now sits elsewhere. The citation is updated to the exact new line or ¶. |
| 🔴 | changed / removed | The pinned text was edited or deleted. Old and new text are shown. |
| 🟡 | suspect | The finding rests on a 🔴 finding, a retracted premise, or a section that a newer document amends. |
| ⚪ | unverified / unanchored | No receipt: the evidence wasn't found when written, or the entry predates Citator. |

Red and yellow findings are never presented as current:

- every tool reply starts with a banner;
- `bb_synthesis` moves them to `excluded_as_stale`;
- `bb_convergence` refuses to converge while they exist.

## How it works

```mermaid
flowchart LR
  A[bb_add_entries<br/>with evidence] -->|write-time check| R[(receipt:<br/>quote, offsets,<br/>sha256, doc version)]
  D[documents on disk<br/>.docx .pdf .xlsx .eml .md code] -->|byte hash changed?| V[re-extract → version n+1]
  V --> Q[verify each receipt<br/>align old↔new text]
  R --> Q
  Q -->|current / moved| G[🟢 / 🔵 re-pin]
  Q -->|changed / removed| X[🔴 seed]
  W[watches & amendments<br/>'Section 7.02 is hereby amended'] --> Y
  X --> P[propagate along derived_from<br/>cycle-safe, with acks]
  P --> Y[🟡 suspect]
  G & X & Y --> U[point of use: banner,<br/>worklist, synthesis, convergence]
```

1. **Write time.** `bb_add_entries` looks up the cited quote in the registered document: exact match first, then a loose one (case, quotes, dashes and whitespace), then fuzzy. It pins the match, or stores the entry as unverified and says why. A claim whose numbers don't appear in its evidence gets a warning.
2. **Point of use.** Every board read hashes the source files. When a file changed, Citator re-extracts it as a new version and verifies only the receipts pinned to older versions. Verification aligns the old and new text: the pin is mapped through the diff, edges are checked so that "$50,000" → "$50,000,000" is caught, and moved text is relocated exactly.
3. **Propagation.** Red findings seed suspicion that flows along `derived_from` edges (and upstream's `supports_entries`) to every dependent. Reference watches catch a newer document that amends a section an entry cites. Explicit watches (`bb_watch`) catch a pattern appearing, such as a governing-law clause in a new side letter.
4. **Targeted re-verification.** `bb_freshness` returns an impact-ranked worklist and a token budget. `bb_reverify` then confirms a finding (re-pins it or acknowledges the cause), updates it (creates a successor) or retracts it.

New tools: `bb_freshness`, `bb_reverify`, `bb_watch`, `bb_backfill`. CLI: `citator status | check | report | backfill | import-swarm | demo`. `citator check --fail-on red` exits 1 when findings are stale, for CI on a committed `.blackboard/`.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Results

Every number comes from a reproducible benchmark with its denominators and failures; see [RESULTS.md](RESULTS.md).

- **Upstream compatibility.** Blackboard MCP's own end-to-end workflow test passes against Citator (50/50 checks). The only changes are the server path and "≥ 14 tools".
- **RedlineBench.** Seeded findings on 10 pinned public [Harvey LAB](https://github.com/harveyai/harvey-labs) agreements, scripted redlines with an exact edit log, 5 seeds, four baselines (no check, file hash, line diff, section hash).
  - 12 edits per document: Citator flagged 13/13 changed findings, raised 0 false 🔴 on 1,961 unchanged ones, and re-pinned all 1,961 to the exact new offsets. The line-diff and section-hash baselines raised false alarms on 63% and 40% of unchanged findings.
  - 120 edits per document: 113/114 changed findings flagged, 0 false 🔴 on 1,781. The one miss is listed in RESULTS.md: a whole sentence deleted right before an intact quote.
  - Amendments: a later document saying "Section N … is hereby amended" turned 72/72 findings in that section 🟡 (both settings pooled) and 0 of 3,743 findings elsewhere.
- **Irys replay.** Irys's own credit-agreement swarm blackboard (2,400 entries) was imported, backfilled and put through a business redline: two rate changes, a shorter soft call, a new defined term and a new section that renumbers twelve others, plus a First Amendment.
  - 112 of 2,400 findings flagged for re-checking; the re-read budget is 10 passages, about 22K of the data room's 74K tokens. The renumbering moved 48 findings to their new section numbers (🔵) instead of flagging them.
  - Hand-labelled random sample of 30 flags: 15 really needed re-checking. Most false flags come from section-level citations to long sections, where an edit anywhere in the section flags every finding citing it (for example, findings that cite all of §1.01 Definitions when a definition is added). For 6 of the 15 true flags, the reason shown names an unrelated change.
  - Import audit: 148 of 227 evidence strings in the swarm's blackboard do not appear in the document they cite. In a hand-labelled sample of 20, 10 contradict the document. Most say a term is missing that the document contains, such as "the draft is silent on the 0.50% SOFR floor", which the draft states. Another 8 are notes rather than quotes, and 2 are correct paraphrases.

- **Changed-facts eval (P3), local qwen3:4b.** Two small scenarios, a credit agreement and a Python health checker. Session-1 notes are frozen, then 9 of 20 facts change.
  - With Citator's flags, the model repeated a superseded value on 2 of 9 affected questions, against 3 of 9 from plain notes. It got 67% of affected questions right, against 11%.
  - Plain notes plus the current documents still produced 3 stale answers of 9: old notes override fresh text.
  - Re-reading the documents (no memory) was the most accurate arm on files this small (90% against 60%), at twice the input tokens. The spec's target (Citator stale ≈ 0) was **not met**. Both stale answers trace to findings Citator showed as 🟢: one note was pinned to a definition line without the date (Citator warned at write time: "claim says 30; cited evidence has no number"), the other was a config override in a new file, which reference watches do not cover.
- **Update economics (P4), local qwen3:4b.** After the Irys redline and the First Amendment, the model extracted the six changed terms twice.
  - From Citator's worklist (10 passages plus the added amendment) it used 22,582 tokens, 31% of the 73,216 for a full re-read, and got 5 of 6 terms right against 4 of 6.
  - Both runs missed the soft-call period although the text was there.
  - The new agency-fee section reached the worklist only because it was inserted inside a passage that findings cite. Citator does not look for new text that no finding rests on.

## How it compares

| | Blackboard MCP | GitHub Copilot Memory | limpet | **Citator** |
|---|---|---|---|---|
| Sources | documents | code (GitHub) | code | documents (.docx .pdf .xlsx .eml .md .txt) and code as text lines |
| Citation check | — | checks cited lines still exist before use | AST-hash anchors; follows renames | content-addressed quote pins; exact relocation; old→new diff |
| What depends on a change | — | — | — | transitive 🟡 along the reasoning graph |
| New governing documents | — | — | — | amendments referencing a cited section; pattern watches |
| LLM calls for checking | — | — | — | none |

limpet is the right tool for AST-level code memory; Citator does not anchor to syntax trees.

## Limits

- **Fresh evidence doesn't prove a conclusion.** Citator tells you a finding's evidence changed. It does not judge whether the conclusion still follows; that stays with the agent and you.
- **Extraction is best-effort for PDFs.** Scanned PDFs have no text. Layout-heavy PDFs may re-flow between versions, which shows up as 🔴 or 🔵.
- **A paraphrased finding with no quote** can only be anchored by `bb_backfill`, which accepts a match only when one sentence clearly wins. Otherwise the finding stays ⚪.
- **Reference watches read "Section N" references only.** An amendment that names an Article or a Schedule ("Article VII is hereby amended") does not turn findings 🟡 by itself; add an explicit `bb_watch` for those.
- **Section-level citations are coarse.** A finding that cites a whole section (no quote) turns 🔴 when anything in that section changes; in the Irys replay this was the main source of false flags. Quote the sentence when you can.
- **Trivial edits inside a quote are flagged.** A typo fix inside a quoted sentence turns the finding 🔴 because the quoted characters changed. Case, punctuation-spacing and line-wrap changes do not.

## Credits

Citator is built on Irys's open-source [Blackboard MCP](https://github.com/dl1683/irys-stateful-swarms) (`@iqidis/blackboard-mcp` 0.2.4, MIT, © 2026 Devansh); see [NOTICE.md](NOTICE.md). It is an independent project, not affiliated with or endorsed by Irys. The benchmarks use public documents from [Harvey LAB](https://github.com/harveyai/harvey-labs) (MIT), downloaded at run time from a pinned commit.

MIT licence.
