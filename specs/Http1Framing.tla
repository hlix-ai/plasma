---- MODULE Http1Framing ----
EXTENDS Naturals

VARIABLES outcome, hasTE, hasCL, clCount, clConflict, isChunked, chunkDone, headerBytes, bodyBytes, maxBody, headersComplete

vars == <<outcome, hasTE, hasCL, clCount, clConflict, isChunked, chunkDone, headerBytes, bodyBytes, maxBody, headersComplete>>

Init ==
  /\ outcome = "Incomplete"
  /\ hasTE = FALSE
  /\ hasCL = FALSE
  /\ clCount = 0
  /\ clConflict = FALSE
  /\ isChunked = FALSE
  /\ chunkDone = FALSE
  /\ headerBytes = 0
  /\ bodyBytes = 0
  /\ maxBody = 4
  /\ headersComplete = FALSE

RecvHeaderByte ==
  /\ outcome = "Incomplete"
  /\ ~headersComplete
  /\ headerBytes < 4
  /\ headerBytes' = headerBytes + 1
  /\ UNCHANGED <<outcome, hasTE, hasCL, clCount, clConflict, isChunked, chunkDone, bodyBytes, maxBody, headersComplete>>

SeeTransferEncoding(chunked) ==
  /\ outcome = "Incomplete"
  /\ ~headersComplete
  /\ hasTE' = TRUE
  /\ isChunked' = (isChunked \/ chunked)
  /\ UNCHANGED <<outcome, hasCL, clCount, clConflict, chunkDone, headerBytes, bodyBytes, maxBody, headersComplete>>

SeeContentLength(conflict) ==
  /\ outcome = "Incomplete"
  /\ ~headersComplete
  /\ clCount < 2
  /\ hasCL' = TRUE
  /\ clCount' = clCount + 1
  /\ clConflict' = (clConflict \/ (hasCL /\ conflict))
  /\ UNCHANGED <<outcome, hasTE, isChunked, chunkDone, headerBytes, bodyBytes, maxBody, headersComplete>>

FinishHeaders ==
  /\ outcome = "Incomplete"
  /\ ~headersComplete
  /\ headersComplete' = TRUE
  /\ outcome' = IF (hasTE /\ hasCL) \/ clConflict \/ (hasTE /\ ~isChunked)
                THEN "Invalid"
                ELSE IF hasCL \/ isChunked
                     THEN "Incomplete"
                     ELSE "Complete"
  /\ UNCHANGED <<hasTE, hasCL, clCount, clConflict, isChunked, chunkDone, headerBytes, bodyBytes, maxBody>>

RecvBodyByte ==
  /\ outcome = "Incomplete"
  /\ headersComplete
  /\ hasCL
  /\ ~isChunked
  /\ bodyBytes < maxBody
  /\ bodyBytes' = bodyBytes + 1
  /\ outcome' = IF bodyBytes + 1 = maxBody THEN "Complete" ELSE "Incomplete"
  /\ UNCHANGED <<hasTE, hasCL, clCount, clConflict, isChunked, chunkDone, headerBytes, maxBody, headersComplete>>

RecvChunk ==
  /\ outcome = "Incomplete"
  /\ headersComplete
  /\ isChunked
  /\ ~chunkDone
  /\ bodyBytes < maxBody
  /\ bodyBytes' = bodyBytes + 1
  /\ UNCHANGED <<outcome, hasTE, hasCL, clCount, clConflict, isChunked, chunkDone, headerBytes, maxBody, headersComplete>>

FinishChunked ==
  /\ outcome = "Incomplete"
  /\ headersComplete
  /\ isChunked
  /\ ~chunkDone
  /\ chunkDone' = TRUE
  /\ outcome' = "Complete"
  /\ UNCHANGED <<hasTE, hasCL, clCount, clConflict, isChunked, headerBytes, bodyBytes, maxBody, headersComplete>>

Next ==
  \/ RecvHeaderByte
  \/ SeeTransferEncoding(TRUE)
  \/ SeeTransferEncoding(FALSE)
  \/ SeeContentLength(FALSE)
  \/ SeeContentLength(TRUE)
  \/ FinishHeaders
  \/ RecvBodyByte
  \/ RecvChunk
  \/ FinishChunked

Spec == Init /\ [][Next]_vars

\* RFC 9112 §6.3 and §7.1 anti-smuggling invariants.
NoTeAndClAccepted ==
  (outcome = "Complete") => ~(hasTE /\ hasCL)

NoConflictingClAccepted ==
  (outcome = "Complete") => ~clConflict

BodyCompleteBeforeAccept ==
  (outcome = "Complete" /\ hasCL) => bodyBytes = maxBody

ChunkedCompleteBeforeAccept ==
  (outcome = "Complete" /\ isChunked) => chunkDone

====
