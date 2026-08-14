use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use bitcoin::{Address, Amount, Denomination};
use clap::{Args, ValueEnum};
use ono_protocol::{DelegationV1, ManifestV1, decode_onion_v3, validate_finalized_transaction};
use rand::RngCore;
use reqwest::Client;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

#[derive(Debug, Args)]
pub struct BridgeArgs {
    /// Bitcoin network used to reject wrong-network funding addresses.
    #[arg(long, value_enum, default_value_t = BridgeNetwork::Signet)]
    network: BridgeNetwork,
    /// Exact browser origin allowed to pair and call RPC.
    #[arg(long, default_value = "http://127.0.0.1:5173")]
    allow_origin: String,
    /// Loopback TCP port, or zero for an ephemeral port.
    #[arg(long, default_value_t = 0)]
    port: u16,
    /// `SQLite` schedule database.
    #[arg(long, default_value = "ono-bridge.sqlite")]
    database: PathBuf,
    /// Optional Bitcoin Core-compatible JSON-RPC endpoint used by the scheduler.
    #[arg(long)]
    bitcoin_rpc_url: Option<String>,
    /// Optional `SOCKS5h` proxy for fixed-path onion evidence fetches.
    #[arg(long)]
    tor_proxy: Option<String>,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum BridgeNetwork {
    Mainnet,
    Signet,
    Regtest,
}
impl BridgeNetwork {
    const fn bitcoin(self) -> bitcoin::Network {
        match self {
            Self::Mainnet => bitcoin::Network::Bitcoin,
            Self::Signet => bitcoin::Network::Signet,
            Self::Regtest => bitcoin::Network::Regtest,
        }
    }
}

#[derive(Clone)]
struct BridgeState {
    network: BridgeNetwork,
    allowed_origin: String,
    pairing_hash: [u8; 32],
    auth: Arc<Mutex<Option<Auth>>>,
    database: PathBuf,
    rpc_url: Option<String>,
    client: Client,
    tor_client: Option<Client>,
}

#[derive(Clone)]
struct Auth {
    capability_hash: [u8; 32],
    csrf_hash: [u8; 32],
}

#[derive(Deserialize)]
struct PairRequest {
    code: String,
}

#[derive(Serialize)]
struct PairResponse {
    capability: String,
    csrf: String,
}

#[derive(Deserialize)]
struct RpcRequest {
    method: String,
    #[serde(default)]
    params: serde_json::Value,
}

#[derive(Serialize)]
struct RpcResponse {
    result: serde_json::Value,
}

#[derive(Deserialize)]
struct ScheduleParams {
    role: String,
    reviewed_psbt_hex: String,
    raw_tx_hex: String,
    trigger_height: u32,
}

#[derive(Serialize)]
struct ScheduleRow {
    id: i64,
    role: String,
    txid: String,
    trigger_height: u32,
    state: String,
    last_error: Option<String>,
}

#[derive(Serialize)]
struct EventRow {
    id: i64,
    created_at: i64,
    kind: String,
    schedule_id: Option<i64>,
    role: Option<String>,
    state: String,
    message: String,
}

pub async fn run(args: BridgeArgs) -> Result<(), Box<dyn std::error::Error>> {
    validate_origin(&args.allow_origin)?;
    initialize_database(&args.database)?;
    restrict_database_permissions(&args.database)?;
    let pairing_code = random_hex(16);
    if let Some(proxy) = args.tor_proxy.as_deref() {
        validate_tor_proxy(proxy)?;
    }
    let tor_client = args
        .tor_proxy
        .as_deref()
        .map(|proxy| {
            Client::builder()
                .proxy(reqwest::Proxy::all(proxy)?)
                .timeout(Duration::from_secs(30))
                .redirect(reqwest::redirect::Policy::none())
                .build()
        })
        .transpose()?;
    let state = BridgeState {
        network: args.network,
        allowed_origin: args.allow_origin.clone(),
        pairing_hash: hash(pairing_code.as_bytes()),
        auth: Arc::new(Mutex::new(None)),
        database: args.database,
        rpc_url: args.bitcoin_rpc_url,
        client: Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        tor_client,
    };
    let scheduler_state = state.clone();
    tokio::spawn(async move { scheduler_loop(scheduler_state).await });

    let allowed_origin: axum::http::HeaderValue = args.allow_origin.parse()?;
    let app = Router::new()
        .route("/health", get(health))
        .route("/pair", post(pair))
        .route("/rpc", post(rpc))
        .layer(DefaultBodyLimit::max(512 * 1024))
        .layer(
            CorsLayer::new()
                .allow_origin(allowed_origin)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([
                    axum::http::header::AUTHORIZATION,
                    axum::http::header::CONTENT_TYPE,
                    axum::http::HeaderName::from_static("x-ono-csrf"),
                ]),
        )
        .layer(TraceLayer::new_for_http())
        .with_state(state);
    let listener =
        TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), args.port)).await?;
    println!("ONO bridge listening on http://{}", listener.local_addr()?);
    println!("Allowed origin: {}", args.allow_origin);
    println!("One-time pairing code: {pairing_code}");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "service": "ono-bridge", "version": 1 }))
}

async fn pair(
    State(state): State<BridgeState>,
    headers: HeaderMap,
    Json(request): Json<PairRequest>,
) -> Result<Json<PairResponse>, (StatusCode, String)> {
    require_origin(&state, &headers)?;
    if hash(request.code.as_bytes()) != state.pairing_hash {
        return Err((StatusCode::UNAUTHORIZED, "invalid pairing code".into()));
    }
    let mut auth = state.auth.lock().map_err(internal)?;
    if auth.is_some() {
        return Err((StatusCode::CONFLICT, "pairing code was already used".into()));
    }
    let capability = random_hex(32);
    let csrf = random_hex(32);
    *auth = Some(Auth {
        capability_hash: hash(capability.as_bytes()),
        csrf_hash: hash(csrf.as_bytes()),
    });
    Ok(Json(PairResponse { capability, csrf }))
}

async fn rpc(
    State(state): State<BridgeState>,
    headers: HeaderMap,
    Json(request): Json<RpcRequest>,
) -> Result<Json<RpcResponse>, (StatusCode, String)> {
    authorize(&state, &headers)?;
    let result = match request.method.as_str() {
        "status" => serde_json::json!({ "paired": true, "scheduler": state.rpc_url.is_some() }),
        "bitcoin.tip" => bitcoin_tip(&state).await?,
        "bitcoin.utxos" => bitcoin_utxos(&state, request.params).await?,
        "bundle.schedule" => schedule(&state, request.params)?,
        "bundle.list" => serde_json::to_value(list(&state).map_err(internal)?).map_err(internal)?,
        "bundle.cancel" => cancel(&state, &request.params)?,
        "bundle.broadcastNow" => broadcast_now(&state, request.params).await?,
        "bundle.recover" => recover_schedule(&state, &request.params).await?,
        "events.tail" => {
            serde_json::to_value(events_tail(&state, &request.params).map_err(internal)?)
                .map_err(internal)?
        }
        "tor.fetchDelegation" => fetch_delegation(&state, request.params).await?,
        "tor.fetchContent" => fetch_content(&state, request.params).await?,
        _ => return Err((StatusCode::BAD_REQUEST, "method is not allowlisted".into())),
    };
    Ok(Json(RpcResponse { result }))
}

async fn bitcoin_tip(state: &BridgeState) -> Result<serde_json::Value, (StatusCode, String)> {
    let height = core_rpc::<u32>(state, "getblockcount", serde_json::json!([]))
        .await
        .map_err(internal)?;
    let hash = core_rpc::<String>(state, "getblockhash", serde_json::json!([height]))
        .await
        .map_err(internal)?;
    Ok(serde_json::json!({ "height": height, "hash": hash }))
}

