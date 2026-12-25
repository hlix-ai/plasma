import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import fc from "fast-check";

import { createPlasmaWorker } from "../packages/workers/runtime.mjs";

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

/**
 * Strict WHATWG HTML §9.2.6 EventSource parser oracle.
 */
function parseWhatwgSse(raw) {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const events = [];
  let data = [];
  let eventType = "";
  let lastEventId = "";
  let retry = null;
  let hasField = false;

  const dispatch = () => {
    if (!hasField) return;
    events.push({
      event: eventType || "message",
      id: lastEventId,
      data: data.join("\n"),
      retry,
    });
    data = [];
    eventType = "";
    hasField = false;
  };

  for (const line of lines) {
    if (line === "") {
      dispatch();
      continue;
    }
    if (line.startsWith(":")) {
      continue;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") {
      eventType = value;
      hasField = true;
    } else if (field === "data") {
      data.push(value);
      hasField = true;
    } else if (field === "id" && !value.includes("\0")) {
      lastEventId = value;
      hasField = true;
    } else if (field === "retry" && /^[0-9]+$/.test(value)) {
      retry = Number(value);
      hasField = true;
    }
  }
  return events;
}

describe("Plasma fast-check & TanStack-style verification oracles", () => {
  it("Oracle 1 (stateful model): randomized command sequences match reference model on plasma.wasm", async (t) => {
    const worker = await loadWorker(t);
    if (!worker) return;

    class HealthCmd {
      check() { return true; }
      async run(_m, w) {
        const res = await w.fetch(new Request("https://edge.example/health"));
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.deepEqual(body, { status: "ok", runtime: "wasm32" });
        assert.ok(res.headers.get("x-request-id"));
      }
      toString() { return "Health"; }
    }

    class CreateItemCmd {
      constructor(token, name, qty) {
        this.token = token;
        this.name = name;
        this.qty = qty;
      }
      check() { return true; }
      async run(_m, w) {
        const headers = { "content-type": "application/json" };
        if (this.token !== null) headers.authorization = `Bearer ${this.token}`;
        const res = await w.fetch(
          new Request("https://edge.example/items", {
            method: "POST",
            headers,
            body: JSON.stringify({ name: this.name, qty: this.qty }),
          })
        );
        if (this.token !== "demo-token") {
          assert.equal(res.status, 401);
          return;
        }
        const nameLen = [...this.name].length;
        const nameOk = nameLen >= 2 && nameLen <= 64;
        const qtyOk = Number.isInteger(this.qty) && this.qty >= 1 && this.qty <= 1000;
        if (!nameOk || !qtyOk) {
          assert.equal(res.status, 422);
          const payload = await res.json();
          assert.ok(Array.isArray(payload.detail) && payload.detail.length >= 1);
          for (const issue of payload.detail) {
            assert.ok(Array.isArray(issue.loc));
            assert.equal(typeof issue.msg, "string");
            assert.equal(typeof issue.type, "string");
          }
          return;
        }
        assert.equal(res.status, 201);
        const created = await res.json();
        assert.equal(created.name, this.name);
        assert.equal(created.qty, this.qty);
        assert.equal(created.created_by, "edge-user");
      }
      toString() { return `CreateItem(tok=${this.token}, name=${JSON.stringify(this.name)}, qty=${this.qty})`; }
    }

    class GetItemCmd {
      constructor(rawId) {
        this.rawId = rawId;
      }
      check() { return true; }
      async run(_m, w) {
        const res = await w.fetch(new Request(`https://edge.example/items/${this.rawId}`));
        if (/^[0-9]+$/.test(this.rawId)) {
          assert.equal(res.status, 200);
          const body = await res.json();
          assert.equal(String(body.id), String(BigInt(this.rawId)));
        } else {
          assert.equal(res.status, 422);
          const body = await res.json();
          assert.equal(body.detail[0].loc[0], "path");
          assert.equal(body.detail[0].loc[1], "id");
        }
      }
      toString() { return `GetItem(${this.rawId})`; }
    }

    class PreflightCmd {
      constructor(origin) {
        this.origin = origin;
      }
      check() { return true; }
      async run(_m, w) {
        const res = await w.fetch(
          new Request("https://edge.example/items", {
            method: "OPTIONS",
            headers: {
              origin: this.origin,
              "access-control-request-method": "POST",
            },
          })
        );
        assert.equal(res.status, 204);
        assert.equal(res.headers.get("access-control-allow-origin"), "*");
        // Spec security invariant: wildcard ACAO must never be paired with allow-credentials: true.
        assert.notEqual(res.headers.get("access-control-allow-credentials"), "true");
      }
      toString() { return `Preflight(${this.origin})`; }
    }

    const commandArbs = [
      fc.constant(new HealthCmd()),
      fc.record({
        token: fc.constantFrom(null, "wrong", "demo-token"),
        name: fc.oneof(fc.string({ minLength: 0, maxLength: 68 }), fc.constantFrom("", "a", "ok", "éé", "héllo")),
        qty: fc.integer({ min: -5, max: 1005 }),
      }).map(({ token, name, qty }) => new CreateItemCmd(token, name, qty)),
      fc.constantFrom("1", "42", "abc", "999").map((id) => new GetItemCmd(id)),
      fc.constantFrom("https://app.example", "https://evil.example").map((o) => new PreflightCmd(o)),
    ];

    await fc.assert(
      fc.asyncProperty(fc.commands(commandArbs, { maxCommands: 15 }), async (cmds) => {
        await fc.asyncModelRun(() => ({ model: {}, real: worker }), cmds);
      }),
      { numRuns: 30, seed: 4242 }
    );
  });

  it("Oracle 2 (differential): Plasma Wasm query parser matches WHATWG URLSearchParams", async (t) => {
    const worker = await loadWorker(t);
    if (!worker) return;

    const keyArb = fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !s.includes("\0"));
    const valArb = fc.string({ minLength: 0, maxLength: 24 }).filter((s) => !s.includes("\0"));
    const pairsArb = fc.array(fc.tuple(keyArb, valArb), { minLength: 0, maxLength: 6 });

    await fc.assert(
      fc.asyncProperty(pairsArb, async (pairs) => {
        const expected = new URLSearchParams();
        for (const [k, v] of pairs) {
          expected.append(k, v);
        }
        const qs = expected.toString();
        const url = qs ? `https://edge.example/echo-query?${qs}` : "https://edge.example/echo-query";
        const res = await worker.fetch(new Request(url));
        assert.equal(res.status, 200);
        const body = await res.json();
        const got = body.pairs.map((p) => [p.k, p.v]);
        const want = Array.from(expected.entries());
        assert.deepEqual(got, want);
      }),
      { numRuns: 150, seed: 1337 }
    );
  });

  it("Oracle 3 (structural): OpenAPI 3.1.0 spec satisfies Draft 2020-12 and ref closure", async (t) => {
    const worker = await loadWorker(t);
    if (!worker) return;

    const res = await worker.fetch(new Request("https://edge.example/openapi.json"));
    assert.equal(res.status, 200);
    const spec = await res.json();

    assert.equal(spec.openapi, "3.1.0");
    assert.ok(spec.info?.title && spec.info?.version);
    const schemas = spec.components?.schemas ?? {};
    const opIds = new Set();

    // Recursively verify every $ref resolves and no OpenAPI 3.0 `nullable: true` leaks.
    const checkNode = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) checkNode(item);
        return;
      }
      assert.equal(node.nullable, undefined, "OpenAPI 3.1 must use type arrays instead of nullable: true");
      if (typeof node.$ref === "string") {
        assert.ok(node.$ref.startsWith("#/components/schemas/"), `unexpected ref: ${node.$ref}`);
        const name = node.$ref.slice("#/components/schemas/".length);
        assert.ok(Object.hasOwn(schemas, name), `unresolved schema ref: ${name}`);
      }
      for (const val of Object.values(node)) checkNode(val);
    };

    checkNode(spec);

    for (const [pathTemplate, pathItem] of Object.entries(spec.paths ?? {})) {
      assert.ok(pathTemplate.startsWith("/"), `path must start with /: ${pathTemplate}`);
      assert.ok(!pathTemplate.includes(":"), `colon param leaked into OpenAPI path: ${pathTemplate}`);
      assert.ok(!pathTemplate.includes("{*"), `wildcard syntax leaked into OpenAPI path: ${pathTemplate}`);
      const templateParams = Array.from(pathTemplate.matchAll(/\{([^}]+)\}/g)).map((m) => m[1]);
      for (const [method, op] of Object.entries(pathItem)) {
        assert.ok(["get", "post", "put", "patch", "delete", "options", "head"].includes(method));
        assert.ok(op.operationId && !opIds.has(op.operationId), `duplicate operationId: ${op.operationId}`);
        opIds.add(op.operationId);
        const declaredPathParams = (op.parameters ?? [])
          .filter((p) => p.in === "path")
          .map((p) => {
            assert.equal(p.required, true, `path param ${p.name} must be required`);
            return p.name;
          });
        for (const tp of templateParams) {
          assert.ok(declaredPathParams.includes(tp), `missing path param spec for {${tp}} on ${pathTemplate}`);
        }
        for (const sec of op.security ?? []) {
          for (const schemeName of Object.keys(sec)) {
            assert.ok(Object.hasOwn(spec.components?.securitySchemes ?? {}, schemeName));
          }
        }
      }
    }
  });

  it("Oracle 4 (WHATWG EventSource): streamed SSE frames conform strictly to HTML §9.2.6", async (t) => {
    const worker = await loadWorker(t);
    if (!worker) return;

    const res = await worker.fetch(new Request("https://edge.example/events"));
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
    const raw = await res.text();
    const events = parseWhatwgSse(raw);
    assert.equal(events.length, 3);
    assert.equal(events[0].retry, 1000);
    assert.deepEqual({ id: events[1].id, event: events[1].event, data: events[1].data }, {
      id: "1",
      event: "edge",
      data: "hello",
    });
    assert.deepEqual({ id: events[2].id, event: events[2].event, data: events[2].data }, {
      id: "2",
      event: "edge",
      data: "world",
    });
  });
});
