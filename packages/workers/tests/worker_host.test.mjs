import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { createPlasmaHibernatingDO, createPlasmaWorker } from "../runtime.mjs";

async function loadWasmModule(t) {
  const wasmPath = process.env.BLOOD_WASM_PATH;
  if (!wasmPath) {
    t.skip("BLOOD_WASM_PATH not set");
    return null;
  }
  const bytes = await readFile(wasmPath);
  return WebAssembly.compile(bytes);
}

async function loadWorker(t) {
  const mod = await loadWasmModule(t);
  return mod ? createPlasmaWorker(mod) : null;
}

describe("Plasma Cloudflare Workers Wasm runtime", () => {
  it("serves /probe, /health, /openapi.json, /docs, /redoc, CORS, auth, 422, 201, and SSE", async (t) => {
    const worker = await loadWorker(t);
    if (!worker) return;

    const probe = await worker.fetch(new Request("https://edge.example/probe"));
    assert.equal(probe.status, 200);
    const probeJson = await probe.json();
    assert.ok(probeJson.length > 0, `expected non-zero probe length, got ${probeJson.length}`);

    const health = await worker.fetch(new Request("https://edge.example/health"));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok", runtime: "wasm32" });
    assert.ok(health.headers.get("x-request-id"));

    const spec = await worker.fetch(new Request("https://edge.example/openapi.json"));
    assert.equal(spec.status, 200);
    const specJson = await spec.json();
    assert.equal(specJson.openapi, "3.1.0");
    assert.equal(specJson.info.title, "Plasma Edge API");
    assert.ok(specJson.components.schemas.EdgeItemInput);
    assert.ok(specJson.components.schemas.HTTPValidationError);

    const docs = await worker.fetch(new Request("https://edge.example/docs"));
    assert.equal(docs.status, 200);
    assert.match(await docs.text(), /SwaggerUIBundle/);

    const redoc = await worker.fetch(new Request("https://edge.example/redoc"));
    assert.equal(redoc.status, 200);
    assert.match(await redoc.text(), /<redoc spec-url="\/openapi\.json">/);

    const preflight = await worker.fetch(
      new Request("https://edge.example/items", {
        method: "OPTIONS",
        headers: {
          origin: "https://app.example",
          "access-control-request-method": "POST",
        },
      })
    );
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

    const unauth = await worker.fetch(
      new Request("https://edge.example/items", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "bolt", qty: 3 }),
      })
    );
    assert.equal(unauth.status, 401);

    const invalid = await worker.fetch(
      new Request("https://edge.example/items", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer demo-token",
        },
        body: JSON.stringify({ name: "x", qty: 0 }),
      })
    );
    assert.equal(invalid.status, 422);
    const invalidJson = await invalid.json();
    assert.equal(invalidJson.detail.length, 2);
    assert.equal(invalidJson.detail[0].type, "string_too_short");
    assert.equal(invalidJson.detail[1].type, "greater_than_equal");

    const created = await worker.fetch(
      new Request("https://edge.example/items", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer demo-token",
        },
        body: JSON.stringify({ name: "bolt", qty: 3 }),
      })
    );
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), {
      id: 1,
      name: "bolt",
      qty: 3,
      created_by: "edge-user",
    });

    const events = await worker.fetch(new Request("https://edge.example/events"));
    assert.equal(events.status, 200);
    assert.match(events.headers.get("content-type") ?? "", /text\/event-stream/);
    const sseText = await events.text();
    assert.match(sseText, /id: 1\nevent: edge\ndata: hello\n\n/);
    assert.match(sseText, /id: 2\nevent: edge\ndata: world\n\n/);
  });

  it("round-trips binary bodies, async JSPI KV bindings, and Hibernating WebSocket DO events", async (t) => {
    const mod = await loadWasmModule(t);
    if (!mod) return;
    const worker = createPlasmaWorker(mod);

    // Exact non-UTF-8 binary round-trip via base64 envelope (both octet-stream and unknown protobuf MIME)
    const raw = new Uint8Array([0x00, 0xff, 0xfe, 0x80, 0x89, 0x50, 0x4e, 0x47]);
    const binRes = await worker.fetch(
      new Request("https://edge.example/echo-bytes", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: raw,
      })
    );
    assert.equal(binRes.status, 200);
    assert.deepEqual(new Uint8Array(await binRes.arrayBuffer()), raw);

    const pbBytes = new Uint8Array([0x00, 0xff, 0xfe]);
    const pbRes = await worker.fetch(
      new Request("https://edge.example/echo-bytes", {
        method: "POST",
        headers: { "content-type": "application/protobuf" },
        body: pbBytes,
      })
    );
    assert.equal(pbRes.status, 200);
    assert.deepEqual(new Uint8Array(await pbRes.arrayBuffer()), pbBytes);

    // Byte-exact binary chunked stream (must NOT emit Base64 ASCII text)
    const streamRes = await worker.fetch(new Request("https://edge.example/bin-stream"));
    assert.equal(streamRes.status, 200);
    assert.deepEqual(new Uint8Array(await streamRes.arrayBuffer()), new Uint8Array([0x00, 0xff, 0xfe]));

    // Missing KV binding returns explicit 503 instead of silent 404/no-op
    const noKv = await worker.fetch(new Request("https://edge.example/kv/greeting"));
    assert.equal(noKv.status, 503);

    // Default scheduled handler invokes POST /cron cleanly
    const defaultCron = await worker.scheduled({ scheduledTime: 9999, cron: "*/15 * * * *" }, {}, {
      waitUntil: () => {},
    });
    assert.equal(defaultCron.status, 200);

    // Async JSPI host KV binding (get, put, delete) and outbound HostFetch proxy
    const kvMap = new Map([["greeting", "hello-jspi"]]);
    const env = {
      KV: {
        async get(key) {
          await Promise.resolve();
          return kvMap.get(key) ?? null;
        },
        async put(key, value) {
          await Promise.resolve();
          kvMap.set(key, value);
        },
        async delete(key) {
          await Promise.resolve();
          kvMap.delete(key);
        },
      },
    };
    const kvWorker = createPlasmaWorker(mod, {
      fetchImpl: async (url) => new Response(`proxied:${url}`, { status: 200 }),
    });
    const kvHit = await kvWorker.fetch(new Request("https://edge.example/kv/greeting"), env);
    assert.equal(kvHit.status, 200);
    assert.deepEqual(await kvHit.json(), { key: "greeting", value: "hello-jspi" });

    const kvPut = await kvWorker.fetch(
      new Request("https://edge.example/kv/note", { method: "PUT", body: "saved" }),
      env
    );
    assert.equal(kvPut.status, 200);
    assert.equal(kvMap.get("note"), "saved");

    const kvDel = await kvWorker.fetch(
      new Request("https://edge.example/kv/note", { method: "DELETE" }),
      env
    );
    assert.equal(kvDel.status, 204);
    assert.equal(kvMap.has("note"), false);

    const kvMiss = await kvWorker.fetch(new Request("https://edge.example/kv/unknown"), env);
    assert.equal(kvMiss.status, 404);

    const proxy = await kvWorker.fetch(
      new Request("https://edge.example/proxy?url=https%3A%2F%2Fupstream.example%2Fok"),
      env
    );
    assert.equal(proxy.status, 200);
    assert.equal(await proxy.text(), "proxied:https://upstream.example/ok");

    let cronFired = false;
    const cronWorker = createPlasmaWorker(mod, {
      onScheduled: async () => {
        cronFired = true;
      },
    });
    await cronWorker.scheduled({ scheduledTime: 1234, cron: "*/5 * * * *" }, env, {
      waitUntil: () => {},
    });
    assert.equal(cronFired, true);

    // Hibernating WebSocket Durable Object bridge
    const DoClass = createPlasmaHibernatingDO(mod);
    const doInstance = new DoClass({}, env);
    const sent = [];
    const fakeWs = {
      deserializeAttachment: () => ({
        method: "GET",
        path: "/ws",
        headers: [],
        body: "",
      }),
      send: (msg) => sent.push(msg),
      close: (code, reason) => sent.push({ closed: true, code, reason }),
    };
    const upgrade = await doInstance.fetch(
      new Request("https://edge.example/ws", {
        headers: { "sec-websocket-protocol": "hlix-remote" },
      })
    );
    assert.equal(upgrade.status, 200);
    assert.equal(upgrade.headers.get("x-plasma-ws-status"), "101");
    assert.equal(upgrade.headers.get("x-plasma-ws-protocol"), "hlix-remote");
    const upgradeJson = await upgrade.json();
    assert.equal(upgradeJson.accepted, true);
    assert.equal(upgradeJson.status, 101);
    assert.equal(upgradeJson.protocol, "hlix-remote");
    assert.ok(upgradeJson.request);

    await doInstance.webSocketMessage(fakeWs, "hello-hibernating");
    await doInstance.webSocketMessage(fakeWs, new Uint8Array([0x00, 0xff, 0x7f]).buffer);
    await doInstance.webSocketClose(fakeWs, 1000, "bye");
    assert.equal(sent[0], "hello-hibernating");
    assert.deepEqual(sent[1], new Uint8Array([0x00, 0xff, 0x7f]));
  });
});

