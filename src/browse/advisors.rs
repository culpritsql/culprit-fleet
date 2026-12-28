//! A bounded list of published analyses and their statement identities.
//! Plan payloads and original evidence stay on the selected-record read.
mod statements;
use super::{
    source::{BrowseQuery, BrowseSource, columns},
    workers::check_active,
};
use culprit_model::{
    Digest, Engine, ErrorDetail, Result, Roster, Severity, UtcInstant,
    derived_diagnosis::valid_derived_label,
    error_detail::DeliveryProblem,
    events::{EventAction, EventKind, EventSource},
    finding::Category,
    parse_zero_offset, valid_digest,
};
use culprit_protocol::{PublishedResourceWindow, WarehouseWindowQuery, is_in_window};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use statements::FindingStatements;
use std::{collections::BTreeSet, sync::LazyLock};
use tokio_util::sync::CancellationToken;

const PER_KIND: usize = 100;
const RESPONSE_BYTES: usize = 2 * 1024 * 1024;
// Reserve a quarter for the ADX envelope, coverage row and database proof.
const LIST_BYTES: usize = RESPONSE_BYTES * 3 / 8;

static QUERY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "let PerKind={PER_KIND}; let ListBytes={LIST_BYTES};\n{}\n{}",
        include_str!("advisors.kql"),
        include_str!("advisors/page.kql"),
    )
});

// The coverage row gives the totals before the two display limits.
const RESULT_ROWS: usize = PER_KIND * 2 + 1;

#[derive(Default, Deserialize, Serialize)]
struct Coverage {
    findings_assessed: bool,
    changes_compared: bool,
    findings_incomplete: bool,
    changes_incomplete: bool,
    findings_total: usize,
    changes_total: usize,
    inactive_findings: u64,
}

#[derive(Serialize)]
pub(super) struct Advisors {
    pub recorded_at: Option<String>,
    #[serde(flatten)]
    coverage: Coverage,
    pub findings: Vec<Finding>,
    pub changes: Vec<Change>,
    pub partial: bool,
}

#[derive(Serialize)]
pub(super) struct Finding {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub category: String,
    pub severity: String,
    pub action: Option<String>,
    pub verification: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    statements: Option<FindingStatements>,
}

#[derive(Serialize)]
pub(super) struct Change {
    pub id: String,
    pub title: String,
    pub kind: EventKind,
    pub at: String,
    #[serde(flatten)]
    occurrence: Occurrence,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Occurrence {
    source: EventSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<EventAction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    until: Option<String>,
    minor: bool,
}

impl Occurrence {
    // The change clock is independent of the capture and interpretation clocks.
    // Retain full bounds, including the part of an episode outside this window.
    fn within(mut self, at: &str, window: &PublishedResourceWindow) -> Option<(String, Self)> {
        let at = parse_zero_offset(at).ok()?;
        let after = self
            .after
            .as_deref()
            .map(parse_zero_offset)
            .transpose()
            .ok()?;
        let until = self
            .until
            .as_deref()
            .map(parse_zero_offset)
            .transpose()
            .ok()?;
        let start = after.unwrap_or(at);
        let end = until.unwrap_or(at);
        let window = window.bounds()?;
        if start > at || end < at || !is_in_window([&start, &end], [&window.start, &window.end]) {
            return None;
        }
        let canonical = |time| UtcInstant::from_datetime(time).map(|utc| utc.canonical());
        self.after = after.map(canonical).transpose().ok()?;
        self.until = until.map(canonical).transpose().ok()?;
        Some((canonical(at).ok()?, self))
    }
}

pub(super) struct Page(Vec<Vec<Value>>);

impl Page {
    pub(super) fn project(
        self,
        window: &PublishedResourceWindow,
        roster: &Roster,
        cancel: &CancellationToken,
    ) -> Result<Advisors> {
        let report = decode(&self.0, window, roster, cancel);
        check_active(cancel)?;
        Ok(report.unwrap_or_else(Advisors::unavailable))
    }
}

pub(super) async fn read(source: &BrowseSource, request: &WarehouseWindowQuery) -> Result<Page> {
    request.validate()?;
    let query = BrowseQuery {
        incident_revision: None,
        selector: Some(&request.resource),
        from: &request.window.from,
        until: &request.window.until,
        as_of: &request.as_of,
        projection: &QUERY,
        columns: columns(&[
            ("Kind", "string"),
            ("Id", "string"),
            ("Title", "string"),
            ("Summary", "string"),
            ("Category", "string"),
            ("Severity", "string"),
            ("At", "string"),
            ("Action", "string"),
            ("Verification", "string"),
            ("Coverage", "string"),
            ("Occurrence", "string"),
            ("StatementCase", "string"),
        ]),
        row_limit: RESULT_ROWS,
        byte_limit: RESPONSE_BYTES,
    };
    match source.query(query).await {
        Ok(table) => Ok(Page(table.rows)),
        Err(error) if error.detail == Some(ErrorDetail::Delivery(DeliveryProblem::Capacity)) => {
            // No coverage row means unavailable, never a successful empty list.
            Ok(Page(Vec::new()))
        }
        Err(error) => Err(error),
    }
}

impl Advisors {
    fn unavailable() -> Self {
        Self {
            recorded_at: None,
            coverage: Coverage {
                findings_incomplete: true,
                changes_incomplete: true,
                ..Coverage::default()
            },
            findings: Vec::new(),
            changes: Vec::new(),
            partial: true,
        }
    }

