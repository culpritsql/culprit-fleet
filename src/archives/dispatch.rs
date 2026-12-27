//! Shared request admission for native HTTP calls, MCP and large screen reads.
//! A cache wait consumes time, but the winning loader alone consumes capacity.
use super::{Archive, WebState, operation::DENIED};
use crate::{access::Access, auth::Failure, pages};
use axum::http::StatusCode;
use culprit_archive_web::HttpResponse;
use culprit_evidence::analytical::evidence::EvidenceReadBudget;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

pub(super) async fn within_budget<T>(work: impl Future<Output = T>) -> Result<T, Failure> {
    let budget = Duration::from_millis(EvidenceReadBudget::default().timeout_ms.into());
    tokio::time::timeout(budget, work)
        .await
        .map_err(|_| (StatusCode::GATEWAY_TIMEOUT, "The archive read timed out."))
}

impl WebState {
    /// Parsing uploaded plans needs an inspection grant. It never needs a
    /// warehouse read. Use only a registration visible to this principal.
    pub(crate) fn plan_reader(&self, access: &Access) -> Result<&Archive, Failure> {
        access
            .archives
            .iter()
            .filter(|(_, permission)| permission.has_inspection_grant())
            .find_map(|(name, _)| self.directory.archives.get(name))
            .ok_or(DENIED)
    }
}

impl Archive {
    pub(super) async fn with_capacity(
        &self,
        load: impl Future<Output = HttpResponse>,
    ) -> HttpResponse {
        let Some(_slot) = self.capacity.try_enter() else {
            return pages::busy();
        };
        load.await
    }

    /// Verified calls, including all MCP tools, skip the screen cache and
    /// never substitute summaries for original evidence.
    pub(crate) async fn verified(
        &self,
        path: &str,
        language: Option<&str>,
        body: &[u8],
    ) -> Result<HttpResponse, Failure> {
        within_budget(self.with_capacity(self.post(path, language, body))).await
    }

    pub(super) async fn post(
        &self,
        path: &str,
        language: Option<&str>,
        body: &[u8],
    ) -> HttpResponse {
        let cancellation = CancellationToken::new();
        let _cancel_on_drop = cancellation.clone().drop_guard();
        self.reader
            .dispatch("POST", path, language, body, &cancellation)
            .await
    }
}
