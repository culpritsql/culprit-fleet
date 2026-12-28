//! Latest database gauges in the requested window. A missing grant for a
//! sibling source cannot suppress an independently complete measurement.
use super::{
    rows::invalid,
    snapshots::{self, Dataset},
    workers::check_active,
};
use culprit_core::facts::MssqlFact;
use culprit_model::{Counter, ErrorCode, FileKind, MeasurementScope, Result, UtcInstant};
use culprit_mssql::{
    operations::queues::QueueKind,
    pressure_checks::allocation::{FILE_CAPACITY_SOURCE, LOG_CAPACITY_SOURCE},
    read_sources::resources::PERSISTENT_VERSION_STORE,
    resources::{files::StorageFileSizeBasis, space::StoragePopulation},
};
use culprit_protocol::{SamplePayload, WarehouseWindowQuery};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use tokio_util::sync::CancellationToken;

#[cfg(test)]
mod tests;

pub(super) const QUERY: &str = concat!(
    include_str!("operations.kql"),
    include_str!("snapshots.kql")
);

#[derive(Serialize)]
pub(super) struct Operations {
    observed_at: UtcInstant,
    files: Vec<File>,
    allocations: Vec<Allocation>,
    log_usage_denied: bool,
    queues: Vec<Queue>,
    version_store: Option<VersionStore>,
}

#[derive(Serialize)]
struct File {
    name: String,
    kind: FileKind,
    basis: StorageFileSizeBasis,
    description: Option<String>,
    bytes: Counter,
    used_bytes: Option<Counter>,
    state: Option<String>,
}

#[derive(Serialize)]
struct Allocation {
    name: Option<String>,
    kind: FileKind,
    total_bytes: Option<Counter>,
    used_bytes: Option<Counter>,
    limit_bytes: Option<Counter>,
    growth_enabled: Option<bool>,
}

#[derive(Serialize)]
struct Queue {
    kind: QueueKind,
    count: Counter,
    longest_wait_ms: Option<Counter>,
    minimum_wait_ms: u32,
}

#[derive(Serialize)]
struct VersionStore {
    off_row_kibibytes: Option<Counter>,
    online_index_kibibytes: Option<Counter>,
    aborted_transactions: Option<Counter>,
}

#[derive(Deserialize)]
struct Origin<'a> {
    #[serde(rename = "NativeSource")]
    source: &'a str,
}

fn wanted(source: &str) -> bool {
    matches!(source, FILE_CAPACITY_SOURCE | LOG_CAPACITY_SOURCE)
        || source == PERSISTENT_VERSION_STORE.id
        || [
            QueueKind::MemoryGrants,
            QueueKind::CompilationRequests,
            QueueKind::WorkerTasks,
        ]
        .iter()
        .any(|kind| source == kind.source_id())
}

pub(super) fn project(
    rows: &[Vec<Value>],
    request: &WarehouseWindowQuery,
    cancel: &CancellationToken,
) -> Result<Option<Operations>> {
    check_active(cancel)?;
    if rows.is_empty() {
        return Ok(None);
    }
    let mut captures =
        snapshots::snapshots(rows, &[Dataset::Operational], cancel).ok_or_else(invalid)?;
    let snapshot = captures.pop().ok_or_else(invalid)?;
    let at = UtcInstant::parse(&snapshot.description.observed_until)?;
    if at < UtcInstant::parse(&request.window.from)?
        || at >= UtcInstant::parse(&request.window.until)?
        || at > UtcInstant::parse(&request.as_of)?
    {
        return Err(invalid());
    }
    let mut gauges = Operations::new(at);
    let mut remaining = BTreeMap::new();
    for source in &snapshot.description.sources {
        if remaining
            .insert(source.source.as_str(), (source, source.records))
            .is_some()
        {
            return Err(invalid());
        }
        if source.source == LOG_CAPACITY_SOURCE
            && source.error_code == Some(ErrorCode::PermissionDenied)
        {
            gauges.log_usage_denied = true;
        }
    }
    let mut seen = BTreeSet::new();
    for contents in snapshot.contents {
        check_active(cancel)?;
        let origin: Origin<'_> = serde_json::from_str(contents).map_err(|_| invalid())?;
        let (source, count) = remaining.get_mut(origin.source).ok_or_else(invalid)?;
        *count = count.checked_sub(1).ok_or_else(invalid)?;
        if !wanted(origin.source) || !source.fully_observed() {
            continue;
        }
        let row = snapshots::decode_fact(contents, snapshot.stream).ok_or_else(invalid)?;
        if row.scope != "database"
            || row.fact.sample_scope() != MeasurementScope::Database
            || !row.fact.valid_sample_from(&row.source)
            || !row.fact.matches_sample_key(&row.key)
            || !seen.insert((row.source.clone(), row.key))
        {
            return Err(invalid());
        }
        gauges.include(&row.source, row.fact)?;
    }
    if remaining.values().any(|(_, count)| *count != 0) {
        return Err(invalid());
    }
    gauges
        .files
        .sort_by(|a, b| b.bytes.get().cmp(&a.bytes.get()).then(a.name.cmp(&b.name)));
    gauges.allocations.sort_by(|a, b| a.name.cmp(&b.name));
    gauges
        .queues
        .sort_by_key(|queue| queue.kind.observation_key());
    Ok(Some(gauges))
}

impl Operations {
    fn new(observed_at: UtcInstant) -> Self {
        Self {
            observed_at,
            files: vec![],
            allocations: vec![],
            log_usage_denied: false,
            queues: vec![],
            version_store: None,
        }
    }

    fn include(&mut self, source: &str, fact: MssqlFact) -> Result<()> {
        match fact {
            MssqlFact::MssqlDatabaseFile(file) => {
                let bytes = |pages: Counter| {
                    pages
                        .get()
                        .checked_mul(u64::from(file.page_size_bytes))
                        .map(Counter::new)
                        .ok_or_else(invalid)
                };
                self.files.push(File {
                    name: file.logical_name,
                    kind: file.kind,
                    basis: file.size_basis,
                    description: file.type_description,
                    bytes: bytes(file.size_pages)?,
                    used_bytes: file.used_pages.map(bytes).transpose()?,
                    state: file.state_description,
                });
            }
            MssqlFact::OperationalSpace(space)
                if matches!(
                    space.population,
                    StoragePopulation::DatabaseTransactionLog
                        | StoragePopulation::WritableOnlineDataFilegroups
                ) =>
            {
                self.allocations.push(Allocation {
                    name: space.native_name,
                    kind: space.kind,
                    total_bytes: space.total_bytes,
                    used_bytes: space.used_bytes,
                    limit_bytes: space.limit_bytes,
                    growth_enabled: space.growth_enabled,
                });
            }
            MssqlFact::Queue(queue) if !self.queues.iter().any(|q| q.kind == queue.kind) => {
                self.queues.push(Queue {
                    kind: queue.kind,
                    count: queue.count,
                    longest_wait_ms: queue.longest_wait_ms,
                    minimum_wait_ms: queue.minimum_wait_ms,
                });
            }
            MssqlFact::MssqlPersistentVersionStore(store)
                if source == PERSISTENT_VERSION_STORE.id && self.version_store.is_none() =>
            {
                self.version_store = Some(VersionStore {
                    off_row_kibibytes: store.off_row_kibibytes,
                    online_index_kibibytes: store.online_index_kibibytes,
                    aborted_transactions: store.aborted_transactions,
                });
            }
            _ => return Err(invalid()),
        }
        Ok(())
    }
}
