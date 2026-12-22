// The impact report (spec §6.11): one self-contained HTML file, no network, no external URLs.

import { buildPremises } from "../core/propagate.js";
import { flagOf } from "../board/flags.js";
import type { FreshnessReport } from "../board/freshness.js";
import { formatLocator } from "../board/locator.js";
import type { Blackboard, Entry, Flag } from "../types.js";
import { FLAG_COLORS, FLAG_ICONS, FLAG_MEANING, FLAGS } from "./flags.js";
import { escHtml as esc, wordDiffHtml } from "./worddiff.js";

export interface Hunk {
  doc: string;
  old: string;
  new: string;
  entries: string[];
}

const byId = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** One hunk per changed passage: the old and new text of its first red finding, and every finding it hit. */
export function hunksFrom(r: FreshnessReport): Hunk[] {
  const items = new Map(r.worklist.map((w) => [w.entry_id, w] as const));
  const out: Hunk[] = [];
  for (const p of r.passages) {
    const w = p.red.map((id) => items.get(id)).find((x) => x?.old_text !== undefined);
    out.push({ doc: p.locator, old: w?.old_text ?? "", new: w?.new_text ?? "", entries: [...p.affected].sort(byId) });
  }
  return out;
}

function flagOfEntry(e: Entry): Flag {
  return e.freshness ? flagOf(e.freshness.status) : "grey";
}

function locatorOf(bb: Blackboard, e: Entry): string {
  const rc = e.receipt;
  if (!rc) return "";
  const doc = bb.documents.find((d) => d.id === rc.doc_id);
  if (!doc) return "";
  return formatLocator(doc, e.freshness?.new_locator ?? rc.locator);
}

/** Layered SVG of the affected subgraph: red roots on the left, dependents to the right. */
function impactSvg(bb: Blackboard, r: FreshnessReport): string {
  const ids = new Set<string>();
  for (const p of r.passages) for (const id of p.affected) ids.add(id);
  for (const w of r.worklist) if (w.flag === "red" || w.flag === "yellow") ids.add(w.entry_id);
  if (ids.size === 0) return `<p class="muted">No stale findings: nothing to draw.</p>`;
  const entries = bb.entries.filter((e) => ids.has(e.id));
  const premises = buildPremises(bb.entries);
  const edges: [string, string][] = [];
  for (const e of entries) for (const p of premises.get(e.id) ?? []) if (ids.has(p)) edges.push([p, e.id]);

  // Longest-path depth from any root (cycle-safe: bounded passes).
  const depth = new Map<string, number>(entries.map((e) => [e.id, 0]));
  for (let pass = 0; pass < entries.length; pass++) {
    let changed = false;
    for (const [a, b] of edges) {
      const d = (depth.get(a) ?? 0) + 1;
      if (d > (depth.get(b) ?? 0) && d < entries.length) { depth.set(b, d); changed = true; }
    }
    if (!changed) break;
  }
  const cols = new Map<number, Entry[]>();
  for (const e of entries) {
    const d = depth.get(e.id) ?? 0;
    cols.set(d, [...(cols.get(d) ?? []), e]);
  }
  const W = 190, H = 70, PAD = 30;
  const pos = new Map<string, { x: number; y: number }>();
  let maxRows = 1;
  for (const [d, list] of cols) {
    list.sort((a, b) => byId(a.id, b.id));
    maxRows = Math.max(maxRows, list.length);
    list.forEach((e, i) => pos.set(e.id, { x: PAD + d * W + 60, y: PAD + i * H + 24 }));
  }
  const width = PAD * 2 + Math.max(...cols.keys()) * W + 200;
  const height = PAD * 2 + maxRows * H;
  const parts: string[] = [`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Impact graph">`,
    `<defs><marker id="arr" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" fill="#8c959f"/></marker></defs>`];
  for (const [a, b] of edges) {
    const p = pos.get(a)!, q = pos.get(b)!;
    parts.push(`<line x1="${p.x + 18}" y1="${p.y}" x2="${q.x - 20}" y2="${q.y}" stroke="#8c959f" stroke-width="1.5" marker-end="url(#arr)"/>`);
  }
  for (const e of entries) {
    const { x, y } = pos.get(e.id)!;
    const f = flagOfEntry(e);
    const label = e.label || e.content;
    parts.push(`<g><title>${esc(e.id)}: ${esc(e.content)}</title><circle cx="${x}" cy="${y}" r="16" fill="${FLAG_COLORS[f]}"/>` +
      `<text x="${x}" y="${y + 4}" text-anchor="middle" font-size="11" fill="#fff" font-weight="600">${esc(e.id)}</text>` +
      `<text x="${x}" y="${y + 32}" text-anchor="middle" font-size="10" fill="#57606a">${esc(label.length > 30 ? `${label.slice(0, 29)}…` : label)}</text></g>`);
  }
  parts.push("</svg>");
  return parts.join("");
}

