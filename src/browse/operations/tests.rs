use super::*;
use culprit_model::{StateSourceCoverage, plan::digest};
use culprit_protocol::{
    IncidentDatabaseSelector, PublishedResourceSelector, PublishedResourceWindow,
    WarehouseWindowView,
};
use serde_json::json;

const CLOCK: &str = "2026-01-03T11:00:00Z";
const SOURCE: &str = QueueKind::MemoryGrants.source_id();

fn request() -> WarehouseWindowQuery {
    WarehouseWindowQuery {
        resource: PublishedResourceSelector {
            namespace_id: digest(b"ns"),
            database: IncidentDatabaseSelector::from_key(&digest(b"db")).unwrap(),
        },
        window: PublishedResourceWindow {
            from: "2026-01-03T10:00:00Z".into(),
            until: "2026-01-03T12:00:00Z".into(),
        },
        as_of: "2026-01-03T12:05:00Z".into(),
        view: WarehouseWindowView::CompatibleWorkload,
        page_rows: 1,
        after: None,
    }
}

fn rows(complete: bool) -> Vec<Vec<Value>> {
    let source = StateSourceCoverage::observed(SOURCE.into(), 1, complete);
    let denied = StateSourceCoverage::unavailable(
        LOG_CAPACITY_SOURCE.into(),
        ErrorCode::PermissionDenied,
        None,
    );
    let marker = json!({
        "snapshot":{"dataset":"operational","observed_from":CLOCK,"observed_until":CLOCK,"records":1,
            "sources":[source,denied]},
        "batches":[{"batch_id":"batch","stream":"operational-samples","table":"CulpritOperationalV1","rows":1,"delivery_required":true}],
        "delivered":1
    });
    let details =
        json!({"kind":"memory-grants","scope":"database","count":"0","longest_wait_ms":null,
        "unattributed_count":"7","unattributed_longest_wait_ms":"105","minimum_wait_ms":0})
        .to_string();
    let record = json!({"NativeSource":SOURCE,"FactKind":"mssql:queue","FactKey":"memory-grants","MeasurementScope":"database",
        "Details":details, "DetailState":"inline","DefinitionPayloads":"[]","DetailSha256":digest(details.as_bytes())});
    vec![
        vec![
            json!("operational"),
            json!("id"),
            json!("batch"),
            json!(1),
            json!(record.to_string()),
        ],
        vec![
            json!("operational"),
            json!("id"),
            json!(""),
            json!(0),
            json!(marker.to_string()),
        ],
    ]
}

#[test]
fn denied_log_usage_keeps_independent_gauges_and_excludes_unattributed_requests() {
    let gauges = project(&rows(true), &request(), &CancellationToken::new())
        .unwrap()
        .unwrap();
    assert!(gauges.log_usage_denied && gauges.files.is_empty());
    assert_eq!(gauges.queues[0].count.get(), 0);
    assert_eq!(gauges.queues[0].longest_wait_ms, None);
    let partial = project(&rows(false), &request(), &CancellationToken::new())
        .unwrap()
        .unwrap();
    assert!(partial.queues.is_empty());
}

#[test]
fn only_complete_deliveries_with_the_right_source_and_scope_produce_measurements() {
    let cancel = CancellationToken::new();
    let read = |rows: &[Vec<Value>]| project(rows, &request(), &cancel);
    assert!(read(&[]).unwrap().is_none());
    assert!(read(&rows(true)[1..]).is_err());
    let mut repeated = rows(true);
    repeated.push(repeated[0].clone());
    assert!(read(&repeated).is_err());
    for (field, wrong) in [
        ("FactKey", "worker-tasks"),
        ("NativeSource", "other"),
        ("MeasurementScope", "server"),
        ("DetailSha256", "changed"),
        ("FactKind", "other:queue"),
    ] {
        let mut rows = rows(true);
        let mut row: Value = serde_json::from_str(rows[0][4].as_str().unwrap()).unwrap();
        row[field] = json!(wrong);
        rows[0][4] = json!(row.to_string());
        assert!(read(&rows).is_err(), "{field}");
    }
}

#[test]
fn point_read_respects_cancellation_and_the_window_cutoff() {
    let mut request = request();
    let cancel = CancellationToken::new();
    request.window.until = CLOCK.into();
    assert!(project(&rows(true), &request, &cancel).is_err());
    cancel.cancel();
    assert!(project(&[], &request, &cancel).is_err());
}
