// Forwarding DNS server with selective override.
//
// - Queries whose name matches the configured override list (or every A/AAAA
//   query in "catchall" mode) are answered with the server's own LAN IP, so
//   the console's WebKit browser loads our payload host.
// - Every other query is forwarded verbatim to an upstream resolver and the
//   reply is relayed back, so the console keeps normal internet access and
//   passes its connection test.

import dgram from "node:dgram";
import {
  parseQuery,
  buildOverrideResponse,
  buildServfail,
  buildNxdomain,
  typeName,
  TYPE,
} from "./packet.js";
import { logger } from "../util/logger.js";

function hostMatches(name, patterns) {
  for (const raw of patterns) {
    const p = String(raw).trim().toLowerCase().replace(/\.$/, "");
    if (!p) continue;
    if (p.startsWith("*.")) {
      const base = p.slice(2);
      if (name === base || name.endsWith("." + base)) return true;
    } else if (name === p || name.endsWith("." + p)) {
      return true;
    }
  }
  return false;
}

export class DnsServer {
  constructor(configStore) {
    this.configStore = configStore;
    this.socket = null;
    this.stats = { queries: 0, overridden: 0, blocked: 0, forwarded: 0, failed: 0 };
  }

  get cfg() {
    return this.configStore.get();
  }

  start() {
    const { dns } = this.cfg;
    if (!dns.enabled) {
      logger.info("dns", "DNS server disabled in config");
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket("udp4");
      this.socket = sock;

      sock.on("error", (err) => {
        logger.error("dns", `socket error: ${err.message}`);
        if (err.code === "EACCES") {
          logger.error(
            "dns",
            "Port 53 needs privileges. Run ./scripts/setup-ports.sh once, or set a cap: sudo setcap 'cap_net_bind_service=+ep' $(readlink -f $(command -v node))"
          );
        } else if (err.code === "EADDRINUSE") {
          logger.error(
            "dns",
            `${dns.host}:${dns.port} is already in use — another DNS resolver holds it. ` +
              "systemd-resolved (127.0.0.53) and dnsmasq are the usual culprits. " +
              "Either bind this server to your LAN IP so it can coexist (SHJB_HOST=<lan-ip>, " +
              "or dns.host in config), or free the port (systemd-resolved: set DNSStubListener=no; " +
              "dnsmasq: stop it or set dns.enabled=false and let it do the override). " +
              "See 'Freeing udp/53' in the README."
          );
        }
        reject(err);
      });

      sock.on("message", (msg, rinfo) => this.handle(msg, rinfo));

      sock.on("listening", () => {
        const a = sock.address();
        logger.info(
          "dns",
          `listening on ${a.address}:${a.port} — mode=${dns.mode}, target=${dns.targetIp}`
        );
        resolve();
      });

      sock.bind(dns.port, dns.host);
    });
  }

  handle(msg, rinfo) {
    this.stats.queries++;
    const query = parseQuery(msg);
    if (!query) {
      // Not a parseable query — just forward it and hope upstream copes.
      return this.forward(msg, rinfo, null);
    }

    const { dns } = this.cfg;
    const isAddrType =
      query.qtype === TYPE.A ||
      query.qtype === TYPE.AAAA ||
      query.qtype === TYPE.ANY;

    const override =
      isAddrType &&
      (dns.mode === "catchall" || hostMatches(query.name, dns.overrideHosts));

    if (override) {
      try {
        const resp = buildOverrideResponse(
          msg,
          query,
          dns.targetIp,
          dns.ttl
        );
        this.send(resp, rinfo);
        this.stats.overridden++;
        logger.hit("dns", `override ${query.name} ${typeName(query.qtype)} -> ${dns.targetIp}`, {
          client: rinfo.address,
          name: query.name,
          qtype: typeName(query.qtype),
        });
        return;
      } catch (err) {
        logger.error("dns", `failed to build override for ${query.name}: ${err.message}`);
        // fall through to forwarding
      }
    }

    // Blocked names (e.g. system-update download servers) are answered with
    // NXDOMAIN instead of being forwarded, so the console cannot reach them.
    const blocked =
      isAddrType &&
      dns.mode !== "catchall" &&
      hostMatches(query.name, dns.blockHosts || []);

    if (blocked) {
      try {
        this.send(buildNxdomain(msg, query), rinfo);
        this.stats.blocked++;
        logger.hit("dns", `block ${query.name} ${typeName(query.qtype)} -> NXDOMAIN`, {
          client: rinfo.address,
          name: query.name,
          qtype: typeName(query.qtype),
        });
        return;
      } catch (err) {
        logger.error("dns", `failed to build block for ${query.name}: ${err.message}`);
        // fall through to forwarding
      }
    }

    this.forward(msg, rinfo, query);
  }

  forward(msg, rinfo, query) {
    const { dns } = this.cfg;
    const upstreams = dns.upstream.length ? dns.upstream : ["1.1.1.1"];
    let idx = 0;

    const tryNext = () => {
      if (idx >= upstreams.length) {
        this.stats.failed++;
        if (query) this.send(buildServfail(msg, query), rinfo);
        return;
      }
      const server = upstreams[idx++];
      const up = dgram.createSocket("udp4");
      let done = false;

      const finish = (buf) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          up.close();
        } catch {}
        if (buf) {
          this.send(buf, rinfo);
          this.stats.forwarded++;
        } else {
          tryNext();
        }
      };

      const timer = setTimeout(() => finish(null), dns.upstreamTimeoutMs);

      up.on("message", (reply) => finish(reply));
      up.on("error", () => finish(null));

      up.send(msg, dns.upstreamPort || 53, server, (err) => {
        if (err) finish(null);
      });
    };

    tryNext();
  }

  send(buf, rinfo) {
    if (!this.socket) return;
    this.socket.send(buf, rinfo.port, rinfo.address, (err) => {
      if (err) logger.error("dns", `reply send failed: ${err.message}`);
    });
  }

  async restart() {
    await this.stop();
    await this.start();
  }

  stop() {
    return new Promise((resolve) => {
      if (!this.socket) return resolve();
      const s = this.socket;
      this.socket = null;
      try {
        s.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}
