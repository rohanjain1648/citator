import type { Entry } from "../types.js";

/**
 * Premises of each entry: its `derived_from`, plus every X whose `supports_entries`
 * names it (Blackboard MCP direction: X supports Y ⇒ Y rests on X).
 * `contradicts_entries` never creates a dependency. Self-edges and duplicates are dropped.
 */
export function buildPremises(entries: Entry[]): Map<string, string[]> {
  const sets = new Map<string, Set<string>>();
  for (const e of entries) sets.set(e.id, new Set());
  const add = (y: string, x: string) => {
    if (x === y) return;
    const s = sets.get(y);
    if (s) s.add(x);
  };
  for (const e of entries) {
    for (const p of e.derived_from ?? []) add(e.id, p);
    for (const y of e.supports_entries ?? []) add(y, e.id);
  }
  const out = new Map<string, string[]>();
  for (const [id, s] of sets) out.set(id, [...s]);
  return out;
}

export interface PNode {
  id: string;
  premises: string[];
  /** changed/removed: never marked suspect, but still relays causes. */
  red: boolean;
  /** Root-cause key when this node is a seed (red receipt or violated watch). */
  seedKey?: string;
  /** Cause keys this node was re-verified against. */
  acks: string[];
}

export interface Suspicion {
  causes: string[];
  /** Premises that carried at least one cause. */
  via: string[];
}

/**
 * Cycle-safe suspect propagation (one BFS per cause key; each node gains a key at most once).
 * causes(d) = ⋃ over premises p of ({p.seedKey} ∪ causes(p)), minus d.acks.
 */
export function propagate(nodes: PNode[]): { suspect: Map<string, Suspicion>; impact: Map<string, number> } {
  const n = nodes.length;
  const index = new Map<string, number>();
  nodes.forEach((node, i) => { if (!index.has(node.id)) index.set(node.id, i); });
  // Distinct premise indices per node, and the reverse (dependents) adjacency.
  const prem: number[][] = nodes.map((node, i) => {
    const out: number[] = [];
    for (const p of node.premises) {
      const j = index.get(p);
      if (j !== undefined && j !== i && !out.includes(j)) out.push(j);
    }
    return out;
  });
  const deps: number[][] = Array.from({ length: n }, () => []);
  prem.forEach((ps, i) => { for (const j of ps) deps[j].push(i); });

  // A cause key k reaches d iff some premise of d is a k-seed or already carries k, and d
  // does not ack k. One BFS per distinct key (in sorted order, so cause lists come out sorted).
  const seedsByKey = new Map<string, number[]>();
  nodes.forEach((node, i) => {
    if (!node.seedKey) return;
    const list = seedsByKey.get(node.seedKey);
    if (list) list.push(i);
    else seedsByKey.set(node.seedKey, [i]);
  });
  const ackSets = nodes.map((node) => (node.acks.length ? new Set(node.acks) : null));
  const causes: string[][] = Array.from({ length: n }, () => []);
  const mark = new Uint8Array(n);
  const queue = new Int32Array(n + 1);
  for (const key of [...seedsByKey.keys()].sort()) {
    mark.fill(0);
    let tail = 0;
    for (const s of seedsByKey.get(key)!) queue[tail++] = s;
    for (let head = 0; head < tail; head++) {
      for (const d of deps[queue[head]]) {
        if (mark[d] || ackSets[d]?.has(key)) continue;
        mark[d] = 1;
        causes[d].push(key);
        queue[tail++] = d;
      }
    }
  }

  const suspect = new Map<string, Suspicion>();
  nodes.forEach((node, i) => {
    if (node.red || causes[i].length === 0 || suspect.has(node.id)) return;
    const acks = ackSets[i];
    const via = prem[i]
      .filter((j) => {
        const pk = nodes[j].seedKey;
        if (pk && !acks?.has(pk)) return true;
        return causes[j].some((k) => !acks?.has(k));
      })
      .map((j) => nodes[j].id);
    suspect.set(node.id, { causes: causes[i], via });
  });

  const impact = new Map<string, number>();
  const seen = new Uint8Array(n);
  nodes.forEach((node, i) => {
    if (!node.seedKey) return;
    seen.fill(0);
    seen[i] = 1;
    let tail = 0;
    queue[tail++] = i;
    for (let head = 0; head < tail; head++) {
      for (const d of deps[queue[head]]) {
        if (seen[d]) continue;
        seen[d] = 1;
        queue[tail++] = d;
      }
    }
    impact.set(node.id, tail - 1);
  });
  return { suspect, impact };
}
