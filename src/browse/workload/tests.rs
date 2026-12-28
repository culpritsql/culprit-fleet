use super::fixtures::{Row, clock, header, interval, runtime, sample};
use super::*;
use culprit_protocol::{PartlyRecorded, REPRESENTATION_VERSION, batch_id};
use serde_json::json;

fn project(rows: Vec<Row>, from: &str, as_of: &str) -> Result<Rankings> {
    super::project(
        rows,
        from,
        as_of,
        &culprit_portable_roster::builtin_roster(),
        &tokio_util::sync::CancellationToken::new(),
    )
}

fn rankings(rows: Vec<Row>) -> Result<Rankings> {
    project(rows, &clock(8), &clock(14))
}

fn wait(range: &Interval, row: &Runtime, microseconds: u64) -> Row {
    (
        "wait".into(),
        json!({
            "range":range.range,"cohort":row.cohort,"dimensions":row.dimensions,
            "query":row.query,"category":"Lock","unit":RuntimeMetricUnit::Microseconds,
            "total":MeasurementValue::count(microseconds)
        })
        .to_string(),
    )
}

#[test]
fn canceled_work_stops_before_decoding_another_sql_definition() {
    let mut read = Read {
        pending: vec!["malformed".into()],
        ..Default::default()
    };
    let cancel = CancellationToken::new();
    cancel.cancel();
    let engine = culprit_portable_roster::builtin_roster()
        .require(&culprit_mssql::ID)
        .unwrap();
    let error = read
        .resolve_statements(&interval(9), &mut Statements::default(), &engine, &cancel)
        .unwrap_err();
    assert_eq!(
        error.detail,
        culprit_model::error_detail::CollectionStop::Cancelled
            .error()
            .detail
    );
}

fn definition(row: &Runtime, text: &str) -> Statement {
    Statement {
        id: row.query.clone(),
        native: row.identities.query_identity().unwrap(),
        digest: culprit_model::plan::digest(text.as_bytes()),
        origin: StatementOrigin::Application,
        text: text.into(),
        cut: false,
        label: None,
    }
}

#[test]
fn runtime_repeats_keep_a_single_owner_and_reject_contradictory_evidence() {
    let range = interval(9);
    let row = runtime(1, 2.);
    let original = Rc::new(definition(&row, "SELECT 1"));
    let mut query = Query::default();
    for _ in 0..3 {
        query.include(&range, &row, Some(&original)).unwrap();
    }
    assert!(Rc::ptr_eq(query.sql.as_ref().unwrap(), &original));
    assert_eq!(Rc::strong_count(&original), 2);
    for changed in [
        definition(&row, "SELECT 2"),
        Statement {
            cut: true,
            ..(*original).clone()
        },
        Statement {
            origin: StatementOrigin::Unknown,
            ..(*original).clone()
        },
    ] {
        assert!(
            query
                .include(&range, &row, Some(&Rc::new(changed)))
                .is_err()
        );
    }
}

#[test]
fn dictionary_indices_cannot_cross_sources_or_body_versions() {
    let row = runtime(1, 2.);
    let range = interval(9);
    let mut groups = BTreeMap::new();
    for (cohort, text) in [("a", "SELECT 1"), ("b", "SELECT 1"), ("c", "SELECT 2")] {
        let group = Group::for_row(&range, &NativeIdentity::new(cohort), &row.dimensions).unwrap();
        let mut population = Population::default();
        population.queries.insert(
            row.query.clone(),
            Query {
                sql: Some(Rc::new(definition(&row, text))),
                ..Default::default()
            },
        );
        groups.insert(group, population);
    }
    let shared = SharedStatements::for_populations(&groups, &CancellationToken::new()).unwrap();
    let original = definition(&row, "SELECT 1");
    assert_eq!(shared.index(&range.source, &original), Some(0));
    assert_eq!(
        shared.index(&range.source, &definition(&row, "SELECT 2")),
        None
    );
    assert_eq!(shared.index(&"d".repeat(64), &original), None);
    assert_eq!(
        shared.index(
            &range.source,
            &Statement {
                id: "f".repeat(64),
                ..original
            }
        ),
        None
    );
}

#[test]
fn late_delivery_preserves_the_native_interval_and_the_query_without_a_body() {
    let mut older = interval(9);
    older.collected = UtcInstant::parse(&clock(14)).unwrap();
    older.references = false;
    let mut recent = interval(10);
    recent.waits = 2;
    let row = runtime(2, 7.);
    let result = rankings(vec![
        header(&recent),
        sample(&recent, &row),
        wait(&recent, &row, 500),
        wait(&recent, &row, 1_000),
        header(&older),
        sample(&older, &runtime(1, 1.)),
    ])
    .unwrap();
    assert!(result.partial);
    assert_eq!(result.intervals, 2);
    assert_eq!(result.sections.len(), 1);
    let section = &result.sections[0];
    assert_eq!(section.from, older.from);
    assert_eq!(section.until, recent.until);
    assert_eq!(section.queries.len(), 1);
    let query = &section.queries[0];
    assert_eq!(
        (query.executions, query.total_time_ms, query.mean_time_ms),
        (3., 15., 5.)
    );
    assert_eq!(query.waits.len(), 1);
    assert_eq!(query.waits[0].wait_ms, Some(1.5));
    assert!(query.text.is_empty());
    assert_eq!(query.native_identity, row.identities.query_identity());
    assert_eq!(section.origins[&query.id], StatementOrigin::Unknown);
    assert!(section.comparison.is_none());
}

