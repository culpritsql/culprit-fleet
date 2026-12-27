//! A published query-history range and its native runtime counters.
use super::{
    BTreeMap, DiagnosticCaptureRef, Interval, NativeIdentity, QueryHistoryDescription, Runtime,
    RuntimeMetric, RuntimeMetricUnit, StatementReferences, UtcInstant,
};
use culprit_model::{
    TelemetryInterval,
    identity::{CaptureIdentity, CaptureRevision},
    runtime_measurement::{NativeDefinitionReference, RuntimeMetricKey},
};
use culprit_protocol::{IntervalRecording, QueryHistoryPopulationBinding, QueryIdGeneration};
use serde_json::json;

pub(super) fn clock(hour: u8) -> String {
    format!("2026-01-03T{hour:02}:00:00Z")
}

pub(super) fn interval(hour: u8) -> Interval {
    let source = "a".repeat(64);
    let from = clock(hour);
    let until = clock(hour + 1);
    let observed = UtcInstant::parse(&until).unwrap();
    Interval {
        range: format!("{hour:064x}"),
        interval_id: hour.to_string(),
        source: source.clone(),
        engine: culprit_mssql::ID,
        from: UtcInstant::parse(&from).unwrap(),
        until: observed.clone(),
        collected: observed,
        references: true,
        comparable: true,
        runtime: 1,
        waits: 0,
        capture: "enabled".into(),
        original: DiagnosticCaptureRef {
            capture: CaptureIdentity {
                observation_id: format!("{hour:064x}"),
                revision: Some(CaptureRevision {
                    outbox_id: "fixture".into(),
                    owner_epoch: "1".into(),
                    sequence: (hour + 1).to_string(),
                }),
            },
            manifest_sha256: "b".repeat(64).into(),
            source_scope_id: source,
        },
        description: QueryHistoryDescription {
            interval: TelemetryInterval {
                native_id: hour.to_string(),
                from,
                until,
            },
            recording: IntervalRecording::Throughout,
            query_ids: QueryIdGeneration::InTarget,
            acquisition_owner: None,
            population_binding: QueryHistoryPopulationBinding::Unpartitioned,
            population_catalog: Some(
                culprit_protocol::runtime_population::NativeRuntimePopulationCatalog {
                    membership: culprit_model::workload::RuntimePopulationMembership::NativeCatalog,
                    source: culprit_mssql::read_sources::query_store::QUERY_STORE
                        .id
                        .into(),
                    partitioned: false,
                    requires_selection: false,
                    populations: vec![],
                },
            ),
            waits: None,
            dimensions: BTreeMap::new(),
            native_properties: BTreeMap::new(),
        },
    }
}

pub(super) fn runtime(count: u64, mean_ms: f64) -> Runtime {
    let query = "c".repeat(64);
    Runtime {
        source: "a".repeat(64),
        identities: StatementReferences {
            query: Some(NativeDefinitionReference {
                native: NativeIdentity::new("42"),
                definition_id: Some(query.clone()),
            }),
            plan: None,
        },
        dimensions: BTreeMap::new(),
        cohort: NativeIdentity::new("regular"),
        query,
        plan: String::new(),
        executions: count.to_string(),
        first: None,
        last: None,
        forced: None,
        metrics: vec![RuntimeMetric::average(
            RuntimeMetricKey::Duration,
            RuntimeMetricUnit::Milliseconds,
            mean_ms,
        )],
    }
}

pub(super) type Row = (String, String);

pub(super) fn header(range: &Interval) -> Row {
    let history = json!({"observation":{"kind":"query-history","data":range.description}});
    (
        "interval".into(),
        json!({
            "range": range.range, "source": range.source, "engine": range.engine,
            "interval_id": range.interval_id,
            "from": range.from, "until": range.until, "collected": range.collected,
            "comparable": range.comparable, "runtime": range.runtime, "waits": range.waits,
            "capture": range.capture, "description": history.to_string(),
            "references": range.references, "original": range.original,
        })
        .to_string(),
    )
}

pub(super) fn sample(range: &Interval, row: &Runtime) -> Row {
    (
        "runtime".into(),
        json!({
            "range":range.range, "source":row.source,
            "identities":serde_json::to_string(&row.identities).unwrap(),
            "dimensions":row.dimensions, "cohort":row.cohort,
            "query":row.query, "plan":row.plan, "executions":row.executions,
            "first":row.first, "last":row.last, "forced":row.forced, "metrics":row.metrics,
        })
        .to_string(),
    )
}
