//! A published incident is the controller's recorded answer. It is not a
//! reconstruction of the originals. Evidence inspection stays on the native
//! reader, with the exact receipt carried by the selected revision.
mod history;
#[cfg(test)]
mod tests;
use super::{
    rows::{self, PublishedRows, invalid},
    workers::check_active,
};
use culprit_core::retained_synthesis::ChecksSynthesizer;
use culprit_evidence::analytical::ranked_answers::{AnalysisRank, AnalysisRules};
use culprit_model::{EngineId, Result, Roster, parse_zero_offset};
use culprit_protocol::{
    IncidentDatabaseSelector, WarehouseWindowQuery,
    derived_diagnosis::{DerivedDiagnosisDescription, DerivedIncident},
};
use history::{History, Stamp};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, btree_map::Entry};
use tokio_util::sync::CancellationToken;

pub(super) const INDEX: &str = concat!(
    include_str!("incidents/revisions.kql"),
    "\n",
    include_str!("incidents/index.kql")
);

#[derive(Serialize)]
pub(super) struct Index<'a> {
    database: &'a IncidentDatabaseSelector,
    from: &'a str,
    until: &'a str,
    recorded_before: &'a str,
    discovery_complete: bool,
    incidents: Vec<DerivedIncident>,
    earlier: history::Earlier,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revision {
    head: String,
    engine: EngineId,
    marker: String,
    incident: String,
    missing: bool,
}

#[derive(Deserialize)]
struct Marker {
    observation: Observation,
}

#[derive(Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "kebab-case")]
enum Observation {
    DerivedDiagnosis(DerivedDiagnosisDescription),
}

struct Answer {
    description: DerivedDiagnosisDescription,
    incident: DerivedIncident,
}

impl Revision {
    fn admit(&self, request: &WarehouseWindowQuery, roster: &Roster) -> Result<Answer> {
        let marker: Marker = rows::decode(&self.marker)?;
        let Observation::DerivedDiagnosis(description) = marker.observation;
        let incident: DerivedIncident = rows::decode(&self.incident)?;
        if incident.database.as_ref() != Some(&request.resource.database)
            || incident.engine != self.engine
            || incident.entry.target_scope != culprit_model::MeasurementScope::Database
            || !description.is_valid()
            || !incident.fits_description(&description)
            || parse_zero_offset(&description.recorded_at)? > parse_zero_offset(&request.as_of)?
        {
            return Err(invalid());
        }
        roster.admit_value(&description)?;
        roster.admit_value(&incident)?;
        Ok(Answer {
            description,
            incident,
        })
    }
}

impl Answer {
    fn rank(&self, rules: &AnalysisRules) -> Result<AnalysisRank<'_>> {
        AnalysisRank::of(&self.description, rules.made(&self.description))
    }
}

// One revision can have several analyses. Apply the warehouse policy within
// that revision only. A different rules version cannot replace a newer event.
struct Selection {
    rules: AnalysisRules,
    revisions: BTreeMap<String, Answer>,
}

impl Selection {
    fn new() -> Self {
        Self {
            rules: ChecksSynthesizer::builtin_rules(),
            revisions: BTreeMap::new(),
        }
    }

    fn include(&mut self, answer: Answer) -> Result<()> {
        match self.revisions.entry(answer.incident.key()) {
            Entry::Vacant(slot) => {
                slot.insert(answer);
            }
            Entry::Occupied(mut slot) => {
                let current = slot.get();
                if current.incident.revision_reference != answer.incident.revision_reference
                    || (answer.description.analysis_id == current.description.analysis_id
                        && current.incident != answer.incident)
                {
                    return Err(invalid());
                }
                if answer.rank(&self.rules)? > current.rank(&self.rules)? {
                    slot.insert(answer);
                }
            }
        }
        Ok(())
    }

    fn render(self, cancel: &CancellationToken) -> Result<Vec<DerivedIncident>> {
        let mut incidents = Vec::with_capacity(self.revisions.len());
        for answer in self.revisions.into_values() {
            check_active(cancel)?;
            let mut incident = answer.incident;
            incident.refresh_for_reader()?;
            incidents.push((incident.ranked(), incident));
        }
        incidents.sort_by(|(a, _), (b, _)| a.compare(b));
        Ok(incidents
            .into_iter()
            .map(|(_, incident)| incident)
            .collect())
    }
}

pub(super) fn project<'a>(
    rows: PublishedRows,
    request: &'a WarehouseWindowQuery,
    roster: &Roster,
    cancel: &CancellationToken,
) -> Result<Index<'a>> {
    let mut selected = Selection::new();
    let mut history = History::default();
    let mut coverage = None;
    let mut limited = false;
    check_active(cancel)?;
    for (kind, data) in rows {
        check_active(cancel)?;
        match kind.as_str() {
            "coverage" if coverage.is_none() => coverage = Some(rows::decode::<bool>(&data)?),
            "revision" => {
                let revision: Revision = rows::decode(&data)?;
                limited |= revision.missing;
                let answer = revision.admit(request, roster)?;
                history.record(Stamp::from_answer(
                    revision.head,
                    &answer.incident,
                    revision.missing,
                ))?;
                selected.include(answer)?;
            }
            "history" => {
                let stamp: Stamp = rows::decode(&data)?;
                limited |= stamp.missing;
                history.record(stamp)?;
            }
            "gap" | "limit" if data.is_empty() => limited = true,
            _ => return Err(invalid()),
        }
    }
    let incidents = selected.render(cancel)?;
    let (earlier, complete) =
        history.finish(incidents.iter().map(|item| item.entry.revision_id.as_str()))?;
    Ok(Index {
        database: &request.resource.database,
        from: &request.window.from,
        until: &request.window.until,
        recorded_before: &request.as_of,
        discovery_complete: coverage.ok_or_else(invalid)? && !limited && complete,
        earlier,
        incidents,
    })
}
