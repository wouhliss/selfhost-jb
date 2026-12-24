// Admin dashboard client.

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

let state = null;

async function loadState() {
  const r = await fetch("/api/state");
  state = await r.json();
  render();
}

let chainSteps = [];
let chainDirty = false;

function render() {
  renderCards();
  renderForm();
  renderChain();
  $("#dns-ip").textContent = state.config.dns.targetIp;
}

function renderCards() {
  const c = state.config;
  const dns = state.stats.dns || {};
  const web = state.stats.web || {};
  const cards = [
    { k: "Server IP (set as PS5 DNS)", v: `<span class="ip">${c.dns.targetIp}</span>` },
    { k: "Mode", v: c.dns.mode },
    { k: "Active payload", v: c.payload.active },
    { k: "DNS overrides served", v: `${dns.overridden || 0} <small>/ ${dns.queries || 0} queries</small>` },
    { k: "Payload requests", v: web.requests || 0 },
  ];
  const wrap = $("#cards");
  wrap.innerHTML = "";
  for (const card of cards) {
    const d = el("div", "card");
    d.innerHTML = `<div class="k">${card.k}</div><div class="v">${card.v}</div>`;
    wrap.appendChild(d);
  }
}

function renderForm() {
  const c = state.config;
  const f = $("#cfg-form");
  f.mode.value = c.dns.mode;
  f.overrideHosts.value = (c.dns.overrideHosts || []).join("\n");
  f.upstream.value = (c.dns.upstream || []).join(", ");
  f.ttl.value = c.dns.ttl;

  // Target IP options from detected LAN addresses + current value.
  const ipSel = $("#targetIp");
  const ips = new Set([c.dns.targetIp, ...state.lan.candidates.map((x) => x.address)]);
  ipSel.innerHTML = "";
  for (const ip of ips) {
    const o = el("option");
    o.value = ip;
    const iface = state.lan.candidates.find((x) => x.address === ip);
    o.textContent = iface ? `${ip}  (${iface.name})` : ip;
    if (ip === c.dns.targetIp) o.selected = true;
    ipSel.appendChild(o);
  }

  // Payload options.
  const pSel = $("#active");
  pSel.innerHTML = "";
  for (const p of state.payloads) {
    const o = el("option");
    o.value = p.name;
    o.textContent = p.name + (p.hasIndex ? "" : "  (no index.html)");
    if (p.name === c.payload.active) o.selected = true;
    pSel.appendChild(o);
  }
  if (!state.payloads.length) {
    const o = el("option");
    o.textContent = "(no payload folders found)";
    pSel.appendChild(o);
  }
}

$("#cfg-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const status = $("#save-status");
  status.className = "save-status";
  status.textContent = "saving…";

  const patch = {
    dns: {
      mode: f.mode.value,
      targetIp: f.targetIp.value,
      ttl: Number(f.ttl.value) || 0,
      overrideHosts: f.overrideHosts.value
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      upstream: f.upstream.value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    },
    payload: { active: f.active.value },
  };

  try {
    const r = await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const j = await r.json();
    if (j.ok) {
      status.className = "save-status ok";
      status.textContent = `saved${j.restarts?.length ? " · restarted " + j.restarts.join(", ") : ""}`;
      await loadState();
    } else {
      status.className = "save-status err";
      status.textContent = j.error || "save failed";
    }
  } catch (err) {
    status.className = "save-status err";
    status.textContent = err.message;
  }
  setTimeout(() => { status.textContent = ""; status.className = "save-status"; }, 4000);
});

$("#restart").addEventListener("click", async () => {
  await fetch("/api/restart", { method: "POST" });
  setTimeout(loadState, 400);
});

