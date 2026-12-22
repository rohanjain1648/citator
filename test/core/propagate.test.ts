import { describe, expect, test } from "vitest";
import { buildPremises, propagate, type PNode } from "../../src/core/propagate.js";
import type { Entry } from "../../src/types.js";

const node = (id: string, premises: string[] = [], o: Partial<PNode> = {}): PNode => ({ id, premises, red: false, acks: [], ...o });

function entry(id: string, o: Partial<Entry> = {}): Entry {
  return {
    id, type: "analysis", label: id, content: "", source: null, confidence: 0.9, status: "active", tags: [],
    created_by: "t", iteration: 1, opens_questions: [], supports_entries: [], contradicts_entries: [],
    supersedes_entries: [], addresses_signals: [], ...o,
  };
}

describe("propagate", () => {
  test("chain e1←e2←e3: e1 seed → e2,e3 suspect, causes [key1]; impact(e1)=2", () => {
    const r = propagate([node("e1", [], { red: true, seedKey: "key1" }), node("e2", ["e1"]), node("e3", ["e2"])]);
    expect([...r.suspect.keys()].sort()).toEqual(["e2", "e3"]);
    expect(r.suspect.get("e2")).toEqual({ causes: ["key1"], via: ["e1"] });
    expect(r.suspect.get("e3")).toEqual({ causes: ["key1"], via: ["e2"] });
    expect(r.impact.get("e1")).toBe(2);
    expect(r.suspect.has("e1")).toBe(false);
  });

  test("red dependent stays red", () => {
    const r = propagate([node("e1", [], { red: true, seedKey: "k1" }), node("e2", ["e1"], { red: true, seedKey: "k2" }), node("e3", ["e2"])]);
    expect(r.suspect.has("e2")).toBe(false);
    expect(r.suspect.get("e3")!.causes).toEqual(["k1", "k2"]);
  });

  test("cycle e1↔e2 terminates", () => {
    const r = propagate([node("s", [], { red: true, seedKey: "k" }), node("e1", ["s", "e2"]), node("e2", ["e1"])]);
    expect(r.suspect.get("e1")!.causes).toEqual(["k"]);
    expect(r.suspect.get("e2")!.causes).toEqual(["k"]);
    expect(r.impact.get("s")).toBe(2);
  });

  test("acks suppress a cause and stop it downstream", () => {
    const r = propagate([node("e1", [], { red: true, seedKey: "k1" }), node("e2", ["e1"], { acks: ["k1"] }), node("e3", ["e2"])]);
    expect(r.suspect.has("e2")).toBe(false);
    expect(r.suspect.has("e3")).toBe(false);
    expect(r.impact.get("e1")).toBe(2);
  });

  test("an ack on one path does not hide the cause arriving by another", () => {
    const r = propagate([node("e1", [], { red: true, seedKey: "k1" }), node("a", ["e1"], { acks: ["k1"] }), node("b", ["e1"]), node("c", ["a", "b"])]);
    expect(r.suspect.get("c")).toEqual({ causes: ["k1"], via: ["b"] });
  });

  test("a non-red seed (watch-suspect) passes its key on and gains upstream causes", () => {
    const r = propagate([node("e1", [], { red: true, seedKey: "k1" }), node("w", ["e1"], { seedKey: "watch:w1" }), node("d", ["w"])]);
    expect(r.suspect.get("w")!.causes).toEqual(["k1"]);
    expect(r.suspect.get("d")!.causes).toEqual(["k1", "watch:w1"]);
  });

  test("premises naming unknown entries are ignored", () => {
    const r = propagate([node("e1", ["ghost"])]);
    expect(r.suspect.size).toBe(0);
  });
});

describe("buildPremises", () => {
  test("legacy supports direction: X.supports_entries=[Y] ⇒ Y's premises include X", () => {
    const p = buildPremises([entry("X", { supports_entries: ["Y"] }), entry("Y", { derived_from: ["Z"] }), entry("Z")]);
    expect(p.get("Y")!.sort()).toEqual(["X", "Z"]);
    expect(p.get("X")).toEqual([]);
  });

  test("contradicts never propagates", () => {
    const p = buildPremises([entry("X", { contradicts_entries: ["Y"] }), entry("Y")]);
    expect(p.get("Y")).toEqual([]);
    const r = propagate([node("X", p.get("X"), { red: true, seedKey: "k" }), node("Y", p.get("Y"))]);
    expect(r.suspect.size).toBe(0);
  });

  test("duplicates and self-edges are dropped", () => {
    const p = buildPremises([entry("X", { supports_entries: ["Y", "X"] }), entry("Y", { derived_from: ["X", "Y"] })]);
    expect(p.get("Y")).toEqual(["X"]);
    expect(p.get("X")).toEqual([]);
  });
});
