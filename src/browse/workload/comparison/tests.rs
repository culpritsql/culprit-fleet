use super::super::{Statement, fixtures::interval};
use super::*;
use culprit_model::NativeQueryIdentity;
use culprit_protocol::{IntervalRecording, PartlyRecorded, QueryHistoryPopulationBinding};

fn group(input: &Interval) -> Group {
    Group::for_row(input, &NativeIdentity::new("regular"), &BTreeMap::new()).unwrap()
}

fn totals(count: u64, ms: f64) -> Totals {
    Totals {
        count,
        duration: ms,
        cpu: None,
        logical: None,
        physical: None,
        rows: None,
        first: None,
        last: None,
        min: None,
        max: None,
        forced: None,
    }
}

fn sample(id: &str, origin: StatementOrigin, periods: &[(u8, u64, f64)]) -> (String, Query) {
    let mut series = Series::default();
    for &(hour, calls, ms) in periods {
        series.record(&interval(hour).from, &totals(calls, ms));
    }
    let sql = Statement {
        id: id.into(),
        digest: "c".repeat(64),
        origin,
        text: "SELECT COUNT(*) FROM purchases".into(),
        label: None,
        cut: false,
        native: NativeQueryIdentity {
            query_id: id.into(),
            qualifiers: BTreeMap::new(),
        },
    };
    (
        id.into(),
        Query {
            series,
            sql: Some(sql.into()),
            ..Default::default()
        },
    )
}

fn compare(inputs: &[Interval], queries: BTreeMap<String, Query>) -> Option<Comparison> {
    let mut history = History::default();
    for input in inputs {
        history.observe(input).unwrap();
    }
    let engine = culprit_portable_roster::builtin_roster()
        .require(&culprit_mssql::ID)
        .unwrap();
    history
        .compare(
            &engine,
            &group(&inputs[0]),
            &queries,
            &CancellationToken::new(),
        )
        .unwrap()
}

#[test]
fn the_two_periods_keep_weighted_call_times_and_skip_non_comparable_work() {
    use StatementOrigin::{Application, CulpritMonitoring, Unknown};
    let queries = BTreeMap::from([
        sample(
            "slower",
            Application,
            &[(10, 2, 40.), (10, 18, 60.), (11, 10, 200.)],
        ),
        sample("faster", Application, &[(10, 15, 300.), (11, 50, 100.)]),
        sample("low sample", Application, &[(10, 2, 5.), (11, 8, 90.)]),
        sample("no baseline", Application, &[(11, 30, 800.)]),
        sample("unchanged", Application, &[(10, 40, 120.), (11, 40, 120.)]),
        sample("unknown", Unknown, &[(10, 40, 120.), (11, 40, 1200.)]),
        sample(
            "monitor",
            CulpritMonitoring,
            &[(10, 40, 120.), (11, 40, 1200.)],
        ),
    ]);
    // Two runtime rows in one group must not count as two native periods.
    let result = compare(&[interval(10), interval(10), interval(11)], queries).unwrap();
    assert_eq!(result.baseline.end, result.recent.start);
    assert_eq!(result.queries.len(), 2);
    let slower = result
        .queries
        .iter()
        .find(|q| q.query_id == "slower")
        .unwrap();
    assert_eq!(slower.status, ChangeStatus::Regressed);
    assert_eq!(slower.baseline.known_runtime(), Some((20., 100., 5.)));
    assert_eq!(slower.recent.known_runtime(), Some((10., 200., 20.)));
    let faster = result
        .queries
        .iter()
        .find(|q| q.query_id == "faster")
        .unwrap();
    assert_eq!(faster.status, ChangeStatus::Improved);
    assert!(faster.impact_ms > 0. && slower.impact_ms > 0.);
}

#[test]
fn disjoint_or_incompletely_delivered_intervals_never_create_a_regression() {
    let queries = || {
        BTreeMap::from([sample(
            "query",
            StatementOrigin::Application,
            &[(10, 10, 50.), (11, 10, 200.), (12, 10, 200.)],
        )])
    };
    assert!(compare(&[interval(10)], queries()).is_none());
    assert!(compare(&[interval(10), interval(12)], queries()).is_none());
    let mut incomplete = interval(11);
    incomplete.references = false;
    assert!(compare(&[interval(10), incomplete], queries()).is_none());
    let mut stopped = interval(11);
    stopped.description.recording = IntervalRecording::MaybePartly {
        because: PartlyRecorded::Stopped,
    };
    assert!(compare(&[interval(10), stopped], queries()).is_none());
    assert!(compare(&[interval(10), interval(11)], queries()).is_some());
}

#[test]
fn do_not_join_queries_across_owners_unknown_ids_or_populations() {
    let first = interval(10);
    let next = interval(11);
    assert_eq!(group(&first), group(&next));
    let mut different = interval(11);
    different.description.query_ids = QueryIdGeneration::Known {
        id: "restored".into(),
    };
    assert_ne!(group(&first), group(&different));
    different.description.query_ids = QueryIdGeneration::Unknown { refusal: None };
    assert_eq!(
        group(&different).isolated.as_deref(),
        Some(different.range.as_str())
    );
    different.description.query_ids = QueryIdGeneration::InTarget;
    different.description.population_binding = QueryHistoryPopulationBinding::Unknown;
    different.description.population_catalog = None;
    assert_eq!(
        group(&different).isolated.as_deref(),
        Some(different.range.as_str())
    );
    let mut other = interval(11);
    other.source = "d".repeat(64);
    assert_ne!(group(&first), group(&other));
    other
        .description
        .dimensions
        .insert("replica".into(), vec!["primary".into()]);
    assert!(Group::for_row(&other, &NativeIdentity::new("regular"), &BTreeMap::new()).is_err());
}