#[test]
fn incomplete_recording_keeps_positive_counts_but_cannot_prove_silence() {
    for because in [PartlyRecorded::NothingOlder, PartlyRecorded::Stopped] {
        let mut range = interval(9);
        range.description.recording = IntervalRecording::MaybePartly { because };
        let row = runtime(3, 5.);
        let report = rankings(vec![header(&range), sample(&range, &row)]).unwrap();
        assert!(report.partial);
        assert_eq!(report.intervals, 1);
        assert_eq!(report.sections[0].queries[0].executions, 3.);
        assert_eq!(report.sections[0].queries[0].total_time_ms, 15.);

        range.runtime = 0;
        let empty = rankings(vec![header(&range)]).unwrap();
        assert!(empty.partial && empty.sections.is_empty());
    }
    let mut complete = interval(9);
    complete.runtime = 0;
    assert!(!rankings(vec![header(&complete)]).unwrap().partial);
    complete.references = false;
    assert!(rankings(vec![header(&complete)]).unwrap().partial);
}

#[test]
fn the_selected_interval_must_match_its_native_id_close_and_acquisition_cutoff() {
    let report = |range: &Interval| rankings(vec![header(range), sample(range, &runtime(1, 2.))]);
    let mut other = interval(9);
    other.interval_id = "another".into();
    assert!(report(&other).is_err());
    let mut early = interval(9);
    early.collected = early.from.clone();
    assert!(report(&early).is_err());
    let mut late = interval(9);
    late.collected = UtcInstant::parse(&clock(15)).unwrap();
    assert!(report(&late).is_err());
    late.collected = UtcInstant::parse(&clock(14)).unwrap();
    assert!(!report(&late).unwrap().partial);
}

#[test]
fn incomplete_runtime_is_skipped_but_incomplete_waits_keep_the_runtime() {
    let row = runtime(5, 2.);
    let mut range = interval(9);
    for (comparable, expected) in [(false, 1), (true, 2)] {
        range.comparable = comparable;
        range.runtime = expected;
        let result = rankings(vec![header(&range), sample(&range, &row)]).unwrap();
        assert!(result.partial && result.sections.is_empty());
        assert_eq!(result.intervals, 0);
    }
    range.runtime = 1;
    for (capture, expected) in [("enabled", 2), ("disabled", 1)] {
        range.capture = capture.into();
        range.waits = expected;
        let result = rankings(vec![
            header(&range),
            sample(&range, &row),
            wait(&range, &row, 1_000),
        ])
        .unwrap();
        assert!(result.partial);
        let query = &result.sections[0].queries[0];
        assert_eq!(query.executions, 5.);
        assert!(query.waits.is_empty());
    }
}

#[test]
fn source_or_native_reference_exchange_is_rejected() {
    let range = interval(10);
    let mut row = runtime(1, 2.);
    row.source = "b".repeat(64);
    assert!(rankings(vec![header(&range), sample(&range, &row)]).is_err());
    row.source = range.source.clone();
    row.query = "f".repeat(64);
    assert!(rankings(vec![header(&range), sample(&range, &row)]).is_err());
    let mut range = range;
    range.original.source_scope_id = "f".repeat(64);
    assert!(rankings(vec![header(&range), sample(&range, &runtime(1, 2.))]).is_err());
}

#[test]
fn ambiguous_native_times_or_missing_headers_are_never_counted() {
    let row = runtime(1, 1.);
    let prior = interval(9);
    assert!(rankings(vec![sample(&prior, &row)]).is_err());
    let mut next = interval(10);
    next.description.interval.from = clock(8);
    assert!(rankings(vec![header(&next), sample(&next, &row)]).is_err());
    next.from = UtcInstant::parse(&clock(8)).unwrap();
    assert!(
        rankings(vec![
            header(&prior),
            sample(&prior, &row),
            header(&next),
            sample(&next, &row)
        ])
        .is_err()
    );
}

#[test]
fn unresolved_executions_are_counted_once_and_never_wrap() {
    let mut range = interval(10);
    let mut row = runtime(17, 2.);
    row.identities = StatementReferences::default();
    row.query.clear();
    let result = rankings(vec![header(&range), sample(&range, &row)]).unwrap();
    assert_eq!(result.unranked, 17);
    assert!(result.sections.is_empty());
    range.runtime = 2;
    let first = sample(&range, &row);
    row.executions = u64::MAX.to_string();
    assert!(rankings(vec![header(&range), first, sample(&range, &row)]).is_err());
}

fn plan_row(range: &Interval, row: &Runtime, reference: &DiagnosticEvidenceRef) -> Row {
    ("plan".into(),json!({
        "range":range.range,"native":serde_json::to_string(&row.identities.plan_identity().unwrap()).unwrap(),
        "id":row.plan,"query":row.query,"reference":reference,
    }).to_string())
}

