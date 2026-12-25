---- MODULE SecurityMiddleware ----
EXTENDS Naturals

Methods == {"GET", "OPTIONS"}
Paths == {"Public", "Protected", "Admin"}
Origins == {"None", "Allowed", "Evil"}
Auths == {"None", "Invalid", "User", "Admin"}

VARIABLES evaluated, method, path, origin, auth, status, acaoWildcard, acaoEvil, allowCreds, handlerRan

vars == <<evaluated, method, path, origin, auth, status, acaoWildcard, acaoEvil, allowCreds, handlerRan>>

Init ==
  /\ evaluated = FALSE
  /\ method = "GET"
  /\ path = "Public"
  /\ origin = "None"
  /\ auth = "None"
  /\ status = 0
  /\ acaoWildcard = FALSE
  /\ acaoEvil = FALSE
  /\ allowCreds = FALSE
  /\ handlerRan = FALSE

Evaluate(m, p, o, a) ==
  /\ ~evaluated
  /\ m \in Methods /\ p \in Paths /\ o \in Origins /\ a \in Auths
  /\ evaluated' = TRUE
  /\ method' = m
  /\ path' = p
  /\ origin' = o
  /\ auth' = a
  /\ LET allowedOrigin == (o = "Allowed")
         authed == (a \in {"User", "Admin"})
         adminOk == (a = "Admin")
     IN IF m = "OPTIONS"
        THEN /\ status' = IF allowedOrigin THEN 204 ELSE 403
             /\ acaoWildcard' = FALSE
             /\ acaoEvil' = FALSE
             /\ allowCreds' = allowedOrigin
             /\ handlerRan' = FALSE
        ELSE /\ status' = CASE p = "Public" -> 200
                            [] p = "Protected" -> IF authed THEN 200 ELSE 401
                            [] OTHER -> IF ~authed THEN 401 ELSE IF adminOk THEN 200 ELSE 403
             /\ acaoWildcard' = FALSE
             /\ acaoEvil' = FALSE
             /\ allowCreds' = allowedOrigin
             /\ handlerRan' = (status' = 200)

Next == \E m \in Methods, p \in Paths, o \in Origins, a \in Auths : Evaluate(m, p, o, a)

Spec == Init /\ [][Next]_vars

\* Security invariants (mapped 1-to-1 to SecModel in verify_models_tests.blood).
NoUnauthenticatedProtectedAccess ==
  (evaluated /\ path = "Protected" /\ handlerRan) => auth \in {"User", "Admin"}

NoNonAdminAccess ==
  (evaluated /\ path = "Admin" /\ handlerRan) => auth = "Admin"

NoEvilOriginAllowed ==
  evaluated => ~acaoEvil

NoWildcardWithCredentials ==
  evaluated => ~(acaoWildcard /\ allowCreds)

PreflightNeverRunsHandler ==
  (evaluated /\ method = "OPTIONS") => ~handlerRan

====
