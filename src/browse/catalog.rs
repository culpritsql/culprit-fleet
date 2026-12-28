//! A catalog is four complete, independently collected snapshots. Never join
//! table names across database incarnations or different table generations.
mod capture;
mod presentation;
#[cfg(test)]
mod tests;

use super::{
    source::{BrowseQuery, BrowseSource, columns},
    workers::check_active,
};
use capture::Capture;
use culprit_core::facts::MssqlFact;
use culprit_model::{ErrorDetail, Result, UtcInstant, error_detail::DeliveryProblem};
use culprit_mssql::{catalog::indexes::MssqlIndexParentKind, dataset::MssqlDataset};
use culprit_protocol::{DatasetFields, WarehouseWindowQuery};
use presentation::Schema;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use tokio_util::sync::CancellationToken;

type Dataset = DatasetFields<MssqlDataset>;
const REQUIRED: [Dataset; 4] = [
    Dataset::Tables,
    Dataset::Columns,
    Dataset::ForeignKeys,
    Dataset::Indexes,
];

#[derive(Serialize)]
pub(super) struct Catalog {
    schema: Schema,
    limitations: Vec<String>,
}

pub(super) struct Snapshot {
    rows: Vec<Vec<Value>>,
    cutoff: UtcInstant,
}

impl Snapshot {
    pub(super) fn project(self, cancel: &CancellationToken) -> Result<Option<Catalog>> {
        check_active(cancel)?;
        let result = project(&self.rows, self.cutoff, cancel);
        // A cooperative stop during decoding must never request a native fallback.
        check_active(cancel)?;
        Ok(result)
    }
}

pub(super) async fn read(
    source: &BrowseSource,
    request: &WarehouseWindowQuery,
) -> Result<Option<Snapshot>> {
    request.validate()?;
    let query = BrowseQuery {
        incident_revision: None,
        selector: Some(&request.resource),
        from: &request.window.from,
        until: &request.window.until,
        as_of: &request.as_of,
        projection: include_str!("catalog.kql"),
        columns: columns(&[
            ("Dataset", "string"),
            ("RangeId", "string"),
            ("BatchId", "string"),
            ("RowOrdinal", "long"),
            ("Contents", "string"),
        ]),
        row_limit: 10_001,
        byte_limit: 16 * 1024 * 1024,
    };
    match source.query(query).await {
        Ok(table) => {
            let cutoff =
                UtcInstant::parse(&request.as_of)?.min(UtcInstant::parse(&request.window.until)?);
            Ok(Some(Snapshot {
                rows: table.rows,
                cutoff,
            }))
        }
        Err(error) if error.detail == Some(ErrorDetail::Delivery(DeliveryProblem::Capacity)) => {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

fn project(rows: &[Vec<Value>], cutoff: UtcInstant, cancel: &CancellationToken) -> Option<Catalog> {
    let captures = Capture::read_all(rows, cancel)?;
    let observed_at = captures.iter().map(|read| &read.observed_at).max()?.clone();
    if observed_at > cutoff || !same_tables(&captures) {
        return None;
    }
    let mut limitations = Vec::new();
    if captures.iter().any(|read| read.observed_at != observed_at) {
        limitations.push("Catalog snapshots were collected at different times. The timestamp shows the latest read.".into());
    }
    if captures.iter().any(|read| read.usage_unavailable) {
        limitations.push("Index usage counters were unavailable for this snapshot.".into());
    }
    Some(Catalog {
        schema: Schema::project(&captures, observed_at, cancel)?,
        limitations,
    })
}

// RetainedCatalog deliberately omits indexed views. Every other child must
// name the same SQL Server object that the table snapshot actually observed.
fn same_tables(captures: &[Capture]) -> bool {
    let facts = || captures.iter().flat_map(|read| &read.facts);
    let mut tables = BTreeMap::new();
    for fact in facts() {
        if let MssqlFact::MssqlTable(table) = fact {
            let name = (&table.schema, &table.name);
            if tables.insert(name, table).is_some() {
                return false;
            }
        }
    }
    facts().all(|fact| match fact {
        MssqlFact::MssqlTable(_) => true,
        MssqlFact::MssqlIndex(index) => {
            index.parent_kind == MssqlIndexParentKind::IndexedView
                || tables
                    .get(&(&index.parent_schema, &index.parent_name))
                    .is_some_and(|table| {
                        table.identity == index.parent_object
                            && table.modified_without_offset == index.parent_modified_without_offset
                    })
        }
        MssqlFact::MssqlColumn(column) => tables
            .get(&(&column.schema, &column.table_name))
            .is_some_and(|table| {
                table.identity == column.table
                    && table.modified_without_offset == column.table_modified_without_offset
            }),
        MssqlFact::MssqlForeignKey(key) => {
            tables
                .get(&(&key.parent_schema, &key.parent_table))
                .is_some_and(|table| table.identity == key.parent)
                && tables
                    .get(&(&key.referenced_schema, &key.referenced_table))
                    .is_some_and(|table| table.identity == key.referenced)
        }
        _ => false,
    })
}
