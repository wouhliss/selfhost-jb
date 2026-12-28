#!/usr/bin/env node
// selfhost-jb — private PS5 WebKit "User's Guide" override host + DNS blocker
// for PlayStation and Nintendo Switch 1/2 servers.
//
// Starts three services:
//   * DNS   (udp+tcp/53) — overrides the User's Guide host, blocks configured
//                          hosts for every query type, forwards the rest.
//   * Web   (tcp/443) — serves the active payload to the console over HTTPS.
//   * Admin (tcp/8053)— dashboard to configure everything and watch requests.

import { config } from "./util/config.js";
import { logger } from "./util/logger.js";
import { lanAddresses } from "./util/net.js";
import { DnsServer } from "./dns/server.js";
import { PayloadServer } from "./web/payloadServer.js";
import { AdminServer } from "./web/adminServer.js";

async function main() {
  const dnsServer = new DnsServer(config);
  const payloadServer = new PayloadServer(config);
  const adminServer = new AdminServer({
    configStore: config,
    dnsServer,
    payloadServer,
  });

  const cfg = config.get();
  const ip = cfg.dns.targetIp || lanAddresses().primary;

  logger.info("boot", "selfhost-jb starting");
  const cfgInfo = config.infoSnapshot();
  logger.info(
    "boot",
    `config: runtime ${cfgInfo.runtimeFile} ${
      cfgInfo.runtimeLoaded
        ? "loaded"
        : cfgInfo.runtimeError
          ? `IGNORED (${cfgInfo.runtimeError})`
          : "not present"
    }` +
      (cfgInfo.envOverrides.length
        ? `; env overrides: ${cfgInfo.envOverrides.join(", ")}`
        : "")
  );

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
  console.log(`│  Set console DNS to:  ${ip}`.padEnd(55) + "│");
  console.log("│  PS5: secondary blank/0.0.0.0 · Switch: same IP both".slice(0, 55).padEnd(55) + "│");
  console.log(`│  Admin dashboard:  http://${ip}:${cfg.admin.port}`.padEnd(55) + "│");
  console.log(`│  Override mode:    ${cfg.dns.mode}`.padEnd(55) + "│");
  console.log(`│  Overriding:       ${cfg.dns.overrideHosts.join(", ") || "(none)"}`.slice(0, 55).padEnd(55) + "│");
  const blockCount = (cfg.dns.blockHosts || []).length;
  console.log(`│  Blocking:         ${blockCount} host(s) -> NXDOMAIN`.slice(0, 55).padEnd(55) + "│");
  console.log(`└${line}┘\n`);
}

main().catch((err) => {
  console.error("fatal:", err);
  process.exit(1);
});