#[test]
fn a_plan_link_requires_the_right_native_capture_and_one_based_adx_position() {
    let range = interval(10);
    let mut row = runtime(2, 3.);
    row.plan = "d".repeat(64);
    row.identities.plan = Some(NativeDefinitionReference {
        native: NativeIdentity::new("24"),
        definition_id: Some(row.plan.clone()),
    });
    let stream = TelemetryStream::PlanDefinitions;
    let mut reference = DiagnosticEvidenceRef {
        origin: Default::default(),
        capture: range.original.capture.clone(),
        manifest_sha256: range.original.manifest_sha256.clone(),
        source_scope_id: range.source.clone(),
        stream,
        native_key: NativeRecordIdentity::PlanDefinition(row.plan.clone()),
        batch_id: batch_id(&range.original.capture.observation_id, stream).unwrap(),
        record_id: "e".repeat(64).into(),
        payload_sha256: "f".repeat(64).into(),
        representation_version: REPRESENTATION_VERSION,
        row_ordinal: 1,
    };
    let report = |reference: &DiagnosticEvidenceRef| {
        rankings(vec![
            header(&range),
            plan_row(&range, &row, reference),
            sample(&range, &row),
        ])
    };
    let result = report(&reference).unwrap();
    let section = &result.sections[0];
    let linked = &section.plan_references[&row.plan];
    assert_eq!(linked.row_ordinal, 0);
    assert!(linked.can_be_opened() && linked.record_id.is_withheld());
    assert_eq!(section.queries[0].plan_id.as_ref(), Some(&row.plan));
    assert_eq!(
        section.queries[0].native_plan_identity,
        row.identities.plan_identity()
    );
    reference.row_ordinal = 0;
    assert!(report(&reference).is_err());
    reference.row_ordinal = 1;
    reference.capture.revision.as_mut().unwrap().sequence = "99".into();
    assert!(report(&reference).is_err());
}

fn hint(from: u8, until: u8) -> Row {
    (
        "latest_interval".into(),
        json!({"from":clock(from),"until":clock(until)}).to_string(),
    )
}

#[test]
fn a_prior_closed_interval_only_suggests_where_to_navigate() {
    let result = rankings(vec![hint(7, 8)]).unwrap();
    assert_eq!(result.intervals, 0);
    assert!(result.sections.is_empty() && !result.partial && !result.oversized);
    assert!(result.earlier_until.is_none());
    assert_eq!(
        serde_json::to_value(result).unwrap()["latest_interval"],
        json!({"from":clock(7),"until":clock(8)})
    );
    let empty = serde_json::to_value(rankings(vec![]).unwrap()).unwrap();
    assert!(empty.get("latest_interval").is_none());
    let partial = rankings(vec![header(&interval(9))]).unwrap();
    assert!(partial.partial && partial.latest_interval.is_none());
}

#[test]
fn future_overlapping_ambiguous_or_mixed_navigation_hints_are_rejected() {
    for rows in [
        vec![hint(7, 9)],
        vec![hint(8, 8)],
        vec![hint(7, 6)],
        vec![hint(6, 7), hint(7, 8)],
        vec![hint(7, 8), header(&interval(9))],
        vec![hint(7, 8), ("earlier".into(), clock(8))],
    ] {
        assert!(rankings(rows).is_err());
    }
    assert!(project(vec![hint(7, 8)], &clock(9), &clock(7)).is_err());
}

#[test]
fn fractional_timestamps_are_compared_as_instants_and_keep_the_publishers_text() {
    let mut range = interval(9);
    range.runtime = 2;
    let whole = "2026-01-03T09:00:00Z";
    let fraction = "2026-01-03T09:00:00.0100000Z";
    let at = |stamp: &str| {
        let mut row = runtime(1, 1.);
        row.first = Some(UtcInstant::parse(stamp).unwrap());
        row.last = row.first.clone();
        sample(&range, &row)
    };
    let result = rankings(vec![header(&range), at(fraction), at(whole)]).unwrap();
    let query = &result.sections[0].queries[0];
    assert_eq!(query.first_seen.as_deref(), Some(whole));
    assert_eq!(query.last_seen.as_deref(), Some(fraction));
}

#[test]
fn the_engine_decides_whether_a_measured_population_has_an_execution_outcome() {
    use super::section::ExecutionOutcome::{Failed, Normal};
    let range = interval(10);
    for (code, expected) in [
        ("0", Some(Normal)),
        ("3", Some(Failed)),
        ("4", Some(Failed)),
        ("other", None),
    ] {
        let mut row = runtime(3, 5.);
        row.cohort = NativeIdentity::new("query-store-execution-population")
            .qualified("execution_type", code);
        let report = rankings(vec![header(&range), sample(&range, &row)]).unwrap();
        assert_eq!(report.sections[0].run_end, expected);
        if expected.is_none() {
            assert!(
                serde_json::to_value(&report.sections[0])
                    .unwrap()
                    .get("run_end")
                    .is_none()
            );
        }
    }
}
