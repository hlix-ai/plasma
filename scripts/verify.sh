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
  packages/workers
  packages/workers/wasm
  examples/hello-api
  examples/crud-todo-openapi
  examples/sse-streaming
)

EXAMPLES=(
  examples/hello-api
  examples/crud-todo-openapi
  examples/sse-streaming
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

echo "==> blood test"
blood test

echo "==> blood run examples"
for example in "${EXAMPLES[@]}"; do
  echo "--> blood run $example"
  blood run "$example"
done

echo "==> node --check worker JS modules"
node --check \
  packages/workers/runtime.mjs \
  packages/workers/worker.mjs \
  packages/workers/tests/worker_host.test.mjs

echo "==> build and test packages/workers/wasm"
WASM_TMP="$(mktemp "${TMPDIR:-/tmp}/plasma-worker.XXXXXX.wasm")"
trap 'rm -f "$WASM_TMP"' EXIT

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

echo "==> verify.sh passed"
