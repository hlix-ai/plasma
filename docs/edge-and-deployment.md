# Edge and Native Deployment

Because `packages/core` declares `caps: []`, the same Plasma app and middleware stack runs across three targets:

1. **Offline tests (`TestClient`)** — zero sockets, runs directly inside `blood test`.
2. **Native HTTP/1.1 (`plasma.serve`)** — TCP server on Blood's official `http` package, supporting buffered and `Transfer-Encoding: chunked` streaming responses, and WebSockets.
3. **Cloudflare Workers / Wasm (`plasma.workers` + `plasma.workers.wasm`)** — compiles to a standalone `wasm32-unknown-unknown` `cdylib` (~140 KiB gzipped) with three minimal host imports (`plasma_emit_response`, `plasma_emit_chunk`, `plasma_now_ms`).

## Building for Cloudflare Workers

```sh
cd packages/workers/wasm
blood build --target wasm32-unknown-unknown --emit cdylib --opt z -o ../plasma.wasm
```

See [packages/workers/README.md](../packages/workers/README.md) and `packages/workers/wrangler.jsonc`.
