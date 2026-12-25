const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Instantiates the compiled Plasma Wasm module with Cloudflare Workers host callbacks.
 */
function instantiatePlasma(wasmModule, onResponse, onChunk) {
  let exportsRef;
  const viewBytes = (ptr, len) => new Uint8Array(exportsRef.memory.buffer, ptr >>> 0, len >>> 0);
  const readUtf8 = (ptr, len) => dec.decode(viewBytes(ptr, len));

  const imports = {
    env: {
      plasma_emit_response: (ptr, len) => onResponse(readUtf8(ptr, len)),
      plasma_emit_chunk: (ptr, len) => onChunk(readUtf8(ptr, len)),
      plasma_now_ms: () => BigInt(Date.now()),
    },
  };

  const instance = new WebAssembly.Instance(wasmModule, imports);
  exportsRef = instance.exports;
  exportsRef.__wasm_call_ctors?.();

  return {
    probe() {
      const length = exportsRef.plasma_probe() >>> 0;
      return { length, memoryBytes: exportsRef.memory.buffer.byteLength };
    },
    handle(requestJson) {
      const payload = enc.encode(requestJson);
      const ptr = exportsRef.blood_alloc(payload.length, 16) >>> 0;
      if (ptr === 0 && payload.length > 0) {
        throw new Error("Wasm blood_alloc failed");
      }
      viewBytes(ptr, payload.length).set(payload);
      try {
        return exportsRef.plasma_handle(ptr, payload.length) >>> 0;
      } finally {
        if (typeof exportsRef.blood_free === "function" && ptr !== 0) {
          exportsRef.blood_free(ptr, payload.length);
        }
      }
    },
  };
}

function toRequestEnvelope(req, bodyText) {
  const url = new URL(req.url);
  const headers = [];
  req.headers.forEach((value, name) => {
    headers.push({ name, value });
  });
  return JSON.stringify({
    method: req.method.toUpperCase(),
    path: `${url.pathname}${url.search}`,
    headers,
    body: bodyText,
    client_ip: req.headers.get("cf-connecting-ip") ?? "",
    request_id: "",
    trace_parent: req.headers.get("traceparent") ?? "",
    principal: null,
    session: null,
  });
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
  return new Response(nullBody ? null : (parsed.body ?? ""), { status: parsed.status, headers });
}

/**
 * Creates a Cloudflare Workers module handler (`{ fetch }`) backed by a compiled Plasma Wasm module.
 */
export function createPlasmaWorker(wasmModule) {
  return {
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/probe") {
        const host = instantiatePlasma(wasmModule, () => {}, () => {});
        const result = host.probe();
        return Response.json(result, { status: result.length > 0 ? 200 : 500 });
      }

      const body = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
      const requestJson = toRequestEnvelope(req, body);

      let envelopeRaw = "";
      const chunks = [];
      const host = instantiatePlasma(
        wasmModule,
        (payload) => {
          envelopeRaw = payload;
        },
        (chunk) => {
          chunks.push(chunk);
        }
      );

      const status = host.handle(requestJson);
      if (!envelopeRaw) {
        return Response.json({ error: "empty wasm response" }, { status: status || 500 });
      }
      return buildResponseFromEnvelope(envelopeRaw, chunks);
    },
  };
}
