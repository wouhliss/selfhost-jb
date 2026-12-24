// Chain orchestrator: after the jb signals "ready", run the configured steps
// in order against the console.
//
// Step types:
//   - "elf"      push an ELF payload to the console's ELF loader (tcp).
//   - "delay"    wait N ms (give a payload time to settle before the next).
//   - "redirect" tell the console's browser to navigate to a URL (handled by
//                the browser-side chain runner via the status/SSE feed).
//
// One run at a time. Progress is emitted for the live log and the SSE feed.

import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { sendElf } from "./elfSender.js";
import { logger } from "../util/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

export class ChainOrchestrator extends EventEmitter {
  constructor(configStore) {
    super();
    this.setMaxListeners(0);
    this.configStore = configStore;
    this.state = this.freshState();
  }

  get cfg() {
    return this.configStore.get().chain || {};
  }

  freshState() {
    return {
      running: false,
      consoleIp: null,
      startedAt: null,
      finishedAt: null,
      currentIndex: -1,
      redirectUrl: null,
      steps: [],
      lastError: null,
    };
  }

  status() {
    return { ...this.state, steps: this.state.steps.map((s) => ({ ...s })) };
  }

  emitProgress() {
    this.emit("progress", this.status());
  }

  resolveElf(file) {
    const root = path.resolve(
      PROJECT_ROOT,
      this.configStore.get().payload.root
    );
    const abs = path.resolve(root, file);
    if (!abs.startsWith(root)) {
      throw new Error(`ELF path escapes payloads root: ${file}`);
    }
    return abs;
  }

  enabledSteps() {
    return (this.cfg.steps || []).filter((s) => s.enabled !== false);
  }

  /**
   * Start a run against `consoleIp`. Returns the current status immediately;
   * progress continues asynchronously. Ignored if a run is already active.
   */
  run(consoleIp, { manual = false } = {}) {
    if (this.state.running) {
      logger.warn("chain", "run requested but a chain is already in progress");
      return this.status();
    }
    const ip = consoleIp || this.cfg.consoleIp;
    if (!ip) {
      logger.error("chain", "no console IP available to run the chain");
      this.state = { ...this.freshState(), lastError: "no console IP" };
      this.emitProgress();
      return this.status();
    }

    const steps = this.enabledSteps();
    this.state = {
      ...this.freshState(),
      running: true,
      consoleIp: ip,
      startedAt: Date.now(),
      steps: steps.map((s, i) => ({
        index: i,
        id: s.id || `${s.type}-${i}`,
        type: s.type,
        file: s.file || null,
        delayMs: s.delayMs,
        url: s.url || null,
        status: "pending",
        detail: null,
      })),
    };

    logger.info(
      "chain",
      `chain started for ${ip} — ${steps.length} step(s)${manual ? " (manual)" : ""}`
    );
    this.emitProgress();
    this._execute(steps, ip).catch((e) =>
      logger.error("chain", `chain crashed: ${e.message}`)
    );
    return this.status();
  }

  async _execute(steps, ip) {
    const chainCfg = this.cfg;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const st = this.state.steps[i];
      this.state.currentIndex = i;
      st.status = "running";
      this.emitProgress();

      try {
        if (step.type === "elf") {
          const abs = this.resolveElf(step.file);
          const size = fs.statSync(abs).size;
          logger.hit(
            "chain",
            `sending ELF ${step.file} (${size} B) -> ${ip}:${chainCfg.elfPort || 9021}`
          );
          const r = await sendElf({
            host: ip,
            port: chainCfg.elfPort || 9021,
            file: abs,
            lengthPrefixBytes: chainCfg.lengthPrefixBytes || 0,
            lengthEndian: chainCfg.lengthEndian || "LE",
          });
          st.status = "done";
          st.detail = `${r.bytes} B sent`;
          logger.info("chain", `ELF ${step.file} sent (${r.bytes} B)`);

          const gap = step.delayMs ?? chainCfg.interPayloadDelayMs ?? 1500;
          if (gap > 0 && i < steps.length - 1) await this.sleep(gap);
        } else if (step.type === "delay") {
          const ms = step.delayMs ?? 1000;
          st.detail = `waited ${ms} ms`;
          await this.sleep(ms);
          st.status = "done";
        } else if (step.type === "redirect") {
          this.state.redirectUrl = step.url;
          st.detail = `redirect -> ${step.url}`;
          st.status = "done";
          logger.info("chain", `redirect requested -> ${step.url}`);
        } else {
          st.status = "skipped";
          st.detail = `unknown step type '${step.type}'`;
          logger.warn("chain", st.detail);
        }
      } catch (e) {
        st.status = "error";
        st.detail = e.message;
        this.state.lastError = e.message;
        logger.error("chain", `step ${i} (${step.type}) failed: ${e.message}`);
        if (chainCfg.stopOnError !== false) {
          this.state.running = false;
          this.state.finishedAt = Date.now();
          this.emitProgress();
          return;
        }
      }
      this.emitProgress();
    }

    this.state.running = false;
    this.state.finishedAt = Date.now();
    this.state.currentIndex = -1;
    logger.info("chain", "chain complete");
    this.emitProgress();
  }

  sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
}
