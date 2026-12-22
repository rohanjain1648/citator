// The Irys credit-agreement data room for the P2 replay: the task's five input documents from the
// pinned Harvey LAB commit, with the draft credit agreement as its extracted text so the business
// redline (bench/irys/redline.ts) can be applied as exact text edits. Everything else is copied
// byte for byte.

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fromPath } from "../../src/board/documents.js";
import { DEFAULT_CACHE, localPath, manifest } from "../harvey/fetch.js";

export const TASK = "tasks/banking-finance/compare-credit-agreement-to-commitment-letter";
export const DRAFT = "draft-credit-agreement";
const here = dirname(fileURLToPath(import.meta.url));

/** Irys's final swarm blackboard for this task (iteration 12), from the upstream repo checkout. */
export const SWARM = resolve(
  process.env.IRYS_SWARM ??
    join(here, "..", "..", "..", "upstream", "irys-stateful-swarms", "examples", "compare-credit-agreement-to-commitment-letter", "swarm", "blackboard_iter_12_final.json"),
);

/** Copies the data room into `<root>/docs` and returns the draft's v1 text. */
export async function prepareRoom(root: string): Promise<{ docsRel: string; draftText: string }> {
  const task = manifest().tasks.find((t) => t.task === TASK);
  if (!task) throw new Error(`${TASK} is not in bench/harvey/tasks.json`);
  const docs = join(root, "docs");
  mkdirSync(docs, { recursive: true });
  let draftText = "";
  for (const { name } of task.files) {
    const src = localPath(DEFAULT_CACHE, TASK, name);
    if (!existsSync(src)) throw new Error(`${src} is missing: run "npx tsx bench/harvey/fetch.ts" first`);
    if (name.startsWith(`${DRAFT}.`)) {
      draftText = (await fromPath(dirname(src), basename(src))).text;
      writeFileSync(join(docs, `${DRAFT}.txt`), draftText);
    } else copyFileSync(src, join(docs, name));
  }
  if (!draftText) throw new Error(`${DRAFT}.docx is not among the task's inputs`);
  if (!existsSync(SWARM)) throw new Error(`Irys swarm blackboard not found at ${SWARM} (set IRYS_SWARM)`);
  return { docsRel: "docs", draftText };
}
