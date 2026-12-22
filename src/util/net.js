// Network helpers: pick the LAN IPv4 the console should point its DNS at.

import os from "node:os";

/**
 * Return the most likely LAN IPv4 address of this machine, plus every
 * candidate so the admin UI can offer a chooser.
 */
export function lanAddresses() {
  const ifaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs || []) {
      if (a.family !== "IPv4" || a.internal) continue;
      candidates.push({ name, address: a.address });
    }
  }

  // Prefer common private LAN ranges, and non-virtual interface names.
  const score = ({ name, address }) => {
    let s = 0;
    if (/^192\.168\./.test(address)) s += 30;
    else if (/^10\./.test(address)) s += 25;
    else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) s += 20;
    if (/^(en|eth|wl|wlan|wlp|enp|eno)/i.test(name)) s += 10;
    if (/^(docker|veth|br-|virbr|vmnet|utun|tun|tap)/i.test(name)) s -= 40;
    return s;
  };

  candidates.sort((a, b) => score(b) - score(a));
  return {
    primary: candidates[0]?.address || "127.0.0.1",
    candidates,
  };
}
