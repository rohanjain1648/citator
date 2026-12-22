import { describe, expect, test } from "vitest";
import { verifyQuote } from "../../src/core/verify.js";
import { AGREEMENT, receipt } from "../helpers/agreement.js";

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
const r = receipt();

describe("verifyQuote properties", () => {
  test("random edits that avoid [start-1, end+1) never report changed or removed", () => {
    const rand = mulberry32(42);
    const pickChar = () => " abcdefghijklmnopqrstuvwxyz\n"[Math.floor(rand() * 28)];
    const outside = (len: number) => {
      // a position p with [p, p+len) clear of the window
      for (;;) {
        const p = Math.floor(rand() * (AGREEMENT.length - len));
        if (p + len < r.start - 1 || p > r.end + 1) return p;
      }
    };
    for (let i = 0; i < 300; i++) {
      const op = Math.floor(rand() * 3);
      const len = 1 + Math.floor(rand() * 6);
      const p = outside(op === 0 ? 0 : len);
      const ins = Array.from({ length: len }, pickChar).join("");
      const edited =
        op === 0 ? AGREEMENT.slice(0, p) + ins + AGREEMENT.slice(p)
        : op === 1 ? AGREEMENT.slice(0, p) + AGREEMENT.slice(p + len)
        : AGREEMENT.slice(0, p) + ins + AGREEMENT.slice(p + len);
      const v = verifyQuote(r, AGREEMENT, edited);
      expect(["current", "moved"], `iteration ${i}: op ${op} at ${p}`).toContain(v.status);
    }
  });

  test("random alphanumeric edits inside the quote never report current or moved", () => {
    const rand = mulberry32(7);
    const inner = [...Array(r.end - r.start).keys()].map(k => r.start + k).filter(p => /[a-z0-9]/i.test(AGREEMENT[p]));
    for (let i = 0; i < 300; i++) {
      const p = inner[Math.floor(rand() * inner.length)];
      const op = Math.floor(rand() * 3);
      let c = ALNUM[Math.floor(rand() * ALNUM.length)];
      if (c === AGREEMENT[p].toLowerCase()) c = c === "z" ? "y" : String.fromCharCode(c.charCodeAt(0) + 1);
      const edited =
        op === 0 ? AGREEMENT.slice(0, p) + c + AGREEMENT.slice(p)
        : op === 1 ? AGREEMENT.slice(0, p) + AGREEMENT.slice(p + 1)
        : AGREEMENT.slice(0, p) + c + AGREEMENT.slice(p + 1);
      const v = verifyQuote(r, AGREEMENT, edited);
      expect(["changed", "removed"], `iteration ${i}: op ${op} '${c}' at ${p}`).toContain(v.status);
    }
  });
});
