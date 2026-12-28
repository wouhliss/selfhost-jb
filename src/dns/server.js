// Forwarding DNS server with selective override and bulletproof blocking.
//
// - Queries whose name matches the override list (or every query in
//   "catchall" mode) are answered with the server's own LAN IP, so the console
//   reaches our payload host.
// - Queries whose name matches the block list are answered with NXDOMAIN for
//   EVERY query type (A, AAAA, HTTPS, SVCB, TXT, ...), in every mode, on both
//   UDP and TCP, and are never sent upstream.
// - Upstream answers are inspected as a safety net: if a non-blocked name
//   resolves via CNAME/DNAME/HTTPS/SVCB to a blocked host, the answer is
//   replaced with NXDOMAIN too.
// - Everything else is forwarded verbatim to an upstream resolver and the
//   reply is relayed back, so the console keeps normal internet access.
// - Precedence: overrideHosts > blockHosts > catchall > upstream.

import dgram from "node:dgram";
import net from "node:net";
import {
  parseQuery,
  buildOverrideResponse,
  buildServfail,
  buildNxdomain,
  buildFormerr,
  responseReferencesBlocked,
  typeName,
} from "./packet.js";
import { compileMatcher } from "./hostMatcher.js";
import { logger } from "../util/logger.js";
import { lanAddresses } from "../util/net.js";

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function clampTtl(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 60;
}

function isWildcardHost(host) {
  return !host || host === "0.0.0.0" || host === "::" || host === "::0";
}

function isUsableBindHost(host) {
  return (
    typeof host === "string" &&
    host.length > 0 &&
    net.isIP(host) !== 0 &&
    !isWildcardHost(host)
  );
}

export class DnsServer {
  constructor(configStore) {
    this.configStore = configStore;
    this.udpSocket = null;
    this.socket = null; // alias kept for compatibility
    this.tcpServer = null;
    this.tcpSockets = new Set();
    this._stopping = false;
    this.stats = {
      queries: 0,
      overridden: 0,
      blocked: 0,
      forwarded: 0,
      failed: 0,
      tcp: 0,
    };
    this._matcherCache = {
      overrideSrc: null,
      blockSrc: null,
      override: null,
      block: null,
    };
  }

  get cfg() {
    return this.configStore.get();
  }

  matchers() {
    const dns = this.cfg?.dns || {};
    const overrideHosts = asArray(dns.overrideHosts);
    const blockHosts = asArray(dns.blockHosts);
    const cache = this._matcherCache;
    if (cache.overrideSrc !== overrideHosts) {
      cache.override = compileMatcher(overrideHosts);
      cache.overrideSrc = overrideHosts;
    }
    if (cache.blockSrc !== blockHosts) {
      cache.block = compileMatcher(blockHosts);
      cache.blockSrc = blockHosts;
    }
    return { override: cache.override, block: cache.block };
  }

  async start() {
    const dns = this.cfg?.dns || {};
    if (!dns.enabled) {
      logger.info("dns", "DNS server disabled in config");
      return;
    }
    if (this.udpSocket) return;

    let host = dns.host || "0.0.0.0";
    const requestedPort = Number(dns.port);
    if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
      throw new Error(`invalid DNS port: ${dns.port}`);
    }

    this._stopping = false;

    // UDP is the primary transport. If binding the wildcard address fails
    // because another resolver (systemd-resolved/dnsmasq) holds the port,
    // automatically retry on this server's LAN/target IP — the address the
    // console is configured to use anyway — so the two can coexist.
    let udp;
    try {
      udp = await this.bindUdp(host, requestedPort);
    } catch (err) {
      let fallback = null;
      if (err?.code === "EADDRINUSE" && isWildcardHost(host)) {
        if (isUsableBindHost(dns.targetIp)) fallback = dns.targetIp;
        else if (isUsableBindHost(lanAddresses().primary)) fallback = lanAddresses().primary;
      }
      if (!fallback) {
        this.logBindFailure(host, requestedPort, err);
        throw err;
      }
      logger.info(
        "dns",
        `${host}:${requestedPort} is already in use — binding only to ${fallback}:${requestedPort} (the console's DNS IP) so it can coexist with the other resolver`
      );
      try {
        udp = await this.bindUdp(fallback, requestedPort);
        host = fallback;
      } catch (err2) {
        this.logBindFailure(fallback, requestedPort, err2);
        throw err2;
      }
    }
    const { port } = udp;

