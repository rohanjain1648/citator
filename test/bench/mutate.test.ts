import { describe, expect, test } from "vitest";
import { rng as makeRng } from "../../bench/lib/rng.js";
import { amendment, applyLog, mutate, type Mutation } from "../../bench/redline/mutate.js";
import { seedDerived, seedFindings } from "../../bench/redline/findings.js";
import { expectedSpan, truthOf } from "../../bench/redline/truth.js";
import { detectSections } from "../../src/core/sections.js";
import { canonicalText } from "../../src/board/documents.js";
import { AGREEMENT } from "../helpers/agreement.js";

const sections = detectSections(AGREEMENT);

describe("RedlineBench mutations and ground truth", () => {
  test("rng is deterministic per seed", () => {
    const a = makeRng(7), b = makeRng(7), c = makeRng(8);
    const xs = [a.next(), a.next(), a.next()];
    expect([b.next(), b.next(), b.next()]).toEqual(xs);
    expect(c.next()).not.toBe(xs[0]);
  });

  test("logged ranges replay: applying log to v1 reproduces v2", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const { text, log } = mutate(AGREEMENT, makeRng(seed), sections, 12);
      expect(log.length).toBeGreaterThanOrEqual(8);
      expect(applyLog(AGREEMENT, log)).toBe(text);
      for (const m of log) {
        expect(AGREEMENT.slice(m.old[0], m.old[1])).toBe(m.oldText);
        expect(text.slice(m.new[0], m.new[1])).toBe(m.newText);
      }
    }
  });

  test("v2 survives Citator's normalization unchanged (so logged offsets are the offsets every system sees)", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const { text } = mutate(AGREEMENT, makeRng(seed), sections, 12);
      expect(canonicalText(text)).toBe(text);
    }
  });

  test("move keeps oldText === newText; every kind occurs across seeds", () => {
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const { log } = mutate(AGREEMENT, makeRng(seed), sections, 12);
      for (const m of log) {
        kinds.add(m.kind);
        if (m.kind === "move") {
          expect(m.newText).toBe(m.oldText);
          expect(m.oldText.length).toBeGreaterThan(20);
        } else if (m.kind !== "delete" && m.kind !== "insert") {
          expect(m.newText).not.toBe(m.oldText);
        }
      }
    }
    expect([...kinds].sort()).toEqual(["case", "delete", "insert", "move", "punct", "renumber", "typo", "value", "whitespace"]);
  });

  test("truthOf: value edit inside quote → must_flag; edit 5 chars after quote → must_not_flag; case edit inside → trivial", () => {
    const f = { start: 100, end: 130 };
    const m = (kind: Mutation["kind"], a: number, b: number): Mutation => ({ kind, old: [a, b], new: [a, b], oldText: "x".repeat(b - a), newText: "y".repeat(b - a) });
    expect(truthOf(f, [m("value", 110, 115)])).toBe("must_flag");
    expect(truthOf(f, [m("value", 130, 132)])).toBe("must_flag"); // touches end+1: may extend a number
    expect(truthOf(f, [m("value", 135, 140)])).toBe("must_not_flag");
    expect(truthOf(f, [m("delete", 90, 105)])).toBe("must_flag");
    expect(truthOf(f, [m("case", 112, 113)])).toBe("trivial");
    expect(truthOf(f, [m("whitespace", 112, 113)])).toBe("trivial");
    expect(truthOf(f, [m("typo", 112, 114)])).toBe("trivial");
    expect(truthOf(f, [m("case", 112, 113), m("value", 120, 122)])).toBe("must_flag");
    expect(truthOf(f, [])).toBe("must_not_flag");
    // Insertions change the quote only strictly inside it; a sentence appended after it does not.
    expect(truthOf(f, [m("insert", 115, 115)])).toBe("must_flag");
    expect(truthOf(f, [m("insert", 130, 130)])).toBe("must_not_flag");
    expect(truthOf(f, [m("insert", 100, 100)])).toBe("must_not_flag");
  });

  test("a move of the containing paragraph → must_not_flag, with the new offsets from the log", () => {
    const f = { start: 105, end: 120 };
    const mv: Mutation = { kind: "move", old: [100, 150], new: [300, 350], oldText: "p".repeat(50), newText: "p".repeat(50) };
    expect(truthOf(f, [mv])).toBe("must_not_flag");
    expect(expectedSpan(f, [mv])).toEqual({ start: 305, end: 320 });
    // An earlier insertion shifts later spans.
    const ins: Mutation = { kind: "insert", old: [10, 10], new: [10, 17], oldText: "", newText: " extra." };
    expect(expectedSpan({ start: 200, end: 210 }, [ins])).toEqual({ start: 207, end: 217 });
  });

  test("seeded findings are verbatim, 6–30 words, stratified; derived findings rest on 2–4 of them", () => {
    const fs = seedFindings(AGREEMENT, sections, makeRng(3), 20);
    expect(fs.length).toBeGreaterThanOrEqual(15);
    for (const f of fs) {
      expect(AGREEMENT.slice(f.start, f.end)).toBe(f.quote);
      const words = f.quote.split(/\s+/).length;
      expect(words).toBeGreaterThanOrEqual(6);
      expect(words).toBeLessThanOrEqual(30);
    }
    const third = AGREEMENT.length / 3;
    expect(fs.some((f) => f.start < third)).toBe(true);
    expect(fs.some((f) => f.start > 2 * third)).toBe(true);
    const ds = seedDerived(fs, makeRng(3), 5);
    expect(ds).toHaveLength(5);
    for (const d of ds) {
      expect(d.premises.length).toBeGreaterThanOrEqual(2);
      expect(d.premises.length).toBeLessThanOrEqual(4);
      for (const p of d.premises) expect(fs.map((f) => f.id)).toContain(p);
    }
  });

  test("amendment amends a numbered section of the agreement", () => {
    const a = amendment(sections, makeRng(5));
    expect(a!.text).toMatch(/Section \d+\.\d+ of the .* is hereby amended/);
    expect(sections.map((s) => s.number)).toContain(a!.section);
  });

  test("amendment names an Article or Schedule with its own word, not 'Section'", () => {
    const art = amendment(detectSections("ARTICLE II\nTHE LOANS\nThe Lenders agree to lend.\n\nARTICLE III\nREPRESENTATIONS\nEach party represents.\n"), makeRng(1))!;
    expect(art.form).toBe("article");
    expect(art.text).toMatch(/Article (II|III) of the Agreement is hereby amended/);
    const sch = amendment(detectSections("Main terms here.\n\nSCHEDULE C\nExisting indebtedness listed below.\n"), makeRng(1))!;
    expect(sch).toMatchObject({ form: "schedule", section: "C" });
    expect(sch.text).toMatch(/Schedule C of the Agreement is hereby amended/);
    expect(amendment(sections, makeRng(5))!.form).toBe("section");
  });

  test("amendment is null for a document with no numbered sections", () => {
    expect(amendment([], makeRng(5))).toBeNull();
    expect(amendment([{ number: undefined, title: "Recitals", start: 0, end: 10 } as any], makeRng(5))).toBeNull();
  });
});
