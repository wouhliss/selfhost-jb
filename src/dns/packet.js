// Minimal DNS message helpers.
//
// We only need to:
//   1. read the transaction id + the first question (name + type) so we can
//      decide whether to override or forward a query, and
//   2. build a response for the names we override (an A answer, or a NODATA
//      answer for AAAA so the client falls back to IPv4).
//
// Everything we do not override is relayed verbatim to an upstream resolver,
// so we never have to fully serialize arbitrary records ourselves.

export const TYPE = {
  A: 1,
  NS: 2,
  CNAME: 5,
  SOA: 6,
  PTR: 12,
  MX: 15,
  TXT: 16,
  AAAA: 28,
  SRV: 33,
  DNAME: 39,
  SVCB: 64,
  HTTPS: 65,
  ANY: 255,
};
export const CLASS_IN = 1;

/**
 * Read a DNS name starting at `offset`. Follows compression pointers.
 * Returns { name, nextOffset } where nextOffset is the byte after the name
 * in the *question/record stream* (i.e. it does not follow pointers for the
 * returned offset — it stops at the 2-byte pointer, as the wire format
 * requires).
 */
function readName(buf, offset) {
  const labels = [];
  let pos = offset;
  let nextOffset = -1;
  let jumps = 0;

  while (true) {
    if (pos >= buf.length) throw new Error("name overruns buffer");
    const len = buf[pos];

    if (len === 0) {
      pos += 1;
      if (nextOffset === -1) nextOffset = pos;
      break;
    }

    // Compression pointer: top two bits set.
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) throw new Error("bad compression pointer");
      const pointer = ((len & 0x3f) << 8) | buf[pos + 1];
      if (nextOffset === -1) nextOffset = pos + 2;
      pos = pointer;
      if (++jumps > 128) throw new Error("too many compression jumps");
      continue;
    }

    if ((len & 0xc0) !== 0) throw new Error("unknown label type");

    pos += 1;
    if (pos + len > buf.length) throw new Error("label overruns buffer");
    labels.push(buf.toString("ascii", pos, pos + len));
    pos += len;
  }

  return { name: labels.join(".").toLowerCase(), nextOffset };
}

/**
 * Parse the header and first question of a DNS message.
 * Returns null if the message is malformed or carries no question.
 */
export function parseQuery(buf) {
  if (buf.length < 12) return null;
  try {
    const id = buf.readUInt16BE(0);
    const flags = buf.readUInt16BE(2);
    const qdcount = buf.readUInt16BE(4);
    const isQuery = (flags & 0x8000) === 0;
    if (!isQuery || qdcount < 1) return null;

    const { name, nextOffset } = readName(buf, 12);
    if (nextOffset + 4 > buf.length) return null;
    const qtype = buf.readUInt16BE(nextOffset);
    const qclass = buf.readUInt16BE(nextOffset + 2);
    const questionEnd = nextOffset + 4;

    return { id, flags, name, qtype, qclass, questionEnd };
  } catch {
    return null;
  }
}

/**
 * Build an answer response for an overridden name.
 *
 * For an A query we return one A record pointing at `ipv4`.
 * For AAAA (and anything else) we return an authoritative-style NODATA
 * response (no answer, NOERROR) so the resolver falls back to the A record.
 */
export function buildOverrideResponse(reqBuf, query, ipv4, ttl) {
  // Response header + copied question.
  const head = Buffer.from(reqBuf.subarray(0, query.questionEnd));

  // Flags: QR=1, keep opcode/RD, RA=1, RCODE=0.
  const rd = query.flags & 0x0100;
  head.writeUInt16BE(0x8000 | rd | 0x0080, 2);
  head.writeUInt16BE(1, 4); // QDCOUNT = 1
  head.writeUInt16BE(0, 6); // ANCOUNT (set below)
  head.writeUInt16BE(0, 8); // NSCOUNT
  head.writeUInt16BE(0, 10); // ARCOUNT

  const answerA =
    query.qtype === TYPE.A || query.qtype === TYPE.ANY;

  if (!answerA) {
    // NODATA for AAAA / other types.
    return head;
  }

  const octets = ipv4.split(".").map((n) => parseInt(n, 10));
  if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
    throw new Error(`invalid override IPv4: ${ipv4}`);
  }

  const answer = Buffer.alloc(16);
  answer.writeUInt16BE(0xc00c, 0); // pointer to the question name
  answer.writeUInt16BE(TYPE.A, 2);
  answer.writeUInt16BE(CLASS_IN, 4);
  answer.writeUInt32BE(ttl >>> 0, 6);
  answer.writeUInt16BE(4, 10); // RDLENGTH
  answer[12] = octets[0];
  answer[13] = octets[1];
  answer[14] = octets[2];
  answer[15] = octets[3];

  head.writeUInt16BE(1, 6); // ANCOUNT = 1
  return Buffer.concat([head, answer]);
}

