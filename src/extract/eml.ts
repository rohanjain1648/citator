// .eml (RFC 822 / MIME) → From/To/Cc/Date/Subject header lines, a blank line, then the body:
// the first text/plain part (fallback: tag-stripped text/html), transfer- and charset-decoded.

import { htmlToText } from "./html.js";

type Headers = Map<string, string>;

function splitHead(block: string): { head: string; body: string } {
  const m = /\r?\n\r?\n/.exec(block);
  if (!m) return { head: block, body: "" };
  return { head: block.slice(0, m.index), body: block.slice(m.index + m[0].length) };
}

function parseHeaders(head: string): Headers {
  const headers: Headers = new Map();
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    if (!headers.has(key)) headers.set(key, line.slice(i + 1).trim());
  }
  return headers;
}

function param(value: string, name: string): string | undefined {
  const re = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]*))`, "i");
  const m = re.exec(value);
  return m ? (m[1] ?? m[2]) : undefined;
}

function decodeCharset(bytes: Uint8Array, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** `body` is a binary (latin1) string: one char per byte. */
function decodeTransfer(body: string, encoding: string | undefined): Uint8Array {
  const enc = (encoding || "").toLowerCase();
  if (enc === "base64") return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
  if (enc === "quoted-printable") {
    const s = body.replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    return Buffer.from(s, "latin1");
  }
  return Buffer.from(body, "latin1");
}

/** RFC 2047 encoded words, e.g. =?utf-8?B?...?= */
function decodeWords(value: string): string {
  return value
    .replace(/(\?=)\s+(=\?)/g, "$1$2")
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset: string, mode: string, text: string) => {
      const bytes =
        mode.toUpperCase() === "B"
          ? Buffer.from(text, "base64")
          : Buffer.from(
              text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (__, h: string) => String.fromCharCode(parseInt(h, 16))),
              "latin1",
            );
      return decodeCharset(bytes, charset);
    });
}

interface Part {
  headers: Headers;
  body: string;
}

function leafParts(part: Part, out: Part[] = []): Part[] {
  const type = part.headers.get("content-type") || "text/plain";
  const boundary = /^multipart\//i.test(type) ? param(type, "boundary") : undefined;
  if (!boundary) {
    out.push(part);
    return out;
  }
  let current: string[] | null = null;
  for (const line of part.body.split(/\r?\n/)) {
    if (line === `--${boundary}--`) {
      if (current) {
        const { head, body } = splitHead(current.join("\n"));
        leafParts({ headers: parseHeaders(head), body }, out);
      }
      current = null;
      break;
    }
    if (line === `--${boundary}`) {
      if (current) {
        const { head, body } = splitHead(current.join("\n"));
        leafParts({ headers: parseHeaders(head), body }, out);
      }
      current = [];
      continue;
    }
    current?.push(line);
  }
  if (current) {
    const { head, body } = splitHead(current.join("\n"));
    leafParts({ headers: parseHeaders(head), body }, out);
  }
  return out;
}

function partText(part: Part): string {
  const type = part.headers.get("content-type") || "text/plain";
  const bytes = decodeTransfer(part.body, part.headers.get("content-transfer-encoding"));
  const text = decodeCharset(bytes, param(type, "charset"));
  return /^text\/html/i.test(type) ? htmlToText(text) : text;
}

export function extractEml(buf: Uint8Array): string {
  const raw = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).toString("latin1");
  const { head, body } = splitHead(raw);
  const headers = parseHeaders(head);
  const lines: string[] = [];
  for (const [key, label] of [["from", "From"], ["to", "To"], ["cc", "Cc"], ["date", "Date"], ["subject", "Subject"]]) {
    const v = headers.get(key);
    if (v) lines.push(`${label}: ${decodeWords(decodeCharset(Buffer.from(v, "latin1"), "utf-8"))}`);
  }
  const leaves = leafParts({ headers, body });
  const isType = (p: Part, t: RegExp) => t.test(p.headers.get("content-type") || "text/plain");
  const chosen = leaves.find(p => isType(p, /^text\/plain/i)) ?? leaves.find(p => isType(p, /^text\/html/i));
  const text = chosen ? partText(chosen).replace(/\s+$/, "") : "";
  return `${lines.join("\n")}\n\n${text}`;
}
