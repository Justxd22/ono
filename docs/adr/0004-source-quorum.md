# ADR-0004: Source quorum and local chain verification

- Status: Accepted
- Date: 2026-08-13

## Context

A browser usually cannot talk directly to Bitcoin P2P/Core. Trusting one HTTP provider
would let it fabricate blocks or censor records, while provider agreement alone can share
a common compromise.

## Decision

Bundle three diverse sources and require 2-of-3 agreement on block hashes. Starting from
pinned activation checkpoints, locally verify header linkage, target/proof of work,
difficulty rules, raw-block hash, and Merkle root. Freeze the last verified board when
quorum fails.

## Consequences

The browser downloads and validates a header chain and maintains checkpoints. Source
diversity and signed releases remain trust considerations. The behavior is slower than a
centralized API but makes provider faults visible and prevents silent single-source fallback.
