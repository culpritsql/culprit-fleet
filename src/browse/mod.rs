//! Published summaries are a separate read model. An original, an export, or
//! a claim of verified attribution always goes through the archive service.
mod advisors;
mod catalog;
mod display;
mod incidents;
mod overview;
mod projection;
mod rows;
mod signals;
mod source;
mod workers;
mod workload;
pub(crate) use overview::Request as OverviewRequest;
pub(crate) use workers::PagePool;
use workers::Workers;

use crate::pages::{Purpose, Window};
use culprit_archive_web::{EvidenceConfig, HttpResponse};
use culprit_auth::CredentialResolver;
use culprit_evidence::delivery::contract::Contract;
use culprit_model::{Result, Roster};
use projection::Inputs;
use serde::Serialize;
use source::BrowseArchive;
use std::sync::Arc;

#[derive(Clone)]
pub(crate) struct Browser {
    archive: Arc<BrowseArchive>,
    workers: Workers,
    roster: Arc<Roster>,
}

impl Browser {
    pub fn open(
        config: &EvidenceConfig,
        credentials: Arc<dyn CredentialResolver>,
        contract: &Contract,
        roster: Arc<Roster>,
        workers: Workers,
    ) -> Result<Option<Self>> {
        if config.warehouse.provider != "adx" {
            return Ok(None);
        }
        let archive = Arc::new(BrowseArchive::open(config, credentials, contract)?);
        Ok(Some(Self {
            archive,
            roster,
            workers,
        }))
    }

    pub(crate) fn has_open_namespace(&self) -> bool {
        self.archive.has_open_namespace()
    }

    pub(crate) async fn confirm_open_namespace(&self) -> Result<()> {
        self.archive.confirm_open_namespace().await
    }

    pub async fn overview(&self, request: &OverviewRequest) -> Result<HttpResponse> {
        published(
            "overview",
            overview::read(&self.archive.read(), request).await?,
            None,
        )
    }

    pub async fn window(
        &self,
        page: &Window,
        language: Option<&str>,
    ) -> Result<Option<HttpResponse>> {
        let request = &page.request;
        let source = self.archive.read();
        let Some(purpose) = page.purpose else {
            return Ok(None);
        };
        if matches!(purpose, Purpose::Answers) && request.after.is_none() {
            let report = advisors::read(&source, request).await?;
            return published("advisors", report, source.database_name()).map(Some);
        }
        let Some((slot, rows)) = Inputs::fetch(&self.workers, purpose, &source, page).await? else {
            return Ok(None);
        };
        let roster = self.roster.clone();
        let request = request.clone();
        let language = culprit_model::i18n::LanguageContext::new(language.unwrap_or("en"));
        slot.render(move |cancel| {
            language.run(|| rows.encode(&request, &roster, source.database_name(), cancel))
        })
        .await
    }
}

// These summaries contain only the fields published for browsing. Original
// evidence, suggested SQL and plan payloads stay on the archive reader.
fn published<T: Serialize>(
    kind: &'static str,
    data: T,
    database_name: Option<&str>,
) -> Result<HttpResponse> {
    #[derive(Serialize)]
    struct Summary<'a, T> {
        published_view: &'static str,
        #[serde(skip_serializing_if = "Option::is_none")]
        database_name: Option<&'a str>,
        data: T,
    }
    let body = serde_json::to_vec(&Summary {
        published_view: kind,
        database_name,
        data,
    })
    .map_err(|_| culprit_model::error_detail::DeliveryProblem::Integrity.error())?;
    Ok(HttpResponse {
        status: 200,
        content_type: "application/json; charset=utf-8",
        body,
    })
}
