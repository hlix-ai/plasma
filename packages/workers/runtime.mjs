const enc = new TextEncoder();
const dec = new TextDecoder();

function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function isBinaryContentType(ct) {
  if (!ct) return false;
  const low = ct.toLowerCase();
  return (
    low.startsWith("application/octet-stream") ||
    low.startsWith("image/") ||
    low.startsWith("audio/") ||
    low.startsWith("video/") ||
    low.startsWith("application/pdf") ||
    low.startsWith("application/wasm") ||
    low.startsWith("application/zip") ||
    low.startsWith("application/gzip") ||
    low.startsWith("multipart/form-data")
  );
}

const HAS_JSPI =
  typeof WebAssembly.Suspending === "function" &&
  typeof WebAssembly.promising === "function";

/**
 * Instantiates the compiled Plasma Wasm module with Cloudflare Workers host callbacks,
 * binary envelope support, and optional JSPI async KV bindings.
 */
function instantiatePlasma(wasmModule, env, onResponse, onChunk, options = {}) {
  let exportsRef;
  let lastKvValue = new Uint8Array();
  let lastFetchValue = new Uint8Array();
  const fetchFn = typeof options.fetchImpl === "function" ? options.fetchImpl : globalThis.fetch;
  const viewBytes = (ptr, len) => new Uint8Array(exportsRef.memory.buffer, ptr >>> 0, len >>> 0);
  const readUtf8 = (ptr, len) => dec.decode(viewBytes(ptr, len));

  const kvGetLenImpl = async (ptr, len) => {
    const key = readUtf8(ptr, len);
    if (!env?.KV || typeof env.KV.get !== "function") {
      lastKvValue = new Uint8Array();
      return -1;
    }
    const val = await env.KV.get(key);
    if (val === null || val === undefined) {
      lastKvValue = new Uint8Array();
      return -1;
    }
    lastKvValue = enc.encode(String(val));
    return lastKvValue.length;
  };

  const kvPutImpl = async (kPtr, kLen, vPtr, vLen) => {
    if (!env?.KV || typeof env.KV.put !== "function") return;
    await env.KV.put(readUtf8(kPtr, kLen), readUtf8(vPtr, vLen));
  };

  const kvDeleteImpl = async (kPtr, kLen) => {
    if (!env?.KV || typeof env.KV.delete !== "function") return;
    await env.KV.delete(readUtf8(kPtr, kLen));
  };

  const fetchLenImpl = async (ptr, len) => {
    if (typeof fetchFn !== "function") {
      lastFetchValue = new Uint8Array();
      return -1;
    }
    try {
      const req = JSON.parse(readUtf8(ptr, len));
      const headers = new Headers();
      for (const h of req.headers ?? []) {
        headers.append(h.name, h.value);
      }
      const method = (req.method ?? "GET").toUpperCase();
      const res = await fetchFn(req.url, {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : (req.body ?? ""),
      });
      const resHeaders = [];
      res.headers.forEach((value, name) => resHeaders.push({ name, value }));
      const body = await res.text();
      lastFetchValue = enc.encode(JSON.stringify({ status: res.status, headers: resHeaders, body }));
      return lastFetchValue.length;
    } catch {
      lastFetchValue = new Uint8Array();
      return -1;
    }
  };

  const syncKvGetLen = (ptr, len) => {
    const key = readUtf8(ptr, len);
    if (!env?.KV || typeof env.KV.get !== "function") {
      lastKvValue = new Uint8Array();
      return -1;
    }
    const val = env.KV.get(key);
    if (val === null || val === undefined || typeof val.then === "function") {
      lastKvValue = new Uint8Array();
      return -1;
    }
    lastKvValue = enc.encode(String(val));
    return lastKvValue.length;
  };

  const imports = {
    env: {
      plasma_emit_response: (ptr, len) => onResponse(readUtf8(ptr, len)),
      plasma_emit_chunk: (ptr, len) => onChunk(readUtf8(ptr, len)),
      plasma_now_ms: () => BigInt(Date.now()),
      plasma_kv_get_len: HAS_JSPI ? new WebAssembly.Suspending(kvGetLenImpl) : syncKvGetLen,
      plasma_kv_get_take: (ptr, len) => {
        viewBytes(ptr, len).set(lastKvValue.subarray(0, len >>> 0));
      },
      plasma_kv_put: HAS_JSPI ? new WebAssembly.Suspending(kvPutImpl) : () => {},
      plasma_kv_delete: HAS_JSPI ? new WebAssembly.Suspending(kvDeleteImpl) : () => {},
      plasma_fetch_len: HAS_JSPI ? new WebAssembly.Suspending(fetchLenImpl) : () => -1,
      plasma_fetch_take: (ptr, len) => {
        viewBytes(ptr, len).set(lastFetchValue.subarray(0, len >>> 0));
      },
    },
  };

  const instance = new WebAssembly.Instance(wasmModule, imports);
  exportsRef = instance.exports;
  exportsRef.__wasm_call_ctors?.();

  const callWithBytes = async (fn, payloadStr) => {
    const payload = enc.encode(payloadStr);
    const ptr = exportsRef.blood_alloc(payload.length, 16) >>> 0;
    if (ptr === 0 && payload.length > 0) {
      throw new Error("Wasm blood_alloc failed");
    }
    viewBytes(ptr, payload.length).set(payload);
    try {
      const result = HAS_JSPI
        ? await WebAssembly.promising(fn)(ptr, payload.length)
        : fn(ptr, payload.length);
      return result >>> 0;
    } finally {
      if (typeof exportsRef.blood_free === "function" && ptr !== 0) {
        exportsRef.blood_free(ptr, payload.length);
      }
    }
  };

  return {
    probe() {
      const length = exportsRef.plasma_probe() >>> 0;
      return { length, memoryBytes: exportsRef.memory.buffer.byteLength, jspi: HAS_JSPI };
    },
    async handle(requestJson) {
      return callWithBytes(exportsRef.plasma_handle, requestJson);
    },
    async wsEvent(eventJson) {
      return callWithBytes(exportsRef.plasma_ws_event, eventJson);
    },
  };
}

