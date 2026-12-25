---- MODULE Http1Framing ----
EXTENDS Naturals

VARIABLES outcome, hasTE, hasCL, clCount, clConflict, headerBytes, bodyBytes, maxBody, headersComplete

vars == <<outcome, hasTE, hasCL, clCount, clConflict, headerBytes, bodyBytes, maxBody, headersComplete>>

Init ==
  /\ outcome = "Incomplete"
  /\ hasTE = FALSE
  /\ hasCL = FALSE
  /\ clCount = 0
  /\ clConflict = FALSE
  /\ headerBytes = 0
  /\ bodyBytes = 0
  /\ maxBody = 4
  /\ headersComplete = FALSE

RecvHeaderByte ==
  /\ outcome = "Incomplete"
  /\ ~headersComplete
  /\ headerBytes < 4
  /\ headerBytes' = headerBytes + 1
  /\ UNCHANGED <<outcome, hasTE, hasCL, clCount, clConflict, bodyBytes, maxBody, headersComplete>>

SeeTransferEncoding ==
  /\ outcome = "Incomplete"
  /\ ~headersComplete
  /\ hasTE' = TRUE
  /\ UNCHANGED <<outcome, hasCL, clCount, clConflict, headerBytes, bodyBytes, maxBody, headersComplete>>

SeeContentLength(conflict) ==
  /\ outcome = "Incomplete"
  /\ ~headersComplete
  /\ clCount < 2
  /\ hasCL' = TRUE
  /\ clCount' = clCount + 1
  /\ clConflict' = (clConflict \/ (hasCL /\ conflict))
  /\ UNCHANGED <<outcome, hasTE, headerBytes, bodyBytes, maxBody, headersComplete>>

FinishHeaders ==
  /\ outcome = "Incomplete"
  /\ ~headersComplete
  /\ headersComplete' = TRUE
  /\ outcome' = IF (hasTE /\ hasCL) \/ clConflict
                THEN "Invalid"
                ELSE IF hasCL
                     THEN "Incomplete"
                     ELSE "Complete"
  /\ UNCHANGED <<hasTE, hasCL, clCount, clConflict, headerBytes, bodyBytes, maxBody>>

RecvBodyByte ==
  /\ outcome = "Incomplete"
  /\ headersComplete
  /\ hasCL
  /\ bodyBytes < maxBody
  /\ bodyBytes' = bodyBytes + 1
  /\ outcome' = IF bodyBytes + 1 = maxBody THEN "Complete" ELSE "Incomplete"
  /\ UNCHANGED <<hasTE, hasCL, clCount, clConflict, headerBytes, maxBody, headersComplete>>

Next ==
  \/ RecvHeaderByte
  \/ SeeTransferEncoding
  \/ SeeContentLength(FALSE)
  \/ SeeContentLength(TRUE)
  \/ FinishHeaders
  \/ RecvBodyByte

Spec == Init /\ [][Next]_vars

\* RFC 9112 §6.3 anti-smuggling invariants.
NoTeAndClAccepted ==
  (outcome = "Complete") => ~(hasTE /\ hasCL)

NoConflictingClAccepted ==
  (outcome = "Complete") => ~clConflict

BodyCompleteBeforeAccept ==
  (outcome = "Complete" /\ hasCL) => bodyBytes = maxBody

====
