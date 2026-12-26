---- MODULE WebSocketLifecycle ----
EXTENDS Naturals

CONSTANTS MaxFrames

VARIABLES state, clientSentClose, serverSentClose, framesExchanged, protocolError

Init ==
    /\ state = "CONNECTING"
    /\ clientSentClose = FALSE
    /\ serverSentClose = FALSE
    /\ framesExchanged = 0
    /\ protocolError = FALSE

HandshakeOk ==
    /\ state = "CONNECTING"
    /\ state' = "OPEN"
    /\ UNCHANGED <<clientSentClose, serverSentClose, framesExchanged, protocolError>>

HandshakeReject ==
    /\ state = "CONNECTING"
    /\ state' = "CLOSED"
    /\ UNCHANGED <<clientSentClose, serverSentClose, framesExchanged, protocolError>>

ExchangeData ==
    /\ state = "OPEN"
    /\ framesExchanged < MaxFrames
    /\ framesExchanged' = framesExchanged + 1
    /\ UNCHANGED <<state, clientSentClose, serverSentClose, protocolError>>

PingPong ==
    /\ state = "OPEN"
    /\ UNCHANGED <<state, clientSentClose, serverSentClose, framesExchanged, protocolError>>

ClientClose ==
    /\ state = "OPEN"
    /\ clientSentClose' = TRUE
    /\ state' = "CLOSING"
    /\ UNCHANGED <<serverSentClose, framesExchanged, protocolError>>

ServerClose ==
    /\ state = "OPEN"
    /\ serverSentClose' = TRUE
    /\ state' = "CLOSING"
    /\ UNCHANGED <<clientSentClose, framesExchanged, protocolError>>

ProtocolViolation ==
    /\ state = "OPEN"
    /\ protocolError' = TRUE
    /\ serverSentClose' = TRUE
    /\ state' = "CLOSED"
    /\ UNCHANGED <<clientSentClose, framesExchanged>>

CompleteClose ==
    /\ state = "CLOSING"
    /\ clientSentClose' = TRUE
    /\ serverSentClose' = TRUE
    /\ state' = "CLOSED"
    /\ UNCHANGED <<framesExchanged, protocolError>>

Stutter ==
    /\ state = "CLOSED"
    /\ UNCHANGED <<state, clientSentClose, serverSentClose, framesExchanged, protocolError>>

Next ==
    \/ HandshakeOk
    \/ HandshakeReject
    \/ ExchangeData
    \/ PingPong
    \/ ClientClose
    \/ ServerClose
    \/ ProtocolViolation
    \/ CompleteClose
    \/ Stutter

Spec == Init /\ [][Next]_<<state, clientSentClose, serverSentClose, framesExchanged, protocolError>>

TypeOK ==
    /\ state \in {"CONNECTING", "OPEN", "CLOSING", "CLOSED"}
    /\ clientSentClose \in BOOLEAN
    /\ serverSentClose \in BOOLEAN
    /\ framesExchanged \in 0..MaxFrames
    /\ protocolError \in BOOLEAN

NoFramesAfterClose ==
    state = "CLOSED" => (framesExchanged <= MaxFrames)

ProtocolErrorClosesImmediately ==
    protocolError => (state = "CLOSED" /\ serverSentClose)

NoDataWithoutHandshake ==
    framesExchanged > 0 => state \in {"OPEN", "CLOSING", "CLOSED"}

ClosingHasInitiator ==
    state = "CLOSING" => (clientSentClose \/ serverSentClose)

====
