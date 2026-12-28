use super::*;
use culprit_model::plan::digest;
use culprit_protocol::{
    IncidentDatabaseSelector, PublishedResourceSelector, PublishedResourceWindow,
    WarehouseWindowView,
};
use serde_json::{Value, json};

const FIRST: &str = "2026-01-03T11:01:00Z";
const MIDDLE: &str = "2026-01-03T11:02:00Z";
const LAST: &str = "2026-01-03T11:03:00Z";
const END: &str = "2026-01-03T11:04:00Z";
const CUTOFF: &str = "2026-01-03T12:05:00Z";

fn project(rows: Vec<(String, String)>, query: &WarehouseWindowQuery) -> Result<Option<Signals>> {
    super::project(rows, query, &tokio_util::sync::CancellationToken::new())
}

fn request() -> WarehouseWindowQuery {
    WarehouseWindowQuery {
        resource: PublishedResourceSelector {
            namespace_id: digest(b"ns"),
            database: IncidentDatabaseSelector::from_key(&digest(b"db")).unwrap(),
        },
        window: PublishedResourceWindow {
            from: FIRST.into(),
            until: END.into(),
        },
        as_of: CUTOFF.into(),
        view: WarehouseWindowView::CompatibleWorkload,
        page_rows: 1,
        after: None,
    }
}

fn capture(id: &str, family: &str, rows: u64) -> Value {
    json!({"id":id,"family":family,"source":family,"from":FIRST,"until":END,"collected":CUTOFF,
        "rows":rows,"delivered":true,"read_complete":true,"history_complete":true,"unknown_waits":0,
        "original":{"capture":{"observation_id":digest(id.as_bytes()),"revision":{"outbox_id":"outbox",
            "owner_epoch":"1","sequence":"2"}},"manifest_sha256":digest(b"manifest"),"source_scope_id":digest(b"scope")}})
}

fn engine(name: &str) -> (String, String) {
    ("engine".into(), name.into())
}

