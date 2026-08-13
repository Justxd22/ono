# ADR-0005: Rust protocol core and WASM

- Status: Accepted
- Date: 2026-08-13

## Context

Separate browser and native implementations of binary parsing, timing, and ranking would
eventually disagree at security-sensitive edges.

## Decision

Rust 2024 `ono-protocol` is the only protocol implementation. Native CLI/services link it
directly; the browser uses thin WASM bindings inside a Web Worker. Cross-runtime golden
vectors are a release gate.

## Consequences

The web build has a WASM toolchain and boundary/size cost. TypeScript remains responsible
for orchestration, transport, and presentation only. Any behavior that cannot be shared
must be an adapter concern rather than duplicated protocol policy.
