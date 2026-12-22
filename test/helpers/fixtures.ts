import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import JSZip from "jszip";

/** A small credit-agreement-like .docx: a Heading 1, a mixed-format paragraph, an empty paragraph, a table and a curly-quoted definition. */
export async function makeDocx(): Promise<Uint8Array> {
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: "ARTICLE II FEES", heading: HeadingLevel.HEADING_1 }),
          new Paragraph({
            children: [
              new TextRun("Section 2.06 Agency Fee. "),
              new TextRun({ text: "The Borrower shall pay", bold: true }),
              new TextRun(" an annual fee of $50,000 & expenses."),
            ],
          }),
          new Paragraph({ text: "" }),
          new Table({
            rows: [
              new TableRow({
                children: [
                  new TableCell({ children: [new Paragraph("Fee")] }),
                  new TableCell({ children: [new Paragraph("$50,000")] }),
                ],
              }),
            ],
          }),
          new Paragraph({ text: "\u201CApplicable Margin\u201D means 4.25% per annum." }),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/** A minimal .xlsx with one sheet "Fees": shared strings, an inline string and a number. */
export async function makeXlsx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Fees" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  zip.file(
    "xl/sharedStrings.xml",
    `${XML_HEAD}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4"><si><t>Item</t></si><si><t>Amount</t></si><si><r><t>Agency</t></r><r><t xml:space="preserve"> Fee</t></r></si><si><t>$50,000</t></si></sst>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>` +
      `<row r="3"><c r="A3" t="inlineStr"><is><t>Upfront Fee &amp; OID</t></is></c><c r="B3"><v>0.01</v></c></row>` +
      `<row r="4"><c r="A4"/></row>` +
      `</sheetData></worksheet>`,
  );
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

export const EML_MULTIPART = [
  "From: Northbrook Capital <deals@northbrook.example>",
  "To: Ridgeline Holdings <cfo@ridgeline.example>",
  "Subject: =?utf-8?B?Tm8tRmxleCBDb25maXJtYXRpb24=?=",
  "Date: Mon, 1 Dec 2026 10:00:00 +0000",
  "MIME-Version: 1.0",
  'Content-Type: multipart/alternative; boundary="b1"',
  "",
  "--b1",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("We confirm that no market flex applies.\nThe margin remains 4.00%.\n").toString("base64"),
  "--b1",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>HTML version only</p>",
  "--b1--",
  "",
].join("\r\n");

export const EML_QP = [
  "From: agent@bank.example",
  "Subject: Fee letter",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "The fee is =2450,000 and the margin=",
  " is 4.25%.",
  "",
].join("\n");
