#!/usr/bin/env node
// Sync the served payload from its upstreams and re-apply this project's
// customizations. This is the single source of truth for payloads/default/:
// running it should be idempotent (no diff) until an upstream actually moves.
//
//   * ElNino page  -> github.com/eymenhuda/elnino   (default branch HEAD)
//   * Payload Mgr  -> github.com/itsPLK/ps5-payload-manager (latest release)
//
// Two small, anchored patches are applied to the fork's page so it serves
// entirely from this self-hosted app:
//   1. index.html  — drop the GitHub (breadjs.github.io) fallback loader.
//   2. src/main.js — after the jb, hand off to the Payload Manager ELF served
//      by THIS app (location.origin + '/pldmgr.elf'), not a raw.github URL.
//
// If an anchor is missing, the upstream changed the region we patch: the script
// fails loudly instead of silently shipping an un-customized (or broken) page,
// so a human can review and update the patch here.
//
// Usage: node tools/sync-upstream.mjs
// Env:   GITHUB_TOKEN (optional) — used only for the release API rate limit.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DEST = path.join(ROOT, "payloads", "default");

const PAGE_REPO = "https://github.com/eymenhuda/elnino";
const PM_REPO = "itsPLK/ps5-payload-manager";
// Web content of the ElNino page (everything else in the fork is repo infra).
const WEB_ITEMS = ["index.html", "styles.css", "project-logo.png", "elfldr.elf", "src"];

function log(msg) {
  console.log(`[sync] ${msg}`);
}

// Replace exactly one occurrence of `find` with `repl`; throw if `find` is
// absent or appears more than once (an upstream change we must not paper over).
function patch(file, label, find, repl) {
  let s = fs.readFileSync(file, "utf8");
  const n = s.split(find).length - 1;
  if (n !== 1) {
    throw new Error(
      `patch "${label}" expected exactly 1 match in ${path.relative(ROOT, file)}, found ${n}. ` +
        `The upstream page changed the region this project patches — review tools/sync-upstream.mjs.`
    );
  }
  fs.writeFileSync(file, s.replace(find, repl));
  log(`patched ${path.relative(ROOT, file)} (${label})`);
}

// Replace the region from `start` through `end` (both inclusive). Each marker
// must occur exactly once and `end` must follow `start`; otherwise the upstream
// changed the region we patch and we throw instead of guessing.
function patchBlock(file, label, start, end, repl) {
  const s = fs.readFileSync(file, "utf8");
  const startCount = s.split(start).length - 1;
  const endCount = s.split(end).length - 1;
  const i = s.indexOf(start);
  const j = i === -1 ? -1 : s.indexOf(end, i + start.length);
  if (startCount !== 1 || endCount !== 1 || j === -1) {
    throw new Error(
      `patch "${label}" could not locate its block in ${path.relative(ROOT, file)} ` +
        `(start=${startCount}, end=${endCount}). ` +
        `The upstream page changed the region this project patches — review tools/sync-upstream.mjs.`
    );
  }
  const out = s.slice(0, i) + repl + s.slice(j + end.length);
  fs.writeFileSync(file, out);
  log(`patched ${path.relative(ROOT, file)} (${label})`);
}

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

// Normalize line endings to LF on the page's text files. The fork mixes CRLF
// and LF within the same files, which both breaks exact-match patching and
// would churn the diff; LF is equivalent for WebKit and keeps sync idempotent.
const TEXT_EXT = new Set([".html", ".htm", ".js", ".mjs", ".css", ".json", ".txt", ".svg", ".map"]);
function normalizeLineEndings(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) normalizeLineEndings(p);
    else if (TEXT_EXT.has(path.extname(e.name).toLowerCase())) {
      const s = fs.readFileSync(p, "utf8");
      const n = s.replace(/\r\n/g, "\n");
      if (n !== s) fs.writeFileSync(p, n);
    }
  }
}

async function download(url, dest) {
  const r = await fetch(url, { headers: { "User-Agent": "selfhost-jb-sync" } });
  if (!r.ok) throw new Error(`download ${url} -> ${r.status} ${r.statusText}`);
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf.length;
}

