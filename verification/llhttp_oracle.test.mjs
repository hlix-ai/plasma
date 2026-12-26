import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { describe, it } from "node:test";

function requestHttp1(port, method, path, { headers = {}, body = null } = {}) {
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
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("error", reject);
    if (body !== null) req.write(body);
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

describe("Plasma HTTP/1.1 real llhttp wire oracle", () => {
  it("serves 200 JSON, 204 No Content, 422 validation, 201 UTF-8, chunked SSE, and chunked NDJSON through Node llhttp", async (t) => {
    const bin = process.env.PLASMA_HTTP1_BIN;
    if (!bin) {
      t.skip("PLASMA_HTTP1_BIN not set");
      return;
    }

    const proc = spawn(bin, ["--serve-n", "6", "0"], {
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

      const code = await exited;
      assert.equal(code, 0, `expected clean exit 0, got ${code}`);
    } finally {
      if (proc.exitCode === null) proc.kill("SIGTERM");
    }
  });
});
