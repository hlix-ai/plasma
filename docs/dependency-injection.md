# Dependency Injection (Blood-Native `needs` / `provide`)

Plasma deliberately omits FastAPI's `Depends()` and `app.dependency_overrides`.

Instead, declare services directly in Blood:

```blood
pub shareable service TodoStore {
    fn get(id: u64) -> Option<Todo>
    fn create(title: str, priority: i64, owner: str) -> Todo
}
```

Handlers declare dependencies in their `needs` clause:

```blood
priv layer TodoAppHandler: plasma.Handler needs { TodoStore } {
    fn handle(req: plasma.Request) -> plasma.Response { ... }
}
```

In production, `provide` real layers (`PostgresTodoStore`, `SystemClock`, etc.). In tests, `provide` fake or in-memory layers inside the test block — the compiler verifies every required service is wired, and each test gets isolated state with zero global mutation.

## Built-in Services

- `plasma.Handler` — core request handler
- `plasma.Clock` (`Clock.Fixed`, `Clock.Stepping`, `plasma.serve.SystemClock`)
- `plasma.RequestIdGen` (`RequestIdGen.Counter`, `RequestIdGen.Fixed`)
- `plasma.TraceSink` / `TraceSink.Read` (`TraceSink.Null`, `TraceSink.Memory`)
- `plasma.Auth` (`Auth.AllowAll`, `Auth.StaticTokens`)
- `plasma.SessionStore` (`SessionStore.Memory`)
- Request-scoped services via `plasma.RequestScope(req)`: `CurrentUser`, `CurrentSession`, `CurrentRequest`
