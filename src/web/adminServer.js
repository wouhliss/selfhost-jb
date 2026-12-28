// Admin dashboard: static UI + a small JSON API to view status, edit the
// override config, pick the active payload and stream the live request log.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "../util/logger.js";
import { lanAddresses } from "../util/net.js";
import { listBlockPresets } from "../dns/blocklists.js";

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
  constructor({ configStore, dnsServer, payloadServer }) {
    this.configStore = configStore;
    this.dnsServer = dnsServer;
    this.payloadServer = payloadServer;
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

    return this.static(p, res);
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
      blockPresets: listBlockPresets(),
      configInfo: this.configStore.infoSnapshot?.() || null,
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
