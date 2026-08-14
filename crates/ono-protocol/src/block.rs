use crate::{ChainPosition, MAGIC, Network, Observation, PAYLOAD_LEN, SignedRecordV1};
use bitcoin::Network as BitcoinNetwork;
use bitcoin::consensus::Params;
use bitcoin::consensus::deserialize;
use bitcoin::hashes::Hash;
use bitcoin::{Block, Transaction};

/// Parses all valid ONO observations from an already chain-verified raw block.
///
/// A transaction contributes only when it contains exactly one recognized v1 envelope.
/// Malformed candidates are ignored; callers can count them separately before invoking
/// this trusted-results API when diagnostics are required.
///
/// # Errors
///
/// Returns a malformed error when the raw Bitcoin block cannot be decoded or a transaction
/// index cannot fit into the protocol position type.
pub fn parse_block_observations(
    network: Network,
    height: u32,
    raw_block: &[u8],
) -> Result<Vec<Observation>, crate::ProtocolError> {
    let block: Block =
        deserialize(raw_block).map_err(|_| crate::ProtocolError::Malformed("bitcoin block"))?;
    let bitcoin_network = match network {
        Network::Mainnet => BitcoinNetwork::Bitcoin,
        Network::Signet => BitcoinNetwork::Signet,
        Network::Regtest => BitcoinNetwork::Regtest,
    };
    let params = Params::new(bitcoin_network);
    if block.header.target() > params.max_attainable_target {
        return Err(crate::ProtocolError::Malformed(
            "bitcoin target above network limit",
        ));
    }
    block
        .header
        .validate_pow(block.header.target())
        .map_err(|_| crate::ProtocolError::Malformed("bitcoin proof of work"))?;
    if !block.check_merkle_root() {
        return Err(crate::ProtocolError::Malformed("bitcoin merkle root"));
    }
    let mut observations = Vec::new();

    for (tx_index, transaction) in block.txdata.iter().enumerate() {
        let tx_index = u32::try_from(tx_index)
            .map_err(|_| crate::ProtocolError::ResourceLimit("transactions per block"))?;
        let candidates: Vec<_> = transaction
            .output
            .iter()
            .enumerate()
            .filter_map(|(output_index, output)| {
                extract_v1_payload(output.script_pubkey.as_bytes())
                    .map(|payload| (output_index, output, payload))
            })
            .collect();

        if candidates.len() != 1 {
            continue;
        }
        let (output_index, output, payload) = candidates[0];
        let Ok(record) = SignedRecordV1::parse(payload) else {
            continue;
        };
        if record
            .record
            .validate_for_output(network, height, output.value.to_sat())
            .is_err()
        {
            continue;
        }
        let output_index = u32::try_from(output_index)
            .map_err(|_| crate::ProtocolError::ResourceLimit("outputs per transaction"))?;
        observations.push(Observation {
            record,
            position: ChainPosition {
                height,
                tx_index,
                output_index,
            },
            txid: transaction.compute_txid().to_byte_array(),
        });
    }
    Ok(observations)
}

/// Finds the single recognized v1 output in an unconfirmed transaction and verifies signature,
/// network, encoded value, and minimum burn. Timing remains a block-confirmation property.
///
/// # Errors
///
/// Returns a malformed, network, value, minimum, or signature error. Multiple recognized v1
/// outputs are rejected.
pub fn parse_transaction_record(
    network: Network,
    transaction: &Transaction,
) -> Result<(SignedRecordV1, u32), crate::ProtocolError> {
    let candidates: Vec<_> = transaction
        .output
        .iter()
        .enumerate()
        .filter_map(|(index, output)| {
            extract_v1_payload(output.script_pubkey.as_bytes())
                .map(|payload| (index, output, payload))
        })
        .collect();
    if candidates.len() != 1 {
        return Err(crate::ProtocolError::Malformed(
            "recognized ONO output count",
        ));
    }
    let (index, output, payload) = candidates[0];
    let record = SignedRecordV1::parse(payload)?;
    if record.record.network != network {
        return Err(crate::ProtocolError::WrongNetwork);
    }
    if record.record.burn_sats < crate::MIN_BURN_SATS {
        return Err(crate::ProtocolError::BelowMinimum);
    }
    if record.record.burn_sats != output.value.to_sat() {
        return Err(crate::ProtocolError::ValueMismatch);
    }
    Ok((
        record,
        u32::try_from(index)
            .map_err(|_| crate::ProtocolError::ResourceLimit("outputs per transaction"))?,
    ))
}