async fn bitcoin_utxos(
    state: &BridgeState,
    value: serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let address_text = required_string(&value, "address")?;
    if address_text.len() > 100 {
        return Err((
            StatusCode::BAD_REQUEST,
            "funding address is too long".into(),
        ));
    }
    let address = Address::from_str(address_text)
        .map_err(bad_request)?
        .require_network(state.network.bitcoin())
        .map_err(bad_request)?;
    if address.script_pubkey().is_p2tr() {
        return Err((
            StatusCode::BAD_REQUEST,
            "Taproot funding is manual-only because it may carry non-Bitcoin assets".into(),
        ));
    }
    let scan = core_rpc::<serde_json::Value>(
        state,
        "scantxoutset",
        serde_json::json!(["start", [format!("addr({address_text})")]]),
    )
    .await
    .map_err(internal)?;
    if scan.get("success").and_then(serde_json::Value::as_bool) != Some(true) {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Bitcoin Core UTXO scan did not complete".into(),
        ));
    }
    let scan_height = scan
        .get("height")
        .and_then(serde_json::Value::as_u64)
        .and_then(|height| u32::try_from(height).ok())
        .ok_or((StatusCode::BAD_GATEWAY, "Core omitted scan height".into()))?;
    let rows = scan
        .get("unspents")
        .and_then(serde_json::Value::as_array)
        .ok_or((StatusCode::BAD_GATEWAY, "Core omitted UTXO results".into()))?;
    if rows.len() > 1_000 {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "UTXO result exceeds limit".into(),
        ));
    }
    let mut utxos = Vec::with_capacity(rows.len());
    for row in rows {
        let txid = required_string(row, "txid")?;
        bitcoin::Txid::from_str(txid).map_err(bad_request)?;
        let vout = row
            .get("vout")
            .and_then(serde_json::Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
            .ok_or((
                StatusCode::BAD_GATEWAY,
                "Core returned invalid UTXO vout".into(),
            ))?;
        let script = required_string(row, "scriptPubKey")?;
        if script.len() > 20_000
            || script.len() % 2 != 0
            || !script.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err((
                StatusCode::BAD_GATEWAY,
                "Core returned invalid UTXO script".into(),
            ));
        }
        let amount_value = row
            .get("amount")
            .ok_or((StatusCode::BAD_GATEWAY, "Core omitted UTXO amount".into()))?;
        let amount_text = amount_value
            .as_str()
            .map_or_else(|| amount_value.to_string(), str::to_owned);
        let value_sats = Amount::from_str_in(&amount_text, Denomination::Bitcoin)
            .map_err(internal)?
            .to_sat();
        let height = row
            .get("height")
            .and_then(serde_json::Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
            .unwrap_or(scan_height);
        let confirmations = scan_height.saturating_sub(height).saturating_add(1);
        if row
            .get("coinbase")
            .and_then(serde_json::Value::as_bool)
            .is_some_and(|coinbase| coinbase && confirmations < 101)
        {
            continue;
        }
        utxos.push(serde_json::json!({
            "txid": txid, "vout": vout, "value_sats": value_sats,
            "script_pubkey_hex": script.to_lowercase(), "confirmations": confirmations
        }));
    }
    Ok(serde_json::json!({ "height": scan_height, "utxos": utxos }))
}

async fn fetch_delegation(
    state: &BridgeState,
    value: serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let hostname = required_string(&value, "hostname")?;
    decode_onion_v3(hostname).map_err(bad_request)?;
    let bytes = tor_get(
        state,
        &format!("http://{hostname}/.well-known/ono/v1/delegation.cbor"),
        1_024,
    )
    .await?;
    DelegationV1::parse_canonical(&bytes).map_err(bad_request)?;
    Ok(serde_json::json!({ "bytes_hex": hex::encode(bytes) }))
}

async fn fetch_content(
    state: &BridgeState,
    value: serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let hostname = required_string(&value, "hostname")?;
    decode_onion_v3(hostname).map_err(bad_request)?;
    let content_hash = required_string(&value, "hash")?;
    if content_hash.len() != 64
        || !content_hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "invalid lowercase content hash".into(),
        ));
    }
    let bytes = tor_get(
        state,
        &format!("http://{hostname}/.well-known/ono/content/{content_hash}"),
        ono_protocol::MAX_MANIFEST_BYTES,
    )
    .await?;
    let manifest = ManifestV1::parse_canonical(&bytes).map_err(bad_request)?;
    if hex::encode(manifest.hash().map_err(bad_request)?) != content_hash {
        return Err((StatusCode::BAD_REQUEST, "content hash mismatch".into()));
    }
    Ok(serde_json::json!({ "bytes_hex": hex::encode(bytes) }))
}

async fn tor_get(
    state: &BridgeState,
    url: &str,
    limit: usize,
) -> Result<Vec<u8>, (StatusCode, String)> {
    let client = state.tor_client.as_ref().ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "Tor proxy is not configured".into(),
    ))?;
    let mut response = client.get(url).send().await.map_err(internal)?;
    if !response.status().is_success() {
        return Err((
            StatusCode::BAD_GATEWAY,
            format!("onion returned HTTP {}", response.status()),
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "onion response exceeds limit".into(),
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(internal)? {
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                "onion response exceeds limit".into(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn required_string<'a>(
    value: &'a serde_json::Value,
    field: &str,
) -> Result<&'a str, (StatusCode, String)> {
    value
        .get(field)
        .and_then(serde_json::Value::as_str)
        .ok_or((StatusCode::BAD_REQUEST, format!("missing {field}")))
}

fn schedule(
    state: &BridgeState,
    value: serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let request: ScheduleParams = serde_json::from_value(value).map_err(bad_request)?;
    if !matches!(request.role.as_str(), "primary" | "replacement" | "cancel") {
        return Err((StatusCode::BAD_REQUEST, "invalid bundle role".into()));
    }
    let raw = hex::decode(&request.raw_tx_hex).map_err(bad_request)?;
    if raw.is_empty() || raw.len() > 400_000 {
        return Err((StatusCode::BAD_REQUEST, "invalid transaction size".into()));
    }
    let reviewed_psbt = hex::decode(&request.reviewed_psbt_hex).map_err(bad_request)?;
    if reviewed_psbt.is_empty() || reviewed_psbt.len() > 400_000 {
        return Err((StatusCode::BAD_REQUEST, "invalid reviewed PSBT size".into()));
    }
    let transaction: bitcoin::Transaction = bitcoin::consensus::deserialize(&raw)
        .map_err(|_| (StatusCode::BAD_REQUEST, "malformed transaction".into()))?;
    if transaction
        .input
        .iter()
        .all(|input| input.script_sig.is_empty() && input.witness.is_empty())
    {
        return Err((StatusCode::BAD_REQUEST, "transaction is not signed".into()));
    }
    let txid = validate_finalized_transaction(&reviewed_psbt, &raw)
        .map_err(bad_request)?
        .compute_txid()
        .to_string();
    let connection = Connection::open(&state.database).map_err(internal)?;
    let raw_tx_hex = request.raw_tx_hex.to_lowercase();
    let existing = connection
        .query_row(
            "SELECT id, role, raw_tx_hex, trigger_height FROM schedules WHERE txid=?1",
            [&txid],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, u32>(3)?,
                ))
            },
        )
        .optional()
        .map_err(internal)?;
    if let Some((id, role, stored_raw, trigger_height)) = existing {
        if role == request.role
            && stored_raw == raw_tx_hex
            && trigger_height == request.trigger_height
        {
            return Ok(serde_json::json!({ "id": id, "txid": txid, "existing": true }));
        }
        return Err((
            StatusCode::CONFLICT,
            "transaction is already scheduled differently".into(),
        ));
    }
    connection
        .execute(
            "INSERT INTO schedules(role, txid, raw_tx_hex, trigger_height, state) VALUES(?1,?2,?3,?4,'scheduled')",
            params![request.role, txid, raw_tx_hex, request.trigger_height],
        )
        .map_err(internal)?;
    let id = connection.last_insert_rowid();
    record_event(
        &connection,
        "schedule.created",
        Some(id),
        Some(&request.role),
        "scheduled",
        "Verified transaction scheduled",
    )
    .map_err(internal)?;
    Ok(serde_json::json!({ "id": id, "txid": txid }))
}

