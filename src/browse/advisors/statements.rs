//! Only the participant statements and their status belong on the summary.
//! Leave the rest of the diagnosis on the verified report.
use super::super::statement_label;
use culprit_model::{
    Engine, Roster, derived_diagnosis::DerivedAttributionStatus, plan::DefinitionPayload,
};
use culprit_protocol::derived_diagnosis::{DerivedCase, participants::DerivedParticipantStatement};
use serde::Serialize;
use serde_json::Value;

#[derive(Serialize)]
pub(super) struct FindingStatements {
    status: DerivedAttributionStatus,
    entries: Vec<Entry>,
}

#[derive(Serialize)]
struct Entry {
    item: DerivedParticipantStatement,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}

impl Entry {
    fn new(item: DerivedParticipantStatement, engine: &Engine) -> Self {
        let label = match &item.statement().sql {
            DefinitionPayload::Available { text, .. } => statement_label(text, engine),
            _ => None,
        };
        Self { item, label }
    }
}

impl FindingStatements {
    // The collector owns attribution. Never derive a statement from fix SQL
    // or pair query and plan identifiers by their positions in two lists.
    pub(super) fn read(value: &Value, roster: &Roster, engine: &Engine) -> Option<Self> {
        let text = value.as_str().filter(|s| !s.is_empty())?;
        let case: DerivedCase = serde_json::from_str(text).ok()?;
        if !case.is_valid() {
            return None;
        }
        roster.admit_value(&case).ok()?;
        let entries: Vec<_> = case
            .participants
            .entries
            .into_iter()
            .flat_map(|participant| participant.statements)
            .map(|item| Entry::new(item, engine))
            .collect();
        (!entries.is_empty()).then_some(Self {
            status: case.status,
            entries,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use culprit_model::{
        finding::Confidence,
        identity::{CaptureIdentity, CaptureRevision},
        plan::digest,
    };
    use culprit_protocol::derived_diagnosis::{
        CaseVerdict, DerivedConfidence, DerivedImpact, DerivedParticipants,
        participants::{DerivedParticipant, DerivedStatement, DerivedWhen},
    };
    use culprit_protocol::{
        DiagnosticEvidenceRef, NativeRecordIdentity, REPRESENTATION_VERSION, TelemetryStream,
        batch_id,
    };
    use serde_json::json;

    fn sample() -> DiagnosticEvidenceRef {
        let observation_id = "measured-waits".to_owned();
        let stream = TelemetryStream::OperationalSamples;
        DiagnosticEvidenceRef {
            origin: Default::default(),
            batch_id: batch_id(&observation_id, stream).unwrap(),
            capture: CaptureIdentity {
                observation_id,
                revision: Some(CaptureRevision {
                    outbox_id: "outbox".into(),
                    owner_epoch: "1".into(),
                    sequence: "2".into(),
                }),
            },
            manifest_sha256: digest(b"manifest").into(),
            source_scope_id: digest(b"scope"),
            stream,
            native_key: NativeRecordIdentity::Operational {
                source: "grants".into(),
                key: digest(b"grant"),
            },
            record_id: digest(b"record").into(),
            payload_sha256: digest(b"payload").into(),
            representation_version: REPRESENTATION_VERSION,
            row_ordinal: 0,
        }
    }

    fn affected_statement(text: &str) -> DerivedCase {
        let statement = DerivedStatement::new(DefinitionPayload::from_redacted_text(text.into()));
        let participant = DerivedParticipant::without_session(
            statement,
            DerivedWhen::look("2026-01-02T03:04:05Z"),
            None,
            sample(),
        );
        let mut participants = DerivedParticipants::default();
        participants.add(participant).unwrap();
        let verdict = CaseVerdict {
            status: DerivedAttributionStatus::Unestablished,
            headline: None,
            confidence: DerivedConfidence {
                level: Confidence::Medium,
                reasons: vec![],
            },
            impact: DerivedImpact {
                score: 40.0,
                waiting: None,
                shares: vec![],
                over_day: vec![],
            },
        };
        DerivedCase::new(verdict, vec![], participants)
    }

    #[test]
    fn statement_preview_preserves_the_collectors_role_and_copyable_text() {
        let roster = culprit_portable_roster::builtin_roster();
        let engine = roster.require(&culprit_mssql::ID).unwrap();
        let sql = "(@p0 int)UPDATE orders SET status = @p0";
        let mut case = affected_statement(sql);
        assert!(case.is_valid());
        let project = |case: &DerivedCase| {
            FindingStatements::read(
                &json!(serde_json::to_string(case).unwrap()),
                &roster,
                &engine,
            )
        };
        let page = serde_json::to_value(project(&case).unwrap()).unwrap();
        assert_eq!(page["status"], "unestablished");
        let entry = &page["entries"][0];
        assert_eq!(entry["item"]["kind"], "suffered");
        assert_eq!(entry["item"]["statement"]["sql"]["text"], sql);
        assert_eq!(entry["label"], "UPDATE orders SET status = @p0");

        case.status = DerivedAttributionStatus::StatementConfirmed;
        assert!(project(&case).is_none());
    }
}