/** Build a SERVFAIL response for a given request (used when upstream fails). */
export function buildServfail(reqBuf, query) {
  const head = Buffer.from(reqBuf.subarray(0, query.questionEnd));
  const rd = query.flags & 0x0100;
  head.writeUInt16BE(0x8000 | rd | 0x0080 | 0x0002, 2); // RCODE=2 SERVFAIL
  head.writeUInt16BE(1, 4);
  head.writeUInt16BE(0, 6);
  head.writeUInt16BE(0, 8);
  head.writeUInt16BE(0, 10);
  return head;
}

/**
 * Build an NXDOMAIN response ("no such domain") for a given request. Used to
 * block a name: the resolver reports the name does not exist, so the console
 * cannot connect to it (e.g. system-update download servers).
 */
export function buildNxdomain(reqBuf, query) {
  const head = Buffer.from(reqBuf.subarray(0, query.questionEnd));
  const rd = query.flags & 0x0100;
  head.writeUInt16BE(0x8000 | rd | 0x0080 | 0x0003, 2); // RCODE=3 NXDOMAIN
  head.writeUInt16BE(1, 4); // QDCOUNT = 1
  head.writeUInt16BE(0, 6); // ANCOUNT
  head.writeUInt16BE(0, 8); // NSCOUNT
  head.writeUInt16BE(0, 10); // ARCOUNT
  return head;
}

/** Build a FORMERR response (used for malformed queries). */
export function buildFormerr(reqBuf) {
  if (!reqBuf || reqBuf.length < 12) return null;
  const head = Buffer.alloc(12);
  reqBuf.copy(head, 0, 0, 12);
  const rd = reqBuf.readUInt16BE(2) & 0x0100;
  head.writeUInt16BE(0x8000 | rd | 0x0080 | 0x0001, 2); // RCODE=1 FORMERR
  head.writeUInt16BE(0, 4); // QDCOUNT
  head.writeUInt16BE(0, 6); // ANCOUNT
  head.writeUInt16BE(0, 8); // NSCOUNT
  head.writeUInt16BE(0, 10); // ARCOUNT
  return head;
}

// Check a single RR's RDATA for embedded domain names that match a blocked
// host (CNAME/DNAME targets, HTTPS/SVCB targets, NS/MX/SRV/SOA names...).
function rdataReferencesBlocked(buf, type, rdata, rdlen, isBlocked) {
  const end = rdata + rdlen;
  const checkAt = (off) => {
    if (off < 0 || off >= end) return false;
    try {
      return isBlocked(readName(buf, off).name);
    } catch {
      return false;
    }
  };

  switch (type) {
    case TYPE.NS:
    case TYPE.CNAME:
    case TYPE.PTR:
    case TYPE.DNAME:
      return checkAt(rdata);
    case TYPE.MX:
      return checkAt(rdata + 2);
    case TYPE.SRV:
      return checkAt(rdata + 6);
    case TYPE.SOA: {
      if (checkAt(rdata)) return true;
      try {
        const mname = readName(buf, rdata);
        if (mname.nextOffset < end) return isBlocked(readName(buf, mname.nextOffset).name);
      } catch {}
      return false;
    }
    case TYPE.SVCB:
    case TYPE.HTTPS:
      return checkAt(rdata + 2);
    default:
      return false;
  }
}

/**
 * Scan an upstream DNS response for any reference to a blocked host (record
 * owner names, CNAME/DNAME chains, HTTPS/SVCB target names, etc.). Used so an
 * allowed name that aliases into a blocked domain can never resolve to an IP.
 */
export function responseReferencesBlocked(buf, isBlocked) {
  if (typeof isBlocked !== "function" || !buf || buf.length < 12) return false;
  try {
    const qdcount = buf.readUInt16BE(4);
    const total =
      buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
    let off = 12;

    for (let i = 0; i < qdcount; i++) {
      const q = readName(buf, off);
      off = q.nextOffset + 4;
      if (off > buf.length) return false;
    }

    for (let i = 0; i < total; i++) {
      const rr = readName(buf, off);
      if (isBlocked(rr.name)) return true;
      off = rr.nextOffset;
      if (off + 10 > buf.length) return false;
      const type = buf.readUInt16BE(off);
      const rdlen = buf.readUInt16BE(off + 8);
      const rdata = off + 10;
      if (rdata + rdlen > buf.length) return false;
      if (rdlen > 0 && rdataReferencesBlocked(buf, type, rdata, rdlen, isBlocked)) {
        return true;
      }
      off = rdata + rdlen;
    }
  } catch {
    // Malformed answer — never let it crash the resolver.
  }
  return false;
}

export function typeName(t) {
  for (const [k, v] of Object.entries(TYPE)) if (v === t) return k;
  return `TYPE${t}`;
}
