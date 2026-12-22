// Child-process worker for the concurrency test: appends `count` entries, one withBoard call each.
import { nextEntryId, withBoard } from "../../src/store.js";

const [root, worker, count] = process.argv.slice(2);
for (let i = 0; i < Number(count); i++) {
  const r = await withBoard(root, "b", (bb) => {
    bb.entries.push({
      id: nextEntryId(bb), type: "observation", label: `${worker}-${i}`, content: "", source: null, confidence: 1,
      status: "active", tags: [], created_by: worker, iteration: 0, opens_questions: [], supports_entries: [],
      contradicts_entries: [], supersedes_entries: [], addresses_signals: [],
    });
  });
  if (!r.found) throw new Error("board missing");
}
