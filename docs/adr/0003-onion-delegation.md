# ADR-0003: Tor-authenticated delegated ad keys

- Status: Accepted
- Date: 2026-08-13

## Context

Asking an operator to use or export the Tor onion identity secret creates unacceptable
key-compromise risk. An advertisement still needs a way to observe that a service authorizes
an independently managed ad signing key.

## Decision

The service publishes canonical delegation CBOR at
`/.well-known/ono/v1/delegation.cbor`. Fetching that exact document from the exact onion
hostname over Tor establishes a time-stamped service-control observation. It may authorize
one to three Ed25519 ad keys for at most 12,960 blocks. ONO never handles the onion secret.

## Consequences

Verification requires Tor and is on demand for privacy. Clearnet users can verify burn and
ad signature but must see ownership as unverified. Delegation is observational rather than
a signature by the onion key; removal/revocation affects current presentation, not past
blockchain evidence.
