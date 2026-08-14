use crate::ProtocolError;
use bitcoin::Txid;
use bitcoin::hashes::Hash;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use sha2::{Digest, Sha256};

const DOMAIN: &[u8] = b"ONO content upload v1\0";

#[must_use]
pub fn content_upload_digest(manifest_hash: &[u8; 32], txid: Txid) -> [u8; 32] {
    Sha256::digest([DOMAIN, manifest_hash, &txid.to_byte_array()].concat()).into()
}

#[must_use]
pub fn sign_content_upload(secret: &[u8; 32], manifest_hash: &[u8; 32], txid: Txid) -> [u8; 64] {
    SigningKey::from_bytes(secret)
        .sign(&content_upload_digest(manifest_hash, txid))
        .to_bytes()
}

/// Verifies that the record's ad key authorized a content-store upload.
///
/// # Errors
///
/// Returns an invalid-signature error for malformed keys/signatures or authorization failure.
pub fn verify_content_upload(
    ad_key: &[u8; 32],
    manifest_hash: &[u8; 32],
    txid: Txid,
    signature: &[u8; 64],
) -> Result<(), ProtocolError> {
    let key = VerifyingKey::from_bytes(ad_key).map_err(|_| ProtocolError::InvalidSignature)?;
    key.verify(
        &content_upload_digest(manifest_hash, txid),
        &Signature::from_bytes(signature),
    )
    .map_err(|_| ProtocolError::InvalidSignature)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upload_authorization_binds_hash_and_transaction() {
        let secret = [7; 32];
        let key = SigningKey::from_bytes(&secret).verifying_key().to_bytes();
        let txid = Txid::from_byte_array([3; 32]);
        let signature = sign_content_upload(&secret, &[2; 32], txid);
        assert!(verify_content_upload(&key, &[2; 32], txid, &signature).is_ok());
        assert!(verify_content_upload(&key, &[1; 32], txid, &signature).is_err());
        assert!(
            verify_content_upload(&key, &[2; 32], Txid::from_byte_array([4; 32]), &signature)
                .is_err()
        );
    }
}
