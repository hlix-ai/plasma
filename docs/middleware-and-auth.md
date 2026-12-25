# Middleware and Auth

Plasma implements Django-style middleware as Blood wrapping layers over `plasma.Handler`.

## Execution Order

Inside a single `provide { ... }` block, wrapping layers chain left-to-right above the base handler. The **last** layer listed executes **first** on incoming requests:

```blood
provide {
    TodoStore.Memory,
    plasma.Clock.Stepping(1000, 10),
    plasma.RequestIdGen.Counter("req"),
    plasma.TraceSink.Memory,
    plasma.Auth.StaticTokens(bearer, keys),
    TodoAppHandler,                           // innermost (runs last on request)
    plasma.Handler.RateLimit(rl_cfg),
    plasma.Handler.Tracing,
    plasma.Handler.BearerAuth(auth_cfg),      // sets req.principal once
    plasma.Handler.RequestId(req_id_cfg),     // sets req.request_id & header
    plasma.Handler.Cors(cors_cfg),            // handles OPTIONS preflight
    plasma.Handler.ErrorHandler(err_cfg),     // outermost (normalizes/redacts 5xx)
} {
    ...
}
```

## Available Middleware

- `Handler.ErrorHandler(ErrorConfig)` — normalizes 5xx bodies into JSON envelopes and redacts internal 500 details by default.
- `Handler.Cors(CorsConfig)` — handles `OPTIONS` preflight (204) and attaches CORS + `Vary: Origin` headers.
- `Handler.RequestId(RequestIdConfig)` — trusts or generates request IDs and mirrors them on the response.
- `Handler.Tracing` — records `TraceEvent` entries (method, path, status, duration, request ID, user ID, `traceparent`).
- `Handler.BearerAuth(BearerAuthConfig)` — verifies `Authorization: Bearer <token>` once for the app/router, supports `public_paths` (exact or trailing `*`), `required_roles`, and `optional`.
- `Handler.ApiKeyAuth(ApiKeyAuthConfig)` — verifies API keys from header or optional query param.
- `Handler.Session(SessionConfig)` — loads/creates sessions via `SessionStore` and sets `Set-Cookie` when new.
- `Handler.RateLimit(RateLimitConfig)` — fixed-window limiter setting `x-ratelimit-*` and returning `429` with `retry-after`.
