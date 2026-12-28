use super::*;
use culprit_model::{error_detail::CollectionStop, plan::digest};
use serde_json::json;

fn request() -> WarehouseWindowQuery {
    serde_json::from_value(json!({
        "resource": {"namespace_id":digest(b"namespace"),"database":digest(b"database")},
        "window":{"from":"2026-01-03T11:00:00Z","until":"2026-01-03T12:00:00Z"},
        "as_of":"2026-01-03T12:05:00Z","view":"published-answers","page_rows":1,"after":null
    }))
    .unwrap()
}

fn read(rows: &[(&str, &str)], cancel: &CancellationToken) -> Result<serde_json::Value> {
    let request = request();
    let rows = rows
        .iter()
        .map(|(kind, data)| (kind.to_string(), data.to_string()))
        .collect();
    let roster = culprit_portable_roster::builtin_roster();
    let result = project(rows, &request, &roster, cancel)?;
    Ok(serde_json::to_value(result).unwrap())
}

#[test]
fn no_incidents_requires_an_unambiguous_owner_and_an_untruncated_read() {
    let cancel = CancellationToken::new();
    let proof = ("coverage", "true");
    let empty = read(&[proof], &cancel).unwrap();
    assert_eq!(empty["discovery_complete"], true);
    assert_eq!(empty["incidents"], json!([]));
    assert_eq!(empty["earlier"], json!({}));
    for interrupted in [
        vec![("coverage", "false")],
        vec![proof, ("gap", "")],
        vec![("limit", ""), proof],
    ] {
        assert_eq!(
            read(&interrupted, &cancel).unwrap()["discovery_complete"],
            false
        );
    }
    for invalid in [
        vec![],
        vec![proof, proof],
        vec![proof, ("revision", "{}")],
        vec![proof, ("gap", "unrecognized")],
    ] {
        assert!(read(&invalid, &cancel).is_err());
    }
}

#[test]
fn canceled_reads_stop_before_processing_malformed_results() {
    let cancel = CancellationToken::new();
    cancel.cancel();
    let error = read(&[("history", "bad")], &cancel).unwrap_err();
    assert_eq!(error.detail, CollectionStop::Cancelled.error().detail);
}

fn id(n: u64) -> String {
    digest(&n.to_le_bytes())
}

fn stamp(head: u64, revision: u64, previous: Option<u64>) -> Stamp {
    serde_json::from_value(json!({
        "head":id(head), "revision_id":id(revision), "revision":revision.to_string(),
        "previous_revision":previous.map(|n| n.to_string()),
        "lifecycle":"active","recorded_at":"2026-01-03T11:47:21.0000000Z","missing":false
    }))
    .unwrap()
}

#[test]
fn history_follows_explicit_parents_and_preserves_exact_revision_numbers() {
    let top = 9_007_199_254_740_994;
    let mut history = History::default();
    history.record(stamp(top, top, Some(top - 1))).unwrap();
    history.record(stamp(top, 1, None)).unwrap();
    for _ in 0..2 {
        history.record(stamp(top, top - 1, Some(1))).unwrap();
    }
    let head = id(top);
    let (earlier, complete) = history.finish([head.as_str()].into_iter()).unwrap();
    assert!(complete);
    let entries = serde_json::to_value(&earlier[&head]).unwrap();
    assert_eq!(entries.as_array().unwrap().len(), 2);
    assert_eq!(entries[0]["revision"], "9007199254740993");
    assert_eq!(entries[1]["revision"], "1");
    assert!(entries[0].get("head").is_none());
    assert!(entries[0].get("missing").is_none());
}

#[test]
fn a_missing_parent_keeps_the_case_visible_but_incomplete() {
    let mut history = History::default();
    history.record(stamp(3, 3, Some(2))).unwrap();
    let (earlier, complete) = history.finish([id(3).as_str()].into_iter()).unwrap();
    assert!(!complete);
    assert!(earlier.is_empty());
}

#[test]
fn a_history_requires_the_actual_head_and_unique_unambiguous_revisions() {
    let mut missing = History::default();
    missing.record(stamp(3, 1, None)).unwrap();
    assert!(missing.finish([id(3).as_str()].into_iter()).is_err());
    let mut orphan = History::default();
    orphan.record(stamp(2, 2, Some(1))).unwrap();
    assert!(orphan.finish(std::iter::empty()).is_err());
    let mut overlap = History::default();
    for head in [2, 3] {
        overlap.record(stamp(head, 1, None)).unwrap();
        overlap.record(stamp(head, head, Some(1))).unwrap();
    }
    assert!(
        overlap
            .finish([id(2).as_str(), id(3).as_str()].into_iter())
            .is_err()
    );
    let mut fork = History::default();
    fork.record(stamp(3, 3, Some(2))).unwrap();
    assert!(fork.record(stamp(3, 3, Some(1))).is_err());
    assert!(fork.record(stamp(3, 2, Some(2))).is_err());
    assert!(fork.record(stamp(3, 2, None)).is_err());
}