// ---- Chain ----
function renderChain() {
  const c = state.config.chain || {};
  const f = $("#chain-form");
  // Only (re)load the fields/steps when the user isn't mid-edit.
  if (!chainDirty) {
    chainSteps = JSON.parse(JSON.stringify(c.steps || []));
    f.enabled.checked = c.enabled !== false;
    f.autoSendOnReady.checked = c.autoSendOnReady !== false;
    f.stopOnError.checked = c.stopOnError !== false;
    f.elfPort.value = c.elfPort ?? 9021;
    f.interPayloadDelayMs.value = c.interPayloadDelayMs ?? 1500;
    f.lengthPrefixBytes.value = String(c.lengthPrefixBytes ?? 0);
    f.readyPath.value = c.readyPath || "/__chain/ready";
    f.consoleIp.value = c.consoleIp || "";
    renderSteps();
  }
  if (!$("#run-ip").value && state.lastConsoleIp) {
    $("#run-ip").value = state.lastConsoleIp;
  }
  renderChainStatus(state.chain);
}

function elfOptions(selected) {
  const elfs = state.elfs || [];
  const opts = elfs
    .map((e) => `<option value="${escapeHtml(e.file)}" ${e.file === selected ? "selected" : ""}>${escapeHtml(e.file)} (${fmtSize(e.size)})</option>`)
    .join("");
  const missing = selected && !elfs.some((e) => e.file === selected)
    ? `<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)} (missing!)</option>`
    : "";
  return `<option value="">— pick an ELF —</option>${missing}${opts}`;
}

function fmtSize(n) {
  if (n == null) return "?";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

function renderSteps() {
  const box = $("#steps");
  box.innerHTML = "";
  if (!chainSteps.length) {
    const d = el("div", "empty-steps");
    d.textContent = "No steps. Add an ELF payload to push after the jb.";
    box.appendChild(d);
    return;
  }
  chainSteps.forEach((s, i) => {
    const row = el("div", "step" + (s.enabled === false ? " disabled" : ""));
    let mid = "";
    if (s.type === "elf") {
      mid =
        `<select class="flex" data-k="file">${elfOptions(s.file)}</select>` +
        `<input class="mini" type="number" min="0" placeholder="delay" data-k="delayMs" value="${s.delayMs ?? ""}" title="delay after (ms)">`;
    } else if (s.type === "delay") {
      mid = `<input class="flex" type="number" min="0" data-k="delayMs" value="${s.delayMs ?? 1000}" title="milliseconds">`;
    } else if (s.type === "redirect") {
      mid = `<input class="flex" type="text" data-k="url" value="${escapeHtml(s.url || "")}" placeholder="http://…">`;
    }
    row.innerHTML =
      `<span class="grip">${i + 1}</span>` +
      `<span class="type">${s.type}</span>` +
      mid +
      `<button data-act="up" title="move up">↑</button>` +
      `<button data-act="down" title="move down">↓</button>` +
      `<button data-act="toggle" title="enable/disable">${s.enabled === false ? "○" : "●"}</button>` +
      `<button data-act="del" title="remove">✕</button>`;

    row.querySelectorAll("[data-k]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const k = inp.getAttribute("data-k");
        chainSteps[i][k] = inp.type === "number" ? (inp.value === "" ? undefined : Number(inp.value)) : inp.value;
        chainDirty = true;
      });
    });
    row.querySelectorAll("[data-act]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.getAttribute("data-act");
        if (act === "del") chainSteps.splice(i, 1);
        else if (act === "toggle") chainSteps[i].enabled = s.enabled === false;
        else if (act === "up" && i > 0) [chainSteps[i - 1], chainSteps[i]] = [chainSteps[i], chainSteps[i - 1]];
        else if (act === "down" && i < chainSteps.length - 1) [chainSteps[i + 1], chainSteps[i]] = [chainSteps[i], chainSteps[i + 1]];
        chainDirty = true;
        renderSteps();
      });
    });
    box.appendChild(row);
  });
}

document.querySelectorAll("[data-add]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const type = btn.getAttribute("data-add");
    const step = { type, enabled: true };
    if (type === "delay") step.delayMs = 2000;
    if (type === "redirect") step.url = "";
    chainSteps.push(step);
    chainDirty = true;
    renderSteps();
  });
});

