//! Rank only changes the native comparison rules can defend. The public ADX
//! marker carries a scope ID and population rules, never connection settings.
use super::{CancellationToken, Interval, Query, check_active, invalid, measurements::Totals};
use culprit_evidence::original_projection::window::comparison::PeriodSelection;
use culprit_model::{
    Engine, NativeIdentity, Result, UtcInstant,
    changes::{self, ChangeStatus, CompareOptions, Period, PeriodData, PeriodStats, QueryPeriods},
    derived_diagnosis::CollectedQueryPopulation,
    workload::{StatementOrigin, TimelineSource},
};
use culprit_protocol::{
    CollectedWindowInput, PublishedResourceWindow, QueryExecutionPopulation, QueryIdGeneration,
};
use serde::Serialize;
use std::collections::{BTreeMap, btree_map::Entry};

/// Cohort and execution population are separate owner facts. An unqualified
/// history can still show its own rows, but never borrow a neighbouring hour.
#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub(super) struct Group {
    pub source: String,
    pub cohort: NativeIdentity,
    pub identity: Option<NativeIdentity>,
    generation: Option<String>,
    isolated: Option<String>,
}
impl Group {
    pub(super) fn for_row(
        interval: &Interval,
        cohort: &NativeIdentity,
        dimensions: &BTreeMap<String, String>,
    ) -> Result<Self> {
        let history = &interval.description;
        if !history
            .dimensions
            .iter()
            .all(|(key, values)| dimensions.get(key).is_some_and(|v| values.contains(v)))
        {
            return Err(invalid());
        }
        let population = history.population_binding.resolve(dimensions)?;
        let identity = match population {
            QueryExecutionPopulation::Population(id) => Some(id.clone()),
            QueryExecutionPopulation::Unknown | QueryExecutionPopulation::Unpartitioned => None,
        };
        let qualified = !matches!(population, QueryExecutionPopulation::Unknown)
            && !matches!(history.query_ids, QueryIdGeneration::Unknown { .. });
        Ok(Self {
            source: interval.source.clone(),
            cohort: cohort.clone(),
            identity,
            generation: history.query_ids.id().map(str::to_owned),
            isolated: (!qualified).then(|| interval.range.clone()),
        })
    }

    fn population(&self) -> CollectedQueryPopulation {
        match &self.identity {
            Some(identity) => CollectedQueryPopulation::Population {
                identity: identity.clone(),
            },
            None => CollectedQueryPopulation::Unpartitioned,
        }
    }
}

#[derive(Default)]
pub(super) struct Series(BTreeMap<UtcInstant, PeriodStats>);

impl Series {
    pub(super) fn record(&mut self, from: &UtcInstant, totals: &Totals) {
        let measured = PeriodStats::measured(totals.count as f64, totals.duration);
        match self.0.entry(from.clone()) {
            Entry::Vacant(slot) => {
                slot.insert(measured);
            }
            Entry::Occupied(mut slot) => slot.get_mut().add(&measured),
        }
    }

    fn measured(&self, from: &UtcInstant, until: &UtcInstant) -> Option<PeriodStats> {
        self.0
            .range(from..until)
            .map(|(_, stats)| stats.clone())
            .reduce(|mut sum, next| {
                sum.add(&next);
                sum
            })
    }
}

#[derive(Default)]
pub(super) struct History {
    inputs: Vec<CollectedWindowInput>,
    continuous: bool,
    last_end: Option<UtcInstant>,
}

impl History {
    pub(super) fn observe(&mut self, interval: &Interval) -> Result<()> {
        if self.last_end.as_ref() == Some(&interval.until) {
            return Ok(());
        }
        self.continuous = self
            .last_end
            .as_ref()
            .is_none_or(|last| self.continuous && *last == interval.from);
        self.last_end = Some(interval.until.clone());
        self.inputs.push(CollectedWindowInput {
            original: interval.original.without_digests(),
            interval: interval.description.interval.clone(),
            runtime_rows: Some(interval.runtime.try_into().map_err(|_| invalid())?),
            wait_rows: Some(interval.waits.try_into().map_err(|_| invalid())?),
            read_complete: interval.read_complete(),
            queries: Vec::new(),
        });
        Ok(())
    }

