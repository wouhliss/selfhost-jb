// Config loading / persistence + a tiny change-notifier.
//
// default.json holds the shipped defaults. Any change made through the admin
// UI is written to runtime.json (git-ignored) and deep-merged over the
// defaults on load. This keeps user edits out of version control.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { lanAddresses } from "./net.js";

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

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

class ConfigStore extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.defaults = stripComments(readJson(DEFAULT_FILE) || {});
    this.runtime = readJson(RUNTIME_FILE) || {};
    this.current = deepMerge(this.defaults, this.runtime);

    // Resolve the override target IP (what overridden names point at).
    if (!this.current.dns.targetIp) {
      this.current.dns.targetIp = lanAddresses().primary;
    }

    this.applyEnv();
  }

  /** Optional env overrides, handy for testing or non-privileged ports. */
  applyEnv() {
    const e = process.env;
    const num = (v) => (v != null && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : undefined);
    const dnsPort = num(e.SHJB_DNS_PORT);
    const webPort = num(e.SHJB_WEB_PORT);
    const adminPort = num(e.SHJB_ADMIN_PORT);
    if (dnsPort !== undefined) this.current.dns.port = dnsPort;
    if (webPort !== undefined) this.current.payload.port = webPort;
    if (adminPort !== undefined) this.current.admin.port = adminPort;
    if (e.SHJB_TARGET_IP) this.current.dns.targetIp = e.SHJB_TARGET_IP;
    if (e.SHJB_HOST) {
      this.current.dns.host = e.SHJB_HOST;
      this.current.payload.host = e.SHJB_HOST;
      this.current.admin.host = e.SHJB_HOST;
    }
  }

  get() {
    return this.current;
  }

  /** Apply a partial update, persist it, and notify listeners. */
  update(patch) {
    this.runtime = deepMerge(this.runtime, patch);
    this.current = deepMerge(this.defaults, this.runtime);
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
export { CONFIG_DIR };
