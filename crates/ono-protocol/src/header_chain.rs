use crate::{Network, ProtocolError};
use bitcoin::block::Header;
use bitcoin::consensus::Params;
use bitcoin::pow::CompactTarget;

/// Verifies a contiguous header segment after a trusted checkpoint.
///
/// `epoch_boundary` is the header at the first height of the checkpoint's current
/// difficulty period. It lets a segment crossing a retarget validate the exact Core rule
/// without downloading history before the checkpoint.
///
/// # Errors
///
/// Returns a malformed error for broken linkage, target limits, proof of work, difficulty,
/// height overflow, or an inconsistent difficulty-boundary checkpoint.
pub fn verify_header_segment(
    network: Network,
    checkpoint_height: u32,
    checkpoint: Header,
    epoch_boundary_height: u32,
    epoch_boundary: Header,
    headers: &[Header],
) -> Result<(), ProtocolError> {
    let bitcoin_network = match network {
        Network::Mainnet => bitcoin::Network::Bitcoin,
        Network::Signet => bitcoin::Network::Signet,
        Network::Regtest => bitcoin::Network::Regtest,
    };
    let params = Params::new(bitcoin_network);
    let interval = u32::try_from(params.difficulty_adjustment_interval())
        .map_err(|_| ProtocolError::Overflow)?;
    if epoch_boundary_height > checkpoint_height
        || checkpoint_height - epoch_boundary_height >= interval
        || epoch_boundary_height % interval != 0
    {
        return Err(ProtocolError::Malformed(
            "header checkpoint difficulty boundary",
        ));
    }
    validate_pow(&params, &checkpoint)?;
    validate_pow(&params, &epoch_boundary)?;

    let mut previous = checkpoint;
    let mut boundary = epoch_boundary;
    for (offset, header) in headers.iter().enumerate() {
        let height = checkpoint_height
            .checked_add(u32::try_from(offset).map_err(|_| ProtocolError::Overflow)? + 1)
            .ok_or(ProtocolError::Overflow)?;
        if header.prev_blockhash != previous.block_hash() {
            return Err(ProtocolError::Malformed("Bitcoin header linkage"));
        }
        let expected = if params.no_pow_retargeting || height % interval != 0 {
            previous.bits
        } else {
            let timespan = previous
                .time
                .checked_sub(boundary.time)
                .ok_or(ProtocolError::Malformed("Bitcoin retarget timestamp order"))?;
            CompactTarget::from_next_work_required(previous.bits, u64::from(timespan), &params)
        };
        if header.bits != expected {
            return Err(ProtocolError::Malformed("Bitcoin header difficulty"));
        }
        validate_pow(&params, header)?;
        previous = *header;
        if height % interval == 0 {
            boundary = *header;
        }
    }
    Ok(())
}

fn validate_pow(params: &Params, header: &Header) -> Result<(), ProtocolError> {
    if header.target() > params.max_attainable_target {
        return Err(ProtocolError::Malformed(
            "Bitcoin target above network limit",
        ));
    }
    header
        .validate_pow(header.target())
        .map_err(|_| ProtocolError::Malformed("Bitcoin header proof of work"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::blockdata::constants::genesis_block;
    use bitcoin::hashes::Hash;

    #[test]
    fn verifies_linkage_difficulty_and_pow() {
        let genesis = genesis_block(bitcoin::Network::Regtest).header;
        let mut next = Header {
            version: genesis.version,
            prev_blockhash: genesis.block_hash(),
            merkle_root: genesis.merkle_root,
            time: genesis.time + 1,
            bits: genesis.bits,
            nonce: 0,
        };
        while next.validate_pow(next.target()).is_err() {
            next.nonce += 1;
        }
        assert!(verify_header_segment(Network::Regtest, 0, genesis, 0, genesis, &[next]).is_ok());
        next.prev_blockhash = bitcoin::BlockHash::all_zeros();
        assert!(verify_header_segment(Network::Regtest, 0, genesis, 0, genesis, &[next]).is_err());
    }
}
