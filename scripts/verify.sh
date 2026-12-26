#!/usr/bin/env bash
set -euo pipefail

if [[ -d "$HOME/.blood/bin" ]]; then
  export PATH="$HOME/.blood/bin:$PATH"
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

LINT_TARGETS=(
  packages/core
  packages/serve
  packages/static
  packages/workers
  packages/workers/wasm
  examples/hello-api
  examples/crud-todo-openapi
  examples/sse-streaming
  examples/http1-server
)

EXAMPLES=(
  examples/hello-api
  examples/crud-todo-openapi
  examples/sse-streaming
  examples/http1-server
)

echo "==> blood --version"
blood --version

echo "==> blood check"
blood check

echo "==> blood lint"
for target in "${LINT_TARGETS[@]}"; do
  echo "--> blood lint $target"
  blood lint "$target"
done

echo "==> blood test (unit + Anomaly pkg/verify models, liveness, conformance, mutations, properties)"
blood test --skip-tag fuzz

echo "==> blood test --release --guard"
blood test --release --guard --skip-tag fuzz

echo "==> blood test --asan"
blood test --asan --skip-tag fuzz

echo "==> blood test --engine vm --tag fuzz --fuzz 40"
blood test --engine vm --tag fuzz --fuzz 40

echo "==> blood run examples"
for example in "${EXAMPLES[@]}"; do
  echo "--> blood run $example"
  blood run "$example"
done

echo "==> node --check worker and oracle JS modules"
node --check \
  packages/workers/runtime.mjs \
  packages/workers/worker.mjs \
  packages/workers/tests/worker_host.test.mjs \
  verification/oracles.test.mjs \
  verification/llhttp_oracle.test.mjs

echo "==> build and verify examples/http1-server with Node llhttp oracle"
HTTP1_TMP="$(mktemp "${TMPDIR:-/tmp}/plasma-http1.XXXXXX")"
WASM_TMP="$(mktemp "${TMPDIR:-/tmp}/plasma-worker.XXXXXX.wasm")"
trap 'rm -f "$HTTP1_TMP" "$WASM_TMP"' EXIT
blood build http1_server.main -o "$HTTP1_TMP"
PLASMA_HTTP1_BIN="$HTTP1_TMP" node --test verification/llhttp_oracle.test.mjs

echo "==> build and verify packages/workers/wasm"

if [[ -z "${BLOOD_WASM_LD:-}" ]]; then
  if command -v wasm-ld >/dev/null 2>&1; then
    BLOOD_WASM_LD="$(command -v wasm-ld)"
  else
    for candidate in "$HOME"/.rustup/toolchains/stable-*/lib/rustlib/*/bin/gcc-ld/wasm-ld; do
      if [[ -x "$candidate" ]]; then
        BLOOD_WASM_LD="$candidate"
        break
      fi
    done
  fi
fi

if [[ -z "${BLOOD_WASM_LD:-}" ]]; then
  echo "error: wasm-ld not found on PATH or under \$HOME/.rustup/toolchains/stable-*/lib/rustlib/*/bin/gcc-ld/wasm-ld; set BLOOD_WASM_LD" >&2
  exit 1
fi
export BLOOD_WASM_LD

(
  cd packages/workers/wasm
  blood build --target wasm32-unknown-unknown --emit cdylib --opt z -o "$WASM_TMP"
)

GZIP_BYTES="$(gzip -c "$WASM_TMP" | wc -c | tr -d '[:space:]')"
echo "plasma.wasm gzipped size: ${GZIP_BYTES} bytes (limit: 204800)"
if (( GZIP_BYTES > 204800 )); then
  echo "error: plasma.wasm exceeds 204800-byte gzipped limit (${GZIP_BYTES} bytes)" >&2
  exit 1
fi

BLOOD_WASM_PATH="$WASM_TMP" node --test packages/workers/tests/worker_host.test.mjs

if [[ -d verification/node_modules/fast-check ]]; then
  echo "==> fast-check & TanStack-style differential oracles"
  BLOOD_WASM_PATH="$WASM_TMP" node --test verification/oracles.test.mjs
else
  echo "warning: verification/node_modules/fast-check missing; run 'cd verification && npm install'" >&2
  exit 1
fi

if command -v tlc >/dev/null 2>&1; then
  echo "==> TLA+ TLC model checking"
  for cfg in specs/*.cfg; do
    base="${cfg%.cfg}"
    tlc -deadlock -workers 1 -config "$cfg" "$base.tla"
  done
elif [[ -n "${TLA2TOOLS_JAR:-}" && -f "${TLA2TOOLS_JAR:-}" ]] && command -v java >/dev/null 2>&1; then
  echo "==> TLA+ TLC model checking (via $TLA2TOOLS_JAR)"
  TLC_META="$(mktemp -d "${TMPDIR:-/tmp}/tlc-meta.XXXXXX")"
  for cfg in specs/*.cfg; do
    base="${cfg%.cfg}"
    echo "--> TLC $(basename "$base")"
    java -XX:+UseParallelGC -cp "$TLA2TOOLS_JAR" tlc2.TLC -deadlock -workers 1 -cleanup -metadir "$TLC_META" -config "$cfg" "$base.tla"
  done
  rm -rf "$TLC_META"
else
  echo "==> skipping TLC (set TLA2TOOLS_JAR or install tlc; equivalent proofs passed via Anomaly pkg/verify)"
fi

echo "==> verify.sh passed"
