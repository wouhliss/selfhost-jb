// Config loading / persistence + a tiny change-notifier.
//
// default.json holds the shipped defaults. Any change made through the admin
// UI is written to runtime.json (git-ignored) and deep-merged over the
// defaults on load. This keeps user edits out of version control.
//
// runtime.json is also watched: editing it by hand applies the new values
// live (no restart needed for DNS fields), and a malformed file is reported
// loudly instead of being silently ignored.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { lanAddresses } from "./net.js";
import { logger } from "./logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = path.resolve(__dirname, "..", "..", "config");
const DEFAULT_FILE = path.join(CONFIG_DIR, "default.json");
const RUNTIME_FILE = path.join(CONFIG_DIR, "runtime.json");

function stripComments(obj) {
  if (Array.isArray(obj)) return obj.map(stripComments);
  if (obj && typeof obj === "object") {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith("//")) continue;
      out[k] = stripComments(v);
    }
    return out;
  }
  return obj;
}

function deepMerge(base, over) {
  if (Array.isArray(over)) return over.slice();
  if (over && typeof over === "object") {
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) {
      out[k] =
        v && typeof v === "object" && !Array.isArray(v)
          ? deepMerge(base?.[k] ?? {}, v)
          : Array.isArray(v)
            ? v.slice()
            : v;
    }
    return out;
  }
  return over;
}

function readJsonDetailed(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { exists: false, ok: true, value: null, error: null };
    }
    return { exists: true, ok: false, value: null, error: err.message };
  }
  if (!raw.trim()) return { exists: true, ok: true, value: {}, error: null };
  try {
    return { exists: true, ok: true, value: JSON.parse(raw), error: null };
  } catch (err) {
    return { exists: true, ok: false, value: null, error: err.message };
  }
}

class ConfigStore extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);

    this.info = {
      defaultFile: DEFAULT_FILE,
      runtimeFile: RUNTIME_FILE,
      runtimeExists: false,
      runtimeLoaded: false,
      runtimeError: null,
      defaultError: null,
      envOverrides: [],
    };

    const def = readJsonDetailed(DEFAULT_FILE);
    if (def.exists && !def.ok) {
      this.info.defaultError = def.error;
      logger.error("config", `failed to parse ${DEFAULT_FILE}: ${def.error}`);
    }
    this.defaults = stripComments(def.value || {});

    this.runtime = {};
    this.loadRuntime();
    this.recompute();
    this.watchRuntime();
  }

  /** (Re)read config/runtime.json; leave the previous values on parse error. */
  loadRuntime() {
    const res = readJsonDetailed(RUNTIME_FILE);
    this.info.runtimeExists = res.exists;
    if (!res.exists) {
      this.info.runtimeLoaded = false;
      this.info.runtimeError = null;
      return false;
    }
    if (!res.ok) {
      this.info.runtimeLoaded = false;
      this.info.runtimeError = res.error;
      logger.error(
        "config",
        `failed to parse ${RUNTIME_FILE}: ${res.error} — runtime.json is being IGNORED`
      );
      return false;
    }
    this.info.runtimeLoaded = true;
    this.info.runtimeError = null;
    this.runtime =
      res.value && typeof res.value === "object" && !Array.isArray(res.value)
        ? res.value
        : {};
    return true;
  }

  watchRuntime() {
    try {
      const watcher = fs.watchFile(RUNTIME_FILE, { interval: 1000 }, () => {
        try {
          const before = JSON.stringify(this.runtime);
          if (!this.loadRuntime()) return;
          const after = JSON.stringify(this.runtime);
          if (before === after) return;
          this.recompute();
          logger.info("config", `reloaded ${RUNTIME_FILE}`);
          this.emit("change", this.current);
        } catch (err) {
          logger.error("config", `runtime.json reload failed: ${err.message}`);
        }
      });
      if (typeof watcher?.unref === "function") watcher.unref();
    } catch {
      // Polling watchers are best-effort; startup loading still works.
    }
  }

  recompute() {
    this.current = deepMerge(this.defaults, this.runtime);
    if (!this.current.dns) this.current.dns = {};

    // Resolve the override target IP (what overridden names point at).
    if (!this.current.dns.targetIp) {
      this.current.dns.targetIp = lanAddresses().primary;
    }

    this.info.envOverrides = this.applyEnv();
  }

  /** Optional env overrides, handy for testing or non-privileged ports. */
  applyEnv() {
    const e = process.env;
    const applied = [];
    const num = (v) => (v != null && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : undefined);
    const dnsPort = num(e.SHJB_DNS_PORT);
    const webPort = num(e.SHJB_WEB_PORT);
    const adminPort = num(e.SHJB_ADMIN_PORT);
    if (dnsPort !== undefined) {
      this.current.dns.port = dnsPort;
      applied.push(`SHJB_DNS_PORT=${dnsPort}`);
    }
    if (webPort !== undefined) {
      this.current.payload.port = webPort;
      applied.push(`SHJB_WEB_PORT=${webPort}`);
    }
    if (adminPort !== undefined) {
      this.current.admin.port = adminPort;
      applied.push(`SHJB_ADMIN_PORT=${adminPort}`);
    }
    if (e.SHJB_TARGET_IP) {
      this.current.dns.targetIp = e.SHJB_TARGET_IP;
      applied.push(`SHJB_TARGET_IP=${e.SHJB_TARGET_IP}`);
    }
    if (e.SHJB_HOST) {
      this.current.dns.host = e.SHJB_HOST;
      this.current.payload.host = e.SHJB_HOST;
      this.current.admin.host = e.SHJB_HOST;
      applied.push(`SHJB_HOST=${e.SHJB_HOST}`);
    }
    return applied;
  }

  get() {
    return this.current;
  }

  /** Diagnostics for the startup log and dashboard. */
  infoSnapshot() {
    return {
      ...this.info,
      envOverrides: [...this.info.envOverrides],
    };
  }

  /** Apply a partial update, persist it, and notify listeners. */
  update(patch) {
    this.runtime = deepMerge(this.runtime, patch);
    this.recompute();
    this.persist();
    this.emit("change", this.current);
    return this.current;
  }

  persist() {
    try {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      fs.writeFileSync(RUNTIME_FILE, JSON.stringify(this.runtime, null, 2));
    } catch (err) {
      console.error("failed to persist runtime config:", err.message);
    }
  }
}

export const config = new ConfigStore();
export { CONFIG_DIR, DEFAULT_FILE, RUNTIME_FILE };