fn extract_v1_payload(script: &[u8]) -> Option<&[u8]> {
    // OP_RETURN OP_PUSHDATA1 0xc4 <196-byte payload>. Minimal push for this length.
    if script.len() != PAYLOAD_LEN + 3
        || script[0] != 0x6a
        || script[1] != 0x4c
        || usize::from(script[2]) != PAYLOAD_LEN
    {
        return None;
    }
    let payload = &script[3..];
    (payload[..4] == MAGIC && payload[4] == 1).then_some(payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{Rng, RngCore, SeedableRng, rngs::StdRng};
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct BlockParityFixture {
        network_byte: u8,
        height: u32,
        raw_block_hex: String,
        expected_observations: usize,
        expected_board: Vec<ExpectedBoard>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ExpectedBoard {
        onion_key_hex: String,
        total_burn_sats: u64,
        earliest_tx_index: u32,
        latest_tx_index: u32,
        manifest_hash_hex: String,
        ad_key_hex: String,
        contribution_count: u32,
    }

    #[test]
    fn envelope_requires_minimal_single_push() {
        let mut script = vec![0x6a, 0x4c, 196];
        script.extend([0_u8; PAYLOAD_LEN]);
        script[3..7].copy_from_slice(&MAGIC);
        script[7] = 1;
        assert_eq!(
            extract_v1_payload(&script).map(<[u8]>::len),
            Some(PAYLOAD_LEN)
        );
        script.push(0);
        assert!(extract_v1_payload(&script).is_none());
    }

    #[test]
    fn shared_signed_block_fixture_parses_and_ranks_natively() {
        let fixture: BlockParityFixture =
            serde_json::from_str(include_str!("../../../apps/web/src/block-parity-v1.json"))
                .unwrap();
        let network = Network::try_from(fixture.network_byte).unwrap();
        let raw = hex::decode(fixture.raw_block_hex).unwrap();
        let observations = parse_block_observations(network, fixture.height, &raw).unwrap();
        assert_eq!(observations.len(), fixture.expected_observations);
        let board = crate::rank_observations(&observations).unwrap();
        assert_eq!(board.len(), fixture.expected_board.len());
        for (actual, expected) in board.iter().zip(&fixture.expected_board) {
            assert_eq!(hex::encode(actual.onion_key), expected.onion_key_hex);
            assert_eq!(actual.total_burn_sats, expected.total_burn_sats);
            assert_eq!(
                actual.earliest_position.tx_index,
                expected.earliest_tx_index
            );
            assert_eq!(actual.latest_position.tx_index, expected.latest_tx_index);
            assert_eq!(
                hex::encode(actual.manifest_hash),
                expected.manifest_hash_hex
            );
            assert_eq!(hex::encode(actual.ad_key), expected.ad_key_hex);
            assert_eq!(actual.contribution_count, expected.contribution_count);
        }
    }

    #[test]
    fn arbitrary_block_bytes_never_panic_or_escape_resource_bounds() {
        let mut rng = StdRng::seed_from_u64(0x4f4e_4f00_424c_4f43);
        for _ in 0..10_000 {
            let mut bytes = vec![0_u8; rng.gen_range(0..=2_048)];
            rng.fill_bytes(&mut bytes);
            let _ = parse_block_observations(Network::Regtest, 1, &bytes);
        }
    }
}
