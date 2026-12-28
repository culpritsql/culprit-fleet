//! Keep warehouse I/O on the requesting task. Move validated response
//! buffers, and only those buffers, into the bounded presentation worker.
use super::{
    advisors, catalog, history, incidents, operations, published,
    rows::{self, PublishedRows},
    signals,
    source::BrowseSource,
    workers::{PagePermit, Workers, check_active},
    workload,
};
use crate::pages::Purpose;
use culprit_archive_web::HttpResponse;
use culprit_model::{Result, Roster};
use culprit_protocol::WarehouseWindowQuery;
use tokio_util::sync::CancellationToken;

pub(super) enum Inputs {
    Advisors(advisors::Page),
    Schema(catalog::Snapshot),
    Incidents(PublishedRows),
    Signals(PublishedRows),
    Workload(PublishedRows),
    QueryTotals(PublishedRows),
    Operations(Vec<Vec<serde_json::Value>>),
}

impl Inputs {
    /// Reserve response space before the first byte arrives. The small
    /// published answer view and native requests take no large-page slot.
    pub(super) async fn fetch(
        workers: &Workers,
        purpose: Purpose,
        source: &BrowseSource,
        page: &crate::pages::Window,
    ) -> Result<Option<(PagePermit, Self)>> {
        let request = &page.request;
        let input = match purpose {
            Purpose::Answers if request.after.is_none() => {
                let page = advisors::read(source, request).await?;
                Some((workers.compact(), Self::Advisors(page)))
            }
            Purpose::IncidentIndex => {
                let slot = workers.reserve().await?;
                let rows = rows::window(
                    source,
                    request,
                    incidents::INDEX,
                    page.incident_revision.as_deref(),
                )
                .await?;
                Some((slot, Self::Incidents(rows)))
            }
            Purpose::Schema => {
                let slot = workers.reserve().await?;
                catalog::read(source, request)
                    .await?
                    .map(|snapshot| (slot, Self::Schema(snapshot)))
            }
            Purpose::Resources | Purpose::Timeline => {
                let slot = workers.reserve().await?;
                let rows = signals::read(source, request).await?;
                Some((slot, Self::Signals(rows)))
            }
            Purpose::Operations => {
                let slot = workers.reserve().await?;
                let rows = super::snapshots::read(source, request, operations::QUERY).await?;
                Some((slot, Self::Operations(rows)))
            }
            Purpose::QueryTotals => {
                let slot = workers.reserve().await?;
                let rows = rows::window(source, request, history::QUERY, None).await?;
                Some((slot, Self::QueryTotals(rows)))
            }
            Purpose::Workload => {
                let slot = workers.reserve().await?;
                let rows = rows::window(
                    source,
                    request,
                    concat!(
                        include_str!("workload/intervals.kql"),
                        include_str!("workload.kql")
                    ),
                    None,
                )
                .await?;
                Some((slot, Self::Workload(rows)))
            }
            Purpose::Answers | Purpose::Incident | Purpose::Coverage => None,
        };
        Ok(input)
    }

    pub(super) fn encode(
        self,
        request: &WarehouseWindowQuery,
        roster: &Roster,
        name: Option<&str>,
        cancel: &CancellationToken,
    ) -> Result<Option<HttpResponse>> {
        match self {
            Self::Advisors(page) => {
                let report = page.project(&request.window, roster, cancel)?;
                published("advisors", report, name).map(Some)
            }
            Self::Incidents(rows) => {
                let report = incidents::project(rows, request, roster, cancel)?;
                check_active(cancel)?;
                published("incidents", report, name).map(Some)
            }
            Self::Schema(snapshot) => {
                let report = snapshot.project(cancel)?;
                check_active(cancel)?;
                report
                    .map(|data| published("schema", data, name))
                    .transpose()
            }
            Self::Signals(rows) => {
                let report = signals::project(rows, request, cancel)?;
                check_active(cancel)?;
                report
                    .map(|data| published("signals", data, name))
                    .transpose()
            }
            Self::Operations(rows) => {
                let report = operations::project(&rows, request, cancel)?;
                check_active(cancel)?;
                published("operations", report, name).map(Some)
            }
            Self::QueryTotals(rows) => {
                let totals = history::project(rows, request, cancel)?;
                check_active(cancel)?;
                published("query-totals", totals, name).map(Some)
            }
            Self::Workload(rows) => {
                let report =
                    workload::project(rows, &request.window.from, &request.as_of, roster, cancel)?;
                check_active(cancel)?;
                published("workload", report, name).map(Some)
            }
        }
    }
}
