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
