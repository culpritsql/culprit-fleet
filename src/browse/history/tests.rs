use super::*;
use culprit_model::plan::digest;
use culprit_protocol::{IncidentDatabaseSelector, PublishedResourceSelector, WarehouseWindowView};
use serde_json::{Value, json};

const START: &str = "2026-01-03T10:00:00Z";
const MIDDLE: &str = "2026-01-03T11:00:00Z";
const END: &str = "2026-01-03T12:00:00Z";

fn request() -> WarehouseWindowQuery {
    WarehouseWindowQuery {
        resource: PublishedResourceSelector {
            namespace_id: digest(b"ns"),
            database: IncidentDatabaseSelector::from_key(&digest(b"db")).unwrap(),
        },
        window: PublishedResourceWindow {
            from: START.into(),
            until: END.into(),
        },
        as_of: "2026-01-03T12:05:00Z".into(),
        view: WarehouseWindowView::QueryHistory,
        page_rows: 1,
        after: None,
    }
}

fn captured(from: &str, until: &str) -> Value {
    json!({"from":from,"until":until,"collected":END,"source":digest(b"scope"),
        "comparable":true,"throughout":true,"references":true,
        "runtime":[{"total":12500.0,"calls":"5","unit":{"kind":"microseconds"},"category":"","name":""}],
        "meaning":{"capture":"enabled","coverage":"unverified","categories":{
            "1":{"native_name":"Lock","disposition":{"kind":"analyze","class":"lock"}},
            "2":{"native_name":"Idle","disposition":{"kind":"ignore"}},
            "3":{"native_name":"Unmapped","disposition":{"kind":"unknown"}}
        }},
        "waits":[{"total":5,"calls":"0","unit":{"kind":"milliseconds"},"category":"1","name":"Lock"},
                 {"total":1500,"calls":"0","unit":{"kind":"milliseconds"},"category":"2","name":"Idle"},
                 {"total":1,"calls":"0","unit":{"kind":"milliseconds"},"category":"3","name":""}]})
}
fn rows(items: Vec<Value>) -> PublishedRows {
    items
        .into_iter()
        .map(|value| ("history".into(), value.to_string()))
        .collect()
}
fn totals(items: Vec<Value>) -> QueryTotals {
    project(rows(items), &request(), &CancellationToken::new()).unwrap()
}
#[test]
fn observed_amounts_keep_units_native_names_and_unknown_classes() {
    let report = totals(vec![captured(MIDDLE, END), captured(START, MIDDLE)]);
    assert!(!report.incomplete);
    assert_eq!(report.intervals.len(), 2);
    let first = &report.intervals[0];
    assert_eq!(
        first.from.datetime(),
        UtcInstant::parse(START).unwrap().datetime()
    );
    let runtime = first.runtime.as_ref().unwrap();
    assert_eq!(runtime.executions, 5);
    assert_eq!(runtime.duration_ms, 12.5);
    let waits = first.waits.as_ref().unwrap();
    assert_eq!(waits.len(), 2);
    assert_eq!(waits[0].class, Some(WaitClass::Lock));
    assert_eq!(waits[0].ms, 5.);
    assert_eq!(waits[1].class, None);
    assert_eq!(waits[1].name, "Unmapped");
}
#[test]
fn failures_in_one_stream_leave_the_other_intact() {
    for (field, missing) in [
        ("runtime", json!(null)),
        ("waits", json!([])),
        ("waits", json!(null)),
    ] {
        let mut sample = captured(START, MIDDLE);
        sample[field] = missing;
        let result = totals(vec![sample]);
        assert!(result.incomplete);
        assert_eq!(result.intervals[0].runtime.is_some(), field != "runtime");
        assert_eq!(result.intervals[0].waits.is_some(), field != "waits");
    }
}
#[test]
fn disputed_and_nested_intervals_cannot_supply_a_total() {
    let mut invalid = captured(MIDDLE, END);
    invalid["comparable"] = json!(false);
    let report = totals(vec![invalid, captured(START, MIDDLE)]);
    assert!(report.incomplete);
    assert_eq!(report.intervals.len(), 1);
    let nested = totals(vec![
        captured(START, END),
        captured(START, MIDDLE),
        captured(MIDDLE, END),
    ]);
    assert!(nested.incomplete);
    assert!(nested.intervals.is_empty());
}
#[test]
fn a_short_selection_can_open_a_whole_hour_without_prorating_it() {
    let mut selection = request();
    selection.window.from = "2026-01-03T11:45:00Z".into();
    let result = project(
        rows(vec![captured(MIDDLE, END)]),
        &selection,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(result.latest_interval.unwrap().from, MIDDLE);
    assert!(result.intervals.is_empty());
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    assert!(project(vec![], &selection, &cancelled).is_err());
}
