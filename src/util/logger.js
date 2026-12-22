// Tiny in-memory ring-buffer logger with an event feed for the admin UI (SSE).

import { EventEmitter } from "node:events";

const MAX = 500;

class Logger extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.buffer = [];
  }

  push(entry) {
    const record = { ts: Date.now(), ...entry };
    this.buffer.push(record);
    if (this.buffer.length > MAX) this.buffer.shift();
    this.emit("entry", record);
    return record;
  }

  log(level, scope, msg, extra = {}) {
    const record = this.push({ level, scope, msg, ...extra });
    const stamp = new Date(record.ts).toISOString().slice(11, 23);
    const line = `${stamp} [${scope}] ${msg}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
    return record;
  }

  info(scope, msg, extra) {
    return this.log("info", scope, msg, extra);
  }
  warn(scope, msg, extra) {
    return this.log("warn", scope, msg, extra);
  }
  error(scope, msg, extra) {
    return this.log("error", scope, msg, extra);
  }
  hit(scope, msg, extra) {
    return this.log("hit", scope, msg, extra);
  }

  recent() {
    return this.buffer.slice();
  }
}

export const logger = new Logger();
