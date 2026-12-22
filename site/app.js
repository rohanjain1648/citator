// Citator Playground. All flags come from site/data.js, precomputed by the real engine
// (npx tsx site/build.ts); this file only shows them.
(() => {
  "use strict";

  const DATA = window.CITATOR_DATA;
  const ORDER = { red: 0, yellow: 1, blue: 2, green: 3, grey: 4 };
  const FLAG_WORD = { green: "current", blue: "moved", red: "changed", yellow: "suspect", grey: "no pinned citation" };
  const STATUS_WORD = { current: "current", moved: "moved", changed: "changed", removed: "removed", suspect: "suspect", unverified: "citation not found", unanchored: "no pinned citation" };
  const FILTERS = [
    { id: "all", label: "All" },
    { id: "red", label: "Changed" },
    { id: "yellow", label: "Suspect" },
    { id: "blue", label: "Moved" },
    { id: "green", label: "Current" },
  ];
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "html") n.innerHTML = v; // only engine-escaped diff HTML (wordDiffHtml)
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids) if (kid !== null && kid !== undefined) n.append(kid);
    return n;
  };
  const fmt = (n) => n.toLocaleString("en-US");

  const state = { scenario: 0, applied: false, filter: "all", selected: null };
  const sc = () => DATA.scenarios[state.scenario];
  const flagNow = (f) => (state.applied ? f.after : f.before);
  const byId = () => new Map(sc().findings.map((f) => [f.id, f]));

  if (!DATA || !DATA.scenarios || !DATA.scenarios.length) {
    $("sheet").append(el("p", { class: "empty", text: "No scenario data found. Run npx tsx site/build.ts to generate site/data.js." }));
    return;
  }

  // Scenario picker ----------------------------------------------------------
  function renderPicker() {
    const picker = $("picker");
    picker.replaceChildren(...DATA.scenarios.map((s, i) =>
      el("button", {
        type: "button", role: "radio", "aria-checked": String(i === state.scenario), tabindex: i === state.scenario ? "0" : "-1",
        text: s.title, onclick: () => chooseScenario(i),
        onkeydown: (e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          const n = DATA.scenarios.length;
          chooseScenario((i + (e.key === "ArrowRight" ? 1 : n - 1)) % n);
          picker.children[state.scenario].focus();
        },
      })));
  }

  function chooseScenario(i) {
    state.scenario = i;
    state.applied = false;
    state.filter = "all";
    const all = sc().findings;
    state.selected = (all.find((f) => f.after === "red") || all[0]).id;
    renderAll();
  }

  // Redline box and tally -------------------------------------------------------
  function renderScenario() {
    const s = sc();
    $("summary").textContent = s.summary;
    $("edits").replaceChildren(...s.edits.map((e) => el("li", { text: e })));
    const apply = $("apply");
    apply.textContent = state.applied ? "Show the original" : "Apply redline";
    apply.setAttribute("aria-pressed", String(state.applied));
    $("shown-note").textContent = s.shown_note || "";
  }

  function renderTally() {
    const s = sc();
    const c = state.applied ? s.counts_after : s.counts_before;
    const items = ["red", "yellow", "blue", "green", "grey"].map((f) =>
      el("span", { class: "tally-item", "data-flag": f },
        el("span", { class: "swatch", "aria-hidden": "true" }),
        el("strong", { text: fmt(c[f] || 0) }),
        el("span", { text: FLAG_WORD[f] })));
    const total = Object.values(c).reduce((a, b) => a + b, 0);
    const budget = state.applied
      ? el("span", { class: "tally-budget", text: `Re-read ${s.budget.passages} passage${s.budget.passages === 1 ? "" : "s"}: about ${fmt(s.budget.tokens)} of ${fmt(s.budget.full_tokens)} tokens` })
      : el("span", { class: "tally-budget", text: `${fmt(total)} findings, all checked against the original` });
    $("tally").replaceChildren(...items, budget);
  }

  // Ledger ------------------------------------------------------------------------
  function sortedFindings() {
    const byIdOrder = (a, b) => a.id.localeCompare(b.id, "en", { numeric: true });
    // Before the redline, the order must not give the result away.
    if (!state.applied) return [...sc().findings].sort(byIdOrder);
    return [...sc().findings].sort((a, b) => ORDER[a.after] - ORDER[b.after] || a.wave - b.wave || byIdOrder(a, b));
  }

  function renderFilters() {
    const list = sc().findings;
    $("filters").replaceChildren(...FILTERS.map((f) => {
      const n = f.id === "all" ? list.length : list.filter((x) => x.after === f.id).length;
      return el("button", {
        type: "button", "aria-pressed": String(state.filter === f.id), disabled: !state.applied && f.id !== "all",
        "data-flag": f.id === "all" ? undefined : f.id,
        onclick: () => { state.filter = f.id; renderFilters(); renderLedger(false); },
      }, f.id === "all" ? null : el("span", { class: "swatch", "aria-hidden": "true" }), `${f.label} ${state.applied || f.id === "all" ? fmt(n) : ""}`.trim());
    }));
  }

  function rowStatus(f) {
    if (!state.applied) return FLAG_WORD[f.before];
    return STATUS_WORD[f.status] || FLAG_WORD[f.after];
  }

  function renderLedger(animate) {
    const shown = sortedFindings().filter((f) => state.filter === "all" || f.after === state.filter);
    const rows = shown.map((f, i) => {
      const flag = animate ? f.before : flagNow(f);
      const li = el("li", { class: "row", "data-id": f.id, "aria-current": String(f.id === state.selected) },
        el("button", { type: "button", onclick: () => select(f.id), "aria-label": `${f.label || f.id}, ${rowStatus(f)}` },
          el("span", { class: "tab", "data-flag": flag, "aria-hidden": "true" }),
          el("span", { class: "row-text" },
            el("span", { class: "row-top" },
              el("span", { class: "row-label", text: f.label || f.id }),
              f.label && f.label !== f.id ? el("span", { text: f.id }) : null,
              el("span", { class: "row-status", text: rowStatus(f) })),
            el("p", { class: "row-claim", text: f.claim }))));
      li.style.setProperty("--i", String(i));
      return li;
    });
    $("ledger").replaceChildren(...rows);
    if (animate) turnTabs(shown);
  }

  // The one orchestrated motion: tabs turn in dependency order (evidence first, then what rests on it).
  function turnTabs(shown) {
    const rows = [...$("ledger").children];
    requestAnimationFrame(() => requestAnimationFrame(() => {
      rows.forEach((row, i) => {
        const f = shown[i];
        if (f.before === f.after) return;
        const delay = reduceMotion ? 0 : Math.min(f.wave * 420 + Math.min(i, 30) * 12, 2600);
        const tab = row.querySelector(".tab");
        tab.style.setProperty("--delay", `${delay}ms`);
        if (!reduceMotion) {
          setTimeout(() => row.classList.add("turning"), delay);
          setTimeout(() => row.classList.remove("turning"), delay + 300);
        }
        tab.setAttribute("data-flag", f.after);
      });
    }));
  }

  // Sheet ---------------------------------------------------------------------------
  function select(id, focusSheet = false) {
    state.selected = id;
    for (const row of $("ledger").children) row.setAttribute("aria-current", String(row.dataset.id === id));
    renderSheet();
    if (focusSheet || window.matchMedia("(max-width: 52rem)").matches) {
      $("sheet").focus({ preventScroll: true });
      $("sheet").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    }
  }

  function renderSheet() {
    const sheet = $("sheet");
    const f = byId().get(state.selected);
    if (!f) {
      sheet.replaceChildren(el("p", { class: "empty", text: "No finding matches this filter. Choose All to see every finding." }));
      return;
    }
    const flag = flagNow(f);
    const parts = [];
    parts.push(el("p", { class: "sheet-flag", "data-flag": flag },
      el("span", { class: "swatch", "aria-hidden": "true" }),
      el("span", {}, rowStatus(f), state.applied && f.before !== f.after ? el("span", { class: "was", text: `, was ${FLAG_WORD[f.before]}` }) : null)));
    parts.push(el("h2", { text: f.claim }));
    parts.push(el("p", { class: "sheet-id", text: `${f.label && f.label !== f.id ? `${f.label}, ` : ""}${f.id} (${f.type})` }));

    // Where it is cited.
    parts.push(el("h3", { text: "Cited at" }));
    if (!f.where_before && !f.where_after) {
      parts.push(el("p", { class: "locator", text: "No citation of its own: it is built on other findings." }));
    } else if (state.applied && f.where_after && f.where_after !== f.where_before) {
      // Same file: strike only the part that changed ("L10 (§2.06)"), not the path.
      const [fileB, ...restB] = f.where_before.split(" ");
      const [fileA, ...restA] = f.where_after.split(" ");
      const same = fileB === fileA && restB.length && restA.length;
      parts.push(same
        ? el("p", { class: "locator" }, `${fileA} `, el("s", { text: restB.join(" ") }), ` now ${restA.join(" ")}`)
        : el("p", { class: "locator" }, el("s", { text: f.where_before }), ` now ${f.where_after}`));
    } else {
      parts.push(el("p", { class: "locator", text: f.where_before || f.where_after }));
    }

    if (!state.applied) {
      parts.push(el("h3", { text: "After the redline" }));
      parts.push(el("p", { class: "reason", text: "Apply the redline to see whether this finding still holds." }));
      sheet.replaceChildren(...parts);
      return;
    }

    // What changed in the cited words.
    if (f.diff) {
      parts.push(el("h3", { text: "The cited passage, blacklined" }));
      parts.push(el("p", { class: "blackline", html: f.diff }));
    } else if (f.edited) {
      parts.push(el("h3", { text: "First substantive change in the cited section" }));
      parts.push(el("p", { class: "blackline", text: f.edited }));
    }

    parts.push(el("h3", { text: "Why" }));
    parts.push(el("p", { class: "reason", text: explain(f) }));

    if (f.chain.length) {
      parts.push(el("h3", { text: "Because of" }));
      parts.push(el("ol", { class: "chain" }, ...f.chain.map((c) =>
        el("li", { "data-flag": c.flag },
          el("span", { class: "swatch", "aria-hidden": "true" }),
          el("button", { type: "button", text: `${c.label || c.id} (${c.id})`, onclick: () => select(c.id, true) }),
          `, ${FLAG_WORD[c.flag]}`))));
    }
    sheet.replaceChildren(...parts);
  }

  function explain(f) {
    if (f.after === "green") return f.reason === "shifted" ? "The cited words are unchanged; only their position moved because text above them changed." : "The cited words are unchanged.";
    if (f.after === "blue") return `The cited words are unchanged but now sit elsewhere (${f.reason}); its citation now points to the new place. A finding that names the old section number in its own words still needs that number updated.`;
    if (f.after === "grey") return "This finding has no pinned citation, so Citator cannot check it.";
    const plain = {
      edited: "The cited words were edited.",
      "section edited": "The cited section was edited; the first substantive change is shown above.",
      deleted: "The cited words were deleted.",
      "file missing": "The cited document is gone.",
      "moved and edited": "The cited words moved and were edited.",
    };
    return plain[f.reason] || f.reason || FLAG_WORD[f.after];
  }

  // Wiring --------------------------------------------------------------------------
  $("apply").addEventListener("click", () => {
    state.applied = !state.applied;
    if (!state.applied) state.filter = "all";
    renderScenario();
    renderTally();
    renderFilters();
    renderLedger(state.applied);
    renderSheet();
  });

  function renderAll() {
    renderPicker();
    renderScenario();
    renderTally();
    renderFilters();
    renderLedger(false);
    renderSheet();
  }

  chooseScenario(0);
})();
