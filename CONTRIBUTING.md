# Contributing to Plasma

> [!IMPORTANT]
> Plasma is no longer maintained, so this repository takes no more issues or pull requests. This guide stays for people who work on a fork.

Thank you for contributing to **Plasma**! See [ARCHITECTURE.md](ARCHITECTURE.md) for the design overview and [docs/formal-verification.md](docs/formal-verification.md) for the verification layers.

## Getting Started

### Prerequisites

- **Blood 0.0.28+** installed on `PATH` (or at `$HOME/.blood/bin/blood`).
- **Node.js 20+** and **Rust `stable` `wasm-ld`** (or `BLOOD_WASM_LD`) for building `packages/workers/wasm` and running the `fast-check` / differential oracle tests.
- *(Optional)* **TLA+ TLC** (`tlc`) on `PATH` to model-check `specs/*.tla` directly.

### Clone and verify

```sh
git clone https://github.com/hlix-ai/plasma.git
cd plasma
cd verification && npm install && cd ..
./scripts/verify.sh
```

No API keys or external accounts are required. If a check fails on a clean checkout, please open an issue.

### Inner-loop commands

| Task | Command |
| --- | --- |
| Typecheck workspace | `blood check` |
| Lint one package | `blood lint packages/<name>` |
| Test one package | `blood test packages/core` |
| Run formal proofs & properties | `blood test --skip-tag fuzz` |
| Run Blood VM tape fuzzers | `blood test --engine vm --tag fuzz --fuzz 40` |
| Run with guard / ASan | `blood test --release --guard --skip-tag fuzz` / `blood test --asan --skip-tag fuzz` |
| Run an offline example | `blood run examples/crud-todo-openapi` |
| Refresh `package.lock` | `blood pkg lock` |

Always pass an explicit path to `blood lint` so it skips external test dependencies.

## Architectural Ground Rules

1. **No `Depends()` or `app.dependency_overrides`.** Plasma uses three Blood-native patterns:
   - Native `needs` / `provide` for all services (DBs, stores, clocks, mailers, auth verifiers).
   - Django-style wrapping middleware (`layer Handler.<Name>: Handler needs { Handler, ... }`) populating request-scoped services via `RequestScope(req)`.
   - Axum-style typed extractors (`Path`, `Query`, `Header`, `Cookie`, `Json`, `Form`, `RawBody`) with structured 422 errors and OpenAPI 3.1.
2. **Keep `packages/core` pure (`caps: []`).** It must never perform socket, filesystem, clock, or environment I/O directly, and must have zero runtime dependencies (`deps`).
3. **No third-party runtime deps.** Only `packages/serve` uses Blood's official `http` package. Verification dependencies like Anomaly's `pkg/verify` belong strictly under `test_deps` (`test_only: true`).
4. **Zero global mutable state.** Keep stateful middleware layers scoped to `std.sync.Mutex<T>` inside the `layer` frame so each `provide` block is isolated and concurrency-safe.
5. **Follow Blood 0.0.28 idioms:**
   - Use `//` and `///` comments only (no `/* */`).
   - Use plain `let` (no `let mut`).
   - Mark exported items `pub` and internal helpers `priv`. Use free `priv fn` helpers for cross-file package-internal calls.
   - Use `Result<Response, HttpError>` for route-dispatch callbacks (Blood closure types cannot list concrete `fails` or `needs` sets).
   - Put tests under `<package>/tests/*_tests.blood` with unique descriptive test names.

## Where to Start Contributing

| Area | Good first contribution |
| --- | --- |
| Middleware | Add wrapping `layer Handler.<Name>` modules (e.g., compression, security headers, CSRF, timeout/deadline) |
| Extractors | Extend `FromParam` / `FromQuery` / `FromForm` or add multipart form parsing |
| OpenAPI 3.1 | Add richer schema metadata (examples, links, webhooks, OAuth2 flows) |
| Server (`plasma.serve`) | TLS adapter |
| Edge (`plasma.workers`) | Additional edge deployer templates (Deno, Bun, Fastly, Vercel) |
| Formal Verification | New Anomaly `pkg/verify` models, mutations, `fast-check` oracles, or `specs/*.tla` invariants |
| Examples | New offline runnable examples under `examples/` tested with `TestClient` |

## Verification Standards

Before opening a pull request:

1. Add a test that fails without your change (prefer a `verify.Model`, `verify.property`, `verify.compare`, or `fast-check` oracle when touching parsers, routing, middleware, or wire framing).
2. Keep `blood lint` at **0 findings** across all affected packages and examples.
3. Run `./scripts/verify.sh` and confirm every lane exits 0.
4. Keep commits small and focused using [conventional commits](https://www.conventionalcommits.org) (e.g., `feat(core): add security headers middleware`).

## Security

Do not open public issues for security vulnerabilities. Please use **Report a vulnerability** in the repository's Security tab.

## License

MIT — Copyright (c) 2026 hlix-ai. By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