async function toRequestEnvelope(req) {
  const url = new URL(req.url);
  const headers = [];
  req.headers.forEach((value, name) => {
    headers.push({ name, value });
  });
  let body = "";
  let bodyBase64 = null;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const ct = req.headers.get("content-type") ?? "";
    if (isBinaryContentType(ct)) {
      const buf = new Uint8Array(await req.arrayBuffer());
      bodyBase64 = bytesToBase64(buf);
    } else {
      body = await req.text();
    }
  }
  return {
    method: req.method.toUpperCase(),
    path: `${url.pathname}${url.search}`,
    headers,
    body,
    body_base64: bodyBase64,
    client_ip: req.headers.get("cf-connecting-ip") ?? "",
    request_id: "",
    trace_parent: req.headers.get("traceparent") ?? "",
    principal: null,
    session: null,
    extensions: [],
  };
}

function buildResponseFromEnvelope(rawEnvelope, chunks) {
  const parsed = JSON.parse(rawEnvelope);
  const headers = new Headers();
  for (const h of parsed.headers ?? []) {
    headers.append(h.name, h.value);
  }
  if (parsed.is_stream) {
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    (async () => {
      try {
        for (const chunk of chunks) {
          await writer.write(enc.encode(chunk));
        }
      } finally {
        await writer.close();
      }
    })();
    return new Response(readable, { status: parsed.status, headers });
  }
  const nullBody = parsed.status === 204 || parsed.status === 205 || parsed.status === 304;
  if (nullBody) {
    return new Response(null, { status: parsed.status, headers });
  }
  if (typeof parsed.body_base64 === "string") {
    return new Response(base64ToBytes(parsed.body_base64), { status: parsed.status, headers });
  }
  return new Response(parsed.body ?? "", { status: parsed.status, headers });
}

