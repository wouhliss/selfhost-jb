// Chain orchestrator: after the jb signals "ready", run the configured steps
// in order against the console.
//
// Step types:
//   - "elf"       push an ELF payload to the console's ELF loader (tcp).
//   - "delay"     wait N ms (give a payload time to settle before the next).
//   - "wait-port" block until the console is listening on a port (a payload
//                 that takes time to come up), or time out.
//   - "redirect"  tell the console's browser to navigate to a URL (handled by
//                 the browser-side chain runner via the status/SSE feed).
//
// Every step also honours timing fields:
//   - waitBeforeMs  pause before the step runs.
//   - waitAfterMs   settle time after the step (the "this payload needs to
//                   finish loading before the next" case). Legacy: delayMs.
//   - waitForPort / waitForPortTimeoutMs  (elf only) after sending, block until
//                   that port opens on the console — readiness instead of a
//                   fixed guess.
//
// One run at a time. Progress is emitted for the live log and the SSE feed.

import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { sendElf } from "./elfSender.js";
import { waitForPort } from "./portProbe.js";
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
        url: s.url || null,
        port: s.port ?? null,
        waitBeforeMs: s.waitBeforeMs ?? 0,
        waitAfterMs: s.waitAfterMs ?? s.delayMs ?? null,
        waitForPort: s.waitForPort ?? null,
        waitForPortTimeoutMs: s.waitForPortTimeoutMs ?? null,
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

      const notes = [];

      try {
        // 1. Wait-before (e.g. give the console a beat before the first send).
        const before = st.waitBeforeMs || 0;
        if (before > 0) {
          st.detail = `waiting ${before} ms before…`;
          this.emitProgress();
          await this.sleep(before);
          notes.push(`waited ${before} ms before`);
        }

        // 2. The step action.
        if (step.type === "elf") {
          const abs = this.resolveElf(step.file);
          const size = fs.statSync(abs).size;
          const port = chainCfg.elfPort || 9021;
          logger.hit("chain", `sending ELF ${step.file} (${size} B) -> ${ip}:${port}`);
          const r = await sendElf({
            host: ip,
            port,
            file: abs,
            lengthPrefixBytes: chainCfg.lengthPrefixBytes || 0,
            lengthEndian: chainCfg.lengthEndian || "LE",
          });
          notes.push(`${r.bytes} B sent`);
          logger.info("chain", `ELF ${step.file} sent (${r.bytes} B)`);

          // 2b. Optionally block until the payload is up and listening.
          if (st.waitForPort) {
            const to = st.waitForPortTimeoutMs ?? 20000;
            st.detail = `${notes.join(", ")} — waiting for port ${st.waitForPort} (≤${to} ms)…`;
            this.emitProgress();
            const pr = await waitForPort(ip, st.waitForPort, {
              timeoutMs: to,
              intervalMs: chainCfg.portProbeIntervalMs || 750,
            });
            if (pr.open) {
              notes.push(`port ${st.waitForPort} up after ${pr.elapsed} ms`);
            } else {
              throw new Error(`port ${st.waitForPort} did not open within ${to} ms`);
            }
          }
          st.status = "done";
        } else if (step.type === "delay") {
          const ms = st.waitAfterMs ?? 1000;
          st.detail = `waiting ${ms} ms…`;
          this.emitProgress();
          await this.sleep(ms);
          notes.push(`waited ${ms} ms`);
          st.status = "done";
        } else if (step.type === "wait-port") {
          const port = step.port;
          const to = st.waitForPortTimeoutMs ?? step.timeoutMs ?? 20000;
          if (!port) throw new Error("wait-port step has no port");
          st.detail = `waiting for port ${port} (≤${to} ms)…`;
          this.emitProgress();
          const pr = await waitForPort(ip, port, {
            timeoutMs: to,
            intervalMs: chainCfg.portProbeIntervalMs || 750,
          });
          if (!pr.open) throw new Error(`port ${port} did not open within ${to} ms`);
          notes.push(`port ${port} up after ${pr.elapsed} ms`);
          st.status = "done";
        } else if (step.type === "redirect") {
          this.state.redirectUrl = step.url;
          notes.push(`redirect -> ${step.url}`);
          logger.info("chain", `redirect requested -> ${step.url}`);
          st.status = "done";
        } else {
          st.status = "skipped";
          notes.push(`unknown step type '${step.type}'`);
          logger.warn("chain", `unknown step type '${step.type}'`);
        }

        // 3. Wait-after / settle (the "payload takes time to load" case).
        let after = st.waitAfterMs;
        if (after == null && step.type === "elf" && i < steps.length - 1) {
          after = chainCfg.interPayloadDelayMs ?? 1500;
        }
        // For a delay step, waitAfterMs IS the wait (already done above).
        if (step.type !== "delay" && after > 0) {
          st.detail = `${notes.join(", ")} — settling ${after} ms…`;
          this.emitProgress();
          await this.sleep(after);
          notes.push(`settled ${after} ms`);
        }

        st.detail = notes.join(", ") || null;
      } catch (e) {
        st.status = "error";
        st.detail = [...notes, e.message].join(", ");
        this.state.lastError = e.message;
        logger.error("chain", `step ${i} (${step.type}) failed: ${e.message}`);
        if (chainCfg.stopOnError !== false) {
          this.state.running = false;
          this.state.finishedAt = Date.now();
          this.state.currentIndex = -1;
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
