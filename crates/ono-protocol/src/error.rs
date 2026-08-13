use thiserror::Error;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum ProtocolError {
    #[error("malformed data: {0}")]
    Malformed(&'static str),
    #[error("unsupported protocol value: {0}")]
    Unsupported(&'static str),
    #[error("invalid signature")]
    InvalidSignature,
    #[error("key bundle authentication failed")]
    DecryptionFailed,
    #[error("record is for the wrong network")]
    WrongNetwork,
    #[error("record is for the wrong epoch")]
    WrongEpoch,
    #[error("record did not confirm in an eligible slot")]
    WrongSlot,
    #[error("encoded burn does not equal output value")]
    ValueMismatch,
    #[error("burn is below the protocol minimum")]
    BelowMinimum,
    #[error("non-canonical encoding")]
    NonCanonical,
    #[error("integer overflow")]
    Overflow,
    #[error("resource limit exceeded: {0}")]
    ResourceLimit(&'static str),
}
