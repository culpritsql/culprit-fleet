//! Produce query rows and native links only after aggregating one population.
use super::{
    BTreeMap, CancellationToken, Engine, Group, NativeQueryIdentity, Plan, Population, Query,
    QueryStat, Rc, Result, Section, SharedStatements, StatementOrigin, Totals, UtcInstant,
    check_active, invalid,
};
use culprit_core::{PlanVariant, WaitStat};
use culprit_model::{derived_diagnosis::runtime::MeasurementRules, statement_metrics::RunEnd};

// Only the engine can say how a group's executions ended. An unspecified
// outcome is common in histories that do not distinguish failed executions.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum ExecutionOutcome {
    Normal,
    Failed,
}

impl From<RunEnd> for ExecutionOutcome {
    fn from(outcome: RunEnd) -> Self {
        match outcome {
            RunEnd::Normal => Self::Normal,
            RunEnd::Failed => Self::Failed,
        }
    }
}

impl Population {
    pub(super) fn section(
        self,
        key: Group,
        engine: &Engine,
        shared: &SharedStatements,
        cancel: &CancellationToken,
    ) -> Result<Section> {
        let comparison = self.history.compare(engine, &key, &self.queries, cancel)?;
        let mut queries = Vec::new();
        let mut labels = BTreeMap::new();
        let mut origins = BTreeMap::new();
        let mut statement_indexes = BTreeMap::new();
        for (id, query) in self.queries {
            check_active(cancel)?;
            let index = if let Some(sql) = &query.sql {
                origins.insert(id.clone(), sql.origin);
                if let Some(label) = &sql.label {
                    labels.insert(id.clone(), label.clone());
                }
                shared.index(&key.source, sql)
            } else {
                origins.insert(id.clone(), StatementOrigin::Unknown);
                None
            };
            if let Some(index) = index {
                statement_indexes.insert(id.clone(), index);
            }
            queries.push(query.row(id, &self.plans, index.is_some())?);
        }
        queries.sort_by(|a, b| b.total_time_ms.total_cmp(&a.total_time_ms));
        Ok(Section {
            source: key.source,
            run_end: MeasurementRules::of(engine.spec())
                .run_end(&key.cohort)
                .map(Into::into),
            cohort: key.cohort,
            population: key.identity,
            comparison,
            from: self.from.ok_or_else(invalid)?,
            until: self.until.ok_or_else(invalid)?,
            queries,
            labels,
            statement_indexes,
            origins,
            plan_references: self
                .plans
                .into_iter()
                .map(|(id, plan)| (id, plan.reference))
                .collect(),
        })
    }
}

impl Query {
    fn row(
        self,
        id: String,
        definitions: &BTreeMap<String, Plan>,
        shared: bool,
    ) -> Result<QueryStat> {
        let stat = self.totals.ok_or_else(invalid)?;
        let plans = variants(&id, self.variants, self.native.as_ref(), definitions)?;
        let selected = plans.iter().find(|p| definitions.contains_key(&p.id));
        let waits = self
            .waits
            .into_iter()
            .map(|(category, ms)| WaitStat {
                category,
                wait_type: None,
                mechanism: None,
                wait_ms: Some(ms),
                tasks: None,
            })
            .collect();
        let cut = self.sql.as_ref().is_some_and(|sql| sql.cut);
        let text = match self.sql {
            Some(sql) if !shared => Rc::try_unwrap(sql).map_err(|_| invalid())?.text,
            _ => String::new(),
        };
        Ok(QueryStat {
            native_identity: self.native,
            native_plan_identity: selected.and_then(|p| p.native_identity.clone()),
            id,
            text,
            text_is_cut: cut,
            plan_id: selected.map(|p| p.id.clone()),
            plans,
            waits,
            executions: stat.count as f64,
            total_time_ms: stat.duration,
            mean_time_ms: stat.mean(),
            max_time_ms: stat.max,
            cpu_time_ms: stat.cpu,
            rows: stat.rows,
            logical_reads: stat.logical,
            physical_reads: stat.physical,
            first_seen: stat.first.map(UtcInstant::into_string),
            last_seen: stat.last.map(UtcInstant::into_string),
            statement: None,
            requests: None,
            resolved_write_target: None,
            query_hash: None,
            recompile_on_execution: None,
            parameters: None,
            object_name: None,
            stddev_time_ms: None,
            temporary_work: None,
            variant_family: None,
            plan: None,
            waits_coverage: None,
            trend: None,
            spread: None,
            costs: None,
            rows_affected: None,
            plan_history: None,
        })
    }
}

fn variants(
    id: &str,
    variants: BTreeMap<String, Totals>,
    native: Option<&NativeQueryIdentity>,
    definitions: &BTreeMap<String, Plan>,
) -> Result<Vec<PlanVariant>> {
    let mut plans = Vec::new();
    for (key, t) in variants {
        let plan = definitions.get(&key);
        if let Some(p) = plan
            && (p.query != id || native.is_some_and(|query| &p.native.query != query))
        {
            return Err(invalid());
        }
        plans.push(PlanVariant {
            id: key,
            native_identity: plan.map(|p| p.native.clone()),
            executions: t.count as f64,
            total_time_ms: t.duration,
            mean_time_ms: t.mean(),
            first_seen: t.first.map(UtcInstant::into_string),
            last_seen: t.last.map(UtcInstant::into_string),
            is_forced: t.forced,
            min_time_ms: t.min,
            max_time_ms: t.max,
            stddev_time_ms: None,
            compiled: None,
            cpu_time_ms: t.cpu,
            logical_reads: t.logical,
            page_server_reads: None,
        });
    }
    plans.sort_by(|a, b| b.total_time_ms.total_cmp(&a.total_time_ms));
    Ok(plans)
}
