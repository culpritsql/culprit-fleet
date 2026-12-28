//! Interactive rankings. Each row represents a statement definition within
//! one execution population. Plans remain references until explicitly opened.
mod comparison;
#[cfg(test)]
mod fixtures;
mod measurements;
mod page;
mod section;
mod shared;
mod statements;
#[cfg(test)]
mod tests;

use super::{
    rows::{decode, invalid},
    workers::check_active,
};
use comparison::{Comparison, Group, History, Series};
use culprit_core::QueryStat;
use culprit_model::{
    Engine, EngineId, NativeIdentity, NativePlanIdentity, NativeQueryIdentity, Result, UtcInstant,
    native_counters::MeasurementValue,
    parse_zero_offset,
    runtime_measurement::{
        NativeDefinitionReference, RuntimeMetric, RuntimeMetricUnit, StatementReferences,
    },
    valid_digest,
    workload::StatementOrigin,
};
use culprit_protocol::{
    DiagnosticCaptureRef, DiagnosticEvidenceRef, IntervalRecording, NativeRecordIdentity,
    PublishedResourceWindow, QueryHistoryDescription, TelemetryStream,
    query_definitions::StatementReferencesExt,
};
use measurements::Totals;
use serde::{Deserialize, Serialize};
use shared::{SharedStatements, StatementText};
use statements::{Scope, Statement, Statements};
use std::{
    collections::{BTreeMap, btree_map::Entry},
    rc::Rc,
};
use tokio_util::sync::CancellationToken;

#[derive(Serialize, Default)]
pub(super) struct Rankings {
    sections: Vec<Section>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    statement_texts: Vec<StatementText>,
    partial: bool,
    intervals: usize,
    unranked: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    earlier_until: Option<UtcInstant>,
    oversized: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_interval: Option<PublishedResourceWindow>,
}

#[derive(Serialize)]
struct Section {
    source: String,
    cohort: NativeIdentity,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_end: Option<section::ExecutionOutcome>,
    from: UtcInstant,
    until: UtcInstant,
    queries: Vec<QueryStat>,
    comparison: Option<Comparison>,
    population: Option<NativeIdentity>,
    labels: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    statement_indexes: BTreeMap<String, usize>,
    origins: BTreeMap<String, StatementOrigin>,
    plan_references: BTreeMap<String, DiagnosticEvidenceRef>,
}

#[derive(Deserialize)]
struct Interval {
    range: String,
    interval_id: String,
    source: String,
    engine: EngineId,
    from: UtcInstant,
    until: UtcInstant,
    collected: UtcInstant,
    comparable: bool,
    runtime: usize,
    waits: usize,
    capture: String,
    #[serde(deserialize_with = "decode_history")]
    description: QueryHistoryDescription,
    references: bool,
    original: DiagnosticCaptureRef,
}

impl Interval {
    // Successful delivery preserves what was measured. It cannot prove
    // the source recorded the whole interval or linked every definition.
    fn read_complete(&self) -> bool {
        self.references && self.description.recording == IntervalRecording::Throughout
    }

    fn validate(&self, range: &str, cutoff: &UtcInstant) -> Result<()> {
        let native = &self.description.interval;
        if range != self.range
            || !valid_digest(&self.source)
            || !self.original.is_valid()
            || self.original.source_scope_id != self.source
            || !self.description.is_valid()
            || native.native_id != self.interval_id
            || UtcInstant::parse(&native.from)? != self.from
            || UtcInstant::parse(&native.until)? != self.until
            || self.from >= self.until
            || self.until > self.collected
            || &self.collected > cutoff
        {
            return Err(invalid());
        }
        Ok(())
    }
}

fn decode_history<'de, D: serde::Deserializer<'de>>(
    data: D,
) -> std::result::Result<QueryHistoryDescription, D::Error> {
    #[derive(Deserialize)]
    struct Published {
        observation: Observation,
    }
    #[derive(Deserialize)]
    #[serde(tag = "kind", content = "data", rename_all = "kebab-case")]
    enum Observation {
        QueryHistory(QueryHistoryDescription),
    }
    let Published {
        observation: Observation::QueryHistory(h),
    } = stored_json(data)?;
    Ok(h)
}

