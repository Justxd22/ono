use crate::{ProtocolError, SignedRecordV1};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct ChainPosition {
    pub height: u32,
    pub tx_index: u32,
    pub output_index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Observation {
    pub record: SignedRecordV1,
    pub position: ChainPosition,
    pub txid: [u8; 32],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BoardEntry {
    pub onion_key: [u8; 32],
    pub total_burn_sats: u64,
    pub earliest_position: ChainPosition,
    pub latest_position: ChainPosition,
    pub manifest_hash: [u8; 32],
    pub ad_key: [u8; 32],
    pub contribution_count: u32,
}

/// Deduplicates, aggregates, and deterministically orders verified observations.
///
/// # Errors
///
/// Returns [`ProtocolError::Overflow`] when an aggregate burn or contribution count
/// cannot be represented by the protocol types.
pub fn rank_observations(observations: &[Observation]) -> Result<Vec<BoardEntry>, ProtocolError> {
    let mut deduped = BTreeMap::<([u8; 32], u32), &Observation>::new();
    for observation in observations {
        let key = (observation.txid, observation.position.output_index);
        deduped
            .entry(key)
            .and_modify(|current| {
                if observation.position < current.position {
                    *current = observation;
                }
            })
            .or_insert(observation);
    }

    let mut grouped = BTreeMap::<[u8; 32], BoardEntry>::new();
    for observation in deduped.values() {
        let record = &observation.record.record;
        match grouped.get_mut(&record.onion_key) {
            Some(entry) => {
                entry.total_burn_sats = entry
                    .total_burn_sats
                    .checked_add(record.burn_sats)
                    .ok_or(ProtocolError::Overflow)?;
                entry.contribution_count = entry
                    .contribution_count
                    .checked_add(1)
                    .ok_or(ProtocolError::Overflow)?;
                entry.earliest_position = entry.earliest_position.min(observation.position);
                if observation.position > entry.latest_position {
                    entry.latest_position = observation.position;
                    entry.manifest_hash = record.manifest_hash;
                    entry.ad_key = record.ad_key;
                }
            }
            None => {
                grouped.insert(
                    record.onion_key,
                    BoardEntry {
                        onion_key: record.onion_key,
                        total_burn_sats: record.burn_sats,
                        earliest_position: observation.position,
                        latest_position: observation.position,
                        manifest_hash: record.manifest_hash,
                        ad_key: record.ad_key,
                        contribution_count: 1,
                    },
                );
            }
        }
    }
    let mut entries: Vec<_> = grouped.into_values().collect();
    entries.sort_by(|left, right| {
        right
            .total_burn_sats
            .cmp(&left.total_burn_sats)
            .then_with(|| left.earliest_position.cmp(&right.earliest_position))
            .then_with(|| left.onion_key.cmp(&right.onion_key))
    });
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Network, RecordV1, Scope};
    use ed25519_dalek::SigningKey;

    #[test]
    fn ranking_is_permutation_invariant_and_deduplicates_earliest_position() {
        let mut observations = vec![
            observation(1, 4_000, 2, 1, 1, 1),
            observation(1, 2_000, 3, 2, 2, 2),
            observation(2, 6_000, 1, 3, 3, 3),
            observation(3, 6_000, 1, 4, 4, 4),
        ];
        let mut later_duplicate = observations[0].clone();
        later_duplicate.position.height = 2;
        later_duplicate.position.tx_index = 99;
        observations.push(later_duplicate);
        let expected = rank_observations(&observations).unwrap();
        assert_eq!(expected.len(), 3);
        assert_eq!(expected[0].onion_key, [2; 32]);
        assert_eq!(expected[1].onion_key, [3; 32]);
        assert_eq!(expected[2].total_burn_sats, 6_000);
        assert_eq!(expected[2].contribution_count, 2);
        assert_eq!(expected[2].earliest_position.tx_index, 2);
        assert_eq!(expected[2].latest_position.tx_index, 3);

        observations.reverse();
        assert_eq!(rank_observations(&observations).unwrap(), expected);
        observations.rotate_left(2);
        assert_eq!(rank_observations(&observations).unwrap(), expected);
    }

    #[test]
    fn aggregation_overflow_fails_closed() {
        let observations = [
            observation(1, u64::MAX, 1, 1, 1, 1),
            observation(1, 1, 2, 2, 2, 2),
        ];
        assert_eq!(
            rank_observations(&observations),
            Err(ProtocolError::Overflow)
        );
    }

    fn observation(
        onion: u8,
        burn_sats: u64,
        tx_index: u32,
        txid: u8,
        manifest: u8,
        nonce: u8,
    ) -> Observation {
        let key = SigningKey::from_bytes(&[7; 32]);
        Observation {
            record: RecordV1 {
                network: Network::Regtest,
                scope: Scope::Hourly,
                epoch_start: 0,
                burn_sats,
                nonce: [nonce; 16],
                onion_key: [onion; 32],
                ad_key: key.verifying_key().to_bytes(),
                manifest_hash: [manifest; 32],
            }
            .sign(&key),
            position: ChainPosition {
                height: 1,
                tx_index,
                output_index: 0,
            },
            txid: [txid; 32],
        }
    }
}
