# RedlineBench results

Corpus: harvey-labs@5f5ff55d1cf8d90bed61d290561912efa453da44 · 10 documents · seeds 1–5 · 40 findings + 10 derived per document · 12 scripted edits per document.

Values are mean over seeds (min–max), in %. Lower is better for missed-stale, false alarms and trivial flags; higher for the rest.

| System | Missed-stale ↓ | False alarms ↓ | Trivial-edit flags | Propagation precision ↑ | Propagation recall ↑ | Relocation exact ↑ |
|---|---|---|---|---|---|---|
| **Citator** | 0.0 | 0.0 | 37.5 (0.0–66.7) | 64.7 (0.0–100.0) | 100.0 | 100.0 |
| B0 No check (status quo) | 100.0 | 0.0 | 0.0 | — | 0.0 | n/a |
| B1 File hash changed | 0.0 | 100.0 | 100.0 | 3.0 (0.0–5.0) | 100.0 | n/a |
| B2 Same line/¶ index differs | 0.0 | 62.6 (53.7–74.9) | 100.0 | 3.5 (0.0–6.3) | 100.0 | n/a |
| B3 Containing section hash differs | 0.0 | 65.4 (63.5–66.8) | 100.0 | 3.3 (0.0–5.7) | 100.0 | n/a |

Citator, all seeds pooled: 16 must-flag findings (0 missed), 1961 must-not-flag (0 red), 9 trivial-edit (4 flagged), 7 in moved paragraphs (7 re-pinned to the exact expected offsets; 1961/1961 exact over all unaffected findings). Write-time pin rate 100.0%.

Trivial edits inside a quote, by kind (findings → flagged 🔴; a finding with several edits counts under each): case 1 → 0 · punct 2 → 0 · typo 4 → 4 · whitespace 2 → 0. Citator flags an edit red whenever the quoted characters no longer appear (ignoring case, quotes/dashes and whitespace), so a transposed-letter typo inside a quote is flagged; derived findings resting on it then turn 🟡, which counts against propagation precision above.

Amendment scenario (a later document amends one section, Article or Schedule, named the way the document names it; reference watch), all seeds pooled: "Section N" references — 24/24 findings in the amended section turned 🟡; "Article"/"Schedule" references (documents with no numbered sections) — 0/72; findings elsewhere — 0/1671 turned 🟡. The reference watch covers numbered "Section N" references only (spec §6.7); an Article- or Schedule-level amendment needs an explicit `bb_watch`.

Missed must-flag findings, all seeds (0): none.

Runtime: Citator 590 (441–783) ms per 1,000 findings for the re-check (one edited document).

## Method

- Findings: verbatim quotes of 6–30 words, stratified across each document and weighted toward sentences with numbers or defined terms; derived findings rest on 2–4 of them.
- Edits: value changes, sentence deletions and insertions, paragraph moves, section renumbering, and trivial edits (case, punctuation, whitespace, transposed letters), logged with exact offsets.
- Ground truth comes only from the edit log: a value change, deletion or renumbering touching a quote or its edge characters must flag it, as must an insertion strictly inside it; a sentence appended right after an unchanged quote, and a moved paragraph, must not; case/punctuation/whitespace/typo edits are reported separately as trivial. A derived finding must turn 🟡 when any premise must flag. The edge rule is deliberately strict: a deletion that ends exactly at a quote's first character counts as must-flag even when every quoted character survives (a deleted "not " right before a quote would change its meaning), and Citator, which checks the quoted characters, does not flag the case where a whole preceding sentence was removed; any such miss is listed below.
- Relocation exactness compares the re-pinned offsets with the offsets predicted by mapping Citator's own write-time pin through the edit log.
- All systems see the same extracted text (each .docx extracted once to text; v1 and v2 are text files). Extraction is tested separately.
- Baselines: B0 never flags; B1 flags everything when the file hash changes; B2 flags when the line at the same index differs; B3 flags when the containing section's hash differs or the section is gone. Baselines propagate a flag to derived findings when any premise is flagged.
- Reproduce: `npx tsx bench/harvey/fetch.ts && npx tsx bench/redline/run.ts --seeds 5`.
