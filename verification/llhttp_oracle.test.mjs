import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import { describe, it } from "node:test";
import zlib from "node:zlib";

function requestHttp1(port, method, path, { headers = {}, body = null, chunked = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          connection: "close",
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            raw,
            body: raw.toString("utf8"),
          });
        });
      }
    );
    req.on("error", reject);
    if (chunked && Array.isArray(body)) {
      for (const part of body) {
        req.write(part);
      }
    } else if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

function waitForListeningPort(proc) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for LISTENING line (stdout=${stdout}, stderr=${stderr})`));
    }, 10_000);

    proc.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      const match = stdout.match(/^LISTENING (\d+)\r?\n/m);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with code ${code} (stdout=${stdout}, stderr=${stderr})`));
    });
  });
}

function encodeClientWsFrame(opcode, payload, maskKey = Buffer.from([0x12, 0x34, 0x56, 0x78])) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const header = [];
  header.push(0x80 | opcode);
  if (buf.length < 126) {
    header.push(0x80 | buf.length);
  } else {
    header.push(0x80 | 126, (buf.length >> 8) & 0xff, buf.length & 0xff);
  }
  const masked = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i += 1) {
    masked[i] = buf[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([Buffer.from(header), maskKey, masked]);
}

function decodeServerWsFrames(buf) {
  const frames = [];
  let pos = 0;
  while (pos + 2 <= buf.length) {
    const opcode = buf[pos] & 0x0f;
    let len = buf[pos + 1] & 0x7f;
    pos += 2;
    if (len === 126) {
      len = buf.readUInt16BE(pos);
      pos += 2;
    }
    const payload = buf.subarray(pos, pos + len);
    pos += len;
    frames.push({ opcode, payload });
  }
  return frames;
}

describe("Plasma HTTP/1.1 real llhttp wire oracle", () => {
  it("serves JSON, 204, 422, UTF-8, SSE, NDJSON, chunked requests, binary echo, gzip, and ETag 304", async (t) => {
    const bin = process.env.PLASMA_HTTP1_BIN;
    if (!bin) {
      t.skip("PLASMA_HTTP1_BIN not set");
      return;
    }

    const proc = spawn(bin, ["--serve", "0"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = new Promise((resolve) => proc.once("exit", resolve));

    try {
      const port = await waitForListeningPort(proc);

      const health = await requestHttp1(port, "GET", "/health");
      assert.equal(health.status, 200);
      assert.deepEqual(JSON.parse(health.body), { status: "ok", server: "plasma.serve" });
      assert.equal(health.headers["x-content-type-options"], "nosniff");
      assert.equal(health.headers["x-frame-options"], "DENY");
      assert.ok(health.headers["x-request-id"]);

      const nc = await requestHttp1(port, "GET", "/no-content");
      assert.equal(nc.status, 204);
      assert.equal(nc.body, "");

      const invalidPayload = JSON.stringify({ name: "x", qty: 0 });
      const invalid = await requestHttp1(port, "POST", "/items", {
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(invalidPayload, "utf8")),
        },
        body: invalidPayload,
      });
      assert.equal(invalid.status, 422);
      const invalidJson = JSON.parse(invalid.body);
      assert.equal(invalidJson.detail.length, 2);
      assert.equal(invalidJson.detail[0].type, "string_too_short");
      assert.equal(invalidJson.detail[1].type, "greater_than_equal");

      const validPayload = JSON.stringify({ name: "héllo 🌍", qty: 3 });
      const created = await requestHttp1(port, "POST", "/items", {
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(validPayload, "utf8")),
        },
        body: validPayload,
      });
      assert.equal(created.status, 201);
      assert.deepEqual(JSON.parse(created.body), { id: 1, name: "héllo 🌍", qty: 3 });

      const sse = await requestHttp1(port, "GET", "/events");
      assert.equal(sse.status, 200);
      assert.equal(sse.headers["transfer-encoding"], "chunked");
      assert.match(sse.headers["content-type"] ?? "", /^text\/event-stream/);
      assert.match(sse.body, /retry: 1000\n\n/);
      assert.match(sse.body, /id: 1\nevent: tick\ndata: alpha\n\n/);
      assert.match(sse.body, /id: 2\nevent: tick\ndata: beta\n\n/);

      const ndjson = await requestHttp1(port, "GET", "/ndjson");
      assert.equal(ndjson.status, 200);
      assert.equal(ndjson.headers["transfer-encoding"], "chunked");
      const lines = ndjson.body.trim().split("\n").map((l) => JSON.parse(l));
      assert.deepEqual(lines, [
        { id: 1, name: "one", qty: 1 },
        { id: 2, name: "two", qty: 2 },
      ]);

      // Chunked HTTP/1.1 request upload (no Content-Length)
      const chunkedEcho = await requestHttp1(port, "POST", "/echo-bytes", {
        headers: {
          "content-type": "text/plain",
          "transfer-encoding": "chunked",
        },
        chunked: true,
        body: [Buffer.from("hello "), Buffer.from("chunked "), Buffer.from("world")],
      });
      assert.equal(chunkedEcho.status, 200);
      assert.equal(chunkedEcho.body, "hello chunked world");

      // Exact non-UTF-8 binary upload & download round-trip
      const rawBytes = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x89, 0x50, 0x4e, 0x47, 0x42]);
      const binEcho = await requestHttp1(port, "POST", "/echo-bytes", {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(rawBytes.length),
        },
        body: rawBytes,
      });
      assert.equal(binEcho.status, 200);
      assert.deepEqual(binEcho.raw, rawBytes);

      // Gzip compression decompressed by Node zlib + ETag issuance
      const gz = await requestHttp1(port, "GET", "/large", {
        headers: { "accept-encoding": "gzip" },
      });
      assert.equal(gz.status, 200);
      assert.equal(gz.headers["content-encoding"], "gzip");
      assert.match(gz.headers.vary ?? "", /Accept-Encoding/i);
      const etag = gz.headers.etag;
      assert.ok(etag);
      const inflated = zlib.gunzipSync(gz.raw).toString("utf8");
      assert.equal(inflated.length, 1600);
      assert.ok(inflated.startsWith("Plasma is a Blood-native web framework."));

      // Conditional ETag -> 304 Not Modified
      const notMod = await requestHttp1(port, "GET", "/large", {
        headers: { "if-none-match": etag },
      });
      assert.equal(notMod.status, 304);
      assert.equal(notMod.raw.length, 0);

      // Incremental binary chunked response decoded by Node llhttp
      const binStream = await requestHttp1(port, "GET", "/bin-stream");
      assert.equal(binStream.status, 200);
      assert.equal(binStream.headers["transfer-encoding"], "chunked");
      assert.deepEqual(binStream.raw, Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x42]));

      // Real Expect: 100-continue upload over loopback TCP
      const contRes = await new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1");
        let stage = 0;
        let buf = "";
        socket.on("connect", () => {
          socket.write(
            "POST /echo-bytes HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 5\r\nExpect: 100-continue\r\nConnection: close\r\n\r\n"
          );
        });
        socket.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          if (stage === 0 && buf.includes("HTTP/1.1 100 Continue\r\n\r\n")) {
            stage = 1;
            socket.write("hello");
          }
        });
        socket.on("end", () => resolve(buf));
        socket.on("error", reject);
      });
      assert.ok(contRes.startsWith("HTTP/1.1 100 Continue\r\n\r\n"));
      assert.ok(contRes.includes("HTTP/1.1 200 OK\r\n"));
      assert.ok(contRes.endsWith("hello"));

      proc.kill("SIGTERM");
      const code = await exited;
      assert.equal(code, 0, `expected clean exit 0, got ${code}`);
    } finally {
      if (proc.exitCode === null) proc.kill("SIGTERM");
    }
  });

  it("upgrades and echoes RFC 6455 text, binary, ping->pong, and close frames over loopback TCP", async (t) => {
    const bin = process.env.PLASMA_HTTP1_BIN;
    if (!bin) {
      t.skip("PLASMA_HTTP1_BIN not set");
      return;
    }

    const proc = spawn(bin, ["--serve", "0"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = new Promise((resolve) => proc.once("exit", resolve));

    try {
      const port = await waitForListeningPort(proc);
      const wsKey = crypto.randomBytes(16).toString("base64");
      const expectedAccept = crypto
        .createHash("sha1")
        .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");

      const received = await new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1");
        const chunks = [];
        socket.on("connect", () => {
          const hs = [
            "GET /ws HTTP/1.1",
            `Host: 127.0.0.1:${port}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Version: 13",
            `Sec-WebSocket-Key: ${wsKey}`,
            "",
            "",
          ].join("\r\n");
          const closePayload = Buffer.alloc(5);
          closePayload.writeUInt16BE(1000, 0);
          closePayload.write("bye", 2, "utf8");
          socket.write(hs);
          socket.write(encodeClientWsFrame(0x1, Buffer.from("hello-ws")));
          socket.write(encodeClientWsFrame(0x2, Buffer.from([0x00, 0xff, 0x80, 0xfe])));
          socket.write(encodeClientWsFrame(0x9, Buffer.from("ping")));
          socket.write(encodeClientWsFrame(0x8, closePayload));
        });
        socket.on("data", (chunk) => chunks.push(chunk));
        socket.on("end", () => resolve(Buffer.concat(chunks)));
        socket.on("error", reject);
      });

      const sep = received.indexOf("\r\n\r\n");
      assert.ok(sep > 0);
      const head = received.subarray(0, sep).toString("utf8");
      assert.ok(head.startsWith("HTTP/1.1 101 Switching Protocols\r\n"));
      assert.ok(head.toLowerCase().includes(`sec-websocket-accept: ${expectedAccept}`.toLowerCase()));

      const frames = decodeServerWsFrames(received.subarray(sep + 4));
      assert.equal(frames.length, 4);
      assert.equal(frames[0].opcode, 0x1);
      assert.equal(frames[0].payload.toString("utf8"), "hello-ws");
      assert.equal(frames[1].opcode, 0x2);
      assert.deepEqual(frames[1].payload, Buffer.from([0x00, 0xff, 0x80, 0xfe]));
      assert.equal(frames[2].opcode, 0xa);
      assert.equal(frames[2].payload.toString("utf8"), "ping");
      assert.equal(frames[3].opcode, 0x8);
      assert.equal(frames[3].payload.readUInt16BE(0), 1000);
      assert.equal(frames[3].payload.subarray(2).toString("utf8"), "bye");

      proc.kill("SIGTERM");
      const code = await exited;
      assert.equal(code, 0, `expected clean exit 0, got ${code}`);
    } finally {
      if (proc.exitCode === null) proc.kill("SIGTERM");
    }
  });

  it("closes open WebSockets with 1001 on SIGTERM and exits cleanly", async (t) => {
    const bin = process.env.PLASMA_HTTP1_BIN;
    if (!bin) {
      t.skip("PLASMA_HTTP1_BIN not set");
      return;
    }

    const proc = spawn(bin, ["--serve", "0"], { stdio: ["ignore", "pipe", "pipe"] });
    const exited = new Promise((resolve) => proc.once("exit", resolve));

    try {
      const port = await waitForListeningPort(proc);
      const received = await new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1");
        let buf = Buffer.alloc(0);
        let signalled = false;
        socket.on("connect", () => {
          socket.write(
            "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
              "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
          );
          socket.write(encodeClientWsFrame(0x1, "up"));
        });
        socket.on("data", (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          const sep = buf.indexOf("\r\n\r\n");
          if (!signalled && sep > 0 && decodeServerWsFrames(buf.subarray(sep + 4)).length === 1) {
            signalled = true;
            proc.kill("SIGTERM");
          }
        });
        socket.on("end", () => resolve(buf));
        socket.on("error", reject);
      });

      const frames = decodeServerWsFrames(received.subarray(received.indexOf("\r\n\r\n") + 4));
      assert.equal(frames.length, 2);
      assert.equal(frames[0].payload.toString("utf8"), "up");
      assert.equal(frames[1].opcode, 0x8);
      assert.equal(frames[1].payload.readUInt16BE(0), 1001);
      assert.equal(await exited, 0);
    } finally {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    }
  });

  it("refuses smuggled, oversized, and malformed requests on the wire", async (t) => {
    const bin = process.env.PLASMA_HTTP1_BIN;
    if (!bin) {
      t.skip("PLASMA_HTTP1_BIN not set");
      return;
    }

    const proc = spawn(bin, ["--serve", "0"], { stdio: ["ignore", "pipe", "pipe"] });
    const exited = new Promise((resolve) => proc.once("exit", resolve));
    const raw = (port, text) =>
      new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1", () => socket.write(text));
        let buf = "";
        socket.on("data", (chunk) => (buf += chunk.toString("latin1")));
        socket.on("close", () => resolve(buf));
        socket.on("error", (err) => (err.code === "ECONNRESET" ? resolve(buf) : reject(err)));
      });

    try {
      const port = await waitForListeningPort(proc);
      const bad = [
        ["POST /echo-bytes HTTP/1.1\r\nHost: a\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n", 400],
        ["POST /echo-bytes HTTP/1.1\r\nHost: a\r\nContent-Length: 4\r\nContent-Length: 5\r\n\r\nabcde", 400],
        ["GET /health HTTP/1.1\r\nHost: a\r\nX-A : b\r\n\r\n", 400],
        ["GET /health HTTP/1.1\r\nHost: a\r\nX-A: b\r\n folded\r\n\r\n", 400],
        ["POST /echo-bytes HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n", 400],
        ["POST /echo-bytes HTTP/1.1\r\nHost: a\r\nContent-Length: 99999999\r\nExpect: 100-continue\r\n\r\n", 413],
      ];
      const replies = await Promise.all(bad.map(([text]) => raw(port, text)));
      replies.forEach((reply, i) => {
        assert.match(reply, new RegExp(`^HTTP/1\\.1 ${bad[i][1]} `), `case ${i}: ${reply.slice(0, 80)}`);
        assert.equal(reply.split("HTTP/1.1 ").length, 2, `case ${i} must get one reply`);
      });

      proc.kill("SIGTERM");
      assert.equal(await exited, 0);
    } finally {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    }
  });
});
