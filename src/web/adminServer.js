// Admin dashboard: static UI + a small JSON API to view status, edit the
// override config, pick the active payload and stream the live request log.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "../util/logger.js";
import { lanAddresses } from "../util/net.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const PUBLIC_DIR = path.join(PROJECT_ROOT, "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

export class AdminServer {
  constructor({ configStore, dnsServer, payloadServer, orchestrator }) {
    this.configStore = configStore;
    this.dnsServer = dnsServer;
    this.payloadServer = payloadServer;
    this.orchestrator = orchestrator;
    this.server = null;
  }

  get cfg() {
    return this.configStore.get();
  }

  start() {
    const { admin } = this.cfg;
    if (!admin.enabled) {
      logger.info("admin", "admin server disabled in config");
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.route(req, res));
      this.server = server;
      server.on("error", (err) => {
        logger.error("admin", `admin server error: ${err.message}`);
        reject(err);
      });
      server.listen(admin.port, admin.host, () => {
        logger.info("admin", `dashboard on http://${lanAddresses().primary}:${admin.port}`);
        resolve();
      });
    });
  }

  route(req, res) {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;

    if (p === "/api/state" && req.method === "GET") return this.state(res);
    if (p === "/api/payloads" && req.method === "GET") return this.payloads(res);
    if (p === "/api/config" && req.method === "POST") return this.saveConfig(req, res);
    if (p === "/api/restart" && req.method === "POST") return this.restart(req, res);
    if (p === "/api/logs/stream" && req.method === "GET") return this.logStream(req, res);
    if (p === "/api/chain/elfs" && req.method === "GET") return this.chainElfs(res);
    if (p === "/api/chain/elfs/upload" && req.method === "POST") return this.uploadElf(req, res);
    if (p === "/api/chain/status" && req.method === "GET") return this.chainStatus(res);
    if (p === "/api/chain/events" && req.method === "GET") return this.chainEvents(req, res);
    if (p === "/api/chain/run" && req.method === "POST") return this.chainRun(req, res);

    return this.static(p, res);
  }

  /** List ELF payloads available under payloads/elf/ (recursive, one level). */
  listElfs() {
    const { payload } = this.cfg;
    const root = path.resolve(PROJECT_ROOT, payload.root);
    const out = [];
    const scan = (dir, prefix) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isDirectory()) scan(path.join(dir, e.name), `${prefix}${e.name}/`);
        else if (/\.(elf|bin)$/i.test(e.name)) {
          const rel = `${prefix}${e.name}`;
          let size = 0;
          try {
            size = fs.statSync(path.join(dir, e.name)).size;
          } catch {}
          out.push({ file: rel, size });
        }
      }
    };
    scan(path.join(root, "elf"), "elf/");
    return out;
  }

  chainElfs(res) {
    this.json(res, 200, { elfs: this.listElfs() });
  }

  // Receive an ELF/bin upload and store it under payloads/elf/. The file is
  // streamed as the raw request body (no multipart parsing needed); the target
  // filename comes from ?name=. Used by the dashboard's "Upload ELF" control.
  uploadElf(req, res) {
    const MAX_BYTES = 64 * 1024 * 1024; // 64 MB
    const url = new URL(req.url, "http://x");
    const name = path.basename((url.searchParams.get("name") || "").trim());

    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.(elf|bin)$/i.test(name)) {
      return this.json(res, 400, {
        ok: false,
        error: "name must be a plain filename ending in .elf or .bin",
      });
    }

    const elfDir = path.resolve(PROJECT_ROOT, this.cfg.payload.root, "elf");
    const dest = path.join(elfDir, name);
    if (dest !== path.join(elfDir, path.basename(dest))) {
      return this.json(res, 400, { ok: false, error: "invalid path" });
    }

    try {
      fs.mkdirSync(elfDir, { recursive: true });
    } catch (e) {
      return this.json(res, 500, { ok: false, error: `mkdir failed: ${e.message}` });
    }

    const tmp = `${dest}.part`;
    const out = fs.createWriteStream(tmp);
    let size = 0;
    let done = false;

    const fail = (code, error) => {
      if (done) return;
      done = true;
      out.destroy();
      try { fs.unlinkSync(tmp); } catch {}
      this.json(res, code, { ok: false, error });
    };

    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BYTES) {
        req.destroy();
        return fail(413, "file too large (max 64 MB)");
      }
      out.write(chunk);
    });

    req.on("error", () => fail(400, "upload aborted"));
    out.on("error", (e) => fail(500, `write failed: ${e.message}`));

    req.on("end", () => {
      if (done) return;
      out.end(() => {
        if (done) return;
        if (size === 0) return fail(400, "empty upload");
        try {
          fs.renameSync(tmp, dest);
        } catch (e) {
          return fail(500, `could not save: ${e.message}`);
        }
        done = true;
        logger.info("admin", `uploaded ELF ${name} (${size} bytes)`);
        this.json(res, 200, { ok: true, file: `elf/${name}`, size, elfs: this.listElfs() });
      });
    });
  }

  chainStatus(res) {
    this.json(res, 200, this.orchestrator?.status() || {});
  }

  chainEvents(req, res) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify(this.orchestrator?.status() || {})}\n\n`);
    const onProgress = (s) => res.write(`data: ${JSON.stringify(s)}\n\n`);
    this.orchestrator?.on("progress", onProgress);
    const ping = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => {
      clearInterval(ping);
      this.orchestrator?.off("progress", onProgress);
    });
  }

  chainRun(req, res) {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 1e5) req.destroy();
    });
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(raw || "{}");
      } catch {}
      const ip =
        body.ip ||
        this.cfg.chain?.consoleIp ||
        this.payloadServer?.lastConsoleIp ||
        "";
      if (!ip) {
        return this.json(res, 400, {
          ok: false,
          error: "no console IP — open the jb page on the console first, or enter an IP",
        });
      }
      const status = this.orchestrator?.run(ip, { manual: true });
      this.json(res, 200, { ok: true, ip, status });
    });
  }

  listPayloads() {
    const { payload } = this.cfg;
    const dir = path.resolve(PROJECT_ROOT, payload.root);
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => {
          const hasIndex = fs.existsSync(path.join(dir, d.name, "index.html"));
          return { name: d.name, hasIndex };
        });
    } catch {
      return [];
    }
  }

  state(res) {
    const cfg = this.cfg;
    const body = {
      config: cfg,
      lan: lanAddresses(),
      payloads: this.listPayloads(),
      elfs: this.listElfs(),
      chain: this.orchestrator?.status() || {},
      lastConsoleIp: this.payloadServer?.lastConsoleIp || null,
      stats: {
        dns: this.dnsServer?.stats || {},
        web: this.payloadServer?.stats || {},
      },
      logs: logger.recent().slice(-120),
    };
    this.json(res, 200, body);
  }

  payloads(res) {
    this.json(res, 200, { payloads: this.listPayloads() });
  }

  async saveConfig(req, res) {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 1e6) req.destroy();
    });
    req.on("end", async () => {
      let patch;
      try {
        patch = JSON.parse(raw || "{}");
      } catch {
        return this.json(res, 400, { error: "invalid JSON" });
      }

      // Decide which subsystems must restart.
      const before = JSON.stringify(this.cfg.dns) + JSON.stringify(this.cfg.payload);
      this.configStore.update(patch);
      const after = JSON.stringify(this.cfg.dns) + JSON.stringify(this.cfg.payload);

      const restarts = [];
      if (patch.dns) {
        try {
          await this.dnsServer.restart();
          restarts.push("dns");
        } catch (e) {
          logger.error("admin", `dns restart failed: ${e.message}`);
        }
      }
      if (patch.payload) {
        try {
          await this.payloadServer.restart();
          restarts.push("web");
        } catch (e) {
          logger.error("admin", `web restart failed: ${e.message}`);
        }
      }

      logger.info("admin", `config updated${restarts.length ? ` (restarted: ${restarts.join(", ")})` : ""}`);
      this.json(res, 200, { ok: true, changed: before !== after, restarts, config: this.cfg });
    });
  }

  async restart(req, res) {
    try {
      await this.dnsServer.restart();
      await this.payloadServer.restart();
      logger.info("admin", "services restarted");
      this.json(res, 200, { ok: true });
    } catch (e) {
      this.json(res, 500, { error: e.message });
    }
  }

  logStream(req, res) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    const onEntry = (entry) => {
      res.write(`data: ${JSON.stringify(entry)}\n\n`);
    };
    logger.on("entry", onEntry);
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => {
      clearInterval(ping);
      logger.off("entry", onEntry);
    });
  }

  static(p, res) {
    let rel = p === "/" ? "/index.html" : p;
    rel = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
    const file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end("forbidden");
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end("not found");
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "text/plain; charset=utf-8" });
      res.end(data);
    });
  }

  json(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(body);
  }

  stop() {
    return new Promise((resolve) => {
      if (!this.server) return resolve();
      const s = this.server;
      this.server = null;
      s.close(() => resolve());
    });
  }
}