fn list(state: &BridgeState) -> Result<Vec<ScheduleRow>, rusqlite::Error> {
    let connection = Connection::open(&state.database)?;
    let mut statement = connection.prepare(
        "SELECT id, role, txid, trigger_height, state, last_error FROM schedules ORDER BY id",
    )?;
    statement
        .query_map([], |row| {
            Ok(ScheduleRow {
                id: row.get(0)?,
                role: row.get(1)?,
                txid: row.get(2)?,
                trigger_height: row.get(3)?,
                state: row.get(4)?,
                last_error: row.get(5)?,
            })
        })?
        .collect()
}

fn cancel(
    state: &BridgeState,
    value: &serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let id = value
        .get("id")
        .and_then(serde_json::Value::as_i64)
        .ok_or((StatusCode::BAD_REQUEST, "missing schedule id".into()))?;
    let connection = Connection::open(&state.database).map_err(internal)?;
    let changed = connection
        .execute(
            "UPDATE schedules SET state='cancelled' WHERE id=?1 AND state='scheduled'",
            [id],
        )
        .map_err(internal)?;
    if changed == 1 {
        let role = connection
            .query_row("SELECT role FROM schedules WHERE id=?1", [id], |row| {
                row.get::<_, String>(0)
            })
            .map_err(internal)?;
        record_event(
            &connection,
            "schedule.cancelled",
            Some(id),
            Some(&role),
            "cancelled",
            "Scheduled broadcast cancelled by the paired browser",
        )
        .map_err(internal)?;
    }
    Ok(serde_json::json!({ "cancelled": changed == 1 }))
}

fn events_tail(
    state: &BridgeState,
    value: &serde_json::Value,
) -> Result<Vec<EventRow>, rusqlite::Error> {
    let after_id = value
        .get("after_id")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0)
        .max(0);
    let limit = value
        .get("limit")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(100)
        .clamp(1, 200);
    let connection = Connection::open(&state.database)?;
    let mut statement = connection.prepare(
        "SELECT id, created_at, kind, schedule_id, role, state, message
         FROM events WHERE id>?1 ORDER BY id LIMIT ?2",
    )?;
    statement
        .query_map(params![after_id, limit], |row| {
            Ok(EventRow {
                id: row.get(0)?,
                created_at: row.get(1)?,
                kind: row.get(2)?,
                schedule_id: row.get(3)?,
                role: row.get(4)?,
                state: row.get(5)?,
                message: row.get(6)?,
            })
        })?
        .collect()
}

async fn broadcast_now(
    state: &BridgeState,
    value: serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let id = value
        .get("id")
        .and_then(serde_json::Value::as_i64)
        .ok_or((StatusCode::BAD_REQUEST, "missing schedule id".into()))?;
    broadcast_schedule(state, id).await.map_err(internal)?;
    Ok(serde_json::json!({ "broadcast": true }))
}

async fn recover_schedule(
    state: &BridgeState,
    value: &serde_json::Value,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let id = value
        .get("id")
        .and_then(serde_json::Value::as_i64)
        .ok_or((StatusCode::BAD_REQUEST, "missing schedule id".into()))?;
    let (txid, raw, role, current_state): (String, String, String, String) = {
        let connection = Connection::open(&state.database).map_err(internal)?;
        connection
            .query_row(
                "SELECT txid,raw_tx_hex,role,state FROM schedules WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .map_err(internal)?
    };
    if !matches!(current_state.as_str(), "halted" | "reorged") {
        return Err((
            StatusCode::CONFLICT,
            "only halted or reorged schedules can be recovered".into(),
        ));
    }

    let detail =
        core_rpc::<serde_json::Value>(state, "getrawtransaction", serde_json::json!([txid, true]))
            .await
            .ok();
    let (next_state, blockhash) = if let Some(detail) = detail {
        let confirmations = detail
            .get("confirmations")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0);
        match confirmations.cmp(&0) {
            std::cmp::Ordering::Greater => {
                let blockhash = detail
                    .get("blockhash")
                    .and_then(serde_json::Value::as_str)
                    .ok_or((
                        StatusCode::BAD_GATEWAY,
                        "confirmed transaction response omitted blockhash".into(),
                    ))?;
                ("confirmed", Some(blockhash.to_owned()))
            }
            std::cmp::Ordering::Equal => ("broadcast", None),
            std::cmp::Ordering::Less => {
                return Err((
                    StatusCode::CONFLICT,
                    "transaction is conflicted on the canonical chain".into(),
                ));
            }
        }
    } else {
        let transaction: bitcoin::Transaction =
            bitcoin::consensus::deserialize(&hex::decode(raw).map_err(bad_request)?)
                .map_err(bad_request)?;
        if !inputs_remain_unspent_on_chain(state, &transaction)
            .await
            .map_err(internal)?
        {
            return Err((
                StatusCode::CONFLICT,
                "shared inputs are spent on the canonical chain".into(),
            ));
        }
        ("scheduled", None)
    };

    let connection = Connection::open(&state.database).map_err(internal)?;
    let changed = connection
        .execute(
            "UPDATE schedules SET state=?2, confirmed_blockhash=?3, last_error=NULL
             WHERE id=?1 AND state=?4",
            params![id, next_state, blockhash, current_state],
        )
        .map_err(internal)?;
    if changed != 1 {
        return Err((
            StatusCode::CONFLICT,
            "schedule state changed; refresh and review".into(),
        ));
    }
    record_event(
        &connection,
        "schedule.recovered",
        Some(id),
        Some(&role),
        next_state,
        "Operator reviewed the schedule and Core state before recovery",
    )
    .map_err(internal)?;
    Ok(serde_json::json!({ "id": id, "state": next_state }))
}

async fn scheduler_loop(state: BridgeState) {
    let mut interval = tokio::time::interval(Duration::from_secs(15));
    loop {
        interval.tick().await;
        let _ = scheduler_tick(&state).await;
    }
}

async fn scheduler_tick(state: &BridgeState) -> Result<(), Box<dyn std::error::Error>> {
    if state.rpc_url.is_none() {
        return Ok(());
    }
    let height = core_rpc::<u32>(state, "getblockcount", serde_json::json!([])).await?;
    mark_missed_schedules(state, height)?;
    let ids = schedule_ids(
        state,
        "SELECT id FROM schedules WHERE state='scheduled' AND
         ((role IN ('primary','replacement') AND trigger_height=?1) OR
          (role='cancel' AND trigger_height<=?1)) ORDER BY trigger_height,id",
        Some(height),
    )?;
    let broadcast_ids = schedule_ids(
        state,
        "SELECT id FROM schedules WHERE state='broadcast' ORDER BY id",
        None,
    )?;
    let confirmed_ids = schedule_ids(
        state,
        "SELECT id FROM schedules WHERE state='confirmed' AND confirmed_blockhash IS NOT NULL ORDER BY id",
        None,
    )?;
    for id in confirmed_ids {
        let _ = monitor_confirmed_canonicality(state, id).await;
    }
    for id in broadcast_ids {
        let _ = monitor_broadcast_confirmation(state, id).await;
    }
    for id in ids {
        let _ = broadcast_schedule(state, id).await;
    }
    Ok(())
}

