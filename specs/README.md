# Plasma Formal TLA+ Specifications

These TLA+ specifications model Plasma's safety-critical protocols and mirror the executable Anomaly `pkg/verify` proofs 1-to-1:

| TLA+ Spec | Executable Blood Proof | Invariants / Liveness |
| --- | --- | --- |
| [RateLimit.tla](RateLimit.tla) | `packages/core/tests/verify_models_tests.blood` (`RlModel`, `RlLiveModel`) | `BoundedCount`, `ExactRemaining`, `WindowResetsAfterExpiry`, `ClientIsolation`, `EventuallyAdmitted` |
| [SessionLifecycle.tla](SessionLifecycle.tla) | `packages/core/tests/verify_models_tests.blood` (`SessModel`) | `NoDeletedSessionLeak`, `SetAlwaysMarksDirty`, `NoOrphanKey` |
| [SecurityMiddleware.tla](SecurityMiddleware.tla) | `packages/core/tests/verify_models_tests.blood` (`SecModel`) | `NoUnauthenticatedProtectedAccess`, `NoNonAdminAccess`, `NoEvilOriginAllowed`, `NoWildcardWithCredentials`, `PreflightNeverRunsHandler` |
| [Http1Framing.tla](Http1Framing.tla) | `packages/serve/tests/verify_http1_tests.blood` | `NoTeAndClAccepted`, `NoConflictingClAccepted`, `BodyCompleteBeforeAccept`, `ChunkedCompleteBeforeAccept` |
| [WebSocketLifecycle.tla](WebSocketLifecycle.tla) | `packages/core/tests/verify_ws_tests.blood` | `NoFramesAfterClose`, `ProtocolErrorClosesImmediately`, `NoDataWithoutHandshake`, `ClosingHasInitiator` |

## Running TLC

```sh
TLA2TOOLS_JAR=/path/to/tla2tools.jar ./scripts/verify.sh
```

Or run a single spec directly:

```sh
java -XX:+UseParallelGC -cp /path/to/tla2tools.jar tlc2.TLC -deadlock -workers 1 -config specs/RateLimit.cfg specs/RateLimit.tla
java -XX:+UseParallelGC -cp /path/to/tla2tools.jar tlc2.TLC -deadlock -workers 1 -config specs/SessionLifecycle.cfg specs/SessionLifecycle.tla
java -XX:+UseParallelGC -cp /path/to/tla2tools.jar tlc2.TLC -deadlock -workers 1 -config specs/SecurityMiddleware.cfg specs/SecurityMiddleware.tla
java -XX:+UseParallelGC -cp /path/to/tla2tools.jar tlc2.TLC -deadlock -workers 1 -config specs/Http1Framing.cfg specs/Http1Framing.tla
java -XX:+UseParallelGC -cp /path/to/tla2tools.jar tlc2.TLC -deadlock -workers 1 -config specs/WebSocketLifecycle.cfg specs/WebSocketLifecycle.tla
```

Latest TLC2 verification results (0 errors across every spec):

| Spec | States Generated | Distinct States |
| --- | ---: | ---: |
| `RateLimit` | 2,596 | 979 |
| `Http1Framing` | 374 | 205 |
| `SecurityMiddleware` | 73 | 73 |
| `WebSocketLifecycle` | 39 | 22 |
| `SessionLifecycle` | 9 | 4 |

Every specification above is also exhaustively proved directly inside `blood test` using Anomaly's `pkg/verify` model checker (`Proof.Proved`), with conformance checks against the live middleware/handlers and mutation checks verifying each invariant catches real bugs.