fn stored_json<'de, D: serde::Deserializer<'de>, T: serde::de::DeserializeOwned>(
    data: D,
) -> std::result::Result<T, D::Error> {
    serde_json::from_str(&String::deserialize(data)?).map_err(serde::de::Error::custom)
}

#[derive(Deserialize)]
struct Runtime {
    source: String,
    #[serde(deserialize_with = "stored_json")]
    identities: StatementReferences,
    dimensions: BTreeMap<String, String>,
    cohort: NativeIdentity,
    query: String,
    plan: String,
    executions: String,
    first: Option<UtcInstant>,
    last: Option<UtcInstant>,
    forced: Option<bool>,
    metrics: Vec<RuntimeMetric>,
}

impl Runtime {
    fn validate(&self, interval: &Interval) -> Result<()> {
        fn definition(reference: Option<&NativeDefinitionReference>) -> &str {
            reference
                .and_then(|r| r.definition_id.as_deref())
                .unwrap_or_default()
        }

        if self.source != interval.source
            || !self.identities.is_valid()
            || definition(self.identities.query.as_ref()) != self.query
            || definition(self.identities.plan.as_ref()) != self.plan
        {
            return Err(invalid());
        }
        Ok(())
    }

    fn count(&self) -> Result<u64> {
        self.executions.parse().map_err(|_| invalid())
    }
}

#[derive(Deserialize)]
struct Wait {
    dimensions: BTreeMap<String, String>,
    cohort: NativeIdentity,
    query: String,
    unit: RuntimeMetricUnit,
    category: String,
    total: MeasurementValue,
}

#[derive(Clone, Deserialize)]
struct Plan {
    #[serde(deserialize_with = "stored_json")]
    native: NativePlanIdentity,
    id: String,
    query: String,
    reference: DiagnosticEvidenceRef,
}

#[derive(Default)]
struct Read {
    interval: Option<Interval>,
    runtime: Vec<Runtime>,
    waits: Vec<Wait>,
    pending: Vec<String>,
    sql: BTreeMap<String, Rc<Statement>>,
    plans: BTreeMap<String, Plan>,
}

#[derive(Deserialize)]
struct Member {
    range: String,
}

/// ADX numbers rows from one. The native reader indexes each batch from zero.
/// The ADX manifest covers recovery, not the capture. Only the native reader
/// can supply the original digests after checking the exact committed row.
fn archive_reference(mut physical: DiagnosticEvidenceRef) -> Result<DiagnosticEvidenceRef> {
    if !physical.is_valid() {
        return Err(invalid());
    }
    physical.row_ordinal = physical.row_ordinal.checked_sub(1).ok_or_else(invalid)?;
    Ok(physical.without_digests())
}

impl Read {
    fn resolve_statements(
        &mut self,
        interval: &Interval,
        statements: &mut Statements,
        engine: &Engine,
        cancel: &CancellationToken,
    ) -> Result<bool> {
        let mut complete = true;
        for data in self.pending.drain(..) {
            check_active(cancel)?;
            let scope = Scope {
                id: &interval.source,
                history: &interval.description,
            };
            if let Some(def) = statements.project(&data, scope, engine)? {
                if self.sql.insert(def.id.clone(), Rc::new(def)).is_some() {
                    return Err(invalid());
                }
            } else {
                complete = false;
            }
        }
        Ok(complete)
    }

    fn add(&mut self, kind: &str, data: String) -> Result<()> {
        match kind {
            "interval" if self.interval.is_none() => self.interval = Some(decode(&data)?),
            "runtime" => self.runtime.push(decode(&data)?),
            "wait" => self.waits.push(decode(&data)?),
            "sql" => self.pending.push(data),
            "plan" => {
                let mut plan: Plan = decode(&data)?;
                plan.reference = archive_reference(plan.reference)?;
                if !valid_digest(&plan.id)
                    || !plan.native.is_valid()
                    || !plan.reference.can_be_opened()
                    || !plan
                        .reference
                        .is_for_stream(TelemetryStream::PlanDefinitions)
                    || plan.reference.native_key
                        != NativeRecordIdentity::PlanDefinition(plan.id.clone())
                    || self.plans.insert(plan.id.clone(), plan).is_some()
                {
                    return Err(invalid());
                }
            }
            _ => return Err(invalid()),
        }
        Ok(())
    }
}

