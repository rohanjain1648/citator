import { describe, expect, test } from "vitest";
import { lineAt, lineStarts, loose, looseIndex, normalize } from "../../src/core/normalize.js";
import { sha256 } from "../../src/core/hash.js";

describe("normalize", () => {
  test("maps typographic characters to ASCII equivalents and drops invisible ones", () => {
    expect(normalize("“Fee”\u00A0—\u200Bten\u00ADfold")).toBe('"Fee" -tenfold');
  });

  test("a CRLF + BOM file normalizes exactly like its LF twin", () => {
    expect(normalize("\uFEFFa\r\nb\r\n")).toBe(normalize("a\nb\n"));
    expect(normalize("x\ry")).toBe("x\ny");
  });

  test("collapses spaces inside a line and trims each line, keeping line breaks", () => {
    expect(normalize("a  \t b\n\n c ")).toBe("a b\n\nc");
  });

  test("preserves the line count of code re-saved with CRLF", () => {
    const code = "def check(x):\n    if x > 10:\n        return 'big'\n\n    return 'small'\n";
    expect(lineStarts(normalize(code.replace(/\n/g, "\r\n"))).length).toBe(code.split("\n").length);
  });

  test("keeps form-feed page markers even when padded with spaces", () => {
    expect(normalize("page one\n \f \npage two")).toBe("page one\n\f\npage two");
  });

  test("is idempotent, including Devanagari and compatibility characters", () => {
    for (const x of ["धारा 2.06 में शुल्क ₹50,000", "ﬁnal  “quote” — ½", "क़ानून\u00A0धारा", "  \t\r\n\u2028x"]) {
      expect(normalize(normalize(x))).toBe(normalize(x));
    }
  });
});

describe("loose", () => {
  test("lowercases and strips punctuation except $ % .", () => {
    expect(loose("The FEE is $50,000.00!")).toBe("the fee is $50000.00");
  });

  test("keeps Devanagari vowel signs, so a changed matra is a real difference", () => {
    expect(loose("धारा 2.06")).toBe("धारा 2.06");
    expect(loose("धारा")).not.toBe(loose("धर"));
  });

  test("joins words split by a removed hyphen and collapses whitespace runs", () => {
    expect(loose("  re-entry  -  allowed \n")).toBe("reentry allowed");
  });
});

describe("looseIndex", () => {
  test("maps a loose match back to the exact normalized source wording", () => {
    const text = normalize("The “Agency Fee” is $50,000, payable—annually.");
    const { loose: l, map } = looseIndex(text);
    const needle = "agency fee is $50000";
    const i = l.indexOf(needle);
    expect(i).toBeGreaterThanOrEqual(0);
    const j = i + needle.length;
    expect(text.slice(map[i], map[j - 1] + 1)).toBe('Agency Fee" is $50,000');
    expect(map[l.length]).toBe(text.length);
  });
});

describe("line offsets", () => {
  test("lineAt finds the 1-based line of an offset", () => {
    const starts = lineStarts("a\nbb\nccc");
    expect(starts).toEqual([0, 2, 5]);
    expect([0, 1, 2, 4, 5, 8].map(o => lineAt(starts, o))).toEqual([1, 1, 2, 2, 3, 3]);
  });
});

describe("sha256", () => {
  test("hashes strings as UTF-8 and bytes identically", () => {
    const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(sha256("abc")).toBe(abc);
    expect(sha256(new Uint8Array([0x61, 0x62, 0x63]))).toBe(abc);
  });
});
