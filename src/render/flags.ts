// The flag palette shared by the CLI, the impact report, bb_export and Mermaid (spec §6.11).

import type { Flag } from "../types.js";

export const FLAGS: Flag[] = ["red", "yellow", "blue", "green", "grey"];
export const FLAG_COLORS: Record<Flag, string> = { green: "#1a7f37", blue: "#0969da", red: "#cf222e", yellow: "#bf8700", grey: "#6e7781" };
export const FLAG_ICONS: Record<Flag, string> = { green: "🟢", blue: "🔵", red: "🔴", yellow: "🟡", grey: "⚪" };
export const FLAG_MEANING: Record<Flag, string> = {
  green: "current",
  blue: "moved (same text, new place)",
  red: "source changed or removed",
  yellow: "suspect (rests on something that changed)",
  grey: "unverified / no receipt",
};