#[derive(Default)]
struct Query {
    series: Series,
    totals: Option<Totals>,
    variants: BTreeMap<String, Totals>,
    sql: Option<Rc<Statement>>,
    native: Option<NativeQueryIdentity>,
    waits: BTreeMap<String, f64>,
}

#[derive(Default)]
struct Population {
    history: History,
    from: Option<UtcInstant>,
    until: Option<UtcInstant>,
    queries: BTreeMap<String, Query>,
    plans: BTreeMap<String, Plan>,
}

impl Query {
    fn include(
        &mut self,
        interval: &Interval,
        row: &Runtime,
        statement: Option<&Rc<Statement>>,
    ) -> Result<()> {
        let native = row.identities.query_identity().ok_or_else(invalid)?;
        if self.native.as_ref().is_some_and(|prior| prior != &native) {
            return Err(invalid());
        }
        if let Some(def) = statement {
            if def.native != native
                || self.sql.as_ref().is_some_and(|prior| {
                    prior.digest != def.digest
                        || prior.native != def.native
                        || prior.cut != def.cut
                        || prior.origin != def.origin
                })
            {
                return Err(invalid());
            }
            // One definition can have many runtime rows and populations.
            // Retain a shared owner until the final browser row is admitted.
            self.sql.get_or_insert_with(|| Rc::clone(def));
        }
        self.native = Some(native);
        let totals = Totals::from(row)?;
        if let Some(known) = &mut self.totals {
            known.include(&totals)?;
        } else {
            self.totals = Some(totals.clone());
        }
        self.series.record(&interval.from, &totals);
        if !row.plan.is_empty() {
            if !valid_digest(&row.plan) {
                return Err(invalid());
            }
            match self.variants.entry(row.plan.clone()) {
                Entry::Vacant(slot) => {
                    slot.insert(totals);
                }
                Entry::Occupied(mut slot) => slot.get_mut().include(&totals)?,
            }
        }
        Ok(())
    }
}

impl Population {
    fn include(&mut self, interval: &Interval, row: &Runtime, read: &Read) -> Result<()> {
        self.history.observe(interval)?;
        self.from = Some(
            self.from
                .take()
                .map_or_else(|| interval.from.clone(), |t| t.min(interval.from.clone())),
        );
        self.until = Some(
            self.until
                .take()
                .map_or_else(|| interval.until.clone(), |t| t.max(interval.until.clone())),
        );
        self.queries.entry(row.query.clone()).or_default().include(
            interval,
            row,
            read.sql.get(&row.query),
        )?;
        if let Some(plan) = read.plans.get(&row.plan) {
            if plan.query != row.query
                || plan.reference.source_scope_id != interval.source
                || row.identities.plan_identity().as_ref() != Some(&plan.native)
                || plan.reference.capture != interval.original.capture
            {
                return Err(invalid());
            }
            if let Some(prior) = self.plans.get(&row.plan)
                && (prior.native != plan.native || prior.query != plan.query)
            {
                return Err(invalid());
            }
            self.plans.insert(row.plan.clone(), plan.clone());
        }
        Ok(())
    }

    fn wait(&mut self, wait: Wait) -> Result<()> {
        let Some(query) = self.queries.get_mut(&wait.query) else {
            return Ok(());
        };
        if !wait.total.is_valid() {
            return Err(invalid());
        }
        let value = wait
            .unit
            .milliseconds(wait.total.rounded())
            .ok_or_else(invalid)?;
        let total = query.waits.entry(wait.category).or_default();
        *total += value;
        if !total.is_finite() {
            return Err(invalid());
        }
        Ok(())
    }
}

