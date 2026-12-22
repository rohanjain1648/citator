import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeSync, ftruncateSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { detectKind, extractBuffer, extractFile } from "../../src/extract/index.js";
import { CitatorError } from "../../src/errors.js";
import { EML_MULTIPART, EML_QP, makeDocx, makeXlsx } from "../helpers/fixtures.js";
import { tmpProject, type TmpProject } from "../helpers/tmp.js";

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof CitatorError) return err.code;
    throw err;
  }
  return "no error";
}

describe("extractors", () => {
  let p: TmpProject;
  beforeEach(() => { p = tmpProject(); });
  afterEach(() => p.cleanup());

  test("docx: one line per non-empty paragraph, Heading 1 becomes a hint, table rows joined with ' | '", async () => {
    const out = await extractFile(p.write("agreement.docx", await makeDocx()));
    expect(out.kind).toBe("docx");
    expect(out.text.split("\n")).toEqual([
      "ARTICLE II FEES",
      "Section 2.06 Agency Fee. The Borrower shall pay an annual fee of $50,000 & expenses.",
      "Fee | $50,000",
      '"Applicable Margin" means 4.25% per annum.',
    ]);
    expect(out.headings).toEqual([{ line: 1, level: 1, title: "ARTICLE II FEES" }]);
    expect(out.extractor).toMatch(/^docx:mammoth@\d+\.\d+\.\d+\+norm@1$/);
  });

  test("docx: corrupt bytes are reported as unreadable", async () => {
    const abs = p.write("broken.docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]));
    expect(await codeOf(extractFile(abs))).toBe("unreadable");
  });

  test("eml: From/To/Date/Subject headers, a blank line, then the decoded text/plain part only", async () => {
    const out = await extractBuffer(new TextEncoder().encode(EML_MULTIPART), "eml");
    expect(out.text).toBe(
      [
        "From: Northbrook Capital <deals@northbrook.example>",
        "To: Ridgeline Holdings <cfo@ridgeline.example>",
        "Date: Mon, 1 Dec 2026 10:00:00 +0000",
        "Subject: No-Flex Confirmation",
        "",
        "We confirm that no market flex applies.",
        "The margin remains 4.00%.",
      ].join("\n"),
    );
  });

  test("eml: quoted-printable body with soft line breaks", async () => {
    const out = await extractBuffer(new TextEncoder().encode(EML_QP), "eml");
    expect(out.text).toBe("From: agent@bank.example\nSubject: Fee letter\n\nThe fee is $50,000 and the margin is 4.25%.");
  });

  test("xlsx: one line per non-empty row as Sheet!row: A=… | B=…", async () => {
    const out = await extractFile(p.write("fees.xlsx", await makeXlsx()));
    expect(out.text.split("\n")).toEqual([
      "Fees!1: A=Item | B=Amount",
      "Fees!2: A=Agency Fee | B=$50,000",
      "Fees!3: A=Upfront Fee & OID | B=0.01",
    ]);
  });

  test("text files: UTF-8 normalized; UTF-16 LE with BOM (Windows Notepad) decoded", async () => {
    const utf8 = await extractFile(p.write("notes.md", "# Title\r\n“Fee”  is $5\r\n"));
    expect(utf8.kind).toBe("markdown");
    expect(utf8.text).toBe('# Title\n"Fee" is $5\n');
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Fee is $5\r\n", "utf16le")]);
    expect((await extractFile(p.write("win.txt", le))).text).toBe("Fee is $5\n");
  });

  test(".png is unsupported, a 21 MB file is too large, a directory is unreadable, a missing file is not found", async () => {
    expect(await codeOf(extractFile(p.write("logo.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))))).toBe("unsupported");
    const big = p.write("big.txt", "x");
    const fd = openSync(big, "r+");
    ftruncateSync(fd, 21 * 1024 * 1024);
    closeSync(fd);
    expect(await codeOf(extractFile(big))).toBe("too_large");
    mkdirSync(join(p.root, "folder.txt"));
    expect(await codeOf(extractFile(join(p.root, "folder.txt")))).toBe("unreadable");
    expect(await codeOf(extractFile(join(p.root, "nope.txt")))).toBe("not_found");
  });

  test("unknown extensions: UTF-8 text is text, bytes with NUL are unsupported", async () => {
    expect((await extractFile(p.write("notes.xyz", "plain words\n"))).kind).toBe("text");
    expect(await codeOf(extractFile(p.write("blob.xyz", new Uint8Array([1, 0, 2, 0]))))).toBe("unsupported");
  });

  test("detectKind maps extensions case-insensitively", () => {
    expect(detectKind("src/checker.PY")).toBe("code");
    expect(detectKind("Credit Agreement.DOCX")).toBe("docx");
    expect(detectKind("letter.eml")).toBe("eml");
    expect(detectKind("photo.jpg")).toBeNull();
  });
});
