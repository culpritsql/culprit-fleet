//! Verify each catalog marker against the returned batches, ordinals and
//! typed facts before exposing it as a complete snapshot.
use super::{CancellationToken, Dataset, MssqlFact, REQUIRED};
use culprit_evidence::analytical::payloads::{PayloadInventory, PayloadRetention};
use culprit_model::{SourceState, UtcInstant};
use culprit_protocol::{DecodedProjection, StateSnapshotDescription, TelemetryStream};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Capture {
    pub dataset: Dataset,
    pub observed_at: UtcInstant,
    pub facts: Vec<MssqlFact>,
    pub usage_unavailable: bool,
}

#[derive(Deserialize)]
struct Marker {
    snapshot: StateSnapshotDescription<Dataset>,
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

impl Capture {
    pub(super) fn read_all(rows: &[Vec<Value>], cancel: &CancellationToken) -> Option<Vec<Self>> {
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
        if deliveries.len() != REQUIRED.len() {
            return None;
        }
        let mut captures = BTreeMap::new();
        for ((dataset, _), delivery) in deliveries {
            let capture = delivery.marker?.decode(dataset, &delivery.rows, cancel)?;
            captures.insert(dataset, capture);
        }
        REQUIRED
            .into_iter()
            .map(|dataset| captures.remove(dataset.qualified_name().ok()?.as_str()))
            .collect()
    }
}

impl Marker {
    fn decode(
        self,
        name: &str,
        rows: &BTreeMap<Ordinal<'_>, &str>,
        cancel: &CancellationToken,
    ) -> Option<Capture> {
        let snapshot = self.snapshot;
        let dataset = snapshot.dataset;
        let [source] = snapshot.sources.as_slice() else {
            return None;
        };
        if dataset.qualified_name().ok()? != name
            || !matches!(
                snapshot.coverage_state().ok()?,
                SourceState::Empty | SourceState::Collected
            )
            || snapshot.records != self.delivered
            || rows.len() != self.delivered as usize
        {
            return None;
        }
        let (expected_stream, table) = match dataset {
            Dataset::Tables | Dataset::Indexes => {
                (TelemetryStream::OperationalSamples, "CulpritOperationalV1")
            }
            Dataset::Columns | Dataset::ForeignKeys => {
                (TelemetryStream::ObjectDefinitions, "CulpritObjectsV1")
            }
            _ => return None,
        };
        let mut batches = BTreeSet::new();
        let mut keys = BTreeSet::new();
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
                let (fact, key) = decode_fact(contents, expected_stream, &source.source)?;
                if fact.catalog_dataset() != Some(dataset) || !keys.insert(key) {
                    return None;
                }
                facts.push(fact);
            }
        }
        if facts.len() != rows.len() {
            return None;
        }
        Some(Capture {
            dataset,
            observed_at: UtcInstant::parse(&snapshot.observed_until).ok()?,
            facts,
            usage_unavailable: source.unread_use.is_some(),
        })
    }
}

fn decode_fact(
    contents: &str,
    stream: TelemetryStream,
    source: &str,
) -> Option<(MssqlFact, String)> {
    let mut fields = serde_json::from_str::<Map<String, Value>>(contents).ok()?;
    let details = fields.get("Details")?.as_str()?;
    if culprit_model::plan::digest(details.as_bytes()) != fields.get("DetailSha256")?.as_str()? {
        return None;
    }
    for key in ["Details", "DefinitionPayloads"] {
        let field = fields.get_mut(key)?;
        *field = serde_json::from_str(field.as_str()?).ok()?;
    }
    if fields.get("NativeSource")?.as_str()? != source
        || !matches!(
            fields.get("FactKind")?.as_str()?,
            "mssql:mssql-table"
                | "mssql:mssql-index"
                | "mssql:mssql-column"
                | "mssql:mssql-foreign-key"
        )
    {
        return None;
    }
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
    let key = fact_key(&fact)?;
    (key == fields.get("FactKey")?.as_str()?).then_some((fact, key))
}

fn fact_key(fact: &MssqlFact) -> Option<String> {
    match fact {
        MssqlFact::MssqlTable(table) if table.is_valid() => fact.sample_key().ok(),
        MssqlFact::MssqlIndex(index) if index.is_valid() => fact.sample_key().ok(),
        MssqlFact::MssqlColumn(_) | MssqlFact::MssqlForeignKey(_) if fact.is_valid_definition() => {
            fact.definition_key().ok()
        }
        _ => None,
    }
}
