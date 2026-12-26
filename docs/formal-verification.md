# Formal Verification

Plasma uses a layered formal verification strategy combining **Anomaly's `pkg/verify`**, **TLA+ specifications**, **`fast-check` + TanStack-style stateful & differential oracles**, **Blood VM coverage-guided fuzzing**, and **runtime sanitizers (`--release --guard`, `--asan`)**.

Production packages (`plasma`, `plasma.serve`, `plasma.workers`, `plasma.workers.wasm`) remain **zero external dependency** — `verify` is pinned strictly under `test_deps` (`test_only: true` in `package.lock`), and `fast-check` lives solely inside `verification/`.

## Verification Layers

| Layer | Location | What it proves / checks |
| --- | --- | --- |
| Exhaustive Model Checking & Liveness | `packages/core/tests/verify_models_tests.blood` | `RateLimit` safety + `LeadsTo` temporal liveness + persistent `RateLimiter` & `Handler.RateLimit` conformance + 3 mutations; `SessionLifecycle` safety + real `SessionStore.Memory` conformance + 2 mutations; `SecurityPolicy` 72-case Auth+CORS matrix + real stacked middleware conformance + 3 mutations |
| Shrinking Properties & Differential Oracles | `packages/core/tests/verify_properties_tests.blood`, `packages/serve/tests/verify_http1_tests.blood` | Router order-independence (`verify.compare`), 25-segment deep paths, malformed/duplicate route params, OpenAPI 3.1 brace normalization, SSE CRLF frame-injection immunity, 422 JSON round-trip, Unicode `minLength`/`maxLength`, `u64` bounds, `additionalProperties`, HTTP/1.1 byte-by-byte UTF-8 fragmentation, RFC 9112 smuggling rejection, CRLF response splitting, chunked encoder vs decoder oracle |
| Blood VM Tape Fuzzing | `@tag("fuzz")` tests in `core` and `serve` | Router dispatch, query/cookie/SSE/multipart parsers, and HTTP/1.1 raw byte parser never trap on arbitrary inputs |
| TLA+ Specifications (TLC2) | `specs/*.tla` + `specs/*.cfg` | Formal protocol specs model-checked with TLC2 (`RateLimit`: 979 distinct states, `Http1Framing`: 120, `SecurityMiddleware`: 73, `SessionLifecycle`: 4; 0 errors) |
| `fast-check`, WHATWG & `llhttp` Oracles | `verification/oracles.test.mjs`, `verification/llhttp_oracle.test.mjs` | Stateful model-based command sequences (`fc.commands` / `fc.asyncModelRun`) on live `plasma.wasm`, differential `URLSearchParams` oracle (150 runs), OpenAPI 3.1.0 `$ref` & Draft 2020-12 structural oracle, WHATWG HTML §9.2.6 EventSource parser oracle, and real Node C `llhttp` loopback TCP wire oracle against `examples/http1-server` |
| Compiler & Memory Safety | `scripts/verify.sh` | `blood check`, `blood lint` (0 findings on all 7 targets), `blood test --release --guard`, `blood test --asan` |

## Real Bugs Caught & Fixed by Verification

1. **SSE Bare-`\r` Frame Injection** (caught by `pkg/verify` shrinking property after 172 shrink replays): `SseEvent.encode` split `ev.data` only on `\n`, letting bare `\r` leak into lines that WHATWG EventSource normalizes to newlines. Fixed by normalizing `\r\n`/`\r` to `\n` before encoding, plus stripping `\r`/`\n` from `id` and `event`.
2. **Router Score Overflow & Precedence** (`router.blood`): `score * 10 + k` overflowed `u64` at 20+ segments. Replaced with lexicographical segment-priority vectors (`Vec<u8>`), validated empty/malformed/duplicate param names, guarded empty docs paths from hijacking `/`, and converted `:param`/`{*rest}` to OpenAPI 3.1 `{param}` syntax.
3. **JSON Schema Unicode & Large-Integer Gaps** (`schema.blood`): `minLength`/`maxLength` now count Unicode scalar values instead of UTF-8 bytes, large `u64` values exceeding `i64::MAX` are checked against `maximum`, and `additionalProperties` are validated recursively.
4. **CORS Wildcard + Credentials** (`middleware.blood`): Prevented `Access-Control-Allow-Origin: *` from ever being paired with `Access-Control-Allow-Credentials: true`, and preserved safe correlation/CORS/rate-limit headers when redacting 500 errors.
5. **HTTP/1.1 Fragmented UTF-8 & Smuggling** (`http1.blood`): Scanned raw bytes for `\r\n\r\n` before UTF-8 decoding, rejected conflicting duplicate `Content-Length` and combined `Transfer-Encoding` + `Content-Length` (RFC 9112 §6.3), sanitized `\r`/`\n` from response headers, omitted body on `204`/`304`, and formatted minimal lowercase hex chunk lengths.
6. **Email Validator Hardening** (`extract.blood`): Rejected whitespace/control bytes, multiple `@`, leading/trailing dots, and consecutive `..`.

## Running Everything

```sh
./scripts/verify.sh
```
