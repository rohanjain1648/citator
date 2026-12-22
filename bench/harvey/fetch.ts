// Fetch the pinned Harvey LAB documents into bench/.cache/harvey (git-ignored), verifying each
// file's git blob SHA-1. Idempotent: verified files already in the cache are not downloaded again.
//
//   npx tsx bench/harvey/fetch.ts [--cache bench/.cache/harvey] [--dry-run]

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export interface PinnedFile { name: string; sha: string; size: number }
export interface PinnedTask { category: string; task: string; files: PinnedFile[]; redline: string[] }
export interface Manifest { repo: string; sha: string; tasks: PinnedTask[] }

export const manifest = (): Manifest => JSON.parse(readFileSync(join(here, "tasks.json"), "utf-8"));
export const DEFAULT_CACHE = resolve(here, "..", ".cache", "harvey");

/** git's blob id: sha1("blob <len>\0" + bytes). */
export function gitBlobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export const localPath = (cacheDir: string, task: string, name: string) => join(cacheDir, ...task.split("/"), name);

export async function fetchHarvey(cacheDir = DEFAULT_CACHE, opts: { dryRun?: boolean; log?: (s: string) => void } = {}): Promise<{ task: string; category: string; files: string[]; redline: string[] }[]> {
  const m = manifest();
  const log = opts.log ?? (() => {});
  const out = [];
  let fetched = 0, cached = 0, bytes = 0;
  for (const t of m.tasks) {
    const files: string[] = [];
    for (const f of t.files) {
      const dest = localPath(cacheDir, t.task, f.name);
      if (existsSync(dest) && gitBlobSha(readFileSync(dest)) === f.sha) { cached++; files.push(dest); continue; }
      const url = `https://raw.githubusercontent.com/${m.repo}/${m.sha}/${t.task}/documents/${f.name}`;
      if (opts.dryRun) { log(`would fetch ${url} (${f.size} bytes)`); continue; }
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      const sha = gitBlobSha(buf);
      if (sha !== f.sha) throw new Error(`${url}: blob sha ${sha} != pinned ${f.sha}`);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, buf);
      fetched++; bytes += buf.length;
      files.push(dest);
      log(`fetched ${t.task}/${f.name} (${buf.length} bytes, sha ok)`);
    }
    out.push({ task: t.task, category: t.category, files, redline: t.redline.map((n) => localPath(cacheDir, t.task, n)) });
  }
  log(`${fetched} fetched (${bytes} bytes), ${cached} already cached and verified`);
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const cache = args.includes("--cache") ? resolve(args[args.indexOf("--cache") + 1]) : DEFAULT_CACHE;
  fetchHarvey(cache, { dryRun: args.includes("--dry-run"), log: (s) => console.log(s) }).catch((e) => { console.error(e.message); process.exit(1); });
}
