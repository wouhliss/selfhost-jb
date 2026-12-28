import test from "node:test";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import net from "node:net";
import fs from "node:fs";
import { DnsServer } from "../src/dns/server.js";
import { compileMatcher } from "../src/dns/hostMatcher.js";
import {
  BLOCK_PRESETS,
  PLAYSTATION_BLOCK_HOSTS,
  NINTENDO_BLOCK_HOSTS,
} from "../src/dns/blocklists.js";
import { parseQuery } from "../src/dns/packet.js";

// ---- tiny DNS wire helpers ----

function encodeName(name) {
  const parts = [];
  for (const label of name.replace(/\.+$/, "").split(".").filter(Boolean)) {
    const b = Buffer.from(label, "ascii");
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function buildQuery(name, qtype = 1, id = 0x1234) {
  const hdr = Buffer.alloc(12);
  hdr.writeUInt16BE(id, 0);
  hdr.writeUInt16BE(0x0100, 2); // RD
  hdr.writeUInt16BE(1, 4); // QDCOUNT
  const q = Buffer.alloc(4);
  q.writeUInt16BE(qtype, 0);
  q.writeUInt16BE(1, 2); // IN
  return Buffer.concat([hdr, encodeName(name), q]);
}

function buildReply(req, { rcode = 0, answers = [] } = {}) {
  const query = parseQuery(req);
  if (!query) return null;
  const head = Buffer.from(req.subarray(0, query.questionEnd));
  head.writeUInt16BE(0x8000 | (query.flags & 0x0100) | 0x0080 | rcode, 2);
  head.writeUInt16BE(1, 4);
  head.writeUInt16BE(answers.length, 6);
  head.writeUInt16BE(0, 8);
  head.writeUInt16BE(0, 10);
  return Buffer.concat([head, ...answers]);
}

function answerA(ipOctets) {
  const rr = Buffer.alloc(16);
  rr.writeUInt16BE(0xc00c, 0);
  rr.writeUInt16BE(1, 2); // A
  rr.writeUInt16BE(1, 4);
  rr.writeUInt32BE(60, 6);
  rr.writeUInt16BE(4, 10);
  for (let i = 0; i < 4; i++) rr[12 + i] = ipOctets[i];
  return rr;
}

function answerCname(target) {
  const name = encodeName(target);
  const rr = Buffer.alloc(12 + name.length);
  rr.writeUInt16BE(0xc00c, 0);
  rr.writeUInt16BE(5, 2); // CNAME
  rr.writeUInt16BE(1, 4);
  rr.writeUInt32BE(60, 6);
  rr.writeUInt16BE(name.length, 10);
  name.copy(rr, 12);
  return rr;
}

function answerSvcb(target) {
  const name = encodeName(target);
  const rr = Buffer.alloc(12 + 2 + name.length);
  rr.writeUInt16BE(0xc00c, 0);
  rr.writeUInt16BE(65, 2); // HTTPS
  rr.writeUInt16BE(1, 4);
  rr.writeUInt32BE(60, 6);
  rr.writeUInt16BE(2 + name.length, 10);
  rr.writeUInt16BE(1, 12); // priority
  name.copy(rr, 14);
  return rr;
}

function udpQuery(port, msg, timeoutMs = 1500, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket("udp4");
    let timer = setTimeout(() => {
      try {
        sock.close();
      } catch {}
      reject(new Error("udp query timed out"));
    }, timeoutMs);
    sock.on("message", (reply) => {
      clearTimeout(timer);
      try {
        sock.close();
      } catch {}
      resolve(reply);
    });
    sock.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    sock.send(msg, port, host);
  });
}

function tcpQuery(port, msg, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let buf = Buffer.alloc(0);
    let timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("tcp query timed out"));
    }, timeoutMs);
    socket.on("connect", () => {
      const hdr = Buffer.alloc(2);
      hdr.writeUInt16BE(msg.length, 0);
      socket.write(Buffer.concat([hdr, msg]));
    });
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 2) return;
      const len = buf.readUInt16BE(0);
      if (buf.length < 2 + len) return;
      clearTimeout(timer);
      const reply = Buffer.from(buf.subarray(2, 2 + len));
      socket.destroy();
      resolve(reply);
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function startMockUpstream(handler) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket("udp4");
    sock.on("error", reject);
    sock.on("message", (msg, rinfo) => {
      const reply = handler(msg);
      if (reply) sock.send(reply, rinfo.port, rinfo.address);
    });
    sock.bind(0, "127.0.0.1", () => {
      resolve({
        port: sock.address().port,
        close: () =>
          new Promise((r) => {
            try {
              sock.close(r);
            } catch {
              r();
            }
          }),
      });
    });
  });
}

