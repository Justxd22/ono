# ADR-0001: Browser verification without an ad index

- Status: Accepted
- Date: 2026-08-13

## Context

A conventional directory server would become the authority over discovery, ordering,
availability, and censorship. Scanning every Bitcoin block is impractical for a cold web
client, but ONO timing restricts current records to at most eight distinct blocks.

## Decision

The browser reconstructs current boards from qualifying raw blocks. Official services may
provide raw-chain transport, broadcast, content by hash, and signed endpoint/safety policy,
but MUST NOT return an advertisement list or rank. Previous epochs are on demand.

## Consequences

Clients do more cryptographic work and need robust source verification/caching. Fresh views
degrade when quorum is unavailable. In exchange, ordering remains independently reproducible
and no advertisement database becomes protocol infrastructure.