type Row = (&'static str, Value);

fn page(input: Vec<Row>) -> Signals {
    let mut rows = input
        .into_iter()
        .map(|(kind, data)| (kind.into(), data.to_string()))
        .collect::<Vec<_>>();
    rows.push(engine("mssql"));
    project(rows, &request()).unwrap().unwrap()
}

#[test]
fn an_empty_sql_server_window_stays_on_the_bounded_read_path() {
    let empty = page(vec![]);
    assert!(!empty.partial && empty.coverage.is_empty());
    assert!(
        project(vec![engine("postgres")], &request())
            .unwrap()
            .is_none()
    );
    assert!(
        project(vec![engine("")], &request())
            .unwrap()
            .unwrap()
            .partial
    );
    assert!(project(vec![], &request()).is_err());
    assert!(project(vec![engine("mssql"), engine("mssql")], &request()).is_err());
}

// Run with --nocapture to obtain the standalone Kusto regression query.
// It needs no live tables and should report twenty passes and no failures.
#[test]
fn snapshot_coverage_rehearsal_uses_the_production_projection() {
    let deliveries = include_str!("../membership.kql")
        .split_once("let CheckDeliveries =")
        .unwrap()
        .1;
    let captures = include_str!("captures.kql")
        .split_once("let Start =")
        .unwrap()
        .0;
    let query = include_str!("snapshot_cases.kql")
        .replace("$DELIVERIES", &format!("let CheckDeliveries ={deliveries}"))
        .replace("$CAPTURES", captures);
    assert!(!query.contains('$'));
    assert!(!query.contains("CulpritPublishedRangesV1"));
    assert!(!query.contains("let Start ="));
    assert!(query.contains("let Published = Cases"));
    println!("{query}");
}

// This query exercises the same full-row comparison, receipt check and
// session grouping as the real view. Run with --nocapture for the KQL.
#[test]
fn signal_replay_rehearsal_uses_the_production_receipts_and_sessions() {
    let source = include_str!("../signals.kql");
    let receipts = include_str!("replay.kql");
    let sessions = source
        .split_once("let Sessions =")
        .unwrap()
        .1
        .split_once("let CounterRows =")
        .unwrap()
        .0;
    let deliveries = include_str!("../membership.kql")
        .split_once("let CheckDeliveries =")
        .unwrap()
        .1;
    let query = include_str!("replay_cases.kql")
        .replace("$DELIVERIES", &format!("let CheckDeliveries ={deliveries}"))
        .replace("$RECEIPTS", receipts)
        .replace("$SESSIONS", &format!("let Sessions ={sessions}"));
    assert!(!query.contains('$'));
    assert!(!query.contains("CulpritActivityV1"));
    assert!(query.contains("let Physical = UniqueRows"));
    println!("{query}");
}

#[test]
fn only_measured_silence_produces_a_zero_session_sample() {
    let success = page(vec![("capture", capture("a", "activity", 0))]);
    assert!(success.coverage[0].complete && !success.partial);
    assert_eq!(success.telemetry.activity[0].active_sessions, 0);
    for failure in ["delivered", "read_complete"] {
        let mut cap = capture("b", "activity", 0);
        cap[failure] = json!(false);
        let gap = page(vec![("capture", cap)]);
        assert!(gap.partial && !gap.coverage[0].complete);
        assert!(gap.telemetry.activity.is_empty());
    }
    let missing = page(vec![("capture", capture("c", "activity", 3))]);
    assert!(missing.partial && missing.telemetry.activity.is_empty());
}

#[test]
fn a_partial_session_read_keeps_positive_evidence_separate_from_request_counts() {
    let mut cap = capture("s", "activity", 4);
    cap["read_complete"] = json!(false);
    cap["activity"] = json!({"rows":4,"active":2,"blocked":2,"idle_tx":1,"waiting":1,"elapsed":46,"waited":3,"age":81});
    let signals = page(vec![("capture", cap)]);
    assert!(signals.partial && !signals.coverage[0].complete);
    assert_eq!(signals.coverage[0].rows, 4);
    let point = &signals.telemetry.activity[0];
    assert!(!point.read_complete);
    assert_eq!(
        (
            point.active_sessions,
            point.blocked_sessions,
            point.waiting_on_lock_sessions
        ),
        (2, 2, 1)
    );
    assert_eq!(point.max_wait_ms, Some(3));
}

fn snapshot(id: &str, at: &str) -> Value {
    let mut cap = capture(id, "wait-counters", 1);
    cap["from"] = json!(at);
    cap["until"] = json!(at);
    cap
}

fn counter(id: &str, generation: &str, ms: u64) -> Row {
    (
        "wait",
        json!({"id":id,"source":"sys.dm_db_wait_stats","wait_type":"LCK_M_X","scope":"database",
        "reset_kind":"generation","reset_value":generation,"waiting_tasks_count":ms.to_string(),
        "wait_time_ms":ms.to_string(),"signal_wait_time_ms":"0","max_wait_time_ms":"1"}),
    )
}

fn readings(generation: &str) -> Vec<Row> {
    vec![
        counter("last", generation, 50),
        ("capture", snapshot("first", FIRST)),
        ("capture", snapshot("last", LAST)),
        counter("first", "start", 20),
    ]
}

#[test]
fn cancellation_after_decoding_cannot_publish_half_assembled_signals() {
    let mut observations = Observations::default();
    for (kind, data) in readings("start") {
        observations.add(kind, &data.to_string()).unwrap();
    }
    let cancel = CancellationToken::new();
    cancel.cancel();
    let Err(error) = observations.project(&request(), &cancel) else {
        panic!("canceled signal assembly should stop");
    };
    assert_eq!(
        error.detail,
        culprit_model::error_detail::CollectionStop::Cancelled
            .error()
            .detail
    );
}

#[test]
fn wait_deltas_require_the_same_reset_and_two_admitted_samples() {
    let known = page(readings("start"));
    assert!(!known.wait_reset_unknown && known.coverage[0].complete);
    assert_eq!(known.telemetry.wait_intervals[0].waits[0].wait_ms, 30.0);
    assert!(
        page(readings("restart"))
            .telemetry
            .wait_intervals
            .is_empty()
    );
    let mut unknown = snapshot("middle", MIDDLE);
    unknown["unknown_waits"] = json!(1);
    let mut rows = readings("start");
    rows.push(("capture", unknown));
    let signals = page(rows);
    assert!(signals.wait_reset_unknown && !signals.partial);
    assert!(signals.coverage[0].complete && signals.telemetry.wait_intervals.is_empty());
}

#[test]
fn missing_and_failed_wait_snapshots_break_adjacency() {
    for gap in ["missing", "read_complete", "delivered"] {
        let mut middle = snapshot("middle", MIDDLE);
        let mut rows = readings("start");
        if gap != "missing" {
            middle[gap] = json!(false);
            rows.push(counter("middle", "start", 35));
        }
        rows.push(("capture", middle));
        let signals = page(rows);
        assert!(signals.partial && !signals.coverage[0].complete);
        assert!(signals.telemetry.wait_intervals.is_empty());
    }
}

fn graph(id: &str, ordinal: u32, processes: u64) -> [Row; 2] {
    let mut cap = capture(id, "retained-events", 1);
    cap["history_complete"] = json!(false);
    [
        (
            "deadlock",
            json!({"id":id,"position":digest(b"event"),"ordinal":ordinal,"at":MIDDLE,
      "processes":processes,"victims":1,"resources":2}),
        ),
        ("capture", cap),
    ]
}

#[test]
fn retained_graphs_are_unique_by_event_and_ordinal_without_assuming_complete_history() {
    let signals = page([graph("a", 0, 2), graph("b", 0, 2), graph("c", 1, 2)].concat());
    assert_eq!(signals.deadlocks.len(), 2);
    assert_eq!(signals.coverage[0].family, Family::RetainedEvents);
    assert!(!signals.coverage[0].complete && !signals.partial);
    let mut stale = graph("d", 0, 3);
    stale[0].1["at"] = json!(END);
    stale[1].1["until"] = json!(CUTOFF);
    assert!(page(stale.to_vec()).deadlocks.is_empty());
}

#[test]
fn a_repeated_graph_cannot_restore_an_ambiguous_event() {
    let signals = page([graph("a", 0, 2), graph("b", 0, 3), graph("c", 0, 2)].concat());
    assert!(signals.partial && signals.deadlocks.is_empty());
}

fn resource(id: &str, cpu: f64) -> [Row; 2] {
    [
        (
            "samples",
            json!({"id":id,"points":[{"at":MIDDLE,"values":[cpu]}],"data_io_accounting":"data-files","replica_id":null,"replica_role":null,
        "metrics":[{"key":"cpu","scope":"database","unit":"percent","limit_basis":"database-limit",
            "statistic":"mean","describes_subject":true}]}),
        ),
        ("capture", capture(id, "retained-samples", 1)),
    ]
}

#[test]
fn repeated_measurements_keep_the_newest_identical_capture_and_suppress_disagreements() {
    let mut old = resource("old", 0.);
    old[1].1["collected"] = json!(END);
    let fresh = resource("new", 0.);
    for pair in [[old.clone(), fresh.clone()], [fresh, old]] {
        let signals = page(pair.concat());
        assert!(!signals.partial);
        assert_eq!(signals.telemetry.resources.len(), 1);
        let group = &signals.telemetry.resources[0];
        assert_eq!(group.original.capture.observation_id, digest(b"new"));
        assert_eq!(group.samples[0].cpu_pct, Some(0.));
    }
    let conflict = page([resource("a", 1.), resource("b", 2.)].concat());
    assert!(conflict.partial && conflict.telemetry.resources.is_empty());
}

#[test]
fn the_published_page_keeps_capture_coordinates_but_no_recovery_digests() {
    let mut rows = readings("start");
    rows.push(("capture", capture("session", "activity", 0)));
    rows.extend(resource("sample", 1.));
    let signals = page(rows);
    let response = serde_json::to_value(&signals).unwrap();
    assert!(!response.to_string().contains(&digest(b"manifest")));
    let telemetry = &response["telemetry"];
    for (reference, id) in [
        (&telemetry["activity"][0]["original"], "session"),
        (&telemetry["resources"][0]["original"], "sample"),
        (&telemetry["wait_intervals"][0]["baseline"], "first"),
        (&telemetry["wait_intervals"][0]["current"], "last"),
    ] {
        let mut expected = capture(id, "activity", 0)["original"].take();
        expected["manifest_sha256"] = json!("withheld");
        assert_eq!(reference, &expected);
    }
}

#[test]
fn withholding_never_weakens_receipt_validation_or_merges_distinct_resource_groups() {
    let mut invalid = capture("bad", "activity", 0);
    invalid["original"]["manifest_sha256"] = json!("withheld");
    let rows = vec![engine("mssql"), ("capture".into(), invalid.to_string())];
    assert!(project(rows, &request()).is_err());

    let first = resource("first", 1.);
    let mut later = resource("later", 2.);
    later[0].1["points"][0]["at"] = json!(LAST);
    later[1].1["original"] = first[1].1["original"].clone();
    later[1].1["original"]["manifest_sha256"] = json!(digest(b"other-manifest"));
    let groups = page([first, later].concat()).telemetry.resources;
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0].original, groups[1].original);
    assert_eq!(groups[0].samples[0].cpu_pct, Some(1.));
    assert_eq!(groups[1].samples[0].cpu_pct, Some(2.));
}

#[test]
fn shared_metric_layouts_preserve_nulls_and_zero_and_reject_misalignment() {
    let mut group = resource("same-shape", 0.);
    group[0].1["points"]
        .as_array_mut()
        .unwrap()
        .push(json!({"at":LAST,"values":[null]}));
    group[1].1["rows"] = json!(2);
    let response = page(group.to_vec());
    let samples = &response.telemetry.resources[0].samples;
    assert_eq!(samples[0].cpu_pct, Some(0.));
    assert_eq!(samples[1].cpu_pct, None);
    assert!(samples.iter().all(|sample| sample.measurement.is_none()));
    for invalid_values in [json!([]), json!([0, 5]), json!([-1])] {
        group[0].1["points"][1]["values"] = invalid_values;
        let rows = vec![engine("mssql"), ("samples".into(), group[0].1.to_string())];
        assert!(project(rows, &request()).is_err());
    }
}