impl Rankings {
    fn select(
        &mut self,
        reads: BTreeMap<String, Read>,
        cutoff: &UtcInstant,
        cancel: &CancellationToken,
    ) -> Result<Vec<(Interval, Read)>> {
        let mut selected = Vec::new();
        for (range, mut read) in reads {
            check_active(cancel)?;
            let interval = read.interval.take().ok_or_else(invalid)?;
            if !interval.comparable || read.runtime.len() != interval.runtime {
                self.partial = true;
                continue;
            }
            interval.validate(&range, cutoff)?;
            self.partial |= !interval.read_complete();
            if read.waits.len() != interval.waits || interval.capture != "enabled" {
                self.partial |= interval.waits > 0;
                read.waits.clear();
            }
            selected.push((interval, read));
        }
        selected.sort_by(|(a, _), (b, _)| {
            (&a.source, &a.from, &a.collected).cmp(&(&b.source, &b.from, &b.collected))
        });
        for pair in selected.windows(2) {
            let (a, b) = (&pair[0].0, &pair[1].0);
            if a.source == b.source && a.until > b.from {
                return Err(invalid());
            }
        }
        Ok(selected)
    }

    fn collect(
        &mut self,
        interval: &Interval,
        read: Read,
        populations: &mut BTreeMap<Group, Population>,
        cancel: &CancellationToken,
    ) -> Result<()> {
        self.intervals += 1;
        for row in &read.runtime {
            check_active(cancel)?;
            row.validate(interval)?;
            if !valid_digest(&row.query) || !row.cohort.is_valid() {
                self.unranked = self
                    .unranked
                    .checked_add(row.count()?)
                    .ok_or_else(invalid)?;
                continue;
            }
            populations
                .entry(Group::for_row(interval, &row.cohort, &row.dimensions)?)
                .or_default()
                .include(interval, row, &read)?;
        }
        for wait in read.waits {
            check_active(cancel)?;
            let group = Group::for_row(interval, &wait.cohort, &wait.dimensions)?;
            if let Some(population) = populations.get_mut(&group) {
                population.wait(wait)?;
            }
        }
        Ok(())
    }
}

pub(super) fn project(
    rows: Vec<(String, String)>,
    from: &str,
    as_of: &str,
    roster: &culprit_model::Roster,
    cancel: &CancellationToken,
) -> Result<Rankings> {
    check_active(cancel)?;
    // A prior interval is a standalone navigation hint, never a data page.
    // Page::admit rejects a mixed response, even if the overlap is partial.
    if let [(kind, data)] = rows.as_slice()
        && kind == "latest_interval"
    {
        let latest: PublishedResourceWindow = decode(data)?;
        let bounds = latest.bounds().ok_or_else(invalid)?;
        if bounds.end > parse_zero_offset(from)? || bounds.end > parse_zero_offset(as_of)? {
            return Err(invalid());
        }
        return Ok(Rankings {
            latest_interval: Some(latest),
            ..Default::default()
        });
    }

    let page = page::Page::admit(rows, cancel)?;
    let mut out = Rankings {
        earlier_until: page.earlier_until,
        oversized: page.oversized,
        partial: page.oversized,
        ..Default::default()
    };
    let selected = out.select(page.reads, &UtcInstant::parse(as_of)?, cancel)?;
    let mut populations = BTreeMap::<Group, Population>::new();
    let Some((head, _)) = selected.first() else {
        return Ok(out);
    };
    let engine = roster.require(&head.engine).map_err(|_| invalid())?;
    let mut statements = Statements::default();
    for (interval, mut read) in selected {
        check_active(cancel)?;
        if interval.engine != engine.id() {
            return Err(invalid());
        }
        if !read.resolve_statements(&interval, &mut statements, &engine, cancel)? {
            out.partial = true;
        }
        out.collect(&interval, read, &mut populations, cancel)?;
    }
    let shared = SharedStatements::for_populations(&populations, cancel)?;
    for (key, population) in populations {
        check_active(cancel)?;
        let section = population.section(key, &engine, &shared, cancel)?;
        if !section.queries.is_empty() {
            out.sections.push(section);
        }
    }
    out.statement_texts = shared.texts;
    Ok(out)
}
