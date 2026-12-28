# Security Policy

## Reporting a Vulnerability

Do not open a public GitHub issue for security vulnerabilities.

Please report vulnerabilities privately using GitHub Private Vulnerability Reporting for `hlix-ai/plasma`:

- https://github.com/hlix-ai/plasma/security/advisories/new

Include as much of the following as you can:

- A description of the issue and its potential impact
- Affected package(s), file path(s), and commit or version
- Steps to reproduce or a minimal proof of concept
- Any suggested fix or mitigation

## Security Notes

- **Pure core (`plasma`):** `packages/core` declares `caps: []` and performs no socket, filesystem, clock, or environment I/O directly. Request handling, validation, middleware, and `TestClient` run entirely in memory.
- **Native HTTP/1.1 server (`plasma.serve`):** `packages/serve` declares `caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]`, because it runs on Blood's official `http` package, which parses all HTTP/1.1 requests. Apps that depend on it must grant those capabilities explicitly.
- **WebAssembly host bridge (`plasma.workers.wasm`):** `packages/workers/wasm/package.blood` declares `ffi: Ffi { symbols: ["plasma_*"], common: Link { ld_flags: ["--allow-undefined"] } }` solely to link the narrow `extern service Js` host imports (`plasma_emit_response`, `plasma_emit_chunk`, `plasma_now_ms`) implemented by `packages/workers/runtime.mjs` for Cloudflare Workers. It bundles no C code.