function makeStore(dnsOverrides = {}) {
  const dns = {
    enabled: true,
    host: "127.0.0.1",
    port: 0,
    ttl: 60,
    upstream: ["127.0.0.1"],
    upstreamPort: 9,
    upstreamTimeoutMs: 150,
    mode: "selective",
    overrideHosts: ["manuals.playstation.net"],
    blockHosts: [...BLOCK_PRESETS.both.hosts],
    targetIp: "127.0.0.1",
    ...dnsOverrides,
  };
  return { get: () => ({ dns, payload: {}, admin: {}, chain: {} }) };
}

const rcode = (buf) => buf.readUInt16BE(2) & 0x0f;
const ancount = (buf) => buf.readUInt16BE(6);

// ---- tests ----

test("compileMatcher: suffix, wildcard, normalization, junk entries", () => {
  const m = compileMatcher([
    "Example.COM.",
    "*.foo.test",
    "nintendo.*",
    42,
    "",
    "http://bad/url",
    null,
  ]);
  assert.equal(m("example.com"), true);
  assert.equal(m("a.b.example.com"), true);
  assert.equal(m("notexample.com"), false);
  assert.equal(m("foo.test"), true);
  assert.equal(m("x.foo.test"), true);
  assert.equal(m("nintendo.com"), true);
  assert.equal(m("nintendo.co.jp"), true);
  assert.equal(m("foo.nintendo.co.jp"), true);
  assert.equal(m("nintendo.com.br"), true);
  assert.equal(m("nintendo-europe.com"), false);
  assert.equal(m("evilnintendo.com"), false);
  assert.equal(compileMatcher("not-an-array")("nintendo.com"), false);
});

test("Nintendo preset blocks Switch 1 + Switch 2 services and default config ships it", () => {
  const m = compileMatcher(NINTENDO_BLOCK_HOSTS);
  const mustBlock = [
    // Apexes / regional
    "nintendo.com",
    "nintendo.net",
    "nintendo.jp",
    "nintendo.co.jp",
    "nintendo.co.uk",
    "nintendo-europe.com",
    "nintendowifi.net",
    "nintendoswitch.com",
    "nintendoswitch.com.cn",
    "nintendoswitch.cn",
    "nintendo.de",
    "nintendo.com.br",
    "nintendo.co.kr",
    "nintendo.com.au",
    "nintendo.co.za",
    // Switch 1 services
    "e0.nintendo.net",
    "cdn.nintendo.net",
    "conntest.nintendowifi.net",
    "ctest.cdn.nintendo.net",
    "sun.hac.lp1.d4c.nintendo.net",
    "atumn.hac.lp1.d4c.nintendo.net",
    "aqua.hac.lp1.d4c.nintendo.net",
    "receive-lp1.dg.srv.nintendo.net",
    "api-lp1.znc.srv.nintendo.net",
    "accounts.nintendo.com",
    "cdn.accounts.nintendo.com",
    "e0d67c509fb203858ebcb2fe3f88c2aa.baas.nintendo.com",
    "lp1.nso.nintendo.net",
    // Switch 2 services
    "ctest.p01.ctest.srv.nintendo.net",
    "ctest-dl.p01.lp1.ctest.srv.nintendo.net",
    "api-ipv6.p01.lp1.ctest.srv.nintendo.net",
    "sun.p01.lp1.d4c.srv.nintendo.net",
    "atumn.p01.lp1.d4c.srv.nintendo.net",
    "aqua.p01.lp1.d4c.srv.nintendo.net",
    "receive.p01.lp1.dg.srv.nintendo.net",
    "receive.p01.lp1.er.srv.nintendo.net",
    "dragons.p01.lp1.dragons.nintendo.net",
    "lp1.nso.nintendo.net",
    "c-lp1.accounts.nintendo.com",
    // Third-party Nintendo buckets + DoH bypasses
    "nega-lp1-upload.s3.us-east-1.amazonaws.com",
    "scsi-upload-lp1.s3.us-west-2.amazonaws.com",
    "dns.google",
    "cloudflare-dns.com",
    "dns.quad9.net",
  ];
  for (const h of mustBlock) assert.equal(m(h), true, `expected blocked: ${h}`);
  assert.equal(m("playstation.com"), false);

  const ps = compileMatcher(PLAYSTATION_BLOCK_HOSTS);
  assert.equal(ps("manuals.playstation.net"), true);
  assert.equal(ps("nintendo.com"), false);

  const def = JSON.parse(
    fs.readFileSync(new URL("../config/default.json", import.meta.url), "utf8")
  );
  const defaults = new Set(def.dns.blockHosts);
  for (const h of [...PLAYSTATION_BLOCK_HOSTS, ...NINTENDO_BLOCK_HOSTS]) {
    assert.ok(defaults.has(h), `${h} missing from config/default.json blockHosts`);
  }
});

