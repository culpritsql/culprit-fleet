//! A SQL Server state read consists of one marker per requested dataset plus its
//! delivered rows. Check the envelopes here. Each view decides which facts it needs.
use super::source::{BrowseQuery, BrowseSource, columns};
use culprit_core::facts::MssqlFact;
use culprit_evidence::analytical::payloads::{PayloadInventory, PayloadRetention};
use culprit_model::Result;
use culprit_mssql::dataset::MssqlDataset;
use culprit_protocol::{
    DatasetFields, DecodedProjection, StateSnapshotDescription, TelemetryStream,
    WarehouseWindowQuery,
};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use tokio_util::sync::CancellationToken;

pub(super) type Dataset = DatasetFields<MssqlDataset>;

pub(super) async fn read(
    source: &BrowseSource,
    request: &WarehouseWindowQuery,
    projection: &'static str,
) -> Result<Vec<Vec<Value>>> {
    request.validate()?;
    let query = BrowseQuery {
        incident_revision: None,
        selector: Some(&request.resource),
        from: &request.window.from,
        until: &request.window.until,
        as_of: &request.as_of,
        projection,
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
    source.query(query).await.map(|table| table.rows)
}

#[derive(Deserialize)]
pub(super) struct Marker {
    pub snapshot: StateSnapshotDescription<Dataset>,
    delivered: u32,
    batches: Vec<Batch>,
}

#[derive(Deserialize)]
struct Batch {
    batch_id: String,
    stream: TelemetryStream,
    table: Option<String>,
    rows: u32,
    delivery_required: bool,
}

type Ordinal<'a> = (&'a str, u32);

#[derive(Default)]
struct Delivery<'a> {
    marker: Option<Marker>,
    rows: BTreeMap<Ordinal<'a>, &'a str>,
}

pub(super) struct Snapshot<'a> {
    pub description: StateSnapshotDescription<Dataset>,
    pub stream: TelemetryStream,
    pub contents: Vec<&'a str>,
}

pub(super) fn snapshots<'a>(
    rows: &'a [Vec<Value>],
    required: &[Dataset],
    cancel: &CancellationToken,
) -> Option<Vec<Snapshot<'a>>> {
    let mut deliveries = BTreeMap::<_, Delivery>::new();
    let mut ranges = BTreeSet::new();
    for row in rows {
        if cancel.is_cancelled() {
            return None;
        }
        let [dataset, range, batch, ordinal, contents] = row.as_slice() else {
            return None;
        };
        let dataset = dataset.as_str()?;
        let range = range.as_str()?;
        let batch = batch.as_str()?;
        let ordinal = u32::try_from(ordinal.as_u64()?).ok()?;
        if range.is_empty() || (ordinal == 0) != batch.is_empty() {
            return None;
        }
        let delivery = deliveries.entry((dataset, range)).or_default();
        if ordinal == 0 {
            if !ranges.insert(range) {
                return None;
            }
            delivery.marker = Some(serde_json::from_str(contents.as_str()?).ok()?);
        } else if delivery
            .rows
            .insert((batch, ordinal), contents.as_str()?)
            .is_some()
        {
            return None;
        }
    }
    if deliveries.len() != required.len() {
        return None;
    }
    let mut captures = BTreeMap::new();
    for ((dataset, _), delivery) in deliveries {
        let marker = delivery.marker?;
        if marker.snapshot.dataset.qualified_name().ok()? != dataset {
            return None;
        }
        let snapshot = marker.validate(&delivery.rows, cancel)?;
        if captures.insert(dataset, snapshot).is_some() {
            return None;
        }
    }
    required
        .iter()
        .map(|name| captures.remove(name.qualified_name().ok()?.as_str()))
        .collect()
}

impl Marker {
    fn validate<'a>(
        self,
        rows: &BTreeMap<Ordinal<'_>, &'a str>,
        cancel: &CancellationToken,
    ) -> Option<Snapshot<'a>> {
        if !self.snapshot.is_valid()
            || self.snapshot.records != self.delivered
            || rows.len() != self.delivered as usize
        {
            return None;
        }
        let (expected_stream, table) = match self.snapshot.dataset {
            Dataset::Tables | Dataset::Indexes | Dataset::Operational => {
                (TelemetryStream::OperationalSamples, "CulpritOperationalV1")
            }
            Dataset::Columns | Dataset::ForeignKeys => {
                (TelemetryStream::ObjectDefinitions, "CulpritObjectsV1")
            }
            _ => return None,
        };
        let mut batches = BTreeSet::new();
        let mut facts = Vec::with_capacity(rows.len());
        for batch in &self.batches {
            if batch.batch_id.is_empty()
                || !batches.insert(&batch.batch_id)
                || batch.stream != expected_stream
                || batch.rows as usize > rows.len()
                || batch.table.as_deref() != batch.delivery_required.then_some(table)
                || (!batch.delivery_required && batch.rows != 0)
            {
                return None;
            }
            for ordinal in 1..=batch.rows {
                if cancel.is_cancelled() {
                    return None;
                }
                let contents = rows.get(&(batch.batch_id.as_str(), ordinal))?;
                facts.push(*contents);
            }
        }
        (facts.len() == rows.len()).then_some(Snapshot {
            description: self.snapshot,
            stream: expected_stream,
            contents: facts,
        })
    }
}

/// The engine validates the native key, owner and fields after restoring the receipt.
pub(super) struct Fact {
    pub source: String,
    pub key: String,
    pub scope: String,
    pub fact: MssqlFact,
}

pub(super) fn decode_fact(contents: &str, stream: TelemetryStream) -> Option<Fact> {
    let mut fields = serde_json::from_str::<Map<String, Value>>(contents).ok()?;
    let details = fields.get("Details")?.as_str()?;
    if culprit_model::plan::digest(details.as_bytes()) != fields.get("DetailSha256")?.as_str()? {
        return None;
    }
    for key in ["Details", "DefinitionPayloads"] {
        let field = fields.get_mut(key)?;
        *field = serde_json::from_str(field.as_str()?).ok()?;
    }
    if !fields.get("FactKind")?.as_str()?.starts_with("mssql:") {
        return None;
    }
    let source = fields.get("NativeSource")?.as_str()?.to_owned();
    let key = fields.get("FactKey")?.as_str()?.to_owned();
    let scope = fields.get("MeasurementScope")?.as_str()?.to_owned();
    let inventory = PayloadInventory::from_row(&fields, PayloadRetention::Preview).ok()?;
    let DecodedProjection::Record(mut record) = inventory.fact_data(stream, |_, _| Ok(())).ok()?
    else {
        return None;
    };
    let path = match stream {
        TelemetryStream::OperationalSamples => "/body/data/fact",
        TelemetryStream::ObjectDefinitions => "/fact/data/fact",
        _ => return None,
    };
    let fact = serde_json::from_value(record.pointer_mut(path)?.take()).ok()?;
    Some(Fact {
        source,
        key,
        scope,
        fact,
    })
}
