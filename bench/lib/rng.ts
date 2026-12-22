// Seeded PRNG (mulberry32) so every benchmark run is reproducible.

export interface Rng {
  next(): number;
  int(lo: number, hi: number): number;
  pick<T>(xs: readonly T[]): T;
  weighted<T>(xs: readonly T[], w: (x: T) => number): T;
  shuffle<T>(xs: T[]): T[];
}

export function rng(seed: number): Rng {
  let a = seed >>> 0 || 0x9e3779b9;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  return {
    next,
    int,
    pick: (xs) => xs[Math.floor(next() * xs.length)],
    weighted: (xs, w) => {
      const ws = xs.map(w);
      let r = next() * ws.reduce((s, x) => s + x, 0);
      for (let i = 0; i < xs.length; i++) { r -= ws[i]; if (r < 0) return xs[i]; }
      return xs[xs.length - 1];
    },
    shuffle: (xs) => {
      for (let i = xs.length - 1; i > 0; i--) { const j = int(0, i); [xs[i], xs[j]] = [xs[j], xs[i]]; }
      return xs;
    },
  };
}
