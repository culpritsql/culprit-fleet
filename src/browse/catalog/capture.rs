//! The schema browser needs complete facts for every catalog dataset.
use super::{CancellationToken, Dataset, MssqlFact, REQUIRED};
use crate::browse::snapshots::{self, Snapshot};
use culprit_model::{SourceState, UtcInstant};
use serde_json::Value;
use std::collections::BTreeSet;

pub(super) struct Capture {
    pub dataset: Dataset,
    pub observed_at: UtcInstant,
    pub facts: Vec<MssqlFact>,
    pub usage_unavailable: bool,
}

impl Capture {
    pub(super) fn read_all(rows: &[Vec<Value>], cancel: &CancellationToken) -> Option<Vec<Self>> {
        snapshots::snapshots(rows, &REQUIRED, cancel)?
            .into_iter()
            .map(|snapshot| Self::decode(snapshot, cancel))
            .collect()
    }

    fn decode(snapshot: Snapshot<'_>, cancel: &CancellationToken) -> Option<Self> {
        let description = snapshot.description;
        let dataset = description.dataset;
        let [source] = description.sources.as_slice() else {
            return None;
        };
        if !matches!(
            description.coverage_state().ok()?,
            SourceState::Empty | SourceState::Collected
        ) {
            return None;
        }
        let mut keys = BTreeSet::new();
        let mut facts = Vec::with_capacity(snapshot.contents.len());
        for contents in snapshot.contents {
            if cancel.is_cancelled() {
                return None;
            }
            let row = snapshots::decode_fact(contents, snapshot.stream)?;
            if row.source != source.source
                || row.fact.catalog_dataset() != Some(dataset)
                || fact_key(&row.fact)? != row.key
                || !keys.insert(row.key)
            {
                return None;
            }
            facts.push(row.fact);
        }
        Some(Self {
            dataset,
            facts,
            observed_at: UtcInstant::parse(&description.observed_until).ok()?,
            usage_unavailable: source.unread_use.is_some(),
        })
    }
}

fn fact_key(fact: &MssqlFact) -> Option<String> {
    match fact {
        MssqlFact::MssqlTable(table) if table.is_valid() => fact.sample_key().ok(),
        MssqlFact::MssqlIndex(index) if index.is_valid() => fact.sample_key().ok(),
        MssqlFact::MssqlColumn(_) | MssqlFact::MssqlForeignKey(_) if fact.is_valid_definition() => {
            fact.definition_key().ok()
        }
        _ => None,
    }
}
