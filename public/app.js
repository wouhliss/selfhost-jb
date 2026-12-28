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

function render() {
  renderCards();
  renderForm();
  for (const id of ["dns-ip", "dns-ip-2"]) {
    const node = document.getElementById(id);
    if (node) node.textContent = state.config.dns.targetIp;
  }
}

function renderCards() {
  const c = state.config;
  const dns = state.stats.dns || {};
  const web = state.stats.web || {};
  const cards = [
    { k: "Server IP (PS5 / Switch DNS)", v: `<span class="ip">${c.dns.targetIp}</span>` },
    { k: "Mode", v: c.dns.mode },
    { k: "Active payload", v: c.payload.active },
    { k: "DNS overrides served", v: `${dns.overridden || 0} <small>/ ${dns.queries || 0} queries</small>` },
    { k: "DNS blocked (NXDOMAIN)", v: dns.blocked || 0 },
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
  f.blockHosts.value = (c.dns.blockHosts || []).join("\n");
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

  const infoEl = $("#runtime-info");
  if (infoEl && state.configInfo) {
    const ci = state.configInfo;
    const status = ci.runtimeLoaded
      ? "loaded"
      : ci.runtimeError
        ? `IGNORED — ${ci.runtimeError}`
        : "not present";
    let text = `Config file: ${ci.runtimeFile} (${status})`;
    if (ci.envOverrides?.length) {
      text += ` · env overrides: ${ci.envOverrides.join(", ")}`;
    }
    infoEl.textContent = text;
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
      blockHosts: f.blockHosts.value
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

document.querySelectorAll("[data-preset]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.getAttribute("data-preset");
    const preset = (state?.blockPresets || []).find((p) => p.id === id);
    if (!preset) return;
    const f = $("#cfg-form");
    f.blockHosts.value = preset.hosts.join("\n");
    const status = $("#save-status");
    status.className = "save-status";
    status.textContent = `loaded ${preset.hosts.length} hosts — click Save & apply`;
    setTimeout(() => {
      if (status.textContent.startsWith("loaded")) {
        status.textContent = "";
      }
    }, 4000);
  });
});

document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const node = document.getElementById(btn.getAttribute("data-copy"));
    if (!node) return;
    try {
      await navigator.clipboard.writeText(node.textContent.trim());
      const old = btn.textContent;
      btn.textContent = "copied";
      setTimeout(() => { btn.textContent = old; }, 1200);
    } catch {}
  });
});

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
  setInterval(loadState, 5000);
})();
