import type { Blackboard } from "../types.js";

/** Per-call context for board operations. */
export interface BoardCtx {
  root: string;
  /** Reject entries whose evidence can't be found (spec §6.4.6). */
  strict: boolean;
  now(): string;
}

/** Strict when `opts.strict`, `CITATOR_STRICT=1`, or `metadata.strict === true`. */
export function makeCtx(root: string, bb: Blackboard, opts: { strict?: boolean } = {}): BoardCtx {
  const strict = opts.strict === true || process.env.CITATOR_STRICT === "1" || bb.metadata?.strict === true;
  return { root, strict, now: () => new Date().toISOString() };
}
