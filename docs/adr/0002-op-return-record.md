# ADR-0002: Fixed-size value-bearing OP_RETURN

- Status: Accepted
- Date: 2026-08-13

## Context

ONO needs one discoverable transaction commitment containing timing, identity, creative,
amount, and signature data. Fees are ambiguous and cannot serve as the ranked burn.

## Decision

Protocol v1 uses one exactly 196-byte payload in a single value-bearing `OP_RETURN` output.
The output value equals the encoded burn and is at least 1,000 sats. Fees never count.
Bitcoin Core 30+ policy is the operational baseline.

## Consequences

The burn is objective and parsing is bounded. Relay/miner support for a larger-than-legacy
OP_RETURN is an explicit availability risk and must be proven during Signet soak. Future
format changes require a new protocol version and activation height.
