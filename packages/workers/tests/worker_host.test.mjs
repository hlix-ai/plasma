import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { createPlasmaWorker } from "../runtime.mjs";

async function loadWorker(t) {
  const wasmPath = process.env.BLOOD_WASM_PATH;
  if (!wasmPath) {
    t.skip("BLOOD_WASM_PATH not set");
    return null;
  }
  const bytes = await readFile(wasmPath);
  const mod = await WebAssembly.compile(bytes);
  return createPlasmaWorker(mod);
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
});
