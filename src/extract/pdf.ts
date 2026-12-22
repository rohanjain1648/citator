// pdf → page texts joined by a "\f" line (best effort). Needs the optional `unpdf` package.

import { CitatorError } from "../errors.js";

export async function extractPdf(buf: Uint8Array): Promise<string> {
  const moduleName = "unpdf";
  let mod: { extractText(data: Uint8Array, opts: { mergePages: false }): Promise<{ text: string[] }> };
  try {
    mod = await import(moduleName);
  } catch {
    throw new CitatorError("unsupported", "PDF support needs the optional 'unpdf' package (npm install unpdf).");
  }
  const { text } = await mod.extractText(new Uint8Array(buf), { mergePages: false });
  return text.join("\n\f\n");
}