test("blocks every query type for Nintendo hosts over both UDP and TCP", async (t) => {
  const server = new DnsServer(makeStore());
  await server.start();
  t.after(() => server.stop());

  const port = server.udpSocket.address().port;
  assert.ok(server.tcpServer, "TCP DNS listener should be running");

  const names = [
    "nintendo.com",
    "nintendo.net",
    "nintendo.co.jp",
    "nintendo.com.br",
    "accounts.nintendo.com",
    "e0.nintendo.net",
    "ctest.p01.ctest.srv.nintendo.net",
    "sun.p01.lp1.d4c.srv.nintendo.net",
    "receive.p01.lp1.dg.srv.nintendo.net",
    "dragons.p01.lp1.dragons.nintendo.net",
    "nega-lp1-upload.s3.us-east-1.amazonaws.com",
  ];
  const qtypes = [1, 28, 65, 64, 16, 255, 5]; // A, AAAA, HTTPS, SVCB, TXT, ANY, CNAME
  let id = 0x1000;

  for (const name of names) {
    for (const qtype of qtypes) {
      const query = buildQuery(name, qtype, id++);
      const u = await udpQuery(port, query);
      assert.equal(u.readUInt16BE(0), query.readUInt16BE(0));
      assert.equal(rcode(u), 3, `UDP ${name} TYPE${qtype} should be NXDOMAIN`);
      assert.equal(ancount(u), 0);

      const tr = await tcpQuery(port, query);
      assert.equal(tr.readUInt16BE(0), query.readUInt16BE(0));
      assert.equal(rcode(tr), 3, `TCP ${name} TYPE${qtype} should be NXDOMAIN`);
      assert.equal(ancount(tr), 0);
    }
  }
  assert.ok(server.stats.blocked >= names.length * qtypes.length * 2);
});

test("overrides win, catchall still blocks Nintendo, and all types are intercepted", async (t) => {
  const selective = new DnsServer(makeStore());
  await selective.start();
  t.after(() => selective.stop());
  const sport = selective.udpSocket.address().port;

  const a = await udpQuery(sport, buildQuery("manuals.playstation.net", 1, 1));
  assert.equal(rcode(a), 0);
  assert.equal(ancount(a), 1);
  assert.deepEqual([...a.subarray(a.length - 4)], [127, 0, 0, 1]);

  const aaaa = await udpQuery(sport, buildQuery("manuals.playstation.net", 28, 2));
  assert.equal(rcode(aaaa), 0);
  assert.equal(ancount(aaaa), 0);

  const https = await udpQuery(sport, buildQuery("manuals.playstation.net", 65, 3));
  assert.equal(rcode(https), 0);
  assert.equal(ancount(https), 0);

  await selective.stop();

  const catchall = new DnsServer(makeStore({ mode: "catchall" }));
  await catchall.start();
  t.after(() => catchall.stop());
  const cport = catchall.udpSocket.address().port;

  // Blocking must still apply in catchall mode.
  const blocked = await udpQuery(cport, buildQuery("e0.nintendo.net", 1, 4));
  assert.equal(rcode(blocked), 3);
  assert.equal(ancount(blocked), 0);

  // Everything else resolves to this server.
  const otherA = await udpQuery(cport, buildQuery("example.org", 1, 5));
  assert.equal(rcode(otherA), 0);
  assert.equal(ancount(otherA), 1);
  assert.deepEqual([...otherA.subarray(otherA.length - 4)], [127, 0, 0, 1]);

  const otherAAAA = await udpQuery(cport, buildQuery("example.org", 28, 6));
  assert.equal(rcode(otherAAAA), 0);
  assert.equal(ancount(otherAAAA), 0);

  const otherHTTPS = await udpQuery(cport, buildQuery("example.org", 65, 7));
  assert.equal(rcode(otherHTTPS), 0);
  assert.equal(ancount(otherHTTPS), 0);
});