// 1. Sync the ElNino page (verbatim) from the fork's default branch. ---------
function syncPage(tmp) {
  log(`cloning ${PAGE_REPO} (shallow)…`);
  execFileSync("git", ["clone", "--depth", "1", PAGE_REPO, tmp], {
    stdio: "inherit",
    env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" },
  });
  const head = execFileSync("git", ["-C", tmp, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

  for (const item of WEB_ITEMS) {
    const src = path.join(tmp, item);
    if (!fs.existsSync(src)) throw new Error(`fork is missing expected web item: ${item}`);
    const dst = path.join(DEST, item);
    rmrf(dst);
    fs.cpSync(src, dst, { recursive: true });
  }
  log(`copied page web content (${WEB_ITEMS.join(", ")}) @ ${head.slice(0, 10)}`);
  return head;
}

// 2. Re-apply our two page patches. ------------------------------------------
function applyPatches() {
  // 2a. index.html — drop the GitHub fallback loader.
  patch(
    path.join(DEST, "index.html"),
    "index.html: remove GitHub fallback",
    `        // Primary: the src/main.js next to this page. On some hosts (e.g. the
        // manuals.playstation.net redirect) that relative load intermittently
        // fails, so fall back to the canonical GitHub Pages copy.
        const FALLBACK = 'https://breadjs.github.io/elnino/src/main.js';
        const cacheBust = '?v=' + Date.now();`,
    `        // Load the chain entry from THIS self-hosted app only — no GitHub
        // fallback. Every file (page, scripts, payload ELF) is served by the
        // local override host, so the console never needs the internet.
        const cacheBust = '?v=' + Date.now();`
  );
  patch(
    path.join(DEST, "index.html"),
    "index.html: single-source loader",
    `        load('src/main.js', function () {
          load(FALLBACK);
        });`,
    `        load('src/main.js');`
  );

  // 2b. src/main.js — hand off to the Payload Manager served by THIS app.
  patchBlock(
    path.join(DEST, "src", "main.js"),
    "main.js: self-hosted Payload Manager handoff",
    "  // Chain is done and elfldr is up on 127.0.0.1:9021. Auto-load the Payload",
    "  } catch (e) {\n    logger.error(`pldmgr autoload: ${(e && e.message) || e}`);\n  }",
    `  // Chain is done and elfldr is up on 127.0.0.1:9021. Auto-load the Payload
  // Manager: a TOP-LEVEL NAVIGATION to elfldr's ?uri endpoint (NOT XHR -- a
  // navigation to http://127.0.0.1 is not mixed-content-blocked, so it works
  // from our HTTPS page too). elfldr downloads the ELF and spawns it.
  //
  // The ELF is served by THIS self-hosted app, from the page's own origin (the
  // manuals.playstation.net HTTPS override) -- no GitHub / internet dependency.
  // The host keeps '/pldmgr.elf' pointed at the latest Payload Manager.
  try {
    // Diagnostic switches: ?nopld=1 stays on this page (tests the jailbreak on
    // its own); ?plddelay=<ms> changes the wait; ?pld=<url> overrides the ELF.
    if (/(?:\\?|&)nopld=1\\b/.test(window.location.search)) {
      logger.info('Payload Manager autoload skipped (?nopld=1) — console stays on this page.');
      return;
    }
    const pmDelayMatch = /(?:\\?|&)plddelay=(\\d+)\\b/.exec(window.location.search);
    const pldOverride = /(?:\\?|&)pld=([^&]+)/.exec(window.location.search);
    const pmUrl = pldOverride
      ? decodeURIComponent(pldOverride[1])
      : location.origin + '/pldmgr.elf';
    const dest = 'http://127.0.0.1:9021/?uri=' + encodeURIComponent(pmUrl);
    logger.info('');
    logger.info('=== Jailbreak complete — loading PS5 Payload Manager now… ===');
    logger.info(\`via elfldr: \${dest}\`);
    const go = () => { try { window.location.href = dest; } catch (e) {} };
    // elfldr needs a moment after the chain returns to bind 127.0.0.1:9021.
    // Port probing from the page is blocked on PS5 WebKit, so wait 500 ms
    // (override with ?plddelay=<ms> for tuning).
    setTimeout(go, pmDelayMatch ? Math.max(0, Math.min(60000, Number(pmDelayMatch[1]))) : 500);
  } catch (e) {
    logger.error(\`Payload Manager autoload: \${(e && e.message) || e}\`);
  }`
  );
}

// 3. Download the latest Payload Manager ELF as a stable /pldmgr.elf. ---------
//
// Resolve "latest" by following the github.com /releases/latest redirect (no
// API token needed, works the same in CI and locally) and derive the asset
// name from the tag: the release workflow publishes "pldmgr_v<VERSION>.elf"
// under tag "v<VERSION>", i.e. asset == `pldmgr_${tag}.elf`.
async function syncPayloadManager() {
  log(`resolving latest release of ${PM_REPO}…`);
  const r = await fetch(`https://github.com/${PM_REPO}/releases/latest`, {
    headers: { "User-Agent": "selfhost-jb-sync" },
  });
  if (!r.ok) throw new Error(`GET releases/latest -> ${r.status} ${r.statusText}`);
  const m = /\/releases\/tag\/([^/?#]+)/.exec(r.url);
  if (!m) throw new Error(`could not read latest tag from redirect URL: ${r.url}`);
  const tag = decodeURIComponent(m[1]);
  const assetName = `pldmgr_${tag}.elf`;
  const assetUrl = `https://github.com/${PM_REPO}/releases/download/${tag}/${assetName}`;
  log(`latest Payload Manager: ${tag} (${assetName})`);
  const bytes = await download(assetUrl, path.join(DEST, "pldmgr.elf"));
  fs.writeFileSync(path.join(DEST, "pldmgr.version"), `${tag} ${assetName} ${bytes} bytes\n`);
  log(`wrote payloads/default/pldmgr.elf (${bytes} bytes) + pldmgr.version`);
  return tag;
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "elnino-sync-"));
  try {
    const pageRef = syncPage(tmp);
    normalizeLineEndings(DEST);
    applyPatches();
    const pmTag = await syncPayloadManager();
    log(`done — page @ ${pageRef.slice(0, 10)}, Payload Manager ${pmTag}`);
  } finally {
    rmrf(tmp);
  }
}

main().catch((err) => {
  console.error(`[sync] FAILED: ${err.message}`);
  process.exit(1);
});
