//! Map tool arguments to typed archive requests. The protocol owns validation,
//! cursor binding and paging limits. All responses come from verified reads.
use super::{Access, Archive, WebState, call};
use crate::archives::Operation;
use axum::http::StatusCode;
use culprit_model::EngineId;
use culprit_protocol::{
    DEFAULT_WAREHOUSE_WINDOW_PAGE_ROWS, IncidentDatabaseSelector, MAX_WAREHOUSE_FLEET_PAGE_ROWS,
    PublishedResourceCursor, PublishedResourceSelector, PublishedResourceWindow,
    WarehouseConnectionRef, WarehouseFleetCursor, WarehouseFleetFilter, WarehouseFleetRequest,
    WarehouseFleetSort, WarehouseWindowQuery, WarehouseWindowView,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize)]
struct Page<'a, T> {
    connection: &'a WarehouseConnectionRef,
    request: T,
}

const FLEET_MAX_AGE_SECONDS: u32 = 3600;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fleet {
    archive: String,
    as_of: Option<String>,
    environment: Option<String>,
    engine: Option<EngineId>,
    #[serde(default)]
    attention_only: bool,
    #[serde(default)]
    sort: WarehouseFleetSort,
    #[serde(default = "fleet_page_size")]
    page_rows: u32,
    after: Option<WarehouseFleetCursor>,
}

fn fleet_page_size() -> u32 {
    MAX_WAREHOUSE_FLEET_PAGE_ROWS
}

impl Fleet {
    fn request(self) -> Result<WarehouseFleetRequest, &'static str> {
        if self.after.is_some() && self.as_of.is_none() {
            return Err("Supply the original as_of with a fleet cursor.");
        }
        let request = WarehouseFleetRequest {
            as_of: self
                .as_of
                .unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
            max_age_seconds: FLEET_MAX_AGE_SECONDS,
            filter: WarehouseFleetFilter {
                environment: self.environment,
                engine: self.engine,
                attention_only: self.attention_only,
                shared_group: None,
            },
            sort: self.sort,
            page_rows: self.page_rows,
            after: self.after,
            window: None,
        };
        request
            .validate()
            .map_err(|_| "Invalid fleet filter, clock, page size or cursor.")?;
        Ok(request)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Incident {
    archive: String,
    namespace_id: String,
    database: IncidentDatabaseSelector,
    around: String,
}

#[derive(Serialize)]
struct Point<'a> {
    connection: &'a WarehouseConnectionRef,
    resource: PublishedResourceSelector,
    around: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Window {
    archive: String,
    namespace_id: String,
    database: IncidentDatabaseSelector,
    from: String,
    until: String,
    as_of: Option<String>,
    #[serde(default = "workload_view")]
    view: WarehouseWindowView,
    #[serde(default = "window_page_size")]
    page_rows: u32,
    after: Option<PublishedResourceCursor>,
}

fn workload_view() -> WarehouseWindowView {
    WarehouseWindowView::CompatibleWorkload
}

fn window_page_size() -> u32 {
    DEFAULT_WAREHOUSE_WINDOW_PAGE_ROWS
}

impl Window {
    fn request(self) -> Result<WarehouseWindowQuery, &'static str> {
        if !matches!(
            self.view,
            WarehouseWindowView::CompatibleWorkload | WarehouseWindowView::PublishedAnswers
        ) {
            return Err("Choose compatible-workload or published-answers.");
        }
        let request = WarehouseWindowQuery {
            resource: PublishedResourceSelector {
                namespace_id: self.namespace_id,
                database: self.database,
            },
            as_of: self.as_of.unwrap_or_else(|| self.until.clone()),
            window: PublishedResourceWindow {
                from: self.from,
                until: self.until,
            },
            view: self.view,
            page_rows: self.page_rows,
            after: self.after,
        };
        request
            .validate()
            .map_err(|_| "Invalid database selection, clock, page size or cursor.")?;
        Ok(request)
    }
}

async fn admit<'a>(
    state: &'a WebState,
    access: &Access,
    operation: Operation,
    action: &'static str,
    name: &str,
    selector: Option<&PublishedResourceSelector>,
) -> Result<&'a Archive, &'static str> {
    operation
        .authorize(state, access, action, Some(name), selector)
        .await
        .map_err(|(status, message)| match status {
            StatusCode::FORBIDDEN => "Access denied to this archive or database.",
            _ => message,
        })
}

pub(super) async fn fleet(
    state: &WebState,
    access: &Access,
    args: &Value,
) -> Result<String, String> {
    let args = Fleet::deserialize(args).map_err(|_| "Invalid fleet_overview arguments.")?;
    let archive = admit(
        state,
        access,
        Operation::Fleet,
        "mcp:fleet_overview",
        &args.archive,
        None,
    )
    .await?;
    call(
        archive,
        "/api/archive/fleet",
        &Page {
            connection: &archive.reference,
            request: args.request()?,
        },
    )
    .await
}

pub(super) async fn incident(
    state: &WebState,
    access: &Access,
    args: &Value,
) -> Result<String, String> {
    let args =
        Incident::deserialize(args).map_err(|_| "Invalid investigate_incident arguments.")?;
    let resource = PublishedResourceSelector {
        namespace_id: args.namespace_id,
        database: args.database,
    };
    resource
        .validate()
        .map_err(|_| "Invalid database selector.")?;
    let archive = admit(
        state,
        access,
        Operation::Incident,
        "mcp:investigate_incident",
        &args.archive,
        Some(&resource),
    )
    .await?;
    call(
        archive,
        "/api/archive/incident",
        &Point {
            connection: &archive.reference,
            resource,
            around: args.around,
        },
    )
    .await
}

pub(super) async fn window(
    state: &WebState,
    access: &Access,
    args: &Value,
) -> Result<String, String> {
    let args = Window::deserialize(args).map_err(|_| "Invalid query_database_window arguments.")?;
    let name = args.archive.clone();
    let request = args.request()?;
    let archive = admit(
        state,
        access,
        Operation::Window,
        "mcp:query_database_window",
        &name,
        Some(&request.resource),
    )
    .await?;
    call(
        archive,
        "/api/archive/window",
        &Page {
            connection: &archive.reference,
            request,
        },
    )
    .await
}

#[cfg(test)]
mod tests;
