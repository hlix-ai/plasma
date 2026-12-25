# Plasma Formal TLA+ Specifications

These TLA+ specifications model Plasma's safety-critical protocols and mirror the executable Anomaly `pkg/verify` proofs 1-to-1:

| TLA+ Spec | Executable Blood Proof | Invariants / Liveness |
| --- | --- | --- |
| [RateLimit.tla](RateLimit.tla) | `packages/core/tests/verify_models_tests.blood` (`RlModel`, `RlLiveModel`) | `BoundedCount`, `ExactRemaining`, `WindowResetsAfterExpiry`, `ClientIsolation`, `EventuallyAdmitted` |
| [SessionLifecycle.tla](SessionLifecycle.tla) | `packages/core/tests/verify_models_tests.blood` (`SessModel`) | `NoDeletedSessionLeak`, `SetAlwaysMarksDirty`, `NoOrphanKey` |
| [SecurityMiddleware.tla](SecurityMiddleware.tla) | `packages/core/tests/verify_models_tests.blood` (`SecModel`) | `NoUnauthenticatedProtectedAccess`, `NoNonAdminAccess`, `NoEvilOriginAllowed`, `NoWildcardWithCredentials`, `PreflightNeverRunsHandler` |
| [Http1Framing.tla](Http1Framing.tla) | `packages/serve/tests/verify_http1_tests.blood` | `NoTeAndClAccepted`, `NoConflictingClAccepted`, `BodyCompleteBeforeAccept` |

## Running TLC (when installed)

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC -config specs/RateLimit.cfg specs/RateLimit.tla
java -cp /path/to/tla2tools.jar tlc2.TLC -config specs/SessionLifecycle.cfg specs/SessionLifecycle.tla
java -cp /path/to/tla2tools.jar tlc2.TLC -config specs/SecurityMiddleware.cfg specs/SecurityMiddleware.tla
java -cp /path/to/tla2tools.jar tlc2.TLC -config specs/Http1Framing.cfg specs/Http1Framing.tla
```

Because `tla2tools.jar` may not be installed in every environment, every specification above is also exhaustively proved directly inside `blood test` using Anomaly's `pkg/verify` model checker (`Proof.Proved`), with conformance checks against the live middleware/handlers and mutation checks verifying each invariant catches real bugs.
