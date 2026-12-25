# Routing and Validation

## Path Patterns

Plasma supports three segment forms:

- Static segments: `/users/me`
- Named parameters: `/users/{id}` or `/users/:id` (percent-decoded automatically)
- Trailing wildcard: `/files/{*filepath}` (must be the final segment)

Precedence is scored per segment: **static (3) > param (2) > wildcard (1)** regardless of registration order.

Use `router.include_router("/prefix", move sub)` to compose modular sub-routers. Call `router.validate()?` in tests to catch duplicate `(method, canonical_pattern)` pairs or misplaced wildcards.

## Axum-style Extractors

| Extractor | Key functions | Failure location |
| --- | --- | --- |
| `Path` | `str`, `u64`, `i64`, `bool`, `extract<T: FromParam>` | `["path", name]` |
| `Query` | `str`, `opt`, `u64`, `u64_or`, `opt_u64`, `i64`, `i64_or`, `bool_or`, `opt_bool`, `all`, `extract<T: FromQuery>` | `["query", name]` |
| `Header` | `opt`, `require`, `u64`, `bearer`, `api_key` | `["header", name]` |
| `Cookie` | `opt`, `require` | `["cookie", name]` |
| `Json` | `extract<T>`, `extract_validated<T>`, `extract_schema<T>`, `extract_strict<T>` | `["body", ...]` |
| `Form` | `extract`, `extract_typed<T>`, `opt`, `require`, `u64`, `bool_or`, `all` | `["body", name]` |
| `RawBody` | `text`, `bytes` | — |

## Structured 422 Errors

All validation failures return HTTP `422 Unprocessable Entity` with FastAPI's exact wire schema:

```json
{
  "detail": [
    { "loc": ["body", "title"], "msg": "String should have at least 3 characters", "type": "string_too_short" }
  ]
}
```

Use `parse_validation_response(body)` (or `resp.validation_errors()?` on `TestResponse`) in tests.