it("registers connection tags from the accepted request before broadcasting", async (t) => {
  // Node's fetch has no socket pair or 101 response. Exercise the adapter's host calls.
  const messages = [];
  const pair = Object.getOwnPropertyDescriptor(globalThis, "WebSocketPair");
  globalThis.WebSocketPair = class {
    0 = {};
    1 = { send: (text) => messages.push(text) };
  };
  t.after(() => {
    if (pair) Object.defineProperty(globalThis, "WebSocketPair", pair);
    else delete globalThis.WebSocketPair;
  });
  t.mock.method(globalThis, "Response", class {
    constructor(_body, init) { return init; }
  });

  const peers = new Map();
  const state = {
    acceptWebSocket(socket, tags = []) { peers.set(socket, tags); },
    getWebSockets(tag) { return [...peers.keys()].filter((socket) => peers.get(socket).includes(tag)); },
  };
  const Base = createPlasmaHibernatingDO(null, {
    tags: (request) => request.extensions.map(({ value }) => value),
  });
  class TestObject extends Base {
    async _dispatchWsEvent() {
      return JSON.stringify({
        accepted: true,
        request: { extensions: [{ key: "room", value: "news" }] },
        actions: [{ target: "broadcast", tag: "news", kind: "text", text: "welcome" }],
      });
    }
  }
  const response = await new TestObject(state).fetch(new Request("https://edge.example/ws"));
  assert.equal(response.status, 101);
  assert.deepEqual([...peers.values()], [["news"]]);
  assert.deepEqual(messages, ["welcome"]);
});
