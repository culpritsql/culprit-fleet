//! Keep warehouse I/O on the requesting task. Move validated response
//! buffers, and only those buffers, into the bounded presentation worker.
use super::{
    catalog, published,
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
    Schema(catalog::Snapshot),
    Signals(PublishedRows),
    Workload(PublishedRows),
}

impl Inputs {
    /// Reserve response space before the first byte arrives. The small
    /// published answer view and native requests take no large-page slot.
    pub(super) async fn fetch(
        workers: &Workers,
        purpose: Purpose,
        source: &BrowseSource,
        request: &WarehouseWindowQuery,
    ) -> Result<Option<(PagePermit, Self)>> {
        let input = match purpose {
            Purpose::Schema => {
                let slot = workers.reserve().await?;
                catalog::read(source, request)
                    .await?
                    .map(|snapshot| (slot, Self::Schema(snapshot)))
            }
            Purpose::Resources | Purpose::Timeline => {
                let slot = workers.reserve().await?;
                let rows = rows::window(source, request, include_str!("signals.kql")).await?;
                Some((slot, Self::Signals(rows)))
            }
            Purpose::Workload => {
                let slot = workers.reserve().await?;
                let rows = rows::window(source, request, include_str!("workload.kql")).await?;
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
            Self::Workload(rows) => {
                let report =
                    workload::project(rows, &request.window.from, &request.as_of, roster, cancel)?;
                check_active(cancel)?;
                published("workload", report, name).map(Some)
            }
        }
    }
}