const CSS = `
body{font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2328;background:#fff;margin:0;padding:32px;max-width:1100px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:32px 0 10px;border-bottom:1px solid #d0d7de;padding-bottom:6px}
.muted{color:#57606a}.chips{margin:14px 0;display:flex;gap:8px;flex-wrap:wrap}
.chip{border-radius:999px;padding:3px 12px;font-weight:600;color:#fff;font-size:13px}
${FLAGS.map((f) => `.chip.${f},.dot.${f}{background:${FLAG_COLORS[f]}}`).join("")}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}
.hunk{border:1px solid #d0d7de;border-radius:6px;padding:10px 14px;margin:10px 0}
.hunk h3{font-size:13px;margin:0 0 6px;font-family:ui-monospace,Consolas,monospace}
.diff{font-family:ui-monospace,Consolas,monospace;font-size:13px;white-space:pre-wrap;margin:6px 0}
del{background:#ffebe9;color:#82071e}ins{background:#dafbe1;color:#116329;text-decoration:none}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;border-bottom:1px solid #d8dee4;padding:6px 8px;vertical-align:top}
th{background:#f6f8fa}.filters button{margin-right:6px;border:1px solid #d0d7de;background:#f6f8fa;border-radius:6px;padding:3px 10px;cursor:pointer}
.filters button.on{background:#0969da;color:#fff;border-color:#0969da}
.svgwrap{overflow-x:auto;border:1px solid #d0d7de;border-radius:6px;padding:8px}
ol li{margin:6px 0}code{font-family:ui-monospace,Consolas,monospace;font-size:12px}
`;

const SCRIPT = `
document.querySelectorAll('.filters button').forEach(function(b){b.addEventListener('click',function(){
  document.querySelectorAll('.filters button').forEach(function(x){x.classList.remove('on')});b.classList.add('on');
  var f=b.getAttribute('data-show');
  document.querySelectorAll('#findings tbody tr').forEach(function(tr){tr.style.display=(f==='all'||tr.getAttribute('data-flag')===f)?'':'none'});
})});
`;

export function renderImpactReport(bb: Blackboard, r: FreshnessReport, hunks: Hunk[]): string {
  const chips = FLAGS.map((f) => `<span class="chip ${f}" title="${esc(FLAG_MEANING[f])}">${FLAG_ICONS[f]} ${f} ${r.counts[f] ?? 0}</span>`).join("");
  const docLines = [
    ...r.changed_docs.map((d) => `${esc(d.name)} v${d.from}→v${d.to}`),
    ...r.added_docs.map((d) => `${esc(d)} added`),
    ...r.missing_docs.map((d) => `${esc(d)} missing`),
    ...r.unreadable_docs.map((d) => `${esc(d)} unreadable`),
  ];

  const changed = hunks.length
    ? hunks.map((h) => `<div class="hunk"><h3>${esc(h.doc)}</h3><p class="diff">${wordDiffHtml(h.old, h.new)}</p>` +
      `<p class="muted">Hit: ${h.entries.map((id) => `<a href="#${esc(id)}">${esc(id)}</a>`).join(", ")}</p></div>`).join("")
    : `<p class="muted">No source passages changed.</p>`;

  const order: Record<Flag, number> = { red: 0, yellow: 1, blue: 2, grey: 3, green: 4 };
  const rows = bb.entries
    .filter((e) => e.status === "active" || e.status === "disputed")
    .sort((a, b) => order[flagOfEntry(a)] - order[flagOfEntry(b)] || byId(a.id, b.id))
    .map((e) => {
      const f = flagOfEntry(e);
      const fr = e.freshness;
      let detail = "";
      if (f === "red" && fr?.old_text !== undefined) detail = `<div class="diff">${wordDiffHtml(fr.old_text, fr.new_text ?? "")}</div>`;
      else if (fr?.reason && f !== "green") detail = esc(fr.reason);
      return `<tr id="${esc(e.id)}" data-flag="${f}"><td><span class="dot ${f}"></span>${esc(e.id)}</td><td>${esc(fr?.status ?? "unchecked")}</td>` +
        `<td>${esc(e.content)}</td><td><code>${esc(locatorOf(bb, e))}</code></td><td>${detail}</td></tr>`;
    }).join("");

  const work = r.worklist.filter((w) => w.flag === "red" || w.flag === "yellow");
  const worklist = work.length
    ? `<ol>${work.map((w) => `<li>${FLAG_ICONS[w.flag]} <a href="#${esc(w.entry_id)}">${esc(w.entry_id)}</a> ${esc(w.label)} — ${esc(w.reason)}${w.locator ? ` <code>${esc(w.locator)}</code>` : ""}${w.impact ? ` · impact ${w.impact}` : ""}</li>`).join("")}</ol>`
    : `<p class="muted">Nothing to re-verify.</p>`;
  const b = r.budget;
  const budget = `Re-verify ${b.passages} passage(s) in ${b.docs} document(s): ~${b.tokens.toLocaleString("en-US")} tokens, versus ~${b.full_tokens.toLocaleString("en-US")} tokens to re-read everything.`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Citator impact report — ${esc(bb.task)}</title><style>${CSS}</style></head><body>
<h1>${esc(bb.task)}</h1>
<div class="muted">Board <code>${esc(bb.id)}</code> · checked ${esc(r.checked_at)}${docLines.length ? ` · ${docLines.join(" · ")}` : ""}</div>
<div class="chips">${chips}</div>
<h2>What changed</h2>${changed}
<h2>Impact graph</h2><div class="svgwrap">${impactSvg(bb, r)}</div>
<h2>Re-verification worklist</h2><p>${budget}</p>${worklist}
<h2>Findings</h2>
<div class="filters"><button class="on" data-show="all">all</button>${FLAGS.map((f) => `<button data-show="${f}">${FLAG_ICONS[f]} ${f}</button>`).join("")}</div>
<table id="findings"><thead><tr><th>Entry</th><th>Status</th><th>Finding</th><th>Current locator</th><th>Old → new / cause</th></tr></thead><tbody>${rows}</tbody></table>
<p class="muted">Generated by Citator. Flags are computed deterministically from content hashes; no model was asked.</p>
<script>${SCRIPT}</script>
</body></html>
`;
}
