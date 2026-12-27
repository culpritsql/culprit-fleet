mod dispatch;
mod operation;
mod read;

use crate::{
    access::Access,
    auth::Failure,
    browse::{Browser, PagePool},
    capacity::{ArchiveCapacity, Capacity},
    config::ArchiveConfig,
    pages::{self, Reports},
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
};
use culprit_archive_web::{
    ArchiveApi, EvidenceConfig, MAX_CONCURRENT_REQUESTS, MAX_HTTP_BODY_BYTES, evidence_runtime,
};
use culprit_protocol::WarehouseConnectionRef;
pub(crate) use operation::Operation;
use serde::Serialize;
use std::{collections::BTreeMap, sync::Arc};

pub(crate) struct Archive {
    pub(crate) reference: WarehouseConnectionRef,
    reader: ArchiveApi,
    capacity: ArchiveCapacity,
    browser: Option<Browser>,
}
pub struct ArchiveDirectory {
    pub(crate) archives: BTreeMap<String, Archive>,
    reports: Reports,
}

/// One resolver per archive. Browser and evidence clients share a credential
/// only when configured with the same named profile.
fn credential_providers() -> culprit_model::Result<culprit_auth::CredentialProfileRegistry> {
    let aws = culprit_process::ProgramRunner::with_builder(|| {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
            .map(std::path::PathBuf::from);
        culprit_process::program::Cli::Aws.command(home.as_deref(), &[])
    });
    let providers = culprit_store_registry::builtin_credential_registry(Some(Arc::new(aws)));
    #[cfg(feature = "local-azure-cli")]
    let providers = {
        let mut providers = providers;
        providers.register(Arc::new(crate::local_azure::LocalAzureCli))?;
        providers
    };
    Ok(providers)
}

impl ArchiveDirectory {
    pub fn open(configs: &[ArchiveConfig]) -> Result<Self, Box<dyn std::error::Error>> {
        let mut archives = BTreeMap::new();
        let roster = Arc::new(culprit_portable_roster::builtin_roster());
        let runtime = evidence_runtime(roster.clone());
        let providers = credential_providers()?;
        let requests = Capacity::new(MAX_CONCURRENT_REQUESTS, configs.len());
        let pages = PagePool::new(configs.len());
        for config in configs {
            let evidence = EvidenceConfig::from_file(&config.evidence_config)?;
            let info = ArchiveApi::connection_info_from_config(&config.name, &evidence, &runtime)?;
            let credentials = Arc::new(evidence.credentials(&providers)?);
            let service =
                Arc::new(runtime.evidence_with_credentials(&evidence, credentials.clone())?);
            let browser = Browser::open(
                &evidence,
                credentials,
                service.contract(),
                roster.clone(),
                pages.for_archive(),
            )?;
            let reference = info.reference.clone();
            let reader = ArchiveApi::new(info, service.clone(), service, roster.clone());
            archives.insert(
                config.name.clone(),
                Archive {
                    reference,
                    capacity: requests.for_archive(),
                    reader,
                    browser,
                },
            );
        }
        Ok(Self {
            archives,
            reports: Reports::new(),
        })
    }
}

#[derive(Clone)]
pub struct WebState {
    pub(crate) metadata: Option<crate::metadata::Metadata>,
    pub(crate) directory: Arc<ArchiveDirectory>,
    pub auth: Arc<crate::auth::Auth>,
}

impl WebState {
    pub fn metadata(&self) -> Result<&crate::metadata::Metadata, Failure> {
        self.metadata.as_ref().ok_or((
            StatusCode::SERVICE_UNAVAILABLE,
            "Workspace storage is not configured.",
        ))
    }
    pub fn allows_view(&self, access: &Access, view: &crate::metadata::SavedView) -> bool {
        self.directory
            .archives
            .get(&view.connection.name)
            .is_some_and(|a| a.reference.revision == view.connection.revision)
            && access
                .archives
                .get(&view.connection.name)
                .is_some_and(|g| g.may_inspect(&view.resource))
    }
    pub fn access(&self, headers: &HeaderMap) -> Result<Access, Failure> {
        self.auth
            .access(headers)
            .ok_or((StatusCode::UNAUTHORIZED, "Sign in to view this archive."))
    }
}

pub fn routes(
    directory: ArchiveDirectory,
    auth: Arc<crate::auth::Auth>,
    metadata: Option<crate::metadata::Metadata>,
) -> Router {
    Router::new()
        .merge(crate::bookmarks::routes())
        .merge(crate::mcp::routes())
        .route("/api/archive/connections", get(connections))
        .route("/api/archive/{operation}", post(read))
        .route("/api/plans/{operation}", post(plan_operation))
        .layer(DefaultBodyLimit::max(MAX_HTTP_BODY_BYTES))
        .with_state(WebState {
            directory: Arc::new(directory),
            metadata,
            auth,
        })
}

/// The browser only needs an opaque revision and the available read model.
/// Warehouse locations and credential configuration stay on the server.
#[derive(Serialize)]
struct ArchiveEntry {
    reference: WarehouseConnectionRef,
    projected: bool,
}

impl From<&Archive> for ArchiveEntry {
    fn from(archive: &Archive) -> Self {
        Self {
            reference: archive.reference.clone(),
            projected: archive.browser.is_some(),
        }
    }
}

async fn connections(
    State(state): State<WebState>,
    headers: HeaderMap,
) -> Result<Json<Vec<ArchiveEntry>>, Failure> {
    let access = state.access(&headers)?;
    let entries = access
        .archives
        .keys()
        .filter_map(|name| state.directory.archives.get(name))
        .map(ArchiveEntry::from)
        .collect();
    Ok(Json(entries))
}

async fn read(
    State(state): State<WebState>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Failure> {
    let access = state.access(&headers)?;
    let operation = Operation::from_path(&operation)?;
    let archive = operation.admit(&state, access, &body).await?;
    let language = headers.get("x-culprit-lang").and_then(|v| v.to_str().ok());
    state
        .directory
        .read(archive, operation, language, &body)
        .await
}

async fn plan_operation(
    State(state): State<WebState>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Failure> {
    let access = state.access(&headers)?;
    if !matches!(
        operation.as_str(),
        "parse" | "diff" | "export-plan" | "export-diff"
    ) {
        return Err((StatusCode::NOT_FOUND, "Unknown plan route."));
    }
    let archive = state.plan_reader(&access)?;
    let language = headers.get("x-culprit-lang").and_then(|v| v.to_str().ok());
    let reply = archive
        .verified(&format!("/api/plans/{operation}"), language, &body)
        .await?;
    Ok(pages::respond(reply))
}
