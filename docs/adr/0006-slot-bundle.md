# ADR-0006: Slot replacement and cancel bundles

- Status: Accepted
- Date: 2026-08-13

## Context

An advertisement is valid only in two block heights. Broadcast timing and miner selection
are uncertain; broadcasting a late burn could irreversibly destroy funds without rank.

## Decision

Construct three pre-reviewed, fully signed, shared-input conflicts: a primary targeting the
first slot, a higher-fee RBF replacement targeting the second, and a still-higher-fee
refund/cancel transaction locktimed for after the window. Support manual operation and a
loopback height-aware scheduler.

## Consequences

This reduces but cannot eliminate missed-slot loss. Wallets must sign multiple labeled
PSBTs and all finalized semantics must be revalidated. Miner policy can ignore replacement
intent, and confirmation of any conflict permanently ends the bundle workflow.
