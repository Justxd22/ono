use crate::ProtocolError;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[repr(u8)]
pub enum Network {
    Mainnet = 0,
    Signet = 1,
    Regtest = 2,
}

impl Network {
    #[must_use]
    pub const fn activation_height(self) -> u32 {
        match self {
            Self::Mainnet => 980_640,
            Self::Signet => 324_000,
            Self::Regtest => 0,
        }
    }
}

impl TryFrom<u8> for Network {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Mainnet),
            1 => Ok(Self::Signet),
            2 => Ok(Self::Regtest),
            _ => Err(ProtocolError::Unsupported("network")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[repr(u8)]
pub enum Scope {
    Hourly = 0,
    Daily = 1,
    Weekly = 2,
    Monthly = 3,
}

impl Scope {
    #[must_use]
    pub const fn period(self) -> u32 {
        match self {
            Self::Hourly => 6,
            Self::Daily => 144,
            Self::Weekly => 1_008,
            Self::Monthly => 4_320,
        }
    }
}

impl TryFrom<u8> for Scope {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Hourly),
            1 => Ok(Self::Daily),
            2 => Ok(Self::Weekly),
            3 => Ok(Self::Monthly),
            _ => Err(ProtocolError::Unsupported("scope")),
        }
    }
}

#[must_use]
pub const fn epoch_start(network: Network, scope: Scope, height: u32) -> Option<u32> {
    let activation = network.activation_height();
    if height < activation {
        return None;
    }
    Some(activation + ((height - activation) / scope.period()) * scope.period())
}

#[must_use]
pub const fn slots_for_epoch(start: u32) -> Option<[u32; 2]> {
    match (start.checked_add(1), start.checked_add(2)) {
        (Some(first), Some(second)) => Some([first, second]),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ParityVector {
        network: String,
        scope: String,
        tip: u32,
        epoch_start: Option<u32>,
        heights: Vec<u32>,
    }

    #[test]
    fn activation_relative_epochs() {
        assert_eq!(
            epoch_start(Network::Mainnet, Scope::Hourly, 980_640),
            Some(980_640)
        );
        assert_eq!(
            epoch_start(Network::Mainnet, Scope::Hourly, 980_645),
            Some(980_640)
        );
        assert_eq!(
            epoch_start(Network::Mainnet, Scope::Hourly, 980_646),
            Some(980_646)
        );
        assert_eq!(epoch_start(Network::Mainnet, Scope::Hourly, 980_639), None);
    }

    #[test]
    fn boundary_is_not_a_slot() {
        assert_eq!(slots_for_epoch(100), Some([101, 102]));
    }

    #[test]
    fn shared_browser_parity_vectors_match_native_protocol() {
        let vectors: Vec<ParityVector> =
            serde_json::from_str(include_str!("../../../apps/web/src/parity-v1.json")).unwrap();
        for vector in vectors {
            let network = match vector.network.as_str() {
                "mainnet" => Network::Mainnet,
                "signet" => Network::Signet,
                value => panic!("unsupported parity network {value}"),
            };
            let scope = match vector.scope.as_str() {
                "hourly" => Scope::Hourly,
                "daily" => Scope::Daily,
                "weekly" => Scope::Weekly,
                "monthly" => Scope::Monthly,
                value => panic!("unsupported parity scope {value}"),
            };
            let epoch = epoch_start(network, scope, vector.tip);
            let heights = epoch
                .and_then(slots_for_epoch)
                .map(|slots| {
                    slots
                        .into_iter()
                        .filter(|height| *height <= vector.tip)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            assert_eq!(epoch, vector.epoch_start);
            assert_eq!(heights, vector.heights);
        }
    }
}
