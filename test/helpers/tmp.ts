import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface TmpProject {
  root: string;
  write(rel: string, data: string | Uint8Array): string;
  cleanup(): void;
}

/** A throwaway project directory, optionally pre-populated with files (paths relative to the root). */
export function tmpProject(files: Record<string, string | Uint8Array> = {}): TmpProject {
  const root = mkdtempSync(join(tmpdir(), "citator-"));
  const write = (rel: string, data: string | Uint8Array): string => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, data);
    return abs;
  };
  for (const [rel, data] of Object.entries(files)) write(rel, data);
  return {
    root,
    write,
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  };
}
