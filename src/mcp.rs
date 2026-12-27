//! JSON-RPC transport and authentication. Tool handlers translate arguments
//! to the same verified archive operations used by the browser.
mod catalog;
mod plans;
mod queries;

use crate::{
    access::Access,
    archives::{Archive, WebState},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use catalog::tool_definitions;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

const PROTOCOL_VERSION: &str = "2025-03-26";

#[derive(Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

pub fn routes() -> Router<WebState> {
    Router::new().route("/mcp", post(handle_mcp))
}

fn rpc_ok(id: Value, result: Value) -> Response {
    Json(json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    }))
    .into_response()
}

fn rpc_error(id: Value, code: i64, message: &str) -> Response {
    Json(json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message
        }
    }))
    .into_response()
}

fn tool_error(id: Value, message: &str) -> Response {
    rpc_ok(
        id,
        json!({
            "isError": true,
            "content": [{ "type": "text", "text": message }]
        }),
    )
}

fn unauthorized_mcp(state: &WebState, message: &'static str) -> Box<Response> {
    let metadata_url = state
        .auth
        .config
        .public_url
        .join(".well-known/oauth-protected-resource")
        .map(|u| u.to_string())
        .unwrap_or_else(|_| "/.well-known/oauth-protected-resource".into());
    let challenge = format!("Bearer resource_metadata=\"{metadata_url}\"");
    Box::new(
        (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, challenge)],
            Json(json!({ "error": "unauthorized", "message": message })),
        )
            .into_response(),
    )
}

async fn resolve_mcp_access(
    state: &WebState,
    headers: &HeaderMap,
) -> Result<Access, Box<Response>> {
    if let Some(auth_header) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let Some(token) = auth_header
            .strip_prefix("Bearer ")
            .or_else(|| auth_header.strip_prefix("bearer "))
        else {
            return Err(unauthorized_mcp(state, "Expected Bearer token."));
        };
        return match state.auth.verify_bearer(token).await {
            Ok(access) => Ok(access),
            Err((StatusCode::UNAUTHORIZED, msg)) => Err(unauthorized_mcp(state, msg)),
            Err((code, msg)) => Err(Box::new(
                (code, Json(json!({ "message": msg }))).into_response(),
            )),
        };
    }

    // Same-origin browser playground fallback using active session cookie + strict Origin check.
    if state.auth.same_origin(headers)
        && let Some(access) = state.auth.access(headers)
    {
        return Ok(access);
    }

    Err(unauthorized_mcp(
        state,
        "Authenticate with a Microsoft Entra ID / OIDC Bearer token.",
    ))
}

async fn handle_mcp(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    let access = match resolve_mcp_access(&state, &headers).await {
        Ok(access) => access,
        Err(resp) => return *resp,
    };

    // JSON-RPC notifications carry no `id` and expect 202 Accepted.
    let Some(id) = req.id else {
        return StatusCode::ACCEPTED.into_response();
    };

    match req.method.as_str() {
        "initialize" => rpc_ok(
            id,
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": "culprit-web-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "Read-only database fleet investigation server backed by verified Culprit warehouse archives. Every call enforces the caller's Microsoft Entra ID / OIDC RBAC grants."
            }),
        ),
        "ping" => rpc_ok(id, json!({})),
        "tools/list" => rpc_ok(id, json!({ "tools": tool_definitions() })),
        "tools/call" => dispatch_tool_call(&state, &access, id, &req.params).await,
        _ => rpc_error(id, -32601, "Method not found."),
    }
}

fn list_archives(state: &WebState, access: &Access) -> Result<String, String> {
    let regions: BTreeMap<_, _> = state
        .auth
        .config
        .archives
        .iter()
        .filter_map(|a| a.region.as_ref().map(|r| (a.name.as_str(), r.as_str())))
        .collect();
    let list: Vec<Value> = access
        .archives
        .iter()
        .filter_map(|(name, grant)| {
            let arch = state.directory.archives.get(name)?;
            Some(json!({
                "archive": name,
                "revision": arch.reference.revision,
                "region": regions.get(name.as_str()),
                "view_fleet": grant.view_fleet,
                "inspect_evidence": grant.inspect_evidence,
                "export_evidence": grant.export_evidence,
                "assigned_resources": grant.resources
            }))
        })
        .collect();
    serde_json::to_string(&list).map_err(|_| "Failed to encode archive list.".into())
}

async fn dispatch_tool_call(
    state: &WebState,
    access: &Access,
    id: Value,
    params: &Value,
) -> Response {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return rpc_error(id, -32602, "Missing tool name.");
    };
    let args = &params["arguments"];
    let result = match name {
        "list_archives" => list_archives(state, access),
        "fleet_overview" => queries::fleet(state, access, args).await,
        "investigate_incident" => queries::incident(state, access, args).await,
        "query_database_window" => queries::window(state, access, args).await,
        "diff_execution_plans" => plans::compare(state, access, args).await,
        _ => return rpc_error(id, -32602, "Unknown MCP tool."),
    };
    match result {
        Ok(text) => rpc_ok(id, json!({ "content": [{ "type": "text", "text": text }] })),
        Err(message) => tool_error(id, &message),
    }
}

/// Encode once at the native boundary. Forward only responses already
/// approved for disclosure by the archive service.
async fn call(
    archive: &Archive,
    path: &str,
    payload: &impl serde::Serialize,
) -> Result<String, String> {
    let bytes = serde_json::to_vec(payload).map_err(|_| "Failed to encode archive request.")?;
    let response = archive
        .verified(path, None, &bytes)
        .await
        .map_err(|(_, message)| message)?;
    let body = String::from_utf8(response.body).map_err(|_| "Invalid archive response.")?;
    if response.status >= 400 {
        return Err(body);
    }
    Ok(body)
}
