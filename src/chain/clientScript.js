// Served at /__chain/autochain.js — a drop-in the jb page includes with:
//
//   <script src="/__chain/autochain.js" data-ready-after="2500"></script>
//
// It tells the host "the jb is done, the ELF loader is up" (so the host starts
// pushing the ELF chain to this console) and shows an on-screen progress
// overlay driven by the host's SSE feed. The jb can also call it explicitly:
//
//   SelfhostChain.ready()            // signal ready now, start the chain
//   SelfhostChain.showOverlay()      // just show progress
//
// data-ready-after="<ms>"  auto-signals ready <ms> after load (omit to require
// an explicit SelfhostChain.ready() call from your jb code).

export const AUTOCHAIN_JS = String.raw`(function () {
  "use strict";
  var BASE = "";
  var called = false;

  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }

  var ui = null;
  function overlay() {
    if (ui) return ui;
    var wrap = el("div",
      "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;" +
      "font-family:system-ui,sans-serif;background:rgba(8,11,17,.94);" +
      "color:#e6ebf4;border-top:2px solid #4d8dff;padding:14px 20px;" +
      "max-height:45vh;overflow:auto;box-shadow:0 -10px 40px rgba(0,0,0,.6)");
    var h = el("div",
      "font-weight:700;font-size:18px;margin-bottom:8px;display:flex;" +
      "align-items:center;gap:10px");
    h.appendChild(el("span", "width:12px;height:12px;border-radius:50%;" +
      "background:#3ddc84;box-shadow:0 0 10px #3ddc84"));
    h.appendChild(el("span", "", "Payload chain"));
    var list = el("div", "font-size:15px;line-height:1.7");
    wrap.appendChild(h);
    wrap.appendChild(list);
    document.body.appendChild(wrap);
    ui = { wrap: wrap, list: list, head: h.lastChild };
    return ui;
  }

  var ICON = { pending: "•", running: "…", done: "✓", error: "✗", skipped: "–" };
  var COLOR = { pending: "#8b97ad", running: "#ffb020", done: "#3ddc84",
                error: "#ff5d6c", skipped: "#8b97ad" };

  function render(state) {
    var u = overlay();
    u.list.innerHTML = "";
    if (!state.steps || !state.steps.length) {
      u.list.appendChild(el("div", "color:#8b97ad",
        state.running ? "starting…" : "jb ready — no payloads queued on the host."));
    } else {
      state.steps.forEach(function (s) {
        var row = el("div", "color:" + (COLOR[s.status] || "#e6ebf4"));
        var label = (ICON[s.status] || "•") + "  " +
          (s.type === "elf" ? ("ELF " + (s.file || "")) :
           s.type === "redirect" ? ("redirect " + (s.url || "")) :
           s.type === "delay" ? ("wait " + (s.delayMs || "") + "ms") : s.type);
        row.textContent = label + (s.detail ? "  — " + s.detail : "");
        u.list.appendChild(row);
      });
    }
    if (state.lastError)
      u.list.appendChild(el("div", "color:#ff5d6c;margin-top:6px",
        "error: " + state.lastError));
    if (state.finishedAt && !state.running)
      u.head.textContent = state.lastError ? "Payload chain — stopped" : "Payload chain — complete";
    if (state.redirectUrl) {
      try { location.href = state.redirectUrl; } catch (e) {}
    }
  }

  function subscribe() {
    overlay();
    try {
      var es = new EventSource(BASE + "/__chain/events");
      es.onmessage = function (ev) {
        try { render(JSON.parse(ev.data)); } catch (e) {}
      };
      es.onerror = function () {
        // Fall back to polling if SSE drops.
        es.close();
        poll();
      };
    } catch (e) { poll(); }
  }

  function poll() {
    function tick() {
      fetch(BASE + "/__chain/status").then(function (r) { return r.json(); })
        .then(render).catch(function () {});
    }
    tick();
    setInterval(tick, 1500);
  }

  function ready() {
    if (called) return;
    called = true;
    subscribe();
    fetch(BASE + "/__chain/ready", { method: "POST" }).catch(function () {
      fetch(BASE + "/__chain/ready").catch(function () {});
    });
  }

  window.SelfhostChain = { ready: ready, showOverlay: overlay };

  // Auto-ready if requested on the script tag.
  var tag = document.currentScript;
  var after = tag && tag.getAttribute("data-ready-after");
  if (after != null) {
    var ms = parseInt(after, 10);
    setTimeout(ready, isNaN(ms) ? 0 : ms);
  }
})();`;
