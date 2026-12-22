// xlsx → one line per non-empty row: "Sheet!row: A=… | B=…". Reads shared strings, inline strings
// and raw cell values (number formats are not applied).

// jszip is loaded on first use (keeps MCP server startup fast).
type JSZipCtor = typeof import("jszip");
let jszipLoad: Promise<JSZipCtor> | undefined;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loadJSZip = (): Promise<JSZipCtor> => (jszipLoad ??= import("jszip").then((m: any) => (m.default ?? m) as JSZipCtor));
import { decodeEntities } from "./html.js";

function attr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? m[1] : undefined;
}

function texts(xml: string): string {
  let out = "";
  for (const m of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += m[1];
  return decodeEntities(out);
}

function columnName(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export async function extractXlsx(buf: Uint8Array): Promise<string[]> {
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(buf);
  const workbook = await zip.file("xl/workbook.xml")?.async("string");
  if (!workbook) throw new Error("not an xlsx workbook (xl/workbook.xml missing)");

  const targets = new Map<string, string>();
  const rels = (await zip.file("xl/_rels/workbook.xml.rels")?.async("string")) ?? "";
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attr(m[1], "Id");
    const target = attr(m[1], "Target");
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }

  const shared: string[] = [];
  const sst = (await zip.file("xl/sharedStrings.xml")?.async("string")) ?? "";
  for (const m of sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) shared.push(m[1] ? texts(m[1]) : "");

  const lines: string[] = [];
  let sheetIndex = 0;
  for (const m of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    sheetIndex++;
    const name = decodeEntities(attr(m[1], "name") ?? `Sheet${sheetIndex}`);
    const rid = attr(m[1], "r:id");
    const path = (rid && targets.get(rid)) || `xl/worksheets/sheet${sheetIndex}.xml`;
    const sheet = await zip.file(path)?.async("string");
    if (!sheet) continue;
    let rowCounter = 0;
    for (const r of sheet.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      rowCounter++;
      const rowNum = Number(attr(r[1], "r") ?? rowCounter);
      rowCounter = rowNum;
      const cells: string[] = [];
      let colIndex = 0;
      for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], "r");
        const col = ref ? ref.replace(/\d+/g, "") : columnName(colIndex);
        colIndex++;
        const body = c[2] ?? "";
        const type = attr(c[1], "t");
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value: string;
        if (type === "s") value = v !== undefined ? (shared[Number(v)] ?? "") : "";
        else if (type === "inlineStr") value = texts(body);
        else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
        else value = v !== undefined ? decodeEntities(v) : "";
        value = value.replace(/\s+/g, " ").trim();
        if (value) cells.push(`${col}=${value}`);
      }
      if (cells.length) lines.push(`${name}!${rowNum}: ${cells.join(" | ")}`);
    }
  }
  return lines;
}
