use super::*;
use culprit_model::plan::digest;
use culprit_protocol::IncidentDatabaseSelector;
use serde_json::json;

const CUTOFF: &str = "2026-01-03T12:00:00Z";
const LATEST: &str = "2026-01-03T11:58:45Z";
const PRIOR: &str = "2026-01-03T11:58:30Z";

fn target(id: u32) -> Target {
    Target {
        selector: PublishedResourceSelector {
            namespace_id: digest(b"namespace"),
            database: IncidentDatabaseSelector::from_key(&digest(&id.to_le_bytes())).unwrap(),
        },
        resource_id: digest(format!("resource-{id}").as_bytes()),
    }
}

fn sample(at: &str, cpu: Option<f64>) -> Value {
    json!({
        "SampleAt": at, "DataIoAccounting":"data-files", "NativeSample":null,
        "ReplicaId":null, "ReplicaRole":null,
        "Metrics":[
            {"key":"cpu","scope":"database","unit":"percent","limit_basis":"database-limit",
                "statistic":"mean","describes_subject":true,"value":cpu},
            {"key":"memory","scope":"server","unit":"percent","limit_basis":"instance-limit",
                "statistic":"mean","describes_subject":false,"value":90.0},
            {"key":"workers","scope":"database","unit":"percent","limit_basis":"database-limit",
                "statistic":"maximum","describes_subject":true,"value":42.0}
        ]
    })
}

fn row(id: u32, samples: &[Value]) -> Vec<Value> {
    let subject = target(id);
    let header = json!({
        "from":"2026-01-03T11:00:00Z","until":"2026-01-03T11:59:00Z",
        "observed_at":"2026-01-03T11:59:30Z",
        "available_from":"2026-01-03T10:00:00Z","available_until":"2026-01-03T11:59:15Z",
        "nominal_period_ms":15_000,"expected_samples":samples.len(),
    });
    vec![
        json!(subject.selector.database),
        json!(subject.resource_id),
        json!("2026-01-03T11:59:50Z"),
        json!(header.to_string()),
        json!(serde_json::to_string(samples).unwrap()),
        Value::Null,
    ]
}

fn reading(rows: &[Vec<Value>]) -> Option<Measurement> {
    target(1)
        .reading(rows, &Bounds::new(CUTOFF).unwrap())?
        .measurement
}

