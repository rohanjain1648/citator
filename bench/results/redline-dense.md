# RedlineBench results

Corpus: harvey-labs@5f5ff55d1cf8d90bed61d290561912efa453da44 · 10 documents · seeds 1–5 · 40 findings + 10 derived per document · 120 scripted edits per document.

Values are mean over seeds (min–max), in %. Lower is better for missed-stale, false alarms and trivial flags; higher for the rest.

| System | Missed-stale ↓ | False alarms ↓ | Trivial-edit flags | Propagation precision ↑ | Propagation recall ↑ | Relocation exact ↑ |
|---|---|---|---|---|---|---|
| **Citator** | 0.9 (0.0–4.3) | 0.0 | 24.8 (16.7–39.1) | 85.3 (71.4–95.2) | 100.0 | 100.0 |
| B0 No check (status quo) | 100.0 | 0.0 | 0.0 | — | 0.0 | n/a |
| B1 File hash changed | 0.0 | 100.0 | 100.0 | 17.4 (14.0–20.0) | 100.0 | n/a |
| B2 Same line/¶ index differs | 0.0 | 94.4 (93.5–95.7) | 100.0 | 17.4 (14.0–20.0) | 100.0 | n/a |
| B3 Containing section hash differs | 0.0 | 82.8 (81.0–84.0) | 100.0 | 17.6 (14.4–20.2) | 100.0 | n/a |

Citator, all seeds pooled: 114 must-flag findings (1 missed), 1781 must-not-flag (0 red), 91 trivial-edit (23 flagged), 7 in moved paragraphs (7 re-pinned to the exact expected offsets; 1778/1781 exact over all unaffected findings). Write-time pin rate 100.0%.

Trivial edits inside a quote, by kind (findings → flagged 🔴; a finding with several edits counts under each): case 20 → 0 · punct 23 → 0 · typo 23 → 23 · whitespace 26 → 0. Citator flags an edit red whenever the quoted characters no longer appear (ignoring case, quotes/dashes and whitespace), so a transposed-letter typo inside a quote is flagged; derived findings resting on it then turn 🟡, which counts against propagation precision above.

Amendment scenario (a later document amends one section, Article or Schedule, named the way the document names it; reference watch), all seeds pooled: "Section N" references — 32/32 findings in the amended section turned 🟡; "Article"/"Schedule" references (documents with no numbered sections) — 0/0; findings elsewhere — 0/1815 turned 🟡. The reference watch covers numbered "Section N" references only (spec §6.7); an Article- or Schedule-level amendment needs an explicit `bb_watch`.

Missed must-flag findings, all seeds (1): 

- "Include all actions, suits, proceedings, arbitrations, mediations, investigations, inquiries, and claims, whether before any court, arbitral tribunal, governmental authority, or other body." — Citator: current (reformatted); edit: delete [92329, 92418) vs quote [92418, 92607): "ding or threatened proceedings relating to the Assigned IP. " → ""

Runtime: Citator 3187 (2316–3518) ms per 1,000 findings for the re-check (one edited document).

## Method

- Findings: verbatim quotes of 6–30 words, stratified across each document and weighted toward sentences with numbers or defined terms; derived findings rest on 2–4 of them.
- Edits: value changes, sentence deletions and insertions, paragraph moves, section renumbering, and trivial edits (case, punctuation, whitespace, transposed letters), logged with exact offsets.
- Ground truth comes only from the edit log: a value change, deletion or renumbering touching a quote or its edge characters must flag it, as must an insertion strictly inside it; a sentence appended right after an unchanged quote, and a moved paragraph, must not; case/punctuation/whitespace/typo edits are reported separately as trivial. A derived finding must turn 🟡 when any premise must flag. The edge rule is deliberately strict: a deletion that ends exactly at a quote's first character counts as must-flag even when every quoted character survives (a deleted "not " right before a quote would change its meaning), and Citator, which checks the quoted characters, does not flag the case where a whole preceding sentence was removed; any such miss is listed below.
- Relocation exactness compares the re-pinned offsets with the offsets predicted by mapping Citator's own write-time pin through the edit log.
- All systems see the same extracted text (each .docx extracted once to text; v1 and v2 are text files). Extraction is tested separately.
- Baselines: B0 never flags; B1 flags everything when the file hash changes; B2 flags when the line at the same index differs; B3 flags when the containing section's hash differs or the section is gone. Baselines propagate a flag to derived findings when any premise is flagged.
- Reproduce: `npx tsx bench/harvey/fetch.ts && npx tsx bench/redline/run.ts --seeds 5`.
