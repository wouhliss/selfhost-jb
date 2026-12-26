#!/usr/bin/env node
// selfhost-jb — private PS5 WebKit "User's Guide" override host.
//
// Starts three services:
//   * DNS   (udp/53)  — overrides the User's Guide host, forwards the rest.
//   * Web   (tcp/443) — serves the active payload to the console over HTTPS.
//   * Admin (tcp/8053)— dashboard to configure everything and watch requests.

import { config } from "./util/config.js";
import { logger } from "./util/logger.js";
import { lanAddresses } from "./util/net.js";
import { DnsServer } from "./dns/server.js";
import { PayloadServer } from "./web/payloadServer.js";
import { AdminServer } from "./web/adminServer.js";
import { ChainOrchestrator } from "./chain/orchestrator.js";

async function main() {
  const orchestrator = new ChainOrchestrator(config);
  const dnsServer = new DnsServer(config);
  const payloadServer = new PayloadServer(config, orchestrator);
  const adminServer = new AdminServer({
    configStore: config,
    dnsServer,
    payloadServer,
    orchestrator,
  });

  const cfg = config.get();
  const ip = cfg.dns.targetIp || lanAddresses().primary;

  logger.info("boot", "selfhost-jb starting");

  // Start services independently so one failing (e.g. port 53 perms) does not
  // take down the admin dashboard, which reports the problem to the user.
  await settle("dns", () => dnsServer.start());
  await settle("web", () => payloadServer.start());
  await settle("admin", () => adminServer.start());

  printBanner(ip, cfg);

  const shutdown = async (sig) => {
    logger.info("boot", `received ${sig}, shutting down`);
    await Promise.allSettled([
      dnsServer.stop(),
      payloadServer.stop(),
      adminServer.stop(),
    ]);
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

async function settle(name, fn) {
  try {
    await fn();
  } catch (err) {
    logger.error("boot", `${name} failed to start: ${err.message}`);
  }
}

function printBanner(ip, cfg) {
  const line = "─".repeat(54);
  console.log(`\n┌${line}┐`);
  console.log("│  selfhost-jb is running".padEnd(55) + "│");
  console.log(`├${line}┤`);
  console.log(`│  On the console, set Primary DNS to:  ${ip}`.padEnd(55) + "│");
  console.log("│  (Secondary DNS can be left blank or 0.0.0.0)".padEnd(55) + "│");
  console.log(`│  Admin dashboard:  http://${ip}:${cfg.admin.port}`.padEnd(55) + "│");
  console.log(`│  Override mode:    ${cfg.dns.mode}`.padEnd(55) + "│");
  console.log(`│  Overriding:       ${cfg.dns.overrideHosts.join(", ") || "(none)"}`.slice(0, 55).padEnd(55) + "│");
  const blockCount = (cfg.dns.blockHosts || []).length;
  console.log(`│  Blocking:         ${blockCount} host(s) -> NXDOMAIN`.slice(0, 55).padEnd(55) + "│");
  const chainSteps = (cfg.chain?.steps || []).filter((s) => s.enabled !== false).length;
  console.log(`│  Payload chain:    ${chainSteps} step(s) after jb -> port ${cfg.chain?.elfPort ?? 9021}`.slice(0, 55).padEnd(55) + "│");
  console.log(`└${line}┘\n`);
}

main().catch((err) => {
  console.error("fatal:", err);
  process.exit(1);
});
