# OpenAPI 3.1 and Interactive Docs

Every `plasma.Router` generates an OpenAPI `3.1.0` JSON specification and exposes three documentation endpoints automatically (configurable via `Router.with_docs_config`):

- `GET /openapi.json` — OpenAPI 3.1.0 JSON schema
- `GET /docs` — Swagger UI HTML page pointing at `/openapi.json`
- `GET /redoc` — ReDoc HTML page pointing at `/openapi.json`

## Schema Derivation & Sync

Implement `plasma.Schema` on your request/response types:

```blood
impl plasma.Schema for CreateTodo {
    fn schema_name() -> str { "CreateTodo" }
    fn json_schema() -> plasma.JsonSchema {
        plasma.JsonSchema.object("CreateTodo")
            .required_field("title", plasma.JsonSchema.string().with_min_length(3).with_max_length(80))
            .optional_field("priority", plasma.JsonSchema.integer().with_minimum(1).with_maximum(5))
    }
}
```

When attached with `Route.json_body<CreateTodo>("...")`, Plasma:

1. Registers `CreateTodo` under `#/components/schemas`.
2. Links it via `$ref` in `requestBody`.
3. Automatically adds `422` referencing `HTTPValidationError` and `ValidationError`.
4. Uses the exact same `JsonSchema` at runtime inside `Json.extract_schema` / `Json.extract_strict`.
