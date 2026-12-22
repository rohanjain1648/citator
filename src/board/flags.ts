import type { Flag, Status } from "../types.js";

export function flagOf(s: Status): Flag {
  switch (s) {
    case "current": return "green";
    case "moved": return "blue";
    case "changed":
    case "removed": return "red";
    case "suspect": return "yellow";
    default: return "grey";
  }
}