    // TCP is required for full DNS compliance (truncated/large queries and
    // clients that prefer TCP). Degrade gracefully if only TCP is unavailable.
    try {
      await this.bindTcp(host, port);
    } catch (err) {
      logger.error("dns", `TCP listener failed on ${host}:${port}: ${err.message}`);
    }

    logger.info(
      "dns",
      `listening on ${host}:${port} (UDP${this.tcpServer ? "+TCP" : " only"}) — mode=${dns.mode}, target=${dns.targetIp}`
    );
  }

  logBindFailure(host, port, err) {
    if (err?.code === "EACCES") {
      logger.error(
        "dns",
        "Port 53 needs privileges. Run ./scripts/setup-ports.sh once, or set a cap: sudo setcap 'cap_net_bind_service=+ep' $(readlink -f $(command -v node))"
      );
    } else if (err?.code === "EADDRINUSE") {
      logger.error(
        "dns",
        `${host}:${port} is already in use — another DNS resolver holds it. ` +
          "systemd-resolved (127.0.0.53) and dnsmasq are the usual culprits. " +
          "Either bind this server to your LAN IP so it can coexist (SHJB_HOST=<lan-ip>, " +
          "or dns.host in config), or free the port (systemd-resolved: set DNSStubListener=no; " +
          "dnsmasq: stop it or set dns.enabled=false and let it do the override). " +
          "See 'Freeing udp/53' in the README."
      );
    } else {
      logger.error("dns", `failed to bind ${host}:${port}: ${err.message}`);
    }
  }

  bindUdp(host, port) {
    return new Promise((resolve, reject) => {
      const type = host.includes(":") ? "udp6" : "udp4";
      let sock;
      try {
        sock = dgram.createSocket(type);
      } catch (err) {
        return reject(err);
      }

      let listening = false;
      let rejected = false;

      sock.on("error", (err) => {
        if (!listening) {
          if (rejected) return;
          rejected = true;
          try {
            sock.close();
          } catch {}
          reject(err);
        } else {
          logger.error("dns", `UDP socket error: ${err.message}`);
        }
      });

      sock.on("message", (msg, rinfo) => {
        try {
          this.handleUdp(sock, msg, rinfo);
        } catch (err) {
          logger.error("dns", `UDP message handler error: ${err.message}`);
        }
      });

      try {
        sock.bind(port, host, () => {
          listening = true;
          this.udpSocket = sock;
          this.socket = sock;
          const addr = sock.address();
          resolve({ port: addr.port });
        });
      } catch (err) {
        if (!rejected) {
          rejected = true;
          try {
            sock.close();
          } catch {}
          reject(err);
        }
      }
    });
  }

  bindTcp(host, port) {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        if (this._stopping) {
          try {
            socket.destroy();
          } catch {}
          return;
        }
        this.handleTcpConnection(socket);
      });

      let listening = false;
      let rejected = false;
      server.on("error", (err) => {
        if (err?.code === "EACCES") {
          logger.error(
            "dns",
            "TCP port 53 needs privileges. Run with sudo, or grant the capability: sudo ./scripts/setup-ports.sh"
          );
        }
        if (!listening) {
          if (rejected) return;
          rejected = true;
          try {
            server.close();
          } catch {}
          reject(err);
        } else {
          logger.error("dns", `TCP server error: ${err.message}`);
        }
      });

      try {
        server.listen(port, host, () => {
          listening = true;
          this.tcpServer = server;
          resolve();
        });
      } catch (err) {
        if (!rejected) {
          rejected = true;
          try {
            server.close();
          } catch {}
          reject(err);
        }
      }
    });
  }

  handleUdp(sock, msg, rinfo) {
    this.processQuery(msg, rinfo, (resp) => {
      if (!resp) return;
      try {
        sock.send(resp, rinfo.port, rinfo.address, (err) => {
          if (err) logger.error("dns", `reply send failed: ${err.message}`);
        });
      } catch (err) {
        logger.error("dns", `reply send failed: ${err.message}`);
      }
    });
  }

  handleTcpConnection(socket) {
    this.tcpSockets.add(socket);
    socket.setTimeout(30000, () => {
      try {
        socket.destroy();
      } catch {}
    });
    socket.on("close", () => this.tcpSockets.delete(socket));
    socket.on("error", (err) => {
      logger.error("dns", `TCP client error: ${err.message}`);
      try {
        socket.destroy();
      } catch {}
    });

    let buf = Buffer.alloc(0);
    let chain = Promise.resolve();

    socket.on("data", (chunk) => {
      try {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        if (buf.length > 131072) {
          socket.destroy();
          return;
        }
        while (buf.length >= 2) {
          const len = buf.readUInt16BE(0);
          if (len === 0) {
            socket.destroy();
            return;
          }
          if (buf.length < 2 + len) break;
          const msg = Buffer.from(buf.subarray(2, 2 + len));
          buf = buf.subarray(2 + len);
          const rinfo = {
            address: socket.remoteAddress,
            port: socket.remotePort,
            family: socket.remoteFamily,
            size: msg.length,
          };
          this.stats.tcp++;
          chain = chain
            .then(() => this.respondTcp(socket, msg, rinfo))
            .catch((err) => {
              logger.error("dns", `TCP query error: ${err.message}`);
            });
        }
      } catch (err) {
        logger.error("dns", `TCP framing error: ${err.message}`);
        try {
          socket.destroy();
        } catch {}
      }
    });
  }

  respondTcp(socket, msg, rinfo) {
    return new Promise((resolve) => {
      if (socket.destroyed || !socket.writable) {
        resolve();
        return;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      this.processQuery(msg, rinfo, (resp) => {
        if (!resp || socket.destroyed || !socket.writable) {
          finish();
          return;
        }
        try {
          const hdr = Buffer.alloc(2);
          hdr.writeUInt16BE(resp.length, 0);
          socket.write(Buffer.concat([hdr, resp]), () => finish());
        } catch {
          finish();
        }
      });
    });
  }

  processQuery(msg, rinfo, respond) {
    this.stats.queries++;
    let replied = false;
    const reply = (buf) => {
      if (replied || !buf) return;
      replied = true;
      try {
        respond(buf);
      } catch (err) {
        logger.error("dns", `reply failed: ${err.message}`);
      }
    };

    try {
      this.resolveQuery(msg, rinfo, reply);
    } catch (err) {
      logger.error("dns", `query handler error: ${err.message}`);
      try {
        const query = parseQuery(msg);
        if (query) reply(buildServfail(msg, query));
        else {
          const f = buildFormerr(msg);
          if (f) reply(f);
        }
      } catch {}
    }
  }

  resolveQuery(msg, rinfo, reply) {
    const query = parseQuery(msg);
    if (!query) {
      // Malformed / non-query: never forward it upstream. Answer queries with
      // FORMERR, silently drop responses and unparseable garbage.
      if (
        msg &&
        msg.length >= 12 &&
        (msg.readUInt16BE(2) & 0x8000) === 0
      ) {
        const f = buildFormerr(msg);
        if (f) reply(f);
      }
      return;
    }

    const dns = this.cfg?.dns || {};
    const { override, block } = this.matchers();
    const name = query.name;
    const qtype = typeName(query.qtype);

    // 1. Explicit overrides always win (e.g. the PS5 User's Guide host).
    if (override(name)) {
      try {
        const resp = buildOverrideResponse(msg, query, dns.targetIp, clampTtl(dns.ttl));
        reply(resp);
        this.stats.overridden++;
        logger.hit("dns", `override ${name} ${qtype} -> ${dns.targetIp}`, {
          client: rinfo?.address,
          name,
          qtype,
        });
        return;
      } catch (err) {
        logger.error("dns", `failed to build override for ${name}: ${err.message}`);
        // Fall through: a blocked name is still blocked below.
      }
    }

    // 2. Block list — every query type, every qclass, every mode (including
    //    catchall). Answered locally with NXDOMAIN and never forwarded.
    if (block(name)) {
      try {
        reply(buildNxdomain(msg, query));
        this.stats.blocked++;
        logger.hit("dns", `block ${name} ${qtype} -> NXDOMAIN`, {
          client: rinfo?.address,
          name,
          qtype,
        });
      } catch (err) {
        logger.error("dns", `failed to build block for ${name}: ${err.message}`);
        // Fail closed: SERVFAIL, never forward a blocked name.
        try {
          reply(buildServfail(msg, query));
        } catch {}
      }
      return;
    }

    // 3. Catchall: resolve everything else to this server.
    if (dns.mode === "catchall") {
      try {
        const resp = buildOverrideResponse(msg, query, dns.targetIp, clampTtl(dns.ttl));
        reply(resp);
        this.stats.overridden++;
        logger.hit("dns", `override ${name} ${qtype} -> ${dns.targetIp} (catchall)`, {
          client: rinfo?.address,
          name,
          qtype,
        });
      } catch (err) {
        logger.error("dns", `failed to build catchall override for ${name}: ${err.message}`);
        // Fail closed in catchall mode: do not leak to upstream.
        try {
          reply(buildServfail(msg, query));
        } catch {}
      }
      return;
    }

    // 4. Everything else is forwarded upstream.
    this.forward(msg, query, rinfo, reply, block);
  }

  forward(msg, query, rinfo, reply, isBlocked) {
    const dns = this.cfg?.dns || {};
    const configured = asArray(dns.upstream)
      .map((s) => String(s ?? "").trim())
      .filter(Boolean);
    const upstreams = configured.length ? configured : ["1.1.1.1"];

    const upstreamPort = Number(dns.upstreamPort);
    const port =
      Number.isInteger(upstreamPort) && upstreamPort > 0 && upstreamPort <= 65535
        ? upstreamPort
        : 53;
    const rawTimeout = Number(dns.upstreamTimeoutMs);
    const timeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 4000;

    let idx = 0;
    let finished = false;

    const failAll = () => {
      if (finished) return;
      finished = true;
      this.stats.failed++;
      try {
        reply(buildServfail(msg, query));
      } catch {}
    };

    const tryNext = async () => {
      if (finished) return;
      if (idx >= upstreams.length) {
        failAll();
        return;
      }
      const server = upstreams[idx++];
      const upstreamReply = await this.queryUpstream(server, port, msg, timeoutMs);
      if (finished) return;
      if (!upstreamReply) {
        await tryNext();
        return;
      }

      // Safety net: inspect the upstream answer for any reference to a
      // blocked host (CNAME/DNAME chains, HTTPS/SVCB targets, record owners).
      if (typeof isBlocked === "function" && responseReferencesBlocked(upstreamReply, isBlocked)) {
        finished = true;
        this.stats.blocked++;
        logger.hit(
          "dns",
          `block ${query.name} ${typeName(query.qtype)} -> NXDOMAIN (upstream answer referenced a blocked host)`,
          { client: rinfo?.address, name: query.name, qtype: typeName(query.qtype) }
        );
        try {
          reply(buildNxdomain(msg, query));
        } catch {}
        return;
      }

      finished = true;
      this.stats.forwarded++;
      reply(upstreamReply);
    };

    tryNext().catch((err) => {
      logger.error("dns", `forward error: ${err.message}`);
      failAll();
    });
  }

  async queryUpstream(server, port, msg, timeoutMs) {
    let reply = await this.queryUdp(server, port, msg, timeoutMs);
    if (reply && reply.length >= 4 && (reply.readUInt16BE(2) & 0x0200) !== 0) {
      // Truncated UDP answer: retry the same upstream over TCP.
      reply = await this.queryTcp(server, port, msg, timeoutMs);
    }
    return reply;
  }

  queryUdp(server, port, msg, timeoutMs) {
    return new Promise((resolve) => {
      let sock;
      try {
        sock = dgram.createSocket(net.isIP(server) === 6 ? "udp6" : "udp4");
      } catch {
        resolve(null);
        return;
      }

      let done = false;
      let timer = null;
      const finish = (buf) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        try {
          sock.close();
        } catch {}
        resolve(buf || null);
      };

      const wantId = msg.length >= 2 ? msg.readUInt16BE(0) : null;
      timer = setTimeout(() => finish(null), timeoutMs);

      sock.on("message", (reply) => {
        if (!reply || reply.length < 12) return;
        if (wantId !== null && reply.readUInt16BE(0) !== wantId) return;
        if ((reply.readUInt16BE(2) & 0x8000) === 0) return;
        finish(reply);
      });
      sock.on("error", () => finish(null));

      try {
        sock.send(msg, port, server, (err) => {
          if (err) finish(null);
        });
      } catch {
        finish(null);
      }
    });
  }

  queryTcp(server, port, msg, timeoutMs) {
    return new Promise((resolve) => {
      if (msg.length > 65535) {
        resolve(null);
        return;
      }
      let socket = null;
      let done = false;
      let timer = null;
      let buf = Buffer.alloc(0);

      const finish = (reply) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        try {
          socket?.destroy();
        } catch {}
        resolve(reply || null);
      };

      timer = setTimeout(() => finish(null), timeoutMs);
      try {
        socket = net.createConnection({ host: server, port });
      } catch {
        finish(null);
        return;
      }

      const wantId = msg.length >= 2 ? msg.readUInt16BE(0) : null;
      socket.on("connect", () => {
        try {
          const hdr = Buffer.alloc(2);
          hdr.writeUInt16BE(msg.length, 0);
          socket.write(Buffer.concat([hdr, msg]));
        } catch {
          finish(null);
        }
      });
      socket.on("data", (chunk) => {
        try {
          buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
          if (buf.length > 131072) {
            finish(null);
            return;
          }
          if (buf.length < 2) return;
          const len = buf.readUInt16BE(0);
          if (buf.length < 2 + len) return;
          const reply = Buffer.from(buf.subarray(2, 2 + len));
          if (
            reply.length >= 12 &&
            (wantId === null || reply.readUInt16BE(0) === wantId) &&
            (reply.readUInt16BE(2) & 0x8000) !== 0
          ) {
            finish(reply);
          } else {
            finish(null);
          }
        } catch {
          finish(null);
        }
      });
      socket.on("error", () => finish(null));
      socket.on("close", () => finish(null));
    });
  }

  async restart() {
    await this.stop();
    await this.start();
  }

  async stop() {
    this._stopping = true;
    const udp = this.udpSocket;
    const tcp = this.tcpServer;
    this.udpSocket = null;
    this.socket = null;
    this.tcpServer = null;

    const sockets = [...this.tcpSockets];
    this.tcpSockets.clear();

    const closeUdp = new Promise((resolve) => {
      if (!udp) return resolve();
      try {
        udp.close(() => resolve());
      } catch {
        resolve();
      }
    });
    const closeTcp = new Promise((resolve) => {
      if (!tcp) return resolve();
      try {
        tcp.close(() => resolve());
      } catch {
        resolve();
      }
      for (const s of sockets) {
        try {
          s.destroy();
        } catch {}
      }
    });

    await Promise.allSettled([closeUdp, closeTcp]);
  }
}
