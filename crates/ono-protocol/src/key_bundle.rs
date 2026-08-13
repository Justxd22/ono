use crate::ProtocolError;
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use ed25519_dalek::SigningKey;
use zeroize::Zeroizing;

const MAGIC: &[u8; 8] = b"ONO_KEY\0";
const VERSION: u8 = 1;
const MEMORY_KIB: u32 = 65_536;
const PASSES: u32 = 3;
const PARALLELISM: u8 = 1;
const HEADER_LEN: usize = 8 + 1 + 4 + 4 + 1 + 16 + 24 + 32;
const CIPHERTEXT_LEN: usize = 32 + 16;
const BUNDLE_LEN: usize = HEADER_LEN + CIPHERTEXT_LEN;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptedAdKeyBundleV1 {
    pub salt: [u8; 16],
    pub nonce: [u8; 24],
    pub public_key: [u8; 32],
    ciphertext: [u8; CIPHERTEXT_LEN],
}

impl EncryptedAdKeyBundleV1 {
    /// Strictly parses the fixed-size encrypted ad-key bundle format.
    ///
    /// # Errors
    ///
    /// Returns a malformed or unsupported error for wrong bytes or KDF parameters.
    pub fn parse(bytes: &[u8]) -> Result<Self, ProtocolError> {
        if bytes.len() != BUNDLE_LEN || &bytes[..8] != MAGIC || bytes[8] != VERSION {
            return Err(ProtocolError::Malformed("encrypted ad-key bundle"));
        }
        if u32::from_be_bytes(array(&bytes[9..13])?) != MEMORY_KIB
            || u32::from_be_bytes(array(&bytes[13..17])?) != PASSES
            || bytes[17] != PARALLELISM
        {
            return Err(ProtocolError::Unsupported("ad-key KDF parameters"));
        }
        Ok(Self {
            salt: array(&bytes[18..34])?,
            nonce: array(&bytes[34..58])?,
            public_key: array(&bytes[58..90])?,
            ciphertext: array(&bytes[90..])?,
        })
    }

    #[must_use]
    pub fn encode(&self) -> [u8; BUNDLE_LEN] {
        let mut bytes = [0_u8; BUNDLE_LEN];
        bytes[..8].copy_from_slice(MAGIC);
        bytes[8] = VERSION;
        bytes[9..13].copy_from_slice(&MEMORY_KIB.to_be_bytes());
        bytes[13..17].copy_from_slice(&PASSES.to_be_bytes());
        bytes[17] = PARALLELISM;
        bytes[18..34].copy_from_slice(&self.salt);
        bytes[34..58].copy_from_slice(&self.nonce);
        bytes[58..90].copy_from_slice(&self.public_key);
        bytes[90..].copy_from_slice(&self.ciphertext);
        bytes
    }
}

/// Encrypts a 32-byte Ed25519 ad secret using fixed v1 Argon2id/XChaCha20 parameters.
/// Salt and nonce must come from an OS CSPRNG and are explicit to keep the core deterministic.
///
/// # Errors
///
/// Returns a resource or encryption error for invalid passwords or cryptographic failure.
pub fn encrypt_ad_key_bundle(
    secret: &[u8; 32],
    password: &[u8],
    salt: [u8; 16],
    nonce: [u8; 24],
) -> Result<EncryptedAdKeyBundleV1, ProtocolError> {
    validate_password(password)?;
    let public_key = SigningKey::from_bytes(secret).verifying_key().to_bytes();
    let mut bundle = EncryptedAdKeyBundleV1 {
        salt,
        nonce,
        public_key,
        ciphertext: [0; CIPHERTEXT_LEN],
    };
    let aad = bundle.encode();
    let key = derive_key(password, &salt)?;
    let ciphertext = XChaCha20Poly1305::new_from_slice(key.as_ref())
        .map_err(|_| ProtocolError::Malformed("ad-key encryption key"))?
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: secret,
                aad: &aad[..HEADER_LEN],
            },
        )
        .map_err(|_| ProtocolError::DecryptionFailed)?;
    bundle.ciphertext.copy_from_slice(&ciphertext);
    Ok(bundle)
}

/// Authenticates and decrypts an encrypted ad-key bundle.
///
/// # Errors
///
/// Returns a uniform authentication failure for a wrong password, mutation, or key mismatch.
pub fn decrypt_ad_key_bundle(
    bundle: &EncryptedAdKeyBundleV1,
    password: &[u8],
) -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
    validate_password(password)?;
    let encoded = bundle.encode();
    let key = derive_key(password, &bundle.salt)?;
    let plaintext = XChaCha20Poly1305::new_from_slice(key.as_ref())
        .map_err(|_| ProtocolError::DecryptionFailed)?
        .decrypt(
            XNonce::from_slice(&bundle.nonce),
            Payload {
                msg: &bundle.ciphertext,
                aad: &encoded[..HEADER_LEN],
            },
        )
        .map_err(|_| ProtocolError::DecryptionFailed)?;
    let secret: [u8; 32] = plaintext
        .as_slice()
        .try_into()
        .map_err(|_| ProtocolError::DecryptionFailed)?;
    let secret = Zeroizing::new(secret);
    if SigningKey::from_bytes(&secret).verifying_key().to_bytes() != bundle.public_key {
        return Err(ProtocolError::DecryptionFailed);
    }
    Ok(secret)
}

fn derive_key(password: &[u8], salt: &[u8; 16]) -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
    let params = Params::new(MEMORY_KIB, PASSES, u32::from(PARALLELISM), Some(32))
        .map_err(|_| ProtocolError::Malformed("Argon2id parameters"))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0_u8; 32]);
    argon
        .hash_password_into(password, salt, key.as_mut())
        .map_err(|_| ProtocolError::DecryptionFailed)?;
    Ok(key)
}

fn validate_password(password: &[u8]) -> Result<(), ProtocolError> {
    if password.is_empty() || password.len() > 1_024 {
        return Err(ProtocolError::ResourceLimit("ad-key password"));
    }
    Ok(())
}

fn array<const N: usize>(bytes: &[u8]) -> Result<[u8; N], ProtocolError> {
    bytes
        .try_into()
        .map_err(|_| ProtocolError::Malformed("encrypted ad-key bundle field"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_bundle_round_trip_and_authentication() {
        let secret = [7_u8; 32];
        let bundle =
            encrypt_ad_key_bundle(&secret, b"correct horse battery staple", [3; 16], [4; 24])
                .unwrap();
        let bytes = bundle.encode();
        let parsed = EncryptedAdKeyBundleV1::parse(&bytes).unwrap();
        assert_eq!(
            *decrypt_ad_key_bundle(&parsed, b"correct horse battery staple").unwrap(),
            secret
        );
        assert!(decrypt_ad_key_bundle(&parsed, b"wrong password").is_err());

        let mut mutated = bytes;
        mutated[100] ^= 1;
        let mutated = EncryptedAdKeyBundleV1::parse(&mutated).unwrap();
        assert!(decrypt_ad_key_bundle(&mutated, b"correct horse battery staple").is_err());
    }
}
