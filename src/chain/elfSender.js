// Send an ELF payload to a running PS5 ELF loader over TCP.
//
// After the WebKit + kernel exploit ("the jb") runs, the common PS5 homebrew
// flow leaves an ELF loader listening on the console (default tcp/9021). A
// host then pushes ELF binaries to it. This module performs one such push.
//
// Most loaders (e.g. ps5-payload-dev elfldr) read the ELF straight from the
// socket until EOF, so the default wire format is "raw stream, then close".
// Some loaders expect a length prefix first; set `lengthPrefixBytes` for that.

import net from "node:net";
import fs from "node:fs";

/**
 * @param {Object}  opts
 * @param {string}  opts.host             console IP
 * @param {number}  opts.port             ELF loader port (default 9021)
 * @param {string}  opts.file             absolute path to the ELF
 * @param {number} [opts.lengthPrefixBytes=0]  0=none, or 4 for a 32-bit size
 * @param {"BE"|"LE"} [opts.lengthEndian="LE"]
 * @param {number} [opts.connectTimeoutMs=8000]
 * @param {number} [opts.sendTimeoutMs=30000]
 * @returns {Promise<{bytes:number}>}
 */
export function sendElf(opts) {
  const {
    host,
    port = 9021,
    file,
    lengthPrefixBytes = 0,
    lengthEndian = "LE",
    connectTimeoutMs = 8000,
    sendTimeoutMs = 30000,
  } = opts;

  return new Promise((resolve, reject) => {
    let data;
    try {
      data = fs.readFileSync(file);
    } catch (e) {
      return reject(new Error(`cannot read ELF '${file}': ${e.message}`));
    }
    if (data.length < 4 || data[0] !== 0x7f || data[1] !== 0x45) {
      // 0x7f 'E' 'L' 'F' — warn but still send; some payloads are self-wrapped.
    }

    const socket = new net.Socket();
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      err ? reject(err) : resolve(val);
    };

    const connectTimer = setTimeout(
      () => done(new Error(`connect timeout to ${host}:${port}`)),
      connectTimeoutMs
    );

    socket.setTimeout(sendTimeoutMs, () =>
      done(new Error(`send timeout to ${host}:${port}`))
    );

    socket.once("error", (e) => {
      clearTimeout(connectTimer);
      done(new Error(`socket error to ${host}:${port}: ${e.message}`));
    });

    socket.connect(port, host, () => {
      clearTimeout(connectTimer);

      const writeBody = () => {
        socket.end(data, () => {
          // Give the loader a moment to drain before we resolve.
        });
      };

      if (lengthPrefixBytes === 4) {
        const prefix = Buffer.alloc(4);
        if (lengthEndian === "BE") prefix.writeUInt32BE(data.length);
        else prefix.writeUInt32LE(data.length);
        socket.write(prefix, writeBody);
      } else {
        writeBody();
      }
    });

    // Resolve once the socket fully closes (loader got everything).
    socket.once("close", () => {
      clearTimeout(connectTimer);
      done(null, { bytes: data.length });
    });
  });
}
