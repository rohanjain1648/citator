# Citator architecture

Citator is a fork of Blackboard MCP 0.2.4. It keeps the same 14 tools and the same
`.blackboard/<id>/state.json`, adds only optional fields, and puts a freshness layer between the
store and every tool.

## Layout

| Path | Responsibility |
|---|---|
| `src/core/` | Pure, deterministic algorithms. No I/O. |
| `core/normalize.ts` | NFKC, ASCII quotes and dashes, collapsed spaces; the loose form with an offset map. |
| `core/anchor.ts` | `findQuote`: exact, then loose, then fuzzy and elided matching, with number checks and occurrence counts. |
| `core/verify.ts` | `verifyQuote` and `verifySection`: align v1↔v2 and map the pin. Returns current / moved / changed / removed with old and new text. |
| `core/propagate.ts` | Builds premises from `derived_from` and upstream `supports_entries` (reversed). Cycle-safe BFS per cause key, with acknowledgements. |
| `core/watches.ts` | Section references ("Section 7.02 … is hereby amended") and explicit regex watches. |
| `core/backfill.ts` | IDF overlap scorer for anchoring legacy entries (τ, δ). |
| `src/extract/` | docx (mammoth, loaded lazily), pdf, xlsx (jszip, lazily), eml, html, text and code to normalized text, with heading hints. |
| `src/board/` | Board operations: documents and versions with snapshots, write-time receipts, `ensureFresh`, re-verification, signals, swarm import. |
| `src/store.ts` | Per-board lock file plus an in-process queue: lock → re-read → mutate → atomic write. Fixes upstream's last-writer-wins clobbering. |
| `src/mcp/server.ts` | The MCP tools. `onBoard()` runs `ensureFresh` before every tool body and decorates the reply (a banner, or a `freshness` key in JSON). |
| `src/cli/` | `citator mcp | status | check | report | backfill | import-swarm | demo`. |
| `src/render/` | Text rendering (upstream), Mermaid and HTML exports with flag colours, and the impact report. |

## Data model (additive)

- `Entry.receipt`: the pin. It holds:
  - `doc_id`, `level` (quote or section), `quote`, 64-character `prefix`/`suffix`;
  - normalized-text offsets `start`/`end` and a `locator` (line or ¶, page, sheet/row, section);
  - `quote_hash`, `doc_version`, `doc_content_hash`, `method`;
  - `history`, the chain of custody.

  `undefined` means a legacy entry; `null` means the write-time check failed.
- `Entry.derived_from`: the entry's premises, the canonical dependency edge.
- `Entry.freshness`: a cached `{status, reason, old_text, new_text, new_locator, caused_by, impact}`, recomputed at every use.
- `Entry.watches`, `acks`, `hold`.
- `Document.path`, `version`, `versions[]` (with `.blackboard/<id>/docs/<doc>.v<n>.txt` snapshots), `bytes_hash`, `content_hash`, `extractor`.
- `Signal.citator_key`: one `source_gap` signal per changed passage. It is closed automatically when the passage is no longer stale.

## `ensureFresh(ctx, board)`

1. Link legacy documents to files when the text matches.
2. Byte-hash each path document. If a file changed, re-extract it and add a version; handle missing and unreadable files.
3. For each receipt pinned to an older version, verify it against the cached baseline snapshot:
   - current or moved → re-pin;
   - changed or removed → keep the old pin and record what it was checked `against`.
4. Reference watches: amending references in documents added after an entry was captured.
5. Explicit watches over registered documents plus project globs.
6. Holds and retracted premises.
7. Propagate. Each cause key is a virtual seed; red never becomes suspect; acknowledgements stop a key.
8. Write statuses only when they change, sync signals, and return a report: counts, worklist, budget, passages.

The unchanged path costs a byte hash per document. Measured on a 2,900-line document with 2,000 receipts: 49 ms unchanged, 128 ms after one edit (`test/board/perf.test.ts`).

## Invariants the tests pin

- A content edit touching a quote or its edge characters is never reported current.
- A verbatim relocation is reported moved, at the exact new offsets.
- Red and yellow findings never appear as current in `bb_synthesis`, `bb_search` ranking or `bb_convergence`.
- Concurrent writers (4 processes × 25 entries) lose nothing.
- Upstream's own workflow test passes unchanged except for the server path and the tool count.
