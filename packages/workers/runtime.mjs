const enc = new TextEncoder();
const dec = new TextDecoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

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

const HAS_JSPI =
  typeof WebAssembly.Suspending === "function" &&
  typeof WebAssembly.promising === "function";

/**
 * Instantiates the compiled Plasma Wasm module with Cloudflare Workers host callbacks,
 * byte-exact binary streaming, explicit KV errors, and optional JSPI async bindings.
 */
function instantiatePlasma(wasmModule, env, onResponse, onChunkBytes, options = {}) {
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
      return -2;
    }
    try {
      const val = await env.KV.get(key);
      if (val === null || val === undefined) {
        lastKvValue = new Uint8Array();
        return -1;
      }
      lastKvValue = enc.encode(String(val));
      return lastKvValue.length;
    } catch {
      lastKvValue = new Uint8Array();
      return -2;
    }
  };

  const kvPutImpl = async (kPtr, kLen, vPtr, vLen) => {
    if (!env?.KV || typeof env.KV.put !== "function") return -1;
    try {
      await env.KV.put(readUtf8(kPtr, kLen), readUtf8(vPtr, vLen));
      return 0;
    } catch {
      return -1;
    }
  };

  const kvDeleteImpl = async (kPtr, kLen) => {
    if (!env?.KV || typeof env.KV.delete !== "function") return -1;
    try {
      await env.KV.delete(readUtf8(kPtr, kLen));
      return 0;
    } catch {
      return -1;
    }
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
      return -2;
    }
    try {
      const val = env.KV.get(key);
      if (val && typeof val.then === "function") {
        lastKvValue = new Uint8Array();
        return -2;
      }
      if (val === null || val === undefined) {
        lastKvValue = new Uint8Array();
        return -1;
      }
      lastKvValue = enc.encode(String(val));
      return lastKvValue.length;
    } catch {
      lastKvValue = new Uint8Array();
      return -2;
    }
  };

  const imports = {
    env: {
      plasma_emit_response: (ptr, len) => onResponse(readUtf8(ptr, len)),
      plasma_emit_chunk: (ptr, len) => onChunkBytes(enc.encode(readUtf8(ptr, len))),
      plasma_emit_chunk_bytes: (ptr, len) => {
        const copy = new Uint8Array(len >>> 0);
        copy.set(viewBytes(ptr, len));
        onChunkBytes(copy);
      },
      plasma_now_ms: () => BigInt(Date.now()),
      plasma_kv_get_len: HAS_JSPI ? new WebAssembly.Suspending(kvGetLenImpl) : syncKvGetLen,
      plasma_kv_get_take: (ptr, len) => {
        viewBytes(ptr, len).set(lastKvValue.subarray(0, len >>> 0));
      },
      plasma_kv_put: HAS_JSPI ? new WebAssembly.Suspending(kvPutImpl) : () => -1,
      plasma_kv_delete: HAS_JSPI ? new WebAssembly.Suspending(kvDeleteImpl) : () => -1,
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

/**
 * Converts a Fetch `Request` to a byte-exact `RequestEnvelope`.
 * Arbitrary binary payloads (protobuf, CBOR, octet-stream, etc.) are detected via strict UTF-8
 * decoding and preserved verbatim in `body_base64`.
 */
async function toRequestEnvelope(req) {
  const url = new URL(req.url);
  const headers = [];
  req.headers.forEach((value, name) => {
    headers.push({ name, value });
  });
  let body = "";
  let bodyBase64 = null;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const raw = new Uint8Array(await req.arrayBuffer());
    if (raw.length > 0) {
      try {
        body = strictUtf8.decode(raw);
      } catch {
        bodyBase64 = bytesToBase64(raw);
      }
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

function makeHeaders(list) {
  const headers = new Headers();
  for (const h of list ?? []) {
    headers.append(h.name, h.value);
  }
  return headers;
}

function buildBufferedResponse(parsed) {
  const headers = makeHeaders(parsed.headers);
  const nullBody = parsed.status === 204 || parsed.status === 205 || parsed.status === 304;
  if (nullBody) {
    return new Response(null, { status: parsed.status, headers });
  }
  if (typeof parsed.body_base64 === "string") {
    return new Response(base64ToBytes(parsed.body_base64), { status: parsed.status, headers });
  }
  return new Response(parsed.body ?? "", { status: parsed.status, headers });
}

function peerIdOf(ws) {
  const meta = typeof ws.deserializeAttachment === "function" ? ws.deserializeAttachment() : null;
  return meta?.peer_id ?? meta?.request_id ?? null;
}

function deliverToSocket(ws, action) {
  if (action.kind === "text") {
    ws.send(action.text ?? "");
  } else if (action.kind === "binary") {
    ws.send(base64ToBytes(action.bytes_base64 ?? ""));
  } else if (action.kind === "close") {
    const code = action.code === 1005 ? 1000 : (action.code ?? 1000);
    ws.close(code, action.reason ?? "");
  }
}

function applyWsActions(ws, rawActionsEnvelope, state) {
  const parsed = JSON.parse(rawActionsEnvelope);
  for (const action of parsed.actions ?? []) {
    const target = action.target ?? "self";
    if (target === "broadcast" && state && typeof state.getWebSockets === "function") {
      const peers = action.tag ? state.getWebSockets(action.tag) : state.getWebSockets();
      for (const peer of peers) {
        if (action.exclude_self && peer === ws) continue;
        deliverToSocket(peer, action);
      }
    } else if (target === "peer" && state && typeof state.getWebSockets === "function") {
      const peers = state.getWebSockets();
      for (const peer of peers) {
        if (action.peer_id && peerIdOf(peer) === action.peer_id) {
          deliverToSocket(peer, action);
        }
      }
    } else {
      deliverToSocket(ws, action);
    }
  }
  return parsed;
}

/**
 * Creates a Cloudflare Workers module handler (`{ fetch, scheduled }`) backed by a compiled
 * Plasma Wasm module with byte-exact live `TransformStream` streaming and explicit KV errors.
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

    return new Promise((resolve, reject) => {
      let settled = false;
      let streamWriter = null;
      let streamClosed = false;

      const closeStream = () => {
        if (streamWriter && !streamClosed) {
          streamClosed = true;
          streamWriter.close().catch(() => {});
        }
      };

      const host = instantiatePlasma(
        wasmModule,
        env,
        (payload) => {
          const parsed = JSON.parse(payload);
          if (parsed.is_stream) {
            const { readable, writable } = new TransformStream();
            streamWriter = writable.getWriter();
            settled = true;
            resolve(new Response(readable, { status: parsed.status, headers: makeHeaders(parsed.headers) }));
          } else {
            settled = true;
            resolve(buildBufferedResponse(parsed));
          }
        },
        (chunkBytes) => {
          if (streamWriter && !streamClosed) {
            streamWriter.write(chunkBytes).catch(() => {
              streamClosed = true;
            });
          }
        },
        options
      );

      host
        .handle(JSON.stringify(envelope))
        .then((status) => {
          closeStream();
          if (!settled) {
            settled = true;
            resolve(Response.json({ error: "empty wasm response" }, { status: status || 500 }));
          }
        })
        .catch((err) => {
          closeStream();
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
    });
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
 * Creates a Cloudflare Workers Hibernating WebSocket Durable Object class backed by `plasma_ws_event`,
 * preserving negotiated `Sec-WebSocket-Protocol`, enriched `Request` principal attachments, and
 * peer-targeted / broadcast message delivery via `state.getWebSockets(tag)`.
 * Optional `tags(request)` selects tags from the request returned by `on_connect`.
 * https://developers.cloudflare.com/durable-objects/api/state/#acceptwebsocket
 */
export function createPlasmaHibernatingDO(wasmModule, { tags } = {}) {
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
      const persistedReq = parsed.request ?? reqEnv;
      const respHeaders = new Headers();
      if (parsed.protocol) {
        respHeaders.set("sec-websocket-protocol", parsed.protocol);
      }
      if (typeof WebSocketPair === "function") {
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);
        this.state.acceptWebSocket(server, tags?.(persistedReq) ?? []);
        if (typeof server.serializeAttachment === "function") {
          server.serializeAttachment(persistedReq);
        }
        applyWsActions(server, raw, this.state);
        return new Response(null, { status: 101, headers: respHeaders, webSocket: client });
      }
      respHeaders.set("x-plasma-ws-status", "101");
      if (parsed.protocol) {
        respHeaders.set("x-plasma-ws-protocol", parsed.protocol);
      }
      return Response.json(parsed, { status: 200, headers: respHeaders });
    }

    async webSocketMessage(ws, message) {
      const request = this._metaFor(ws);
      const isText = typeof message === "string";
      const event = isText
        ? { kind: "text", request, text: message }
        : { kind: "binary", request, bytes_base64: bytesToBase64(new Uint8Array(message)) };
      const raw = await this._dispatchWsEvent(event);
      return applyWsActions(ws, raw, this.state);
    }

    async webSocketClose(ws, code = 1000, reason = "") {
      const request = this._metaFor(ws);
      await this._dispatchWsEvent({ kind: "close", request, code, reason });
    }
  };
}
