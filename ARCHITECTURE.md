# Plasma Architecture

Plasma is designed around Blood's core strengths: compile-time ownership with zero hidden reference counting, typed effects via `needs` / `provide`, zero global mutable state, and strict capability boundaries.

## Capability Boundaries

```mermaid
flowchart LR
    Core["packages/core (plasma)\ncaps: []"]
    Serve["packages/serve (plasma.serve)\non Blood's http package\ncaps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]"]
    Static["packages/static (plasma.static)\ncaps: [.Fs]"]
    Workers["packages/workers (plasma.workers)\ncaps: []"]
    Wasm["packages/workers/wasm\nwasm32-unknown-unknown cdylib"]
    Tests["TestClient\nin-memory, 0 sockets"]

    Core --> Serve
    Core --> Static
    Core --> Workers
    Workers --> Wasm
    Core --> Tests
```

`plasma` declares `caps: []`. It never touches sockets, clocks, environment variables, or the filesystem directly. Every host interaction goes through an explicit Blood service (`Clock`, `RequestIdGen`, `TraceSink`, `Auth`, `SessionStore`, `EdgeSink`, or user-defined services).

## Three-Pillar Design (No `Depends()`)

1. **Services via `needs` / `provide`**: Application dependencies (stores, mailers, payment clients, configuration) are declared as Blood `service`s. Route handlers list what they use in `needs { ... }`. The compiler rejects unwired programs before they run. Tests swap implementations by providing fake layers in the enclosing `provide { ... }` block.
2. **Django-style middleware via wrapping layers**: Middleware wraps `plasma.Handler`:
   ```blood
   pub layer Handler.BearerAuth(config: BearerAuthConfig): Handler needs { Handler, Auth }
   ```
   In Blood, wrapping layers inside a single `provide { Base, L1, L2, L3 }` chain left-to-right above the base, so `L3` runs first on incoming requests and last on outgoing responses. Auth and session middleware attach `Principal` and `Session` onto `Request`; the handler then opens `provide { plasma.RequestScope(req) } { ... }` to expose `CurrentUser`, `CurrentSession`, and `CurrentRequest` to route logic.
3. **Axum-style extractors + OpenAPI 3.1**: Typed extractors (`Path`, `Query`, `Header`, `Cookie`, `Json`, `Form`, `RawBody`) read from `plasma.Context`, validate against `Schema` (JSON Schema Draft 2020-12) and `Validate`, and accumulate field-level issues into FastAPI-compatible 422 JSON (`{"detail":[{"loc":[...],"msg":"...","type":"..."}]}`).

## Request Lifecycle

```mermaid
sequenceDiagram
    participant Client as Transport (TestClient / HTTP1 / Worker)
    participant MW as Middleware Layers (ErrorHandler -> Cors -> RequestId -> Auth -> Tracing -> RateLimit)
    participant App as AppHandler + RequestScope(req)
    participant Router as Router.dispatch
    participant Ext as Extractors (Path/Query/Header/Cookie/Json/Form)

    Client->>MW: Request
    MW->>MW: Preflight / ID / Auth / RateLimit
    MW->>App: Request (with principal, session, request_id)
    App->>Router: dispatch(req)
    alt /openapi.json, /docs, /redoc
        Router-->>App: 200 JSON / HTML
    else Matched route
        Router->>Ext: Context (req + decoded params)
        Ext-->>Router: Typed value or HttpError.Validation (422)
        Router-->>App: Response (buffered or SSE/chunked stream)
    end
    App-->>MW: Response
    MW-->>Client: Response (CORS, x-request-id, x-ratelimit-*, Set-Cookie, trace recorded)
```

## Ownership & Closure Constraints

Blood forbids storing capturing closures in structs/Vecs and forbids concrete `fails { E }` or `needs { S }` annotations on closure types. Plasma adapts idiomatically:

- **Middleware** uses Blood wrapping `layer`s rather than boxed middleware closures.
- **Route dispatch** passes a trailing closure `(str, Context) -> Result<Response, HttpError>` directly to `Router.dispatch`. Callers use Blood's bare `try { match name { ... } }` expression to turn `?` failures of `HttpError` into `Result<Response, HttpError>` while inheriting arbitrary `needs { ... }` from the enclosing `layer`.
- **Stateful layers** (rate limiter, session store, trace sink, request ID counter) hold state inside `std.sync.Mutex<T>` local to the `layer` frame — zero global mutable state, safe across concurrent tasks, and automatically isolated per `provide` block in tests.

## OpenAPI 3.1.0 & Validation

- `JsonSchema` represents Draft 2020-12 / OpenAPI 3.1.0 schemas as plain value structs without recursive `Box` indirection (`items: Vec<JsonSchema>`, `additional_properties: Vec<JsonSchema>`).
- Nullable types emit OpenAPI 3.1 JSON type arrays (`["string", "null"]`).
- Named object/enum schemas are deduplicated into `#/components/schemas` and referenced via `$ref`.
- Routes declaring `.json_body<T>()` or `.validation_error_response()` automatically include `HTTPValidationError` and `ValidationError` component schemas.
- `validate_json_schema` validates incoming JSON directly against the same `JsonSchema` used for OpenAPI generation, ensuring docs and runtime validation stay in sync.

## Streaming & Edge Compatibility

`Response` carries both `body: str` and `chunks: Vec<str>` with `is_stream: bool`. That keeps streaming pure and testable:

- `TestClient` inspects both `sse_events()` and raw `chunks()`.
- `plasma.serve` sends `is_stream` responses with `Transfer-Encoding: chunked`, one chunk at a time, through Blood's official `http` package.
- `plasma.workers` emits a metadata `ResponseEnvelope` followed by individual `EdgeSink.emit_chunk` calls, which `runtime.mjs` pipes straight into a Web Streams `TransformStream`.
