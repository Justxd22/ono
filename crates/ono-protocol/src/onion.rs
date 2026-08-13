use crate::ProtocolError;
use base32::Alphabet;
use sha3::{Digest, Sha3_256};

const CHECKSUM_DOMAIN: &[u8] = b".onion checksum";
const VERSION: u8 = 3;

#[must_use]
pub fn encode_onion_v3(public_key: &[u8; 32]) -> String {
    let checksum = checksum(public_key);
    let mut decoded = [0_u8; 35];
    decoded[..32].copy_from_slice(public_key);
    decoded[32..34].copy_from_slice(&checksum);
    decoded[34] = VERSION;
    format!(
        "{}.onion",
        base32::encode(Alphabet::Rfc4648Lower { padding: false }, &decoded)
    )
}

/// Decodes and verifies a canonical lowercase onion v3 hostname.
///
/// # Errors
///
/// Returns [`ProtocolError::Malformed`] when the suffix, Base32 label, version, or
/// checksum is invalid.
pub fn decode_onion_v3(hostname: &str) -> Result<[u8; 32], ProtocolError> {
    let label = hostname
        .strip_suffix(".onion")
        .ok_or(ProtocolError::Malformed("onion suffix"))?;
    if label.len() != 56 || label.bytes().any(|byte| byte.is_ascii_uppercase()) {
        return Err(ProtocolError::Malformed("onion label"));
    }
    let decoded = base32::decode(Alphabet::Rfc4648Lower { padding: false }, label)
        .ok_or(ProtocolError::Malformed("onion base32"))?;
    if decoded.len() != 35 || decoded[34] != VERSION {
        return Err(ProtocolError::Malformed("onion version"));
    }
    let public_key: [u8; 32] = decoded[..32]
        .try_into()
        .map_err(|_| ProtocolError::Malformed("onion key"))?;
    if decoded[32..34] != checksum(&public_key) {
        return Err(ProtocolError::Malformed("onion checksum"));
    }
    Ok(public_key)
}

fn checksum(public_key: &[u8; 32]) -> [u8; 2] {
    let digest = Sha3_256::digest([CHECKSUM_DOMAIN, public_key, &[VERSION]].concat());
    [digest[0], digest[1]]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let key = [42; 32];
        let hostname = encode_onion_v3(&key);
        assert_eq!(hostname.len(), 62);
        assert_eq!(decode_onion_v3(&hostname), Ok(key));
    }
}