    pub(super) fn compare(
        &self,
        engine: &Engine,
        group: &Group,
        queries: &BTreeMap<String, Query>,
        cancel: &CancellationToken,
    ) -> Result<Option<Comparison>> {
        if !self.continuous || group.isolated.is_some() || self.inputs.len() < 2 {
            return Ok(None);
        }
        let observed = PublishedResourceWindow {
            from: self
                .inputs
                .first()
                .ok_or_else(invalid)?
                .interval
                .from
                .clone(),
            until: self
                .inputs
                .last()
                .ok_or_else(invalid)?
                .interval
                .until
                .clone(),
        };
        let Some(selection) = PeriodSelection::select(
            self.inputs.iter(),
            &observed,
            true,
            &group.population(),
            &mut vec![],
        )?
        else {
            return Ok(None);
        };
        let from = UtcInstant::parse(&selection.before.from)?;
        let middle = UtcInstant::parse(&selection.after.from)?;
        let end = UtcInstant::parse(&selection.after.until)?;
        let mut periods = PeriodData {
            source: TimelineSource::NativeIntervals,
            population: group.identity.clone(),
            baseline: Period {
                start: selection.before.from,
                end: selection.before.until,
            },
            recent: Period {
                start: selection.after.from,
                end: selection.after.until,
            },
            baseline_total: PeriodStats::measured(0., 0.),
            recent_total: PeriodStats::measured(0., 0.),
            baseline_coverage: 1.0,
            recent_coverage: Some(1.0),
            ..Default::default()
        };
        for (id, query) in queries {
            check_active(cancel)?;
            let origin = query
                .sql
                .as_ref()
                .map_or(StatementOrigin::Unknown, |s| s.origin);
            if origin.excludes_application_work() {
                continue;
            }
            let baseline = query.series.measured(&from, &middle);
            let recent = query.series.measured(&middle, &end);
            if let Some(stats) = &baseline {
                periods.baseline_total.add(stats);
            }
            if let Some(stats) = &recent {
                periods.recent_total.add(stats);
            }
            // One-sided measurements remain in the workload. Their missing
            // counterpart has no cost from which a delta can be calculated.
            if origin == StatementOrigin::Application && baseline.is_some() && recent.is_some() {
                periods.queries.push(QueryPeriods {
                    query_id: id.clone(),
                    baseline,
                    recent,
                    ..Default::default()
                });
            }
        }
        Ok(Comparison::judge(engine, periods))
    }
}

#[derive(Serialize)]
pub(super) struct Comparison {
    baseline: Period,
    recent: Period,
    queries: Vec<Movement>,
}

#[derive(Serialize)]
struct Movement {
    query_id: String,
    status: ChangeStatus,
    baseline: PeriodStats,
    recent: PeriodStats,
    impact_ms: f64,
}

impl Comparison {
    fn judge(engine: &Engine, data: PeriodData) -> Option<Self> {
        if data.queries.is_empty() {
            return None;
        }
        let compared =
            changes::compare_queries::<()>("", *engine, None, data, &CompareOptions::default());
        let queries: Vec<_> = compared
            .queries
            .into_iter()
            .filter_map(|q| {
                if !matches!(q.status, ChangeStatus::Regressed | ChangeStatus::Improved) {
                    return None;
                }
                Some(Movement {
                    query_id: q.query_id,
                    status: q.status,
                    baseline: q.baseline?,
                    recent: q.recent?,
                    impact_ms: q.impact_ms,
                })
            })
            .collect();
        (!queries.is_empty()).then_some(Self {
            baseline: compared.baseline,
            recent: compared.recent,
            queries,
        })
    }
}

#[cfg(test)]
mod tests;
