// TCP readiness probe: wait until a payload that was just pushed has actually
// come up and is listening on a port, instead of guessing with a fixed delay.

import net from "node:net";

/** Try a single TCP connect. Resolves true if it connects, false otherwise. */
export function probePort(host, port, perAttemptTimeoutMs = 1000) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const fin = (ok) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(perAttemptTimeoutMs, () => fin(false));
    s.once("error", () => fin(false));
    s.connect(port, host, () => fin(true));
  });
}

/**
 * Poll `host:port` until it accepts a connection or `timeoutMs` elapses.
 * @returns {Promise<{open:boolean, elapsed:number}>}
 */
export async function waitForPort(
  host,
  port,
  { timeoutMs = 20000, intervalMs = 750, perAttemptTimeoutMs = 1000 } = {}
) {
  const start = Date.now();
  // Always make at least one attempt even if timeoutMs is tiny.
  do {
    if (await probePort(host, port, perAttemptTimeoutMs)) {
      return { open: true, elapsed: Date.now() - start };
    }
    if (Date.now() - start >= timeoutMs) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  } while (Date.now() - start < timeoutMs);
  return { open: false, elapsed: Date.now() - start };
}
