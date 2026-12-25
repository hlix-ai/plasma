<!-- hlix-site-header -->
<p align="left">
  <a href="https://plasma.hlix.ai"><img src="site/assets/plasma-logo.svg" alt="plasma" height="48" /></a>
</p>

[![Website](https://img.shields.io/badge/docs-plasma.hlix.ai-E40017?style=flat-square)](https://plasma.hlix.ai) [![Built by hlix.ai](https://img.shields.io/badge/by-hlix.ai-0B0B0C?style=flat-square)](https://hlix.ai)
# Plasma

A FastAPI-inspired, **Blood-native** web framework for Blood 0.0.23+ — zero external dependencies, zero hidden global state, compile-time ownership, typed effects, automatic OpenAPI 3.1, and edge/Wasm compatibility.

## Why Plasma drops `Depends()`

FastAPI relies on runtime `Depends()` graphs and `app.dependency_overrides` because Python lacks static effect typing. Blood does not. Plasma replaces `Depends()` with three cleaner, compile-time-verified patterns:

1. **Native Blood `needs` / `provide` for all services** — databases, stores, mailers, config, clocks, auth verifiers, session stores, and trace sinks are declared directly in handler signatures. Missing wiring is a compile error. Tests simply `provide` fake or in-memory layers — no `dependency_overrides`.
2. **Django-style middleware for cross-cutting concerns** — error handling, CORS, request ID, tracing, Bearer/API-key auth, sessions, and rate limiting are composable wrapping layers (`layer Handler.<Name>: Handler needs { Handler, ... }`). Auth and session middleware run once for the app/router and populate request-scoped services (`CurrentUser`, `CurrentSession`, `CurrentRequest` via `RequestScope(req)`) so route handlers never repeat auth wiring.
3. **Axum-style typed extractors** — `Path`, `Query`, `Header`, `Cookie`, `Json`, `Form`, and `RawBody` keep FastAPI's best ergonomics: automatic validation, structured **422 Unprocessable Entity** errors (`{"detail":[{"loc":[...],"msg":"...","type":"..."}]}`), and automatic **OpenAPI 3.1.0** + `/openapi.json` + `/docs` (Swagger UI) + `/redoc` (ReDoc) straight from Blood types.

## Quickstart

```blood
namespace hello_api

pub shareable service Greeter {
    fn greet(name: str, excited: bool) -> str
}

pub layer Greeter.Friendly: Greeter {
    fn greet(name: str, excited: bool) -> str {
        if excited { "Hello, $name!" } else { "Hello, $name." }
    }
}

priv fn router() -> plasma.Router {
    plasma.Router.new()
        .with_info("Hello API", "0.1.0", "Minimal Blood-native Plasma API.")
        .route(
            plasma.Route.get("hello", "/hello/{name}")
                .path_param("name", plasma.JsonSchema.string(), "Caller name")
                .query_param("excited", plasma.JsonSchema.boolean(), false, "Add exclamation")
                .response_typed<Greeting>(200, "Greeting response")
        )
}

priv layer AppHandler: plasma.Handler needs { Greeter } {
    fn handle(req: plasma.Request) -> plasma.Response {
        router().dispatch(req) { name, ctx =>
            try {
                match name {
                    "hello" => {
                        let caller = plasma.Path.str(ctx, "name")?
                        let excited = plasma.Query.bool_or(ctx, "excited", false)?
                        plasma.Response.json(200, Greeting { message: Greeter.greet(caller, excited) })
                    },
                    _ => plasma.Response.not_found("route not found"),
                }
            }
        }
    }
}
```

Test completely offline without opening a socket:

```blood
provide { Greeter.Friendly, AppHandler } {
    let res = plasma.TestClient.get("/hello/Plasma").query("excited", "true").send()
    assert res.status() == 200
}
```

## Features

| Area | What Plasma ships in v0.1 |
| --- | --- |
| Routing | `{param}`, `:param`, `{*wildcard}`, `static > param > wildcard` precedence, sub-routers (`include_router`), `HEAD` fallback, `405` with `Allow`, `Router.validate()` |
| Extractors | `Path`, `Query`, `Header`, `Cookie`, `Json` (`extract`, `extract_validated`, `extract_schema`, `extract_strict`), `Form`, `RawBody` |
| Validation | Recursive JSON Schema 2020-12 checks + custom `Validate` + `Validator` helpers, FastAPI-compatible 422 JSON (`loc`, `msg`, `type`) |
| OpenAPI & Docs | Automatic OpenAPI `3.1.0` JSON (`nullable` as `["type","null"]`, `$ref`, `securitySchemes`, `HTTPValidationError`) + `/openapi.json` + `/docs` + `/redoc` |
| DI & Context | Native `needs` / `provide`, `Clock`, `RequestIdGen`, `TraceSink`, `Auth`, `SessionStore`, `RequestScope` (`CurrentUser`, `CurrentSession`, `CurrentRequest`) |
| Middleware | `ErrorHandler`, `Cors`, `RequestId`, `Tracing`, `BearerAuth`, `ApiKeyAuth`, `Session`, `RateLimit` |
| Streaming | Server-Sent Events (`SseEvent`, `SseStream`, `parse_sse_events`, `Last-Event-ID`) and chunked / NDJSON (`ChunkStream`) |
| Transports | In-memory `TestClient`, native HTTP/1.1 TCP server (`plasma.serve`), Cloudflare Workers / Wasm `cdylib` (`plasma.workers` + `plasma.workers.wasm`) |

## Workspace Packages

| Path | Package | Caps | Purpose |
| --- | --- | --- | --- |
| `packages/core` | `plasma` | `[]` | Pure core framework: HTTP, router, extractors, 422 validation, OpenAPI 3.1, services, middleware, SSE, `TestClient` |
| `packages/serve` | `plasma.serve` | `[.Net, .Clock]` | Native HTTP/1.1 parser/encoder (incl. chunked) and TCP server over `std.sys.Net` |
| `packages/workers` | `plasma.workers` | `[]` | Edge JSON bridge, Cloudflare Workers runtime (`runtime.mjs`, `worker.mjs`, `wrangler.jsonc`), and Node E2E tests |
| `packages/workers/wasm` | `plasma.workers.wasm` | FFI (`plasma_*`) | Standalone `wasm32-unknown-unknown` `cdylib` edge API (~140 KiB gzipped) |
| `examples/hello-api` | `hello_api` | `[.Stdio]` | Minimal `needs`/`provide` service, path/query/JSON extractors, OpenAPI 3.1 |
| `examples/crud-todo-openapi` | `crud_todo_openapi` | `[.Stdio]` | Full CRUD Todo API with `TodoStore`, middleware stack, `CurrentUser`, 422, OpenAPI 3.1 |
| `examples/sse-streaming` | `sse_streaming` | `[.Stdio]` | SSE streaming with `Last-Event-ID` resume and chunked NDJSON |

## Verification

```sh
./scripts/verify.sh
```

Runs `blood check`, `blood lint` on every package and example, `blood test`, all three offline examples, `node --check`, the `wasm32-unknown-unknown` `cdylib` build, and `node --test packages/workers/tests/worker_host.test.mjs`.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md)
- [docs/getting-started.md](docs/getting-started.md)
- [docs/routing-and-validation.md](docs/routing-and-validation.md)
- [docs/dependency-injection.md](docs/dependency-injection.md)
- [docs/middleware-and-auth.md](docs/middleware-and-auth.md)
- [docs/openapi-and-docs.md](docs/openapi-and-docs.md)
- [docs/streaming-and-sse.md](docs/streaming-and-sse.md)
- [docs/edge-and-deployment.md](docs/edge-and-deployment.md)
- [docs/formal-verification.md](docs/formal-verification.md)
- [specs/README.md](specs/README.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)

## License

MIT — Copyright (c) 2026 hlix-ai. See [LICENSE](LICENSE).
