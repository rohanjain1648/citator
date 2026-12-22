import type { Blackboard } from "../../src/types.js";

export function emptyBoard(id = "b1", metadata: Record<string, unknown> = {}): Blackboard {
  return { id, task: "t", iteration: 0, entries: [], signals: [], documents: [], metadata, created_at: "", updated_at: "" };
}
