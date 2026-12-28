//! Only a head and an explicitly requested revision need diagnosis bodies.
//! These links describe published revisions, never the availability of originals.
use super::invalid;
use culprit_model::{Result, UtcInstant, valid_digest};
use culprit_protocol::{DiagnosticLifecycle, EpisodeRevision, derived_diagnosis::DerivedIncident};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Stamp {
    #[serde(skip_serializing)]
    head: String,
    revision_id: String,
    revision: EpisodeRevision,
    #[serde(skip_serializing)]
    previous_revision: Option<EpisodeRevision>,
    lifecycle: DiagnosticLifecycle,
    recorded_at: UtcInstant,
    #[serde(skip_serializing)]
    pub(super) missing: bool,
}

impl Stamp {
    pub(super) fn from_answer(head: String, incident: &DerivedIncident, missing: bool) -> Self {
        let entry = &incident.entry;
        Self {
            head,
            revision_id: entry.revision_id.clone(),
            revision: entry.revision,
            previous_revision: entry.previous_revision,
            lifecycle: entry.lifecycle,
            recorded_at: entry.recorded_at.clone(),
            missing,
        }
    }

    fn valid(&self) -> bool {
        valid_digest(&self.head)
            && valid_digest(&self.revision_id)
            && match self.previous_revision {
                Some(previous) => previous < self.revision,
                None => self.revision == EpisodeRevision::FIRST,
            }
    }
}

pub(super) type Earlier = BTreeMap<String, Vec<Stamp>>;

#[derive(Default)]
pub(super) struct History {
    episodes: BTreeMap<String, BTreeMap<EpisodeRevision, Stamp>>,
}

impl History {
    pub(super) fn record(&mut self, stamp: Stamp) -> Result<()> {
        if !stamp.valid() {
            return Err(invalid());
        }
        let episode = self.episodes.entry(stamp.head.clone()).or_default();
        if let Some(prior) = episode.get(&stamp.revision) {
            if prior.revision_id != stamp.revision_id
                || prior.lifecycle != stamp.lifecycle
                || prior.previous_revision != stamp.previous_revision
                || prior.recorded_at != stamp.recorded_at
            {
                return Err(invalid());
            }
        } else {
            episode.insert(stamp.revision, stamp);
        }
        Ok(())
    }

    pub(super) fn finish<'a>(
        self,
        body_ids: impl Iterator<Item = &'a str>,
    ) -> Result<(Earlier, bool)> {
        let bodies: BTreeSet<_> = body_ids.collect();
        let mut earlier = Earlier::new();
        let mut ids = BTreeSet::new();
        let mut complete = true;
        for (head, mut episode) in self.episodes {
            if !bodies.contains(head.as_str()) {
                return Err(invalid());
            }
            for item in episode.values() {
                if !ids.insert(item.revision_id.clone()) {
                    return Err(invalid());
                }
                if let Some(previous) = item.previous_revision {
                    complete &= episode.contains_key(&previous);
                }
            }
            let (_, latest) = episode.pop_last().ok_or_else(invalid)?;
            if latest.revision_id != head {
                return Err(invalid());
            }
            if !episode.is_empty() {
                earlier.insert(head, episode.into_values().rev().collect());
            }
        }
        Ok((earlier, complete))
    }
}
