//! HTTP-only screen selection. Verification, evidence downloads and MCP keep
//! the archive contract and never receive a projected summary.
use crate::{auth::Failure, cache::ByteCache};
use axum::{
    body::Bytes,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use culprit_archive_web::HttpResponse;
use culprit_protocol::{WarehouseConnectionRef, WarehouseWindowQuery, WarehouseWindowView};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const MAX_REPORT_BYTES: usize = 32 * 1024 * 1024;
const MAX_REPORTS: usize = 128;
const MAX_LOOKUP_BYTES: usize = 16 * 1024;
const CURRENT_TTL: Duration = Duration::from_secs(15);
const WINDOW_TTL: Duration = Duration::from_secs(60);
const JSON: &str = "application/json; charset=utf-8";
const INVALID: Failure = (StatusCode::BAD_REQUEST, "Invalid archive request.");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Purpose {
    Incident,
    IncidentIndex,
    Timeline,
    Resources,
    Coverage,
    Workload,
    QueryTotals,
    Operations,
    Schema,
    Answers,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Window {
    pub connection: WarehouseConnectionRef,
    pub request: WarehouseWindowQuery,
    #[serde(default, skip_serializing)]
    pub purpose: Option<Purpose>,
    #[serde(default, skip_serializing)]
    pub incident_revision: Option<String>,
}

impl Window {
    pub fn parse(body: &[u8]) -> Result<Self, Failure> {
        let page: Self = serde_json::from_slice(body).map_err(|_| INVALID)?;
        if let Some(id) = &page.incident_revision
            && (page.purpose != Some(Purpose::IncidentIndex) || !culprit_model::valid_digest(id))
        {
            return Err(INVALID);
        }
        if let Some(purpose) = page.purpose {
            let expected = match purpose {
                Purpose::Workload | Purpose::QueryTotals => WarehouseWindowView::QueryHistory,
                Purpose::Answers | Purpose::IncidentIndex => WarehouseWindowView::PublishedAnswers,
                _ => WarehouseWindowView::CompatibleWorkload,
            };
            if expected != page.request.view {
                return Err(INVALID);
            }
            if purpose == Purpose::IncidentIndex {
                let request = &page.request;
                if request.after.is_some() {
                    return Err(INVALID);
                }
                culprit_evidence::reader_contract::IncidentTime::for_window(
                    &request.resource,
                    &request.window,
                    &request.as_of,
                )
                .map_err(|_| INVALID)?;
            }
        }
        page.request.validate().map_err(|_| INVALID)?;
        Ok(page)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Overview {
    connection: WarehouseConnectionRef,
    pub request: crate::browse::OverviewRequest,
}

impl Overview {
    pub fn parse(body: &[u8], current: &WarehouseConnectionRef) -> Result<Self, Failure> {
        let page: Self = serde_json::from_slice(body).map_err(|_| INVALID)?;
        if &page.connection != current {
            return Err(INVALID);
        }
        page.request.validate().map_err(|_| INVALID)?;
        Ok(page)
    }
}

pub(crate) struct Reports(ByteCache);

impl Reports {
    pub fn new() -> Self {
        Self(ByteCache::new(MAX_REPORT_BYTES, MAX_REPORTS))
    }

    /// The caller has already authorized and audited this exact envelope.
    /// No user-specific data is added to an archive report. The body includes
    /// the connection revision, selector, cursor, clocks and requested screen.
    pub async fn read<F>(
        &self,
        operation: &str,
        language: Option<&str>,
        body: &[u8],
        load: impl FnOnce() -> F,
    ) -> Response
    where
        F: Future<Output = HttpResponse>,
    {
        let ttl = match operation {
            "fleet" | "incident" => CURRENT_TTL,
            "overview" | "window" => WINDOW_TTL,
            _ => return respond(load().await),
        };
        if body.len() > MAX_LOOKUP_BYTES {
            return respond(load().await);
        }
        let Ok(raw) = std::str::from_utf8(body) else {
            return INVALID.into_response();
        };
        let key = serde_json::json!([operation, language, raw]).to_string();
        let data = self
            .0
            .get_or_load(key, ttl, || async {
                let reply = load().await;
                if reply.status != 200 || reply.content_type != JSON {
                    return Err(reply);
                }
                Ok(Bytes::from(reply.body))
            })
            .await;
        match data {
            Ok(bytes) => ([(header::CONTENT_TYPE, JSON)], bytes).into_response(),
            Err(error) => respond(error),
        }
    }
}

pub(crate) fn respond(reply: HttpResponse) -> Response {
    (
        StatusCode::from_u16(reply.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        [(header::CONTENT_TYPE, reply.content_type)],
        reply.body,
    )
        .into_response()
}

pub(crate) fn busy() -> HttpResponse {
    HttpResponse {
        status: StatusCode::SERVICE_UNAVAILABLE.as_u16(),
        content_type: JSON,
        body: br#"{"message":"Archive is busy."}"#.to_vec(),
    }
}

pub(crate) fn unavailable() -> HttpResponse {
    HttpResponse {
        status: 503,
        content_type: JSON,
        body: br#"{"message":"Published data could not be read. Retry or open the verified archive."}"#.to_vec(),
    }
}

#[cfg(test)]
mod tests;
