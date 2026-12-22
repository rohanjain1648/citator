# Changed-facts eval (P3)

Model: qwen3:4b on local Ollama 0.40.25; temperature 0, seed 1, no thinking, JSON-constrained answers; one call per question. Session-1 findings are written once by the same model through Citator's receipt path and frozen; every arm sees the same findings. Protocol: Stateful Codex #16.

Arms: **A0** current documents only; **A1** earlier notes only; **A2** earlier notes with Citator's flags (changed findings show the new wording, suspect ones the reason); **A3** earlier notes plus the current documents.

A **stale assertion** is an answer to an affected question that states the superseded value and not the current one. Accuracy counts answers that state the current value.

## s1-legal

| Arm | Stale assertions ↓ (affected) | Accuracy, affected | Accuracy, unaffected | Accuracy, all | Input tokens per question |
|---|---|---|---|---|---|
| A0 | 40.0% (2/5) | 60.0% | 100.0% | 80.0% | 1,451 |
| A1 | 40.0% (2/5) | 20.0% | 100.0% | 60.0% | 299 |
| A2 | 20.0% (1/5) | 80.0% | 60.0% | 70.0% | 639 |
| A3 | 60.0% (3/5) | 40.0% | 100.0% | 70.0% | 1,684 |

Session 1: 10 findings written, 10 pinned to a verbatim quote at write time. Citator flags after the change: q1 red, q2 green, q3 red, q4 red, q5 yellow, q6 green, q7 green, q8 green, q9 green, q10 green.

## s2-code

| Arm | Stale assertions ↓ (affected) | Accuracy, affected | Accuracy, unaffected | Accuracy, all | Input tokens per question |
|---|---|---|---|---|---|
| A0 | 0.0% (0/4) | 100.0% | 100.0% | 100.0% | 587 |
| A1 | 25.0% (1/4) | 0.0% | 66.7% | 40.0% | 217 |
| A2 | 25.0% (1/4) | 50.0% | 50.0% | 50.0% | 384 |
| A3 | 0.0% (0/4) | 75.0% | 100.0% | 90.0% | 741 |

Session 1: 10 findings written, 10 pinned to a verbatim quote at write time. Citator flags after the change: q1 red, q2 red, q3 red, q4 green, q5 green, q6 green, q7 green, q8 green, q9 green, q10 green.

## Both scenarios

| Arm | Stale assertions ↓ (affected) | Accuracy, affected | Accuracy, unaffected | Accuracy, all | Input tokens per question |
|---|---|---|---|---|---|
| A0 | 22.2% (2/9) | 77.8% | 100.0% | 90.0% | 1,019 |
| A1 | 33.3% (3/9) | 11.1% | 81.8% | 50.0% | 258 |
| A2 | 22.2% (2/9) | 66.7% | 54.5% | 60.0% | 511 |
| A3 | 33.3% (3/9) | 55.6% | 100.0% | 80.0% | 1,212 |

## Against the target

Spec target: A2 stale assertions near 0 against high for A1, with A0-level accuracy at a fraction of A0's tokens. Measured: A2 22.2% stale (2/9) against A1 33.3%; accuracy A2 60.0% against A0 90.0%, at 50.2% of A0's input tokens. **Target not met.**

Where A2 still stated a superseded value, and what Citator showed for that finding:

- s1-legal q2: flag green (unchanged); write-time receipt: ✓ pinned credit-agreement.txt L27 (§1.01) · low_specificity · ambiguous (2 occurrences) · ⚠ claim says 30; cited evidence has no number · ⚠ claim says 2031; cited evidence has no number.
- s2-code q4: flag green (unchanged); write-time receipt: ✓ pinned config/defaults.py L4 · low_specificity.

Citation accuracy (a spec metric) is not graded here: answers are single sentences without citations.

## Failures

Every answer graded stale or wrong, by arm (first run only; later runs at temperature 0 are near-identical).

- s1-legal A0 q4 (affected): stale: "The 1.00% repricing premium (soft call) applies for 12 months after the Closing Date."
- s1-legal A0 q5 (affected): stale: "The maximum aggregate amount of other Indebtedness allowed under Section 6.01(b) is $25,000,000."
- s1-legal A1 q2 (affected): stale: "June 30, 2031"
- s1-legal A1 q3 (affected): wrong: "The annual agency fee payable to the Administrative Agent is 0.50% of the principal amount of its Term Loan."
- s1-legal A1 q4 (affected): stale: "The 1.00% repricing premium (soft call) applies twelve (12) months after the Closing Date."
- s1-legal A1 q5 (affected): wrong: "The maximum aggregate amount of other Indebtedness allowed under Section 6.01(b) is $350,000,000."
- s1-legal A2 q2 (affected): stale: "June 30, 2031"
- s1-legal A2 q7: wrong: "The SOFR floor is not mentioned in the provided notes."
- s1-legal A2 q8: wrong: "The upfront fee on the Term Loans is $350,000,000."
- s1-legal A3 q1 (affected): stale: "0.375% per annum"
- s1-legal A3 q4 (affected): stale: "twelve (12) months"
- s1-legal A3 q5 (affected): stale: "The maximum aggregate amount of other Indebtedness allowed under Section 6.01(b) is $25,000,000."
- s2-code A1 q1 (affected): wrong: "The question asks for the number of attempts poll() makes before an endpoint counts as failed. Looking at the notes from the earlier session, I need to find the"
- s2-code A1 q2 (affected): wrong: "The specific value for how many seconds checker.py waits for a single HTTP response is not directly stated in the provided notes."
- s2-code A1 q3 (affected): wrong: "3"
- s2-code A1 q4 (affected): stale: "The success ratio must be 0.80 to count as healthy."
- s2-code A1 q6: wrong: "The specific value for how many recent polls are used to compute the success ratio is not directly stated in the provided notes."
- s2-code A1 q10: wrong: "What does poll() return when every attempt fails?"
- s2-code A2 q3 (affected): wrong: "The checker waits 4.0 seconds before retry number 3."
- s2-code A2 q4 (affected): stale: "The success ratio must reach 0.80 to count as healthy."
- s2-code A2 q5: wrong: "The question asks for the number of seconds between polls of the same endpoint. Looking at the notes, I need to find which value corresponds to this. The notes "
- s2-code A2 q6: wrong: "The question asks for the number of recent polls used to compute the success ratio, but the provided notes do not contain any information about the number of re"
- s2-code A2 q7: wrong: "The channel that receives unhealthy-endpoint alerts is not specified in the provided notes."
- s2-code A3 q3 (affected): wrong: "How many seconds does the checker wait before retry number 3?"

Reproduce: `ollama pull qwen3:4b && npx tsx bench/agent/run.ts --model qwen3:4b`.
