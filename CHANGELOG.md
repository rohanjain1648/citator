# Changelog

## 0.1.0 (unreleased)

First release. Forked from `@iqidis/blackboard-mcp` 0.2.4 (MIT).

- Receipts checked at write time on `bb_add_entries`: exact, loose and fuzzy quote matching; section receipts; number lint.
- Documents registered by path: .docx, .pdf, .xlsx, .eml, .html, Markdown, text and code, with versions and snapshots.
- `ensureFresh` at every point of use: re-verification, exact relocation, cycle-safe propagation, reference and pattern watches, holds.
- New tools: `bb_freshness`, `bb_reverify`, `bb_watch`, `bb_backfill`. Banner and JSON `freshness` on every board reply. Synthesis and convergence exclude stale findings.
- Safe store: per-board lock, re-read before write, atomic write (fixes upstream clobbering under concurrent agents).
- Import of Python stateful-swarm blackboards (`supports` → `derived_from`) and deterministic backfill.
- CLI: `status`, `check` (CI exit codes), `report` (self-contained HTML impact report), `backfill`, `import-swarm`, `demo`.
- Flag colours in `bb_export` and Mermaid.
- RedlineBench and the Irys replay benchmark (`bench/`).
