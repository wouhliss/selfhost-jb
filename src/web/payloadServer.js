// Static file server for the payload that the console's WebKit browser loads.
//
// Serves files from <payload.root>/<payload.active>/. Any overridden host that
// the console requests ends up here, so every request is logged (with the
// User-Agent) to make it easy to confirm the console actually connected.

import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { logger } from "../util/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

// Resolve a config path (cert/key) relative to the project root.
function resolveRoot(p) {
  return path.isAbsolute(p) ? p : path.resolve(PROJECT_ROOT, p);
}

// Load the TLS cert/key, generating a self-signed pair on first run.
//
// The PS5 User's Guide fetches the overridden host over HTTPS, so we must
// serve TLS. The cert is self-signed (the console shows a one-time "untrusted
// certificate" prompt), so its subject does not matter — we name it after the
// override host for tidiness. Generation shells out to `openssl`, which is
// present on the Linux/Raspberry Pi hosts this runs on; to avoid it, drop your
// own cert at the configured paths and set tls.autoGenerate=false.
function loadTls(payload) {
  const tls = payload.tls || {};
  const certFile = resolveRoot(tls.certFile || "config/tls/cert.pem");
  const keyFile = resolveRoot(tls.keyFile || "config/tls/key.pem");

  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) {
    if (tls.autoGenerate === false) {
      throw new Error(
        `TLS cert/key not found (${certFile}, ${keyFile}) and tls.autoGenerate is false`
      );
    }
    generateSelfSigned(certFile, keyFile);
  }
  return { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) };
}

function generateSelfSigned(certFile, keyFile) {
  fs.mkdirSync(path.dirname(certFile), { recursive: true });
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  const cn = "manuals.playstation.net";
  const san =
    "subjectAltName=DNS:manuals.playstation.net,DNS:manuals.playstation.com," +
    "DNS:*.playstation.net,DNS:*.playstation.com";
  try {
    execFileSync(
      "openssl",
      [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", keyFile,
        "-out", certFile,
        "-days", "3650",
        "-subj", `/CN=${cn}`,
        "-addext", san,
      ],
      { stdio: "ignore" }
    );
  } catch (err) {
    throw new Error(
      `could not generate a self-signed TLS cert with openssl (${err.message}). ` +
        `Install openssl, or supply your own cert at ${certFile} / ${keyFile} ` +
        `and set payload.tls.autoGenerate=false.`
    );
  }
  try {
    fs.chmodSync(keyFile, 0o600);
  } catch {}
  logger.info("web", `generated self-signed TLS cert at ${certFile}`);
}

function clientIp(req) {
  let ip = req.socket.remoteAddress || "";
  if (ip.startsWith("::ffff:")) ip = ip.slice(7); // IPv4-mapped IPv6
  return ip;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
  ".elf": "application/octet-stream",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export class PayloadServer {
  constructor(configStore) {
    this.configStore = configStore;
    this.server = null;
    this.stats = { requests: 0 };
    this.lastConsoleIp = null;
  }

  get cfg() {
    return this.configStore.get();
  }

  activeDir() {
    const { payload } = this.cfg;
    return path.resolve(PROJECT_ROOT, payload.root, payload.active);
  }

  start() {
    const { payload } = this.cfg;
    if (!payload.enabled) {
      logger.info("web", "payload server disabled in config");
      return Promise.resolve();
    }

    let tlsOptions;
    try {
      tlsOptions = loadTls(payload);
    } catch (err) {
      logger.error("web", `TLS setup failed: ${err.message}`);
      return Promise.reject(err);
    }

    return new Promise((resolve, reject) => {
      const server = https.createServer(tlsOptions, (req, res) =>
        this.handle(req, res)
      );
      this.server = server;

      server.on("error", (err) => {
        logger.error("web", `payload server error: ${err.message}`);
        if (err.code === "EACCES") {
          logger.error(
            "web",
            `Port ${payload.port} needs privileges. Grant the capability once with ./scripts/setup-ports.sh (no sudo), or run: sudo setcap 'cap_net_bind_service=+ep' $(readlink -f $(command -v node))`
          );
        }
        reject(err);
      });

      server.listen(payload.port, payload.host, () => {
        logger.info(
          "web",
          `payload server (HTTPS) on ${payload.host}:${payload.port} — serving '${payload.active}'`
        );
        resolve();
      });
    });
  }

  handle(req, res) {
    this.stats.requests++;
    const host = (req.headers.host || "").split(":")[0];
    let urlPath;
    try {
      urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
    } catch {
      urlPath = "/";
    }

    // The PS5 User's Guide opens the overridden host under a localized path
    // prefix, e.g. /document/<lang>/ps5/ (fr, en, ...). Strip that prefix so
    // the page and its RELATIVE assets (styles.css, src/main.js, ...) resolve
    // against the payload root instead of 404ing one level deep.
    urlPath = urlPath.replace(/^\/document\/[^/]+\/ps5(?=\/|$)/, "") || "/";

    this.lastConsoleIp = clientIp(req);

    logger.hit("web", `${req.method} ${host}${req.url}`, {
      client: this.lastConsoleIp,
      host,
      ua: req.headers["user-agent"] || "",
      path: req.url,
    });

    const baseDir = this.activeDir();
    let rel = path.normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, "");
    let filePath = path.join(baseDir, rel);

    // Containment check against path traversal.
    if (!filePath.startsWith(baseDir)) {
      res.writeHead(403);
      return res.end("forbidden");
    }

    fs.stat(filePath, (err, stat) => {
      if (!err && stat.isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }
      fs.readFile(filePath, (err2, data) => {
        if (err2) {
          // Fall back to the payload's own index.html (SPA-friendly).
          const indexFile = path.join(baseDir, "index.html");
          if (filePath !== indexFile) {
            return fs.readFile(indexFile, (e3, idx) => {
              if (e3) return this.notFound(res, baseDir);
              res.writeHead(200, { "Content-Type": MIME[".html"] });
              res.end(idx);
            });
          }
          return this.notFound(res, baseDir);
        }
        const ext = path.extname(filePath).toLowerCase();
        // Send an explicit Content-Length (and so NOT chunked). elfldr's HTTP
        // client (sceHttp) reads exactly Content-Length bytes; with a chunked
        // response it sees length 0, downloads an empty buffer, and fails with
        // "Error spawning payload" when the ELF handoff tries to run it.
        res.writeHead(200, {
          "Content-Type": MIME[ext] || "application/octet-stream",
          "Content-Length": data.length,
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        });
        res.end(data);
      });
    });
  }

  notFound(res, baseDir) {
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><meta charset=utf-8><title>404</title>` +
        `<body style="font-family:system-ui;background:#111;color:#eee;padding:2rem">` +
        `<h1>404 — payload not found</h1>` +
        `<p>No matching file in <code>${baseDir}</code>.</p></body>`
    );
  }

  async restart() {
    await this.stop();
    await this.start();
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