$("#chain-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const status = $("#chain-save-status");
  status.className = "save-status";
  status.textContent = "saving…";
  const patch = {
    chain: {
      enabled: f.enabled.checked,
      autoSendOnReady: f.autoSendOnReady.checked,
      stopOnError: f.stopOnError.checked,
      elfPort: Number(f.elfPort.value) || 9021,
      interPayloadDelayMs: Number(f.interPayloadDelayMs.value) || 0,
      lengthPrefixBytes: Number(f.lengthPrefixBytes.value) || 0,
      readyPath: f.readyPath.value.trim() || "/__chain/ready",
      consoleIp: f.consoleIp.value.trim(),
      steps: chainSteps.filter((s) => s.type !== "elf" || s.file),
    },
  };
  try {
    const r = await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const j = await r.json();
    if (j.ok) {
      chainDirty = false;
      status.className = "save-status ok";
      status.textContent = "saved";
      await loadState();
    } else {
      status.className = "save-status err";
      status.textContent = j.error || "save failed";
    }
  } catch (err) {
    status.className = "save-status err";
    status.textContent = err.message;
  }
  setTimeout(() => { status.textContent = ""; status.className = "save-status"; }, 3500);
});

$("#chain-run").addEventListener("click", async () => {
  const ip = $("#run-ip").value.trim();
  const r = await fetch("/api/chain/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ip }),
  });
  const j = await r.json();
  if (!j.ok) alert(j.error || "could not start chain");
});

function renderChainStatus(cs) {
  const box = $("#chain-status");
  if (!box) return;
  if (!cs || !cs.steps || !cs.steps.length) {
    box.innerHTML = cs && cs.consoleIp
      ? `<div class="hdr">last run: ${escapeHtml(cs.consoleIp)} — ${cs.running ? "running" : "idle"}</div>`
      : "";
    return;
  }
  const hdr = `<div class="hdr">${cs.running ? "running" : "last run"} → ${escapeHtml(cs.consoleIp || "")}${cs.lastError ? " · error: " + escapeHtml(cs.lastError) : ""}</div>`;
  const rows = cs.steps.map((s) => {
    const label = s.type === "elf" ? `ELF ${s.file || ""}` :
      s.type === "redirect" ? `redirect ${s.url || ""}` :
      s.type === "delay" ? `wait ${s.delayMs || ""}ms` : s.type;
    const mark = { done: "✓", running: "…", error: "✗", pending: "•", skipped: "–" }[s.status] || "•";
    return `<div class="srow ${s.status}">${mark} ${escapeHtml(label)}${s.detail ? " — " + escapeHtml(s.detail) : ""}</div>`;
  }).join("");
  box.innerHTML = hdr + rows;
}

function startChainStream() {
  const es = new EventSource("/api/chain/events");
  es.onmessage = (e) => {
    try {
      const cs = JSON.parse(e.data);
      state.chain = cs;
      renderChainStatus(cs);
    } catch {}
  };
  es.onerror = () => { es.close(); setTimeout(startChainStream, 2000); };
}

// ---- Live log ----
const logEl = $("#log");
const MAXLOG = 400;

function addLog(entry) {
  const filter = $("#log-filter").value.toLowerCase();
  const onlyHits = $("#only-hits").checked;
  if (onlyHits && entry.level !== "hit") return;
  const text = `${entry.scope} ${entry.msg}`.toLowerCase();
  if (filter && !text.includes(filter)) return;

  const line = el("div", `l ${entry.level}`);
  const ts = new Date(entry.ts).toISOString().slice(11, 19);
  line.innerHTML =
    `<span class="ts">${ts}</span> ` +
    `<span class="scope">[${entry.scope}]</span> ` +
    escapeHtml(entry.msg) +
    (entry.ua ? ` <span class="ts">— ${escapeHtml(entry.ua)}</span>` : "");
  const atBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
  logEl.appendChild(line);
  while (logEl.children.length > MAXLOG) logEl.removeChild(logEl.firstChild);
  if (atBottom) logEl.scrollTop = logEl.scrollHeight;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

$("#log-clear").addEventListener("click", () => (logEl.innerHTML = ""));

function startStream() {
  const es = new EventSource("/api/logs/stream");
  es.onmessage = (e) => {
    try { addLog(JSON.parse(e.data)); } catch {}
  };
  es.onerror = () => { es.close(); setTimeout(startStream, 2000); };
}

(async function init() {
  await loadState();
  for (const entry of state.logs || []) addLog(entry);
  startStream();
  startChainStream();
  setInterval(loadState, 5000);
})();
