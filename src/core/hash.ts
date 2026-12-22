import { createHash } from "node:crypto";

/** Lowercase hex sha256. Strings are hashed as UTF-8. */
export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}