test("upstream answers referencing blocked hosts are filtered; normal forwarding works", async (t) => {
  const upstream = await startMockUpstream((msg) => {
    const q = parseQuery(msg);
    if (!q) return null;
    if (q.name === "alias.example") {
      return buildReply(msg, {
        answers: [answerCname("receive.p01.lp1.dg.srv.nintendo.net")],
      });
    }
    if (q.name === "alias2.example") {
      return buildReply(msg, {
        answers: [answerSvcb("accounts.nintendo.com")],
      });
    }
    if (q.name === "allowed.example") {
      return buildReply(msg, { answers: [answerA([127, 0, 0, 42])] });
    }
    return buildReply(msg, { rcode: 3 });
  });

  const server = new DnsServer(
    makeStore({ upstream: ["127.0.0.1"], upstreamPort: upstream.port })
  );
  await server.start();
  t.after(async () => {
    await server.stop();
    await upstream.close();
  });
  const port = server.udpSocket.address().port;

  const alias = await udpQuery(port, buildQuery("alias.example", 1, 10));
  assert.equal(rcode(alias), 3, "CNAME to blocked host must become NXDOMAIN");

  const alias2 = await udpQuery(port, buildQuery("alias2.example", 65, 11));
  assert.equal(rcode(alias2), 3, "HTTPS target to blocked host must become NXDOMAIN");

  const ok = await udpQuery(port, buildQuery("allowed.example", 1, 12));
  assert.equal(rcode(ok), 0);
  assert.equal(ancount(ok), 1);
  assert.deepEqual([...ok.subarray(ok.length - 4)], [127, 0, 0, 42]);
  assert.ok(server.stats.blocked >= 2);
  assert.ok(server.stats.forwarded >= 1);
});

test("dead upstreams, malformed packets, and TCP pipelining are handled safely", async (t) => {
  const silent = await startMockUpstream(() => null);

  const server = new DnsServer(
    makeStore({
      upstream: ["127.0.0.1"],
      upstreamPort: silent.port,
      upstreamTimeoutMs: 120,
    })
  );
  await server.start();
  t.after(async () => {
    await server.stop();
    await silent.close();
  });
  const port = server.udpSocket.address().port;

  // Malformed short packet: must not crash or leak upstream.
  await new Promise((resolve) => {
    const s = dgram.createSocket("udp4");
    s.send(Buffer.from([1, 2, 3]), port, "127.0.0.1", () => {
      s.close();
      resolve();
    });
  });

  // Header-only query (no question) gets FORMERR.
  const hdr = Buffer.alloc(12);
  hdr.writeUInt16BE(0x1234, 0);
  hdr.writeUInt16BE(0x0100, 2);
  const formerr = await udpQuery(port, hdr);
  assert.equal(rcode(formerr), 1);

  // Unanswered upstream -> SERVFAIL after timeout, server stays alive.
  const sf = await udpQuery(port, buildQuery("anything.example", 1, 55), 2000);
  assert.equal(rcode(sf), 2);

  // Still blocks after all of that.
  const blocked = await udpQuery(port, buildQuery("nintendo.net", 1, 56), 2000);
  assert.equal(rcode(blocked), 3);

  // Pipelined TCP queries are answered in order.
  await new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const q1 = buildQuery("manuals.playstation.net", 1, 0x1111);
    const q2 = buildQuery("nintendo.net", 1, 0x2222);
    const frames = [];
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("pipelined TCP query timed out"));
    }, 2500);
    socket.on("connect", () => {
      for (const q of [q1, q2]) {
        const len = Buffer.alloc(2);
        len.writeUInt16BE(q.length, 0);
        socket.write(Buffer.concat([len, q]));
      }
    });
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const len = buf.readUInt16BE(0);
        if (buf.length < 2 + len) break;
        frames.push(Buffer.from(buf.subarray(2, 2 + len)));
        buf = buf.subarray(2 + len);
      }
      if (frames.length === 2) {
        clearTimeout(timer);
        socket.destroy();
        try {
          assert.equal(frames[0].readUInt16BE(0), 0x1111);
          assert.equal(rcode(frames[0]), 0);
          assert.equal(frames[1].readUInt16BE(0), 0x2222);
          assert.equal(rcode(frames[1]), 3);
          resolve();
        } catch (err) {
          reject(err);
        }
      }
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
});

test("falls back to targetIp when wildcard bind conflicts with another resolver", async (t) => {
  const blocker = dgram.createSocket("udp4");
  await new Promise((resolve, reject) => {
    blocker.on("error", reject);
    blocker.bind(0, "127.0.0.1", resolve);
  });
  const blockedPort = blocker.address().port;
  t.after(
    () =>
      new Promise((resolve) => {
        try {
          blocker.close(resolve);
        } catch {
          resolve();
        }
      })
  );

  const server = new DnsServer(
    makeStore({ host: "0.0.0.0", port: blockedPort, targetIp: "127.0.0.2" })
  );
  await server.start();
  t.after(() => server.stop());

  const addr = server.udpSocket.address();
  assert.equal(addr.address, "127.0.0.2");
  assert.ok(server.tcpServer, "TCP listener should follow the fallback host");

  const reply = await udpQuery(addr.port, buildQuery("e0.nintendo.net", 1, 99), 1500, addr.address);
  assert.equal(rcode(reply), 3);
});