fn schedule_ids(
    state: &BridgeState,
    sql: &str,
    height: Option<u32>,
) -> Result<Vec<i64>, rusqlite::Error> {
    let connection = Connection::open(&state.database)?;
    let mut statement = connection.prepare(sql)?;
    if let Some(height) = height {
        statement
            .query_map([height], |row| row.get::<_, i64>(0))?
            .collect()
    } else {
        statement
            .query_map([], |row| row.get::<_, i64>(0))?
            .collect()
    }
}

fn mark_missed_schedules(state: &BridgeState, height: u32) -> Result<(), rusqlite::Error> {
    let mut connection = Connection::open(&state.database)?;
    let transaction = connection.transaction()?;
    let missed = {
        let mut statement = transaction.prepare(
            "SELECT id,role FROM schedules WHERE state='scheduled'
             AND role IN ('primary','replacement') AND trigger_height<?1 ORDER BY id",
        )?;
        statement
            .query_map([height], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?
    };
    for (id, role) in missed {
        transaction.execute(
            "UPDATE schedules SET state='missed',
             last_error='broadcast height passed while bridge was unavailable' WHERE id=?1",
            [id],
        )?;
        record_event(
            &transaction,
            "schedule.missed",
            Some(id),
            Some(&role),
            "missed",
            "Eligible broadcast height passed; stale burn transaction was not broadcast",
        )?;
    }
    transaction.commit()
}

async fn broadcast_schedule(
    state: &BridgeState,
    id: i64,
) -> Result<(), Box<dyn std::error::Error>> {
    let raw: String = {
        let connection = Connection::open(&state.database)?;
        connection.query_row(
            "SELECT raw_tx_hex FROM schedules WHERE id=?1 AND state='scheduled'",
            [id],
            |row| row.get(0),
        )?
    };
    let transaction: bitcoin::Transaction = bitcoin::consensus::deserialize(&hex::decode(&raw)?)?;
    if !inputs_remain_unspent_on_chain(state, &transaction).await? {
        halt_conflicting_schedules(state, &transaction, None)?;
        return Err("a shared input confirmed or was spent externally; bundle halted".into());
    }
    match core_rpc::<String>(state, "sendrawtransaction", serde_json::json!([raw])).await {
        Ok(txid) => {
            let connection = Connection::open(&state.database)?;
            connection.execute(
                "UPDATE schedules SET state='broadcast', txid=?2, last_error=NULL WHERE id=?1",
                params![id, txid],
            )?;
            let role =
                connection.query_row("SELECT role FROM schedules WHERE id=?1", [id], |row| {
                    row.get::<_, String>(0)
                })?;
            record_event(
                &connection,
                "broadcast.accepted",
                Some(id),
                Some(&role),
                "broadcast",
                "Bitcoin Core accepted the scheduled transaction",
            )?;
            Ok(())
        }
        Err(error) => {
            let connection = Connection::open(&state.database)?;
            connection.execute(
                "UPDATE schedules SET last_error=?2 WHERE id=?1",
                params![id, error.to_string()],
            )?;
            let role =
                connection.query_row("SELECT role FROM schedules WHERE id=?1", [id], |row| {
                    row.get::<_, String>(0)
                })?;
            record_event(
                &connection,
                "broadcast.error",
                Some(id),
                Some(&role),
                "scheduled",
                "Bitcoin Core rejected or could not accept the scheduled transaction",
            )?;
            Err(error)
        }
    }
}

async fn monitor_broadcast_confirmation(
    state: &BridgeState,
    id: i64,
) -> Result<(), Box<dyn std::error::Error>> {
    let (txid, raw, role): (String, String, String) = Connection::open(&state.database)?
        .query_row(
            "SELECT txid, raw_tx_hex, role FROM schedules WHERE id=?1 AND state='broadcast'",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
    let Ok(detail) =
        core_rpc::<serde_json::Value>(state, "getrawtransaction", serde_json::json!([txid, true]))
            .await
    else {
        return Ok(());
    };
    let confirmations = detail
        .get("confirmations")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    if confirmations == 0 {
        return Ok(());
    }
    let blockhash = detail
        .get("blockhash")
        .and_then(serde_json::Value::as_str)
        .ok_or("confirmed transaction response omitted blockhash")?;
    let transaction: bitcoin::Transaction = bitcoin::consensus::deserialize(&hex::decode(raw)?)?;
    let connection = Connection::open(&state.database)?;
    connection.execute(
        "UPDATE schedules SET state='confirmed', confirmed_blockhash=?2, last_error=NULL WHERE id=?1 AND state='broadcast'",
        params![id, blockhash],
    )?;
    record_event(
        &connection,
        "broadcast.confirmed",
        Some(id),
        Some(&role),
        "confirmed",
        "Scheduled transaction is confirmed on the canonical chain",
    )?;
    drop(connection);
    halt_conflicting_schedules(state, &transaction, Some(id))?;
    Ok(())
}

async fn monitor_confirmed_canonicality(
    state: &BridgeState,
    id: i64,
) -> Result<(), Box<dyn std::error::Error>> {
    let (blockhash, role): (String, String) = Connection::open(&state.database)?.query_row(
        "SELECT confirmed_blockhash, role FROM schedules WHERE id=?1 AND state='confirmed'",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let header: serde_json::Value = core_rpc(
        state,
        "getblockheader",
        serde_json::json!([blockhash, true]),
    )
    .await?;
    let confirmations = header
        .get("confirmations")
        .and_then(serde_json::Value::as_i64)
        .ok_or("block header response omitted confirmations")?;
    if confirmations > 0 {
        return Ok(());
    }
    let connection = Connection::open(&state.database)?;
    let changed = connection.execute(
        "UPDATE schedules SET state='reorged', confirmed_blockhash=NULL,
         last_error='confirmation was removed from the canonical chain; review bundle before rescheduling'
         WHERE id=?1 AND state='confirmed'",
        [id],
    )?;
    if changed == 1 {
        record_event(
            &connection,
            "broadcast.reorged",
            Some(id),
            Some(&role),
            "reorged",
            "Confirmed transaction left the canonical chain; manual bundle review is required",
        )?;
    }
    Ok(())
}

async fn inputs_remain_unspent_on_chain(
    state: &BridgeState,
    transaction: &bitcoin::Transaction,
) -> Result<bool, Box<dyn std::error::Error>> {
    for input in &transaction.input {
        let result: Option<serde_json::Value> = core_rpc(
            state,
            "gettxout",
            serde_json::json!([
                input.previous_output.txid.to_string(),
                input.previous_output.vout,
                false
            ]),
        )
        .await?;
        if result.is_none() {
            return Ok(false);
        }
    }
    Ok(true)
}

fn halt_conflicting_schedules(
    state: &BridgeState,
    spent: &bitcoin::Transaction,
    winner_id: Option<i64>,
) -> Result<(), Box<dyn std::error::Error>> {
    let spent_inputs = spent
        .input
        .iter()
        .map(|input| input.previous_output)
        .collect::<Vec<_>>();
    let connection = Connection::open(&state.database)?;
    let rows = {
        let mut statement = connection.prepare(
            "SELECT id, raw_tx_hex FROM schedules WHERE state IN ('scheduled','broadcast')",
        )?;
        statement
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?
    };
    for (row_id, raw_hex) in rows {
        if Some(row_id) == winner_id {
            continue;
        }
        let Ok(raw) = hex::decode(raw_hex) else {
            continue;
        };
        let Ok(candidate) = bitcoin::consensus::deserialize::<bitcoin::Transaction>(&raw) else {
            continue;
        };
        if candidate
            .input
            .iter()
            .any(|input| spent_inputs.contains(&input.previous_output))
        {
            connection.execute(
                "UPDATE schedules SET state='halted', last_error='shared input is spent on the canonical chain' WHERE id=?1",
                [row_id],
            )?;
            let role = connection.query_row(
                "SELECT role FROM schedules WHERE id=?1",
                [row_id],
                |row| row.get::<_, String>(0),
            )?;
            record_event(
                &connection,
                "bundle.halted",
                Some(row_id),
                Some(&role),
                "halted",
                "Shared input was spent on the canonical chain; conflicting broadcasts halted",
            )?;
        }
    }
    Ok(())
}

async fn core_rpc<T: serde::de::DeserializeOwned>(
    state: &BridgeState,
    method: &str,
    params: serde_json::Value,
) -> Result<T, Box<dyn std::error::Error>> {
    let configured_url = state
        .rpc_url
        .as_ref()
        .ok_or("Bitcoin RPC is not configured")?;
    let mut url = reqwest::Url::parse(configured_url)?;
    let username = (!url.username().is_empty()).then(|| url.username().to_owned());
    let password = url.password().map(str::to_owned);
    if username.is_some() {
        url.set_username("")
            .map_err(|()| "invalid Bitcoin RPC username")?;
        url.set_password(None)
            .map_err(|()| "invalid Bitcoin RPC password")?;
    }
    let request = state.client.post(url).json(&serde_json::json!({
        "jsonrpc": "2.0", "id": "ono-bridge", "method": method, "params": params
    }));
    let request = if let Some(username) = username {
        request.basic_auth(username, password)
    } else {
        request
    };
    let response = request.send().await?.error_for_status()?;
    let value: serde_json::Value = response.json().await?;
    if !value["error"].is_null() {
        return Err(format!("Bitcoin RPC error: {}", value["error"]).into());
    }
    Ok(serde_json::from_value(value["result"].clone())?)
}

fn initialize_database(path: &Path) -> Result<(), rusqlite::Error> {
    Connection::open(path)?.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE IF NOT EXISTS schedules(
           id INTEGER PRIMARY KEY, role TEXT NOT NULL, txid TEXT NOT NULL,
           raw_tx_hex TEXT NOT NULL, trigger_height INTEGER NOT NULL,
           state TEXT NOT NULL, last_error TEXT, confirmed_blockhash TEXT
         );
         CREATE UNIQUE INDEX IF NOT EXISTS schedules_txid_unique ON schedules(txid);
         CREATE TABLE IF NOT EXISTS events(
           id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL DEFAULT(unixepoch()),
           kind TEXT NOT NULL, schedule_id INTEGER, role TEXT,
           state TEXT NOT NULL, message TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS events_created_at ON events(created_at);",
    )?;
    // Idempotent forward migration for databases created before canonical confirmation tracking.
    let _ = Connection::open(path)?.execute(
        "ALTER TABLE schedules ADD COLUMN confirmed_blockhash TEXT",
        [],
    );
    Ok(())
}

fn record_event(
    connection: &Connection,
    kind: &str,
    schedule_id: Option<i64>,
    role: Option<&str>,
    state: &str,
    message: &str,
) -> Result<(), rusqlite::Error> {
    connection.execute(
        "INSERT INTO events(kind, schedule_id, role, state, message) VALUES(?1,?2,?3,?4,?5)",
        params![kind, schedule_id, role, state, message],
    )?;
    connection.execute(
        "DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 2000)",
        [],
    )?;
    Ok(())
}

#[cfg(unix)]
fn restrict_database_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
}
#[cfg(not(unix))]
fn restrict_database_permissions(_: &Path) -> std::io::Result<()> {
    Ok(())
}

fn validate_origin(origin: &str) -> Result<(), &'static str> {
    let parsed = reqwest::Url::parse(origin)
        .map_err(|_| "allow-origin must be an exact HTTP loopback or HTTPS origin")?;
    let is_loopback_http =
        parsed.scheme() == "http" && matches!(parsed.host_str(), Some("127.0.0.1" | "localhost"));
    let is_https = parsed.scheme() == "https";
    if (!is_loopback_http && !is_https)
        || parsed.port().is_none() && is_loopback_http
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("allow-origin must be an exact HTTP loopback or HTTPS origin");
    }
    Ok(())
}
fn validate_tor_proxy(proxy: &str) -> Result<(), &'static str> {
    let authority = proxy
        .strip_prefix("socks5h://")
        .ok_or("Tor proxy must use socks5h:// for proxy-side DNS resolution")?;
    let (host, port) = authority
        .rsplit_once(':')
        .ok_or("Tor proxy must include a port")?;
    if !matches!(host, "127.0.0.1" | "localhost")
        || port.parse::<u16>().ok().filter(|port| *port > 0).is_none()
    {
        return Err("Tor proxy must be a loopback socks5h endpoint");
    }
    Ok(())
}
fn require_origin(state: &BridgeState, headers: &HeaderMap) -> Result<(), (StatusCode, String)> {
    if headers.get("origin").and_then(|value| value.to_str().ok()) != Some(&state.allowed_origin) {
        return Err((StatusCode::FORBIDDEN, "origin is not paired".into()));
    }
    Ok(())
}
fn authorize(state: &BridgeState, headers: &HeaderMap) -> Result<(), (StatusCode, String)> {
    require_origin(state, headers)?;
    let bearer = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or((StatusCode::UNAUTHORIZED, "missing capability".into()))?;
    let csrf = headers
        .get("x-ono-csrf")
        .and_then(|value| value.to_str().ok())
        .ok_or((StatusCode::FORBIDDEN, "missing CSRF token".into()))?;
    let auth = state
        .auth
        .lock()
        .map_err(internal)?
        .clone()
        .ok_or((StatusCode::UNAUTHORIZED, "bridge is not paired".into()))?;
    if hash(bearer.as_bytes()) != auth.capability_hash || hash(csrf.as_bytes()) != auth.csrf_hash {
        return Err((
            StatusCode::UNAUTHORIZED,
            "invalid bridge authorization".into(),
        ));
    }
    Ok(())
}
fn random_hex(bytes: usize) -> String {
    let mut value = vec![0_u8; bytes];
    rand::thread_rng().fill_bytes(&mut value);
    hex::encode(value)
}
fn hash(value: &[u8]) -> [u8; 32] {
    Sha256::digest(value).into()
}
fn bad_request(error: impl std::fmt::Display) -> (StatusCode, String) {
    (StatusCode::BAD_REQUEST, error.to_string())
}
fn internal(error: impl std::fmt::Display) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
}
async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::hashes::Hash;
    use bitcoin::key::Secp256k1;
    use bitcoin::secp256k1::{PublicKey, SecretKey};
    use bitcoin::{OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness};
    use std::str::FromStr;

    fn test_transaction(tag: u8) -> Transaction {
        Transaction {
            version: bitcoin::transaction::Version::TWO,
            lock_time: bitcoin::absolute::LockTime::ZERO,
            input: vec![TxIn {
                previous_output: OutPoint::new(bitcoin::Txid::from_slice(&[7; 32]).unwrap(), 0),
                script_sig: ScriptBuf::from_bytes(vec![1]),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::default(),
            }],
            output: vec![TxOut {
                value: Amount::from_sat(10_000 - u64::from(tag)),
                script_pubkey: ScriptBuf::new_op_return([tag]),
            }],
        }
    }

    fn test_state(path: PathBuf, rpc_url: Option<String>) -> BridgeState {
        BridgeState {
            network: BridgeNetwork::Regtest,
            allowed_origin: "http://127.0.0.1:5173".into(),
            pairing_hash: [0; 32],
            auth: Arc::new(Mutex::new(None)),
            database: path,
            rpc_url,
            client: Client::builder().build().unwrap(),
            tor_client: None,
        }
    }

    fn insert_schedule(path: &Path, role: &str, transaction: &Transaction, state: &str) -> i64 {
        let connection = Connection::open(path).unwrap();
        connection
            .execute(
                "INSERT INTO schedules(role,txid,raw_tx_hex,trigger_height,state)
                 VALUES(?1,?2,?3,100,?4)",
                params![
                    role,
                    transaction.compute_txid().to_string(),
                    hex::encode(bitcoin::consensus::serialize(transaction)),
                    state
                ],
            )
            .unwrap();
        connection.last_insert_rowid()
    }

    #[test]
    fn tor_proxy_requires_proxy_dns_and_loopback() {
        assert!(validate_tor_proxy("socks5h://127.0.0.1:9050").is_ok());
        assert!(validate_tor_proxy("socks5://127.0.0.1:9050").is_err());
        assert!(validate_tor_proxy("socks5h://example.com:9050").is_err());
        assert!(validate_tor_proxy("socks5h://127.0.0.1:0").is_err());
    }

    #[test]
    fn browser_origin_must_be_exact() {
        assert!(validate_origin("http://127.0.0.1:5173").is_ok());
        assert!(validate_origin("https://ono.example").is_ok());
        assert!(validate_origin("http://127.0.0.1:5173/path").is_err());
        assert!(validate_origin("https://ono.example/path").is_err());
        assert!(validate_origin("http://example.com:5173").is_err());
    }

    #[test]
    fn event_tail_is_ordered_bounded_and_redacted() {
        let path = std::env::temp_dir().join(format!("ono-events-{}.sqlite", random_hex(8)));
        initialize_database(&path).unwrap();
        let connection = Connection::open(&path).unwrap();
        record_event(
            &connection,
            "schedule.created",
            Some(7),
            Some("primary"),
            "scheduled",
            "Verified transaction scheduled",
        )
        .unwrap();
        record_event(
            &connection,
            "broadcast.accepted",
            Some(7),
            Some("primary"),
            "broadcast",
            "Bitcoin Core accepted the scheduled transaction",
        )
        .unwrap();
        drop(connection);
        let state = BridgeState {
            network: BridgeNetwork::Signet,
            allowed_origin: "http://127.0.0.1:5173".into(),
            pairing_hash: [0; 32],
            auth: Arc::new(Mutex::new(None)),
            database: path.clone(),
            rpc_url: None,
            client: Client::new(),
            tor_client: None,
        };
        let rows = events_tail(&state, &serde_json::json!({ "after_id": 0, "limit": 1 })).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].kind, "schedule.created");
        assert_eq!(rows[0].role.as_deref(), Some("primary"));
        assert!(!rows[0].message.contains("txid"));
        let next = events_tail(&state, &serde_json::json!({ "after_id": rows[0].id })).unwrap();
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].kind, "broadcast.accepted");
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn database_restart_preserves_schedules_and_migrates_confirmation_tracking() {
        let path = std::env::temp_dir().join(format!("ono-restart-{}.sqlite", random_hex(8)));
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "CREATE TABLE schedules(
                   id INTEGER PRIMARY KEY, role TEXT NOT NULL, txid TEXT NOT NULL,
                   raw_tx_hex TEXT NOT NULL, trigger_height INTEGER NOT NULL,
                   state TEXT NOT NULL, last_error TEXT
                 );",
            )
            .unwrap();
        initialize_database(&path).unwrap();
        insert_schedule(&path, "primary", &test_transaction(1), "scheduled");
        initialize_database(&path).unwrap();
        let rows = list(&test_state(path.clone(), None)).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].state, "scheduled");
        let has_column = Connection::open(&path)
            .unwrap()
            .prepare("SELECT confirmed_blockhash FROM schedules")
            .is_ok();
        assert!(has_column);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn stale_burn_schedules_fail_closed_while_cancel_remains_available() {
        let path = std::env::temp_dir().join(format!("ono-missed-{}.sqlite", random_hex(8)));
        initialize_database(&path).unwrap();
        insert_schedule(&path, "primary", &test_transaction(1), "scheduled");
        insert_schedule(&path, "replacement", &test_transaction(2), "scheduled");
        insert_schedule(&path, "cancel", &test_transaction(3), "scheduled");
        let state = test_state(path.clone(), None);

        mark_missed_schedules(&state, 101).unwrap();
        let rows = list(&state).unwrap();
        assert_eq!(rows[0].state, "missed");
        assert_eq!(rows[1].state, "missed");
        assert_eq!(rows[2].state, "scheduled");
        assert!(rows[0].last_error.as_deref().unwrap().contains("passed"));
        let events = events_tail(&state, &serde_json::json!({})).unwrap();
        assert_eq!(
            events
                .iter()
                .filter(|event| event.kind == "schedule.missed")
                .count(),
            2
        );
        assert!(
            events
                .iter()
                .all(|event| !event.message.contains("transaction id"))
        );
        std::fs::remove_file(path).unwrap();
    }

    #[derive(Clone)]
    struct MockCore {
        winning_txid: String,
    }

    async fn lifecycle_mock(
        State(mock): State<MockCore>,
        Json(request): Json<serde_json::Value>,
    ) -> Json<serde_json::Value> {
        let result = match request["method"].as_str() {
            Some("gettxout") => serde_json::json!({ "value": 1 }),
            Some("sendrawtransaction") => {
                let raw = request["params"][0].as_str().unwrap();
                let transaction: Transaction =
                    bitcoin::consensus::deserialize(&hex::decode(raw).unwrap()).unwrap();
                serde_json::json!(transaction.compute_txid().to_string())
            }
            Some("getrawtransaction") if request["params"][0] == mock.winning_txid => {
                serde_json::json!({ "confirmations": 1, "blockhash": "aa".repeat(32) })
            }
            Some("getrawtransaction") => serde_json::json!({ "confirmations": 0 }),
            Some("getblockheader") => serde_json::json!({ "confirmations": -1 }),
            _ => serde_json::Value::Null,
        };
        Json(serde_json::json!({ "result": result, "error": null }))
    }

    #[tokio::test]
    async fn replacement_confirmation_halts_conflicts_and_reorg_is_persisted() {
        let path = std::env::temp_dir().join(format!("ono-lifecycle-{}.sqlite", random_hex(8)));
        initialize_database(&path).unwrap();
        let primary = test_transaction(1);
        let replacement = test_transaction(2);
        let primary_id = insert_schedule(&path, "primary", &primary, "scheduled");
        let replacement_id = insert_schedule(&path, "replacement", &replacement, "scheduled");

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            axum::serve(
                listener,
                Router::new()
                    .route("/", post(lifecycle_mock))
                    .with_state(MockCore {
                        winning_txid: replacement.compute_txid().to_string(),
                    }),
            )
            .await
            .unwrap();
        });
        let state = test_state(path.clone(), Some(format!("http://{address}")));

        broadcast_schedule(&state, primary_id).await.unwrap();
        broadcast_schedule(&state, replacement_id).await.unwrap();
        monitor_broadcast_confirmation(&state, replacement_id)
            .await
            .unwrap();
        let rows = list(&state).unwrap();
        assert_eq!(rows[0].state, "halted");
        assert_eq!(rows[1].state, "confirmed");

        monitor_confirmed_canonicality(&state, replacement_id)
            .await
            .unwrap();
        let rows = list(&state).unwrap();
        assert_eq!(rows[1].state, "reorged");
        assert!(rows[1].last_error.as_deref().unwrap().contains("review"));
        let events = events_tail(&state, &serde_json::json!({})).unwrap();
        assert_eq!(events.last().unwrap().kind, "broadcast.reorged");
        assert!(!events.last().unwrap().message.contains(&"aa".repeat(32)));

        let recovered = recover_schedule(&state, &serde_json::json!({ "id": replacement_id }))
            .await
            .unwrap();
        assert_eq!(recovered["state"], "confirmed");
        let rows = list(&state).unwrap();
        assert_eq!(rows[1].state, "confirmed");
        let events = events_tail(&state, &serde_json::json!({})).unwrap();
        assert_eq!(events.last().unwrap().kind, "schedule.recovered");

        let error = recover_schedule(&state, &serde_json::json!({ "id": replacement_id }))
            .await
            .unwrap_err();
        assert_eq!(error.0, StatusCode::CONFLICT);

        task.abort();
        std::fs::remove_file(path).unwrap();
    }

    async fn signed_regtest_transaction(
        state: &BridgeState,
        outpoint: OutPoint,
        destination: &ScriptBuf,
        input_sats: u64,
        fee_sats: u64,
        lock_time: bitcoin::absolute::LockTime,
    ) -> Transaction {
        let unsigned = Transaction {
            version: bitcoin::transaction::Version::TWO,
            lock_time,
            input: vec![TxIn {
                previous_output: outpoint,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            }],
            output: vec![TxOut {
                value: Amount::from_sat(input_sats.checked_sub(fee_sats).unwrap()),
                script_pubkey: destination.clone(),
            }],
        };
        let result: serde_json::Value = core_rpc(
            state,
            "signrawtransactionwithwallet",
            serde_json::json!([hex::encode(bitcoin::consensus::serialize(&unsigned))]),
        )
        .await
        .unwrap();
        assert_eq!(result["complete"], true);
        bitcoin::consensus::deserialize(
            &hex::decode(result["hex"].as_str().expect("signed transaction hex")).unwrap(),
        )
        .unwrap()
    }

    fn regtest_coin(coin: &serde_json::Value) -> (OutPoint, u64) {
        let outpoint = OutPoint::new(
            bitcoin::Txid::from_str(coin["txid"].as_str().unwrap()).unwrap(),
            coin["vout"].as_u64().unwrap().try_into().unwrap(),
        );
        let sats = Amount::from_str_in(&coin["amount"].to_string(), bitcoin::Denomination::Bitcoin)
            .unwrap()
            .to_sat();
        (outpoint, sats)
    }

    fn stored_state(state: &BridgeState, id: i64) -> String {
        list(state)
            .unwrap()
            .into_iter()
            .find(|row| row.id == id)
            .unwrap()
            .state
    }

    #[tokio::test]
    #[ignore = "requires a funded Bitcoin Core 30+ regtest wallet; run scripts/regtest-integration.sh"]
    #[allow(
        clippy::too_many_lines,
        reason = "single chronological external-node scenario"
    )]
    async fn real_core_replacement_restart_confirmation_reorg_and_recovery() {
        let rpc_url = std::env::var("ONO_REGTEST_RPC_URL")
            .expect("ONO_REGTEST_RPC_URL must identify the funded test wallet RPC endpoint");
        let path = std::env::temp_dir().join(format!("ono-core-regtest-{}.sqlite", random_hex(8)));
        initialize_database(&path).unwrap();
        let state = test_state(path.clone(), Some(rpc_url));

        let unspent: Vec<serde_json::Value> =
            core_rpc(&state, "listunspent", serde_json::json!([1]))
                .await
                .unwrap();
        let coin = unspent
            .first()
            .expect("regtest runner must fund the wallet");
        let (outpoint, input_sats) = regtest_coin(coin);
        let destination: String = core_rpc(
            &state,
            "getnewaddress",
            serde_json::json!(["ono-regtest-destination", "bech32"]),
        )
        .await
        .unwrap();
        let destination = bitcoin::Address::from_str(&destination)
            .unwrap()
            .require_network(bitcoin::Network::Regtest)
            .unwrap()
            .script_pubkey();

        let primary = signed_regtest_transaction(
            &state,
            outpoint,
            &destination,
            input_sats,
            10_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let replacement = signed_regtest_transaction(
            &state,
            outpoint,
            &destination,
            input_sats,
            20_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let cancel = signed_regtest_transaction(
            &state,
            outpoint,
            &destination,
            input_sats,
            30_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let primary_id = insert_schedule(&path, "primary", &primary, "scheduled");
        let replacement_id = insert_schedule(&path, "replacement", &replacement, "scheduled");
        let _cancel_id = insert_schedule(&path, "cancel", &cancel, "scheduled");

        broadcast_schedule(&state, primary_id).await.unwrap();
        drop(state);
        initialize_database(&path).unwrap();
        let restarted = test_state(
            path.clone(),
            Some(std::env::var("ONO_REGTEST_RPC_URL").unwrap()),
        );
        assert_eq!(list(&restarted).unwrap()[0].state, "broadcast");
        broadcast_schedule(&restarted, replacement_id)
            .await
            .unwrap();

        let mining_address: String = core_rpc(
            &restarted,
            "getnewaddress",
            serde_json::json!(["ono-regtest-mining", "bech32"]),
        )
        .await
        .unwrap();
        let blocks: Vec<String> = core_rpc(
            &restarted,
            "generatetoaddress",
            serde_json::json!([1, mining_address]),
        )
        .await
        .unwrap();
        monitor_broadcast_confirmation(&restarted, replacement_id)
            .await
            .unwrap();
        let rows = list(&restarted).unwrap();
        assert_eq!(rows[0].state, "halted");
        assert_eq!(rows[1].state, "confirmed");
        assert_eq!(rows[2].state, "halted");

        let _: serde_json::Value = core_rpc(
            &restarted,
            "invalidateblock",
            serde_json::json!([blocks[0]]),
        )
        .await
        .unwrap();
        monitor_confirmed_canonicality(&restarted, replacement_id)
            .await
            .unwrap();
        assert_eq!(list(&restarted).unwrap()[1].state, "reorged");
        let recovered = recover_schedule(&restarted, &serde_json::json!({ "id": replacement_id }))
            .await
            .unwrap();
        assert_eq!(recovered["state"], "broadcast");

        let events = events_tail(&restarted, &serde_json::json!({})).unwrap();
        for kind in [
            "broadcast.accepted",
            "broadcast.confirmed",
            "bundle.halted",
            "broadcast.reorged",
            "schedule.recovered",
        ] {
            assert!(
                events.iter().any(|event| event.kind == kind),
                "missing {kind}"
            );
        }
        assert!(
            events
                .iter()
                .all(|event| !event.message.contains(&outpoint.txid.to_string()))
        );
        drop(restarted);
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    #[ignore = "requires a funded Bitcoin Core 30+ regtest wallet; run scripts/regtest-integration.sh"]
    #[allow(
        clippy::too_many_lines,
        reason = "single chronological external-node scenario"
    )]
    async fn real_core_cancel_missed_window_and_external_spend() {
        let rpc_url = std::env::var("ONO_REGTEST_RPC_URL")
            .expect("ONO_REGTEST_RPC_URL must identify the funded test wallet RPC endpoint");
        let path = std::env::temp_dir().join(format!("ono-core-cases-{}.sqlite", random_hex(8)));
        initialize_database(&path).unwrap();
        let state = test_state(path.clone(), Some(rpc_url));
        let destination: String = core_rpc(
            &state,
            "getnewaddress",
            serde_json::json!(["ono-regtest-cases", "bech32"]),
        )
        .await
        .unwrap();
        let destination = bitcoin::Address::from_str(&destination)
            .unwrap()
            .require_network(bitcoin::Network::Regtest)
            .unwrap()
            .script_pubkey();
        let height: u32 = core_rpc(&state, "getblockcount", serde_json::json!([]))
            .await
            .unwrap();
        let unspent: Vec<serde_json::Value> =
            core_rpc(&state, "listunspent", serde_json::json!([1]))
                .await
                .unwrap();
        assert!(
            unspent.len() >= 4,
            "regtest runner must provide four mature coins"
        );

        let (cancel_outpoint, cancel_sats) = regtest_coin(&unspent[0]);
        let cancel_lock = bitcoin::absolute::LockTime::from_height(height).unwrap();
        let primary = signed_regtest_transaction(
            &state,
            cancel_outpoint,
            &destination,
            cancel_sats,
            10_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let replacement = signed_regtest_transaction(
            &state,
            cancel_outpoint,
            &destination,
            cancel_sats,
            20_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let cancel = signed_regtest_transaction(
            &state,
            cancel_outpoint,
            &destination,
            cancel_sats,
            30_000,
            cancel_lock,
        )
        .await;
        let primary_id = insert_schedule(&path, "primary", &primary, "scheduled");
        let replacement_id = insert_schedule(&path, "replacement", &replacement, "scheduled");
        let cancel_id = insert_schedule(&path, "cancel", &cancel, "scheduled");
        broadcast_schedule(&state, cancel_id).await.unwrap();
        let mining_address: String = core_rpc(
            &state,
            "getnewaddress",
            serde_json::json!(["ono-regtest-cancel-mining", "bech32"]),
        )
        .await
        .unwrap();
        let _: Vec<String> = core_rpc(
            &state,
            "generatetoaddress",
            serde_json::json!([1, mining_address]),
        )
        .await
        .unwrap();
        monitor_broadcast_confirmation(&state, cancel_id)
            .await
            .unwrap();
        assert_eq!(stored_state(&state, cancel_id), "confirmed");
        assert_eq!(stored_state(&state, primary_id), "halted");
        assert_eq!(stored_state(&state, replacement_id), "halted");

        let (missed_outpoint, missed_sats) = regtest_coin(&unspent[1]);
        let missed = signed_regtest_transaction(
            &state,
            missed_outpoint,
            &destination,
            missed_sats,
            10_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let missed_id = insert_schedule(&path, "primary", &missed, "scheduled");
        scheduler_tick(&state).await.unwrap();
        assert_eq!(stored_state(&state, missed_id), "missed");

        let (primary_outpoint, primary_sats) = regtest_coin(&unspent[3]);
        let confirming_primary = signed_regtest_transaction(
            &state,
            primary_outpoint,
            &destination,
            primary_sats,
            10_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let confirming_sibling = signed_regtest_transaction(
            &state,
            primary_outpoint,
            &destination,
            primary_sats,
            20_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let confirming_primary_id =
            insert_schedule(&path, "primary", &confirming_primary, "scheduled");
        let confirming_sibling_id =
            insert_schedule(&path, "replacement", &confirming_sibling, "scheduled");
        broadcast_schedule(&state, confirming_primary_id)
            .await
            .unwrap();
        let mining_address: String = core_rpc(
            &state,
            "getnewaddress",
            serde_json::json!(["ono-regtest-primary-mining", "bech32"]),
        )
        .await
        .unwrap();
        let _: Vec<String> = core_rpc(
            &state,
            "generatetoaddress",
            serde_json::json!([1, mining_address]),
        )
        .await
        .unwrap();
        monitor_broadcast_confirmation(&state, confirming_primary_id)
            .await
            .unwrap();
        assert_eq!(stored_state(&state, confirming_primary_id), "confirmed");
        assert_eq!(stored_state(&state, confirming_sibling_id), "halted");

        let (external_outpoint, external_sats) = regtest_coin(&unspent[2]);
        let scheduled = signed_regtest_transaction(
            &state,
            external_outpoint,
            &destination,
            external_sats,
            10_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let sibling = signed_regtest_transaction(
            &state,
            external_outpoint,
            &destination,
            external_sats,
            20_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let external = signed_regtest_transaction(
            &state,
            external_outpoint,
            &destination,
            external_sats,
            40_000,
            bitcoin::absolute::LockTime::ZERO,
        )
        .await;
        let scheduled_id = insert_schedule(&path, "primary", &scheduled, "scheduled");
        let sibling_id = insert_schedule(&path, "cancel", &sibling, "scheduled");
        let _: String = core_rpc(
            &state,
            "sendrawtransaction",
            serde_json::json!([hex::encode(bitcoin::consensus::serialize(&external))]),
        )
        .await
        .unwrap();
        let mining_address: String = core_rpc(
            &state,
            "getnewaddress",
            serde_json::json!(["ono-regtest-external-mining", "bech32"]),
        )
        .await
        .unwrap();
        let _: Vec<String> = core_rpc(
            &state,
            "generatetoaddress",
            serde_json::json!([1, mining_address]),
        )
        .await
        .unwrap();
        assert!(broadcast_schedule(&state, scheduled_id).await.is_err());
        assert_eq!(stored_state(&state, scheduled_id), "halted");
        assert_eq!(stored_state(&state, sibling_id), "halted");

        let events = events_tail(&state, &serde_json::json!({})).unwrap();
        for kind in ["broadcast.confirmed", "schedule.missed", "bundle.halted"] {
            assert!(
                events.iter().any(|event| event.kind == kind),
                "missing {kind}"
            );
        }
        drop(state);
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn core_utxo_lookup_converts_exact_sats_and_confirmations() {
        async fn mock(Json(request): Json<serde_json::Value>) -> Json<serde_json::Value> {
            let result = match request["method"].as_str() {
                Some("scantxoutset") => serde_json::json!({
                    "success": true,
                    "height": 200,
                    "unspents": [{
                        "txid": "11".repeat(32), "vout": 2, "scriptPubKey": "0014".to_owned() + &"22".repeat(20),
                        "amount": 0.001, "height": 190, "coinbase": false
                    }]
                }),
                _ => serde_json::Value::Null,
            };
            Json(serde_json::json!({ "result": result, "error": null }))
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            axum::serve(listener, Router::new().route("/", post(mock)))
                .await
                .unwrap();
        });
        let state = BridgeState {
            network: BridgeNetwork::Signet,
            allowed_origin: "http://127.0.0.1:5173".into(),
            pairing_hash: [0; 32],
            auth: Arc::new(Mutex::new(None)),
            database: PathBuf::from("unused-test.sqlite"),
            rpc_url: Some(format!("http://{address}")),
            client: Client::builder().build().unwrap(),
            tor_client: None,
        };
        let secret = SecretKey::from_slice(&[1; 32]).unwrap();
        let public = PublicKey::from_secret_key(&Secp256k1::new(), &secret);
        let public = bitcoin::CompressedPublicKey(public);
        let funding_address = Address::p2wpkh(&public, bitcoin::Network::Signet);
        let result = bitcoin_utxos(
            &state,
            serde_json::json!({ "address": funding_address.to_string() }),
        )
        .await
        .unwrap();
        assert_eq!(result["height"], 200);
        assert_eq!(result["utxos"][0]["value_sats"], 100_000);
        assert_eq!(result["utxos"][0]["confirmations"], 11);
        task.abort();
    }
}
