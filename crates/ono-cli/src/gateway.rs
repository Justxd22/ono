use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use clap::{Args, ValueEnum};
use ono_protocol::{Network, parse_transaction_record};
use reqwest::Client;
use serde::Serialize;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

#[derive(Debug, Args)]
pub struct GatewayArgs {
    #[arg(long, value_enum, default_value_t = GatewayNetwork::Signet)]
    network: GatewayNetwork,
    #[arg(long)]
    bitcoin_rpc_url: String,
    #[arg(long, default_value = "http://127.0.0.1:5173")]
    allow_origin: String,
    #[arg(long, default_value_t = 8080)]
    port: u16,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum GatewayNetwork {
    Mainnet,
    Signet,
    Regtest,
}

impl GatewayNetwork {
    const fn protocol(self) -> Network {
        match self {
            Self::Mainnet => Network::Mainnet,
            Self::Signet => Network::Signet,
            Self::Regtest => Network::Regtest,
        }
    }
    const fn path(self) -> &'static str {
        match self {
            Self::Mainnet => "mainnet",
            Self::Signet => "signet",
            Self::Regtest => "regtest",
        }
    }
}

#[derive(Clone)]
struct GatewayState {
    network: GatewayNetwork,
    rpc_url: String,
    client: Client,
    request_id: Arc<AtomicU64>,
}

#[derive(Serialize)]
struct Tip {
    height: u32,
    hash: String,
}

pub async fn run(args: GatewayArgs) -> Result<(), Box<dyn std::error::Error>> {
    let allowed_origin: HeaderValue = args.allow_origin.parse()?;
    let state = GatewayState {
        network: args.network,
        rpc_url: args.bitcoin_rpc_url,
        client: Client::builder()
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        request_id: Arc::new(AtomicU64::new(0)),
    };
    let app = Router::new()
        .route("/ono/v1/bitcoin/{network}/tip", get(tip))
        .route(
            "/ono/v1/bitcoin/{network}/block-height/{height}",
            get(block_height),
        )
        .route("/ono/v1/bitcoin/{network}/header/{hash}", get(raw_header))
        .route("/ono/v1/bitcoin/{network}/block/{hash}", get(raw_block))
        .route("/ono/v1/bitcoin/{network}/tx", post(broadcast))
        .layer(DefaultBodyLimit::max(400_000))
        .layer(
            CorsLayer::new()
                .allow_origin(allowed_origin)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([header::CONTENT_TYPE]),
        )
        .layer(TraceLayer::new_for_http())
        .with_state(state);
    let listener = TcpListener::bind(SocketAddr::new(
        IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        args.port,
    ))
    .await?;
    println!(
        "ONO raw-chain gateway listening on http://{} for {}",
        listener.local_addr()?,
        args.network.path()
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn tip(
    State(state): State<GatewayState>,
    Path(network): Path<String>,
) -> Result<Json<Tip>, GatewayError> {
    require_network(&state, &network)?;
    let height: u32 = rpc(&state, "getblockcount", serde_json::json!([])).await?;
    let hash: String = rpc(&state, "getblockhash", serde_json::json!([height])).await?;
    Ok(Json(Tip { height, hash }))
}

async fn block_height(
    State(state): State<GatewayState>,
    Path((network, height)): Path<(String, u32)>,
) -> Result<Text, GatewayError> {
    require_network(&state, &network)?;
    Ok(Text(
        rpc(&state, "getblockhash", serde_json::json!([height])).await?,
    ))
}

async fn raw_header(
    State(state): State<GatewayState>,
    Path((network, hash)): Path<(String, String)>,
) -> Result<Binary, GatewayError> {
    require_network(&state, &network)?;
    validate_hash(&hash)?;
    let value: String = rpc(&state, "getblockheader", serde_json::json!([hash, false])).await?;
    let bytes = hex::decode(value)
        .map_err(|_| GatewayError::upstream("Core returned malformed header hex"))?;
    if bytes.len() != 80 {
        return Err(GatewayError::upstream("Core returned a non-80-byte header"));
    }
    Ok(Binary(bytes))
}

async fn raw_block(
    State(state): State<GatewayState>,
    Path((network, hash)): Path<(String, String)>,
) -> Result<Binary, GatewayError> {
    require_network(&state, &network)?;
    validate_hash(&hash)?;
    let value: String = rpc(&state, "getblock", serde_json::json!([hash, 0])).await?;
    let bytes = hex::decode(value)
        .map_err(|_| GatewayError::upstream("Core returned malformed block hex"))?;
    if bytes.len() > 4_500_000 {
        return Err(GatewayError::upstream("Core block exceeds gateway limit"));
    }
    Ok(Binary(bytes))
}

async fn broadcast(
    State(state): State<GatewayState>,
    Path(network): Path<String>,
    body: Bytes,
) -> Result<Text, GatewayError> {
    require_network(&state, &network)?;
    let transaction: bitcoin::Transaction = bitcoin::consensus::deserialize(&body)
        .map_err(|_| GatewayError::bad("malformed raw transaction"))?;
    parse_transaction_record(state.network.protocol(), &transaction)
        .map_err(|error| GatewayError::bad(&format!("invalid ONO transaction: {error}")))?;
    let txid: String = rpc(
        &state,
        "sendrawtransaction",
        serde_json::json!([hex::encode(body)]),
    )
    .await?;
    Ok(Text(txid))
}

async fn rpc<T: serde::de::DeserializeOwned>(
    state: &GatewayState,
    method: &str,
    params: serde_json::Value,
) -> Result<T, GatewayError> {
    let id = state.request_id.fetch_add(1, Ordering::Relaxed);
    let response = state
        .client
        .post(&state.rpc_url)
        .json(&serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
        .send()
        .await
        .map_err(|error| GatewayError::upstream(&error.to_string()))?
        .error_for_status()
        .map_err(|error| GatewayError::upstream(&error.to_string()))?;
    let value: serde_json::Value = response
        .json()
        .await
        .map_err(|error| GatewayError::upstream(&error.to_string()))?;
    if !value["error"].is_null() {
        return Err(GatewayError::upstream(&format!(
            "Bitcoin Core error: {}",
            value["error"]
        )));
    }
    serde_json::from_value(value["result"].clone())
        .map_err(|error| GatewayError::upstream(&error.to_string()))
}

fn require_network(state: &GatewayState, value: &str) -> Result<(), GatewayError> {
    if value == state.network.path() {
        Ok(())
    } else {
        Err(GatewayError::bad("wrong configured network"))
    }
}
fn validate_hash(value: &str) -> Result<(), GatewayError> {
    if value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        Ok(())
    } else {
        Err(GatewayError::bad("invalid lowercase hash"))
    }
}

struct Text(String);
impl IntoResponse for Text {
    fn into_response(self) -> Response {
        (
            [
                (header::CONTENT_TYPE, "text/plain"),
                (header::CACHE_CONTROL, "public, max-age=10"),
            ],
            self.0,
        )
            .into_response()
    }
}
struct Binary(Vec<u8>);
impl IntoResponse for Binary {
    fn into_response(self) -> Response {
        (
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
            ],
            self.0,
        )
            .into_response()
    }
}

struct GatewayError {
    status: StatusCode,
    message: String,
}
impl GatewayError {
    fn bad(message: &str) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: message.into(),
        }
    }
    fn upstream(message: &str) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            message: message.into(),
        }
    }
}
impl IntoResponse for GatewayError {
    fn into_response(self) -> Response {
        (self.status, self.message).into_response()
    }
}
async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}
