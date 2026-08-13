use clap::{Parser, Subcommand, ValueEnum};
use ono_protocol::{Network, Scope, decode_onion_v3, epoch_start, slots_for_epoch};

mod bridge;
mod content_store;
mod gateway;
mod publisher;

#[derive(Parser)]
#[command(name = "ono", version, about = "Onion Network Observatory tools")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Validate an onion v3 hostname and print its identity public key.
    Onion { hostname: String },
    /// Compute the eligible ONO slots at a chain height.
    Slots {
        network: NetworkArg,
        scope: ScopeArg,
        tip: u32,
    },
    /// Run the optional paired loopback scheduler bridge.
    Bridge(bridge::BridgeArgs),
    /// Run the stateless Core-backed raw-chain gateway.
    Gateway(gateway::GatewayArgs),
    /// Run the commitment-gated content-addressed manifest store.
    ContentStore(content_store::ContentStoreArgs),
    /// Canonically encode a manifest JSON document.
    Manifest(publisher::ManifestArgs),
    /// Create the onion-hosted canonical ad-key delegation document.
    WellKnown(publisher::WellKnownArgs),
    /// Strictly verify a canonical manifest or delegation document.
    Verify(publisher::VerifyArgs),
    /// Generate or inspect an encrypted ad-signing key backup.
    Key(publisher::KeyArgs),
}

#[derive(Clone, Copy, ValueEnum)]
enum NetworkArg {
    Mainnet,
    Signet,
    Regtest,
}

#[derive(Clone, Copy, ValueEnum)]
enum ScopeArg {
    Hourly,
    Daily,
    Weekly,
    Monthly,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    match Cli::parse().command {
        Command::Onion { hostname } => println!("{}", hex::encode(decode_onion_v3(&hostname)?)),
        Command::Slots {
            network,
            scope,
            tip,
        } => {
            let network = match network {
                NetworkArg::Mainnet => Network::Mainnet,
                NetworkArg::Signet => Network::Signet,
                NetworkArg::Regtest => Network::Regtest,
            };
            let scope = match scope {
                ScopeArg::Hourly => Scope::Hourly,
                ScopeArg::Daily => Scope::Daily,
                ScopeArg::Weekly => Scope::Weekly,
                ScopeArg::Monthly => Scope::Monthly,
            };
            let start = epoch_start(network, scope, tip).ok_or("tip is before activation")?;
            let slots = slots_for_epoch(start).ok_or("slot height overflow")?;
            println!("epoch_start={start} slots={},{}", slots[0], slots[1]);
        }
        Command::Bridge(args) => bridge::run(args).await?,
        Command::Gateway(args) => gateway::run(args).await?,
        Command::ContentStore(args) => content_store::run(args).await?,
        Command::Manifest(args) => publisher::manifest(&args)?,
        Command::WellKnown(args) => publisher::well_known(&args)?,
        Command::Verify(args) => publisher::verify(&args)?,
        Command::Key(args) => publisher::key(&args)?,
    }
    Ok(())
}