    fn append(
        &mut self,
        row: &[Value],
        window: &PublishedResourceWindow,
        roster: &Roster,
        engine: &Engine,
    ) -> Option<()> {
        let [
            kind,
            id,
            title,
            summary,
            category,
            severity,
            at,
            action,
            verification,
            _,
            occurrence,
            statement_case,
        ] = row
        else {
            return None;
        };
        let id = id.as_str()?;
        if !valid_derived_label(id) {
            return None;
        }
        // The collector already disclosed these labels using the check's typed
        // arguments. Guessing from prose would lose measurements and identifiers.
        let label = |text: &str| (!text.trim().is_empty()).then(|| text.to_owned());
        match kind.as_str()? {
            "finding"
                if self.coverage.findings_assessed
                    && self.findings.len() < PER_KIND
                    && valid_digest(id) =>
            {
                serde_json::from_value::<Category>(category.clone()).ok()?;
                serde_json::from_value::<Severity>(severity.clone()).ok()?;
                let steps = serde_json::from_str::<Vec<String>>(verification.as_str()?).ok()?;
                self.findings.push(Finding {
                    id: id.into(),
                    title: label(title.as_str()?)?,
                    summary: label(summary.as_str()?)?,
                    category: category.as_str()?.into(),
                    severity: severity.as_str()?.into(),
                    action: label(action.as_str()?),
                    verification: steps.iter().filter_map(|step| label(step)).collect(),
                    statements: FindingStatements::read(statement_case, roster, engine),
                });
            }
            "change" if self.coverage.changes_compared && self.changes.len() < PER_KIND => {
                let kind = serde_json::from_value::<EventKind>(category.clone()).ok()?;
                let occurrence: Occurrence = serde_json::from_str(occurrence.as_str()?).ok()?;
                let (at, occurrence) = occurrence.within(at.as_str()?, window)?;
                let title = match (kind, occurrence.source) {
                    (EventKind::NotCompared, _) => return None,
                    (EventKind::Mark, _) | (_, EventSource::Mark) => "Timeline mark".to_owned(),
                    (EventKind::NativeEvent, _) | (_, EventSource::ImportedArtifact) => {
                        "Native event".to_owned()
                    }
                    _ => label(title.as_str()?)?,
                };
                self.changes.push(Change {
                    // The native event identity embeds the subject, including
                    // user-supplied names. Only an opaque list key goes out.
                    id: Digest::sha256(id.as_bytes()).into_string(),
                    title,
                    kind,
                    at,
                    occurrence,
                });
            }
            _ => return None,
        }
        Some(())
    }
}

fn decode(
    rows: &[Vec<Value>],
    window: &PublishedResourceWindow,
    roster: &Roster,
    cancel: &CancellationToken,
) -> Option<Advisors> {
    let mut headers = rows
        .iter()
        .filter(|row| row.first().is_some_and(|kind| kind == "coverage"));
    let [_, owner, _, _, _, _, at, _, _, coverage, _, _] = headers.next()?.as_slice() else {
        return None;
    };
    if headers.next().is_some() {
        return None;
    }
    let engine = roster
        .require(&serde_json::from_value(owner.clone()).ok()?)
        .ok()?;
    let coverage: Coverage = serde_json::from_str(coverage.as_str()?).ok()?;
    let recorded_at = match at.as_str()? {
        "" if !coverage.findings_assessed && !coverage.changes_compared => None,
        text => Some(UtcInstant::parse(text).ok()?.canonical()),
    };
    let mut result = Advisors {
        recorded_at,
        coverage,
        partial: false,
        findings: Vec::new(),
        changes: Vec::new(),
    };
    let mut ids = BTreeSet::new();
    for row in rows.iter().take_while(|_| !cancel.is_cancelled()) {
        let kind = row.first()?.as_str()?;
        if kind == "coverage" {
            continue;
        }
        if !ids.insert((kind, row.get(1)?.as_str()?)) {
            return None;
        }
        if result.append(row, window, roster, &engine).is_none() {
            match kind {
                "finding" => result.coverage.findings_incomplete = true,
                "change" => result.coverage.changes_incomplete = true,
                _ => return None,
            }
        }
    }
    let coverage = &mut result.coverage;
    coverage.findings_incomplete |= result.findings.len() != coverage.findings_total.min(PER_KIND);
    coverage.changes_incomplete |= result.changes.len() != coverage.changes_total.min(PER_KIND);
    result.partial = coverage.findings_incomplete || coverage.changes_incomplete;
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CLOCK: &str = "2026-01-02T03:04:05Z";

    fn window() -> PublishedResourceWindow {
        PublishedResourceWindow {
            from: "2026-01-02T03:00:00Z".into(),
            until: "2026-01-02T04:00:00Z".into(),
        }
    }

    fn decode(rows: &[Vec<Value>]) -> Option<Advisors> {
        super::decode(
            rows,
            &window(),
            &culprit_portable_roster::builtin_roster(),
            &CancellationToken::new(),
        )
    }

    fn coverage(findings_total: usize, changes_total: usize) -> Vec<Value> {
        let status = Coverage {
            findings_assessed: true,
            changes_compared: true,
            findings_total,
            changes_total,
            ..Coverage::default()
        };
        vec![
            json!("coverage"),
            json!("postgres"),
            json!(""),
            json!(""),
            json!(""),
            json!(""),
            json!(CLOCK),
            json!(""),
            json!("[]"),
            json!(serde_json::to_string(&status).unwrap()),
            json!(""),
            json!(""),
        ]
    }

    fn finding(id: &str) -> Vec<Value> {
        vec![
            json!("finding"),
            json!(Digest::sha256(id.as_bytes())),
            json!("Page-latch waits on [IX_SubscriberId_ClientId]"),
            json!("Ran 731 times against 284K rows."),
            json!("maintenance"),
            json!("medium"),
            json!(""),
            json!("Review [IX_SubscriberId_ClientId] after 500 executions."),
            json!(r#"["Measure again","Compare 500 executions for tenant = ?."]"#),
            json!(""),
            json!(""),
            json!(""),
        ]
    }

    #[test]
    fn published_sql_server_labels_preserve_names_counts_and_withheld_values() {
        let mut header = coverage(1, 0);
        header[1] = json!("mssql");
        let report = decode(&[header, finding("q")]).unwrap();
        let finding = &report.findings[0];
        assert_eq!(
            finding.title,
            "Page-latch waits on [IX_SubscriberId_ClientId]"
        );
        assert_eq!(finding.summary, "Ran 731 times against 284K rows.");
        assert_eq!(
            finding.action.as_deref(),
            Some("Review [IX_SubscriberId_ClientId] after 500 executions.")
        );
        assert_eq!(
            finding.verification[1],
            "Compare 500 executions for tenant = ?."
        );
    }

    #[test]
    fn cancellation_cannot_be_published_as_an_empty_or_partial_list() {
        let cancel = CancellationToken::new();
        cancel.cancel();
        let page = Page(vec![coverage(1, 0), finding("one")]);
        let roster = culprit_portable_roster::builtin_roster();
        let error = page.project(&window(), &roster, &cancel).err().unwrap();
        assert_eq!(
            error.detail,
            culprit_model::error_detail::CollectionStop::Cancelled
                .error()
                .detail
        );
    }

    #[test]
    fn unreadable_statement_context_does_not_replace_or_suppress_the_finding() {
        for context in [
            Value::Null,
            json!("{"),
            json!(r#"{"participants":{"entries":[]}}"#),
        ] {
            let mut row = finding("q");
            row[11] = context;
            let report = decode(&[coverage(1, 0), row]).unwrap();
            assert!(!report.partial);
            let item = serde_json::to_value(&report.findings[0]).unwrap();
            assert_eq!(
                item["title"],
                "Page-latch waits on [IX_SubscriberId_ClientId]"
            );
            assert!(item.get("statements").is_none());
        }
    }

    #[test]
    fn long_published_finding_fields_survive_the_page_decoder() {
        let mut row = finding("long");
        let title = "orders ".repeat(80);
        let summary = "Long-running statement. ".repeat(60);
        let action = "Check the plan. ".repeat(70);
        let step = "Measure time. ".repeat(180);
        row[2] = json!(title);
        row[3] = json!(summary);
        row[5] = json!("high");
        row[7] = json!(action);
        row[8] = json!(json!([step]).to_string());
        let report = decode(&[coverage(1, 0), row]).unwrap();
        assert!(!report.partial);
        let item = &report.findings[0];
        assert_eq!(item.title, title);
        assert_eq!(item.summary, summary);
        assert_eq!(item.action.as_ref(), Some(&action));
        assert_eq!(item.verification, [step]);
    }

    // With --nocapture this emits a standalone ADX check of the actual page
    // projection. It uses no deployed tables or credentials.
    #[test]
    fn advisor_page_rehearsal_uses_the_production_projection() {
        let query = include_str!("advisors/page_cases.kql")
            .replace("$PAGE", include_str!("advisors/page.kql"));
        assert!(!query.contains('$'));
        assert!(QUERY.ends_with(include_str!("advisors/page.kql")));
        println!("{query}");
    }

    #[test]
    fn requires_positive_coverage_before_saying_a_list_is_empty() {
        assert!(decode(&[]).is_none());
        assert!(decode(&[finding("q")]).is_none());
        assert!(decode(&[coverage(0, 0), coverage(0, 0)]).is_none());
        let empty = decode(&[coverage(0, 0)]).unwrap();
        assert!(!empty.partial && empty.findings.is_empty() && empty.changes.is_empty());
        let mut missing = coverage(0, 0);
        missing[6] = json!("");
        assert!(decode(&[missing]).is_none());
        assert!(Advisors::unavailable().partial);
    }

    #[test]
    fn no_comparison_does_not_hide_assessed_or_inactive_findings() {
        let mut header = coverage(1, 0);
        let mut state: Coverage = serde_json::from_str(header[9].as_str().unwrap()).unwrap();
        state.changes_compared = false;
        state.inactive_findings = 2;
        header[9] = json!(serde_json::to_string(&state).unwrap());
        let report = decode(&[header, finding("q")]).unwrap();
        assert!(
            !report.partial
                && report.coverage.findings_assessed
                && !report.coverage.changes_compared
        );
        assert_eq!(report.findings.len(), 1);
        assert_eq!(report.coverage.inactive_findings, 2);
    }

    fn event(kind: EventKind, at: &str, occurrence: Value) -> Vec<Value> {
        vec![
            json!("change"),
            json!(format!("{}:private-subject:{at}", kind.slug())),
            json!("private message"),
            json!(""),
            json!(kind),
            json!(""),
            json!(at),
            json!(""),
            json!("[]"),
            json!(""),
            json!(occurrence.to_string()),
            json!(""),
        ]
    }

    fn change(kind: EventKind) -> Vec<Value> {
        let source = match kind {
            EventKind::Mark => EventSource::Mark,
            EventKind::NativeEvent => EventSource::ImportedArtifact,
            _ => EventSource::Database,
        };
        event(kind, CLOCK, json!({"source": source, "minor": false}))
    }

    #[test]
    fn a_point_at_the_start_and_spans_crossing_the_window_keep_their_own_clocks() {
        let point = event(
            EventKind::Statistics,
            "2026-01-02T03:00:00Z",
            json!({"source":"database", "minor":true, "action":null, "after":null, "until":null}),
        );
        let scans = event(
            EventKind::Setting,
            "2026-01-02T04:12:34Z",
            json!({"source":"scans", "minor":false, "action":"changed", "after":"2026-01-02T02:59:59Z"}),
        );
        let episode = event(
            EventKind::Throttle,
            "2026-01-02T02:41:06.041Z",
            json!({"source":"cloud", "minor":false, "until":"2026-01-02T03:12:11Z"}),
        );
        let report = decode(&[coverage(0, 3), point, scans, episode]).unwrap();
        assert!(!report.partial);
        let changes = serde_json::to_value(report.changes).unwrap();
        assert_eq!(changes[0]["at"], "2026-01-02T03:00:00.000000000Z");
        assert_eq!(changes[0]["minor"], true);
        assert_eq!(changes[0]["source"], "database");
        for field in ["action", "after", "until"] {
            assert!(changes[0].get(field).is_none());
        }
        assert_eq!(changes[1]["source"], "scans");
        assert_eq!(changes[1]["action"], "changed");
        assert_eq!(changes[1]["after"], "2026-01-02T02:59:59.000000000Z");
        assert_eq!(changes[1]["at"], "2026-01-02T04:12:34.000000000Z");
        assert_eq!(changes[2]["source"], "cloud");
        assert_eq!(changes[2]["at"], "2026-01-02T02:41:06.041000000Z");
        assert_eq!(changes[2]["until"], "2026-01-02T03:12:11.000000000Z");
    }

    #[test]
    fn unplaceable_or_mismatched_change_rows_cannot_claim_a_complete_timeline() {
        for (at, extra) in [
            ("2026-01-02T04:00:00Z", json!({})),
            (
                "2026-01-02T02:00:00Z",
                json!({"until":"2026-01-02T03:00:00Z"}),
            ),
            ("2026-01-02T03:00:05", json!({})),
            ("2026-01-02T04:00:01+01:00", json!({})),
            (CLOCK, json!({"after":"2026-01-02T03:10:00Z"})),
            (CLOCK, json!({"until":"2026-01-02T03:00:01Z"})),
            (CLOCK, json!({"after": "not a clock"})),
            (CLOCK, json!({"until":"2026-01-02T05:30:00+02:00"})),
            (CLOCK, json!({"action":"invalid"})),
            (CLOCK, json!({"source":"invalid"})),
            (CLOCK, json!({"minor":null})),
        ] {
            let mut occurrence = json!({"source":"database","minor":false});
            occurrence
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let change = event(EventKind::Statistics, at, occurrence);
            let report = decode(&[coverage(1, 1), change, finding("q")]).unwrap();
            assert!(report.changes.is_empty() && report.coverage.changes_incomplete);
            assert!(report.partial && !report.coverage.findings_incomplete);
            assert_eq!(report.findings.len(), 1);
        }
    }

    #[test]
    fn limits_fields_to_recognized_public_labels_and_omits_manual_mark_text() {
        let report = decode(&[
            change(EventKind::Mark),
            change(EventKind::NativeEvent),
            coverage(1, 2),
            finding("q"),
        ])
        .unwrap();
        assert!(!report.partial);
        assert_eq!(report.changes[0].title, "Timeline mark");
        assert_eq!(report.changes[1].title, "Native event");
        assert_eq!(report.findings[0].severity, "medium");
        assert_eq!(report.findings[0].category, "maintenance");
        assert!(
            report.findings[0]
                .action
                .as_deref()
                .unwrap()
                .starts_with("Review")
        );
        assert_eq!(report.findings[0].verification[0], "Measure again");
        let text = serde_json::to_string(&report).unwrap();
        assert!(!text.contains("private message") && !text.contains("private-subject"));
    }

    #[test]
    fn a_missing_comparison_is_a_gap_only_in_changes() {
        let report =
            decode(&[change(EventKind::NotCompared), coverage(1, 0), finding("q")]).unwrap();
        assert!(report.partial && report.coverage.changes_incomplete);
        assert!(report.changes.is_empty());
        assert_eq!(report.coverage.changes_total, 0);
        assert!(!report.coverage.findings_incomplete);
        assert_eq!(report.findings.len(), 1);
    }

    #[test]
    fn rejects_conflicts_and_reports_invalid_rows_only_for_the_affected_list() {
        assert!(decode(&[coverage(2, 0), finding("q"), finding("q")]).is_none());
        let mut malformed = finding("bad");
        malformed[5] = json!("unrecognized");
        let report = decode(&[coverage(2, 0), malformed, finding("q")]).unwrap();
        assert!(report.partial);
        assert!(report.coverage.findings_incomplete && !report.coverage.changes_incomplete);
        assert_eq!(report.findings.len(), 1);
    }

    #[test]
    fn a_full_page_preserves_the_total_without_a_missing_data_warning() {
        let mut rows = vec![coverage(PER_KIND + 1, 0)];
        rows.extend((0..PER_KIND).map(|id| finding(&id.to_string())));
        let clipped = decode(&rows).unwrap();
        assert_eq!(clipped.findings.len(), PER_KIND);
        assert_eq!(clipped.coverage.findings_total, PER_KIND + 1);
        assert!(!clipped.partial);
    }
}