#[test]
fn episode_counts_and_samples_fail_independently_for_the_same_database_only() {
    let bounds = Bounds::new(CUTOFF).unwrap();
    let mut episodes = row(1, &[]);
    episodes[5] = json!(r#"{"active":1,"uncertain":2,"complete":false}"#);
    let response = target(1).reading(&[episodes.clone()], &bounds).unwrap();
    assert!(response.measurement.is_none());
    let counts = response.episodes.unwrap();
    assert_eq!(
        (counts.active, counts.uncertain, counts.complete),
        (1, 2, false)
    );
    assert!(target(2).reading(&[episodes.clone()], &bounds).is_none());
    assert!(
        target(1)
            .reading(&[episodes.clone(), episodes], &bounds)
            .is_none()
    );
    let mut valid = row(1, &[sample(LATEST, Some(10.0))]);
    valid[5] = json!(r#"{"active":-1,"uncertain":0,"complete":true}"#);
    let response = target(1).reading(&[valid], &bounds).unwrap();
    assert!(response.episodes.is_none());
    assert!(response.measurement.is_some());
}

#[test]
fn only_an_exact_bounded_page_in_one_namespace_is_accepted() {
    let mut request = Request {
        as_of: CUTOFF.into(),
        rows: vec![],
    };
    assert!(request.validate().is_err());
    request.rows = (0..MAX_WAREHOUSE_FLEET_PAGE_ROWS).map(target).collect();
    request.validate().unwrap();
    request.rows.push(target(100));
    assert!(request.validate().is_err());
    request.rows = vec![target(1), target(1)];
    assert!(request.validate().is_err());
    request.rows[1] = target(2);
    request.rows[1].selector.namespace_id = digest(b"another");
    assert!(request.validate().is_err());
    request.rows = vec![target(1)];
    request.rows[0].resource_id = "unknown".into();
    assert!(request.validate().is_err());
    request.rows = vec![target(1)];
    request.as_of = "2026-01-03T12:00:00+02:00".into();
    assert!(request.validate().is_err());
    let valid = target(1);
    let mut wire = json!({"as_of":CUTOFF,"rows":[{"selector":valid.selector,"resource_id":valid.resource_id}]});
    assert!(serde_json::from_value::<Request>(wire.clone()).is_ok());
    wire["rows"][0]["extra"] = json!(true);
    assert!(serde_json::from_value::<Request>(wire).is_err());
}

#[test]
fn reported_zero_is_measured_but_server_memory_does_not_describe_database_pressure() {
    let input = row(1, &[sample(PRIOR, Some(12.0)), sample(LATEST, Some(0.0))]);
    let response = reading(&[input]).unwrap();
    assert_eq!(response.at, UtcInstant::parse(LATEST).unwrap());
    assert_eq!(response.telemetry.cpu_pct, Some(0.0));
    assert_eq!(response.telemetry.memory_pct, None);
    assert_eq!(response.telemetry.workers_pct, Some(42.0));
    assert_eq!(response.telemetry.cpu_sparkline, [12.0, 0.0]);
    assert!(response.telemetry.load_sparkline.is_empty());
    assert_eq!(response.telemetry.dominant_wait, None);
    let latest_unknown = row(1, &[sample(PRIOR, Some(90.0)), sample(LATEST, None)]);
    let current = reading(&[latest_unknown]).unwrap().telemetry;
    assert_eq!(current.cpu_pct, None);
    assert!(current.cpu_sparkline.is_empty());
}

#[test]
fn the_current_database_cannot_inherit_a_replaced_or_ambiguous_resource() {
    let valid = row(1, &[sample(LATEST, Some(10.0))]);
    let mut replaced = valid.clone();
    replaced[1] = json!(target(2).resource_id);
    assert!(reading(&[replaced]).is_none());
    assert!(reading(&[valid.clone(), valid.clone()]).is_none());
    let unrelated = row(2, &[sample(LATEST, Some(98.0))]);
    assert_eq!(
        reading(&[unrelated, valid]).unwrap().telemetry.cpu_pct,
        Some(10.0)
    );
}

#[test]
fn a_future_capture_stale_sample_or_unusable_interval_never_falls_back_to_old_values() {
    let latest = sample(LATEST, Some(10.0));
    let mut later = row(1, std::slice::from_ref(&latest));
    later[2] = json!("2026-01-03T12:00:01Z");
    assert!(reading(&[later]).is_none());
    for rejected in [
        "2026-01-03T11:29:59Z",
        "2026-01-03T11:59:00Z",
        "2026-01-03T12:00:01Z",
    ] {
        assert!(reading(&[row(1, &[sample(rejected, Some(3.0))])]).is_none());
    }
    let mut malformed = latest.clone();
    malformed["Metrics"][1]["describes_subject"] = json!(true);
    assert!(reading(&[row(1, &[malformed])]).is_none());
    assert!(reading(&[row(1, &[latest.clone(), latest])]).is_none());
}

#[test]
fn cpu_trend_stops_at_missing_samples_and_replica_changes() {
    let latest = sample(LATEST, Some(10.0));
    let mut other_member = sample(PRIOR, Some(30.0));
    other_member["ReplicaId"] = json!("another-replica");
    for previous in [
        other_member,
        sample(PRIOR, None),
        sample("2026-01-03T11:58:15Z", Some(70.0)),
    ] {
        let current = reading(&[row(1, &[previous, latest.clone()])]).unwrap();
        assert_eq!(current.telemetry.cpu_pct, Some(10.0));
        assert!(current.telemetry.cpu_sparkline.is_empty());
    }
}
