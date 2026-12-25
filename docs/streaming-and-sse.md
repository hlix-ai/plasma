# Streaming and Server-Sent Events (SSE)

Plasma represents streaming responses purely as `Response { is_stream: true, chunks, body, headers }`.

## SSE Responses

```blood
let stream = plasma.SseStream.new()
stream.retry(1500)
stream.comment("keep-alive")
stream.emit_with_id("1", "tick", "hello")
stream.emit_json("payload", my_struct)
stream.finish()
```

Use `plasma.last_event_id(ctx)` to read the `Last-Event-ID` header for reconnect resume, and `parse_sse_events(raw)` or `TestResponse.sse_events()` to verify emitted frames in tests.

## Chunked / NDJSON Responses

```blood
let stream = plasma.ChunkStream.ndjson()
stream.write_json_line(item_1)
stream.write_json_line(item_2)
stream.finish()
```

On the wire, `plasma.serve` encodes streaming responses using `Transfer-Encoding: chunked`, and `plasma.workers/runtime.mjs` pipes chunks through a Web Streams `TransformStream`.