function applyWsActions(ws, rawActionsEnvelope) {
  const parsed = JSON.parse(rawActionsEnvelope);
  for (const action of parsed.actions ?? []) {
    if (action.kind === "text") {
      ws.send(action.text ?? "");
    } else if (action.kind === "binary") {
      ws.send(base64ToBytes(action.bytes_base64 ?? ""));
    } else if (action.kind === "close") {
      ws.close(action.code ?? 1000, action.reason ?? "");
    }
  }
  return parsed;
}

/**
 * Creates a Cloudflare Workers module handler (`{ fetch }`) backed by a compiled Plasma Wasm module.
 */
export function createPlasmaWorker(wasmModule, options = {}) {
  async function fetch(req, env = {}) {
    const url = new URL(req.url);
    if (url.pathname === "/probe") {
      const host = instantiatePlasma(wasmModule, env, () => {}, () => {}, options);
      const result = host.probe();
      return Response.json(result, { status: result.length > 0 ? 200 : 500 });
    }

    const envelope = await toRequestEnvelope(req);
    let envelopeRaw = "";
    const chunks = [];
    const host = instantiatePlasma(
      wasmModule,
      env,
      (payload) => {
        envelopeRaw = payload;
      },
      (chunk) => {
        chunks.push(chunk);
      },
      options
    );

    const status = await host.handle(JSON.stringify(envelope));
    if (!envelopeRaw) {
      return Response.json({ error: "empty wasm response" }, { status: status || 500 });
    }
    return buildResponseFromEnvelope(envelopeRaw, chunks);
  }

  async function scheduled(controller, env, ctx) {
    const task = (async () => {
      if (typeof options.onScheduled === "function") {
        return options.onScheduled(controller, env, ctx);
      }
      const ts = controller?.scheduledTime ?? Date.now();
      return fetch(
        new Request(`https://scheduled.internal/cron?ts=${ts}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scheduledTime: ts, cron: controller?.cron ?? "" }),
        }),
        env
      );
    })();
    ctx?.waitUntil?.(task);
    return task;
  }

  return { fetch, scheduled };
}

/**
 * Creates a Cloudflare Workers Hibernating WebSocket Durable Object class backed by `plasma_ws_event`.
 */
export function createPlasmaHibernatingDO(wasmModule) {
  return class PlasmaHibernatingWebSocketDO {
    constructor(state, env = {}) {
      this.state = state;
      this.env = env;
    }

    async _dispatchWsEvent(event) {
      let raw = "";
      const host = instantiatePlasma(this.wasmModule ?? wasmModule, this.env, (p) => {
        raw = p;
      }, () => {});
      await host.wsEvent(JSON.stringify(event));
      return raw;
    }

    _metaFor(ws) {
      return typeof ws.deserializeAttachment === "function"
        ? ws.deserializeAttachment()
        : { method: "GET", path: "/ws", headers: [], body: "" };
    }

    async fetch(req) {
      const reqEnv = await toRequestEnvelope(req);
      const raw = await this._dispatchWsEvent({
        kind: "connect",
        request: reqEnv,
      });
      const parsed = JSON.parse(raw);
      if (!parsed.accepted) {
        return new Response(parsed.error ?? "rejected", { status: parsed.status ?? 403 });
      }
      if (typeof WebSocketPair === "function") {
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);
        this.state.acceptWebSocket(server);
        if (typeof server.serializeAttachment === "function") {
          server.serializeAttachment(reqEnv);
        }
        applyWsActions(server, raw);
        return new Response(null, { status: 101, webSocket: client });
      }
      return Response.json(parsed, {
        status: 200,
        headers: { "x-plasma-ws-status": "101" },
      });
    }

    async webSocketMessage(ws, message) {
      const request = this._metaFor(ws);
      const isText = typeof message === "string";
      const event = isText
        ? { kind: "text", request, text: message }
        : { kind: "binary", request, bytes_base64: bytesToBase64(new Uint8Array(message)) };
      const raw = await this._dispatchWsEvent(event);
      return applyWsActions(ws, raw);
    }

    async webSocketClose(ws, code = 1000, reason = "") {
      const request = this._metaFor(ws);
      await this._dispatchWsEvent({ kind: "close", request, code, reason });
    }
  };
}
