//! Recorded Query Store intervals. They are independent of database counters,
//! and of the SQL and plan pages that explain individual statements.
use super::{
    rows::{PublishedRows, decode, invalid},
    workers::check_active,
};
use culprit_model::{
    Result, UtcInstant, WaitClass, native_counters::MAX_EXACT_COUNT,
    runtime_measurement::RuntimeMetricUnit, valid_digest,
};
use culprit_protocol::{
    PublishedResourceWindow, WarehouseWindowQuery,
    wait_semantics::{QueryWaitSemantics, WaitCaptureState, WaitDisposition},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use tokio_util::sync::CancellationToken;

#[cfg(test)]
mod tests;

pub(super) const QUERY: &str = concat!(
    include_str!("workload/intervals.kql"),
    include_str!("history.kql")
);

#[derive(Default, Serialize)]
pub(super) struct QueryTotals {
    intervals: Vec<Interval>,
    incomplete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_interval: Option<PublishedResourceWindow>,
}

#[derive(Serialize)]
struct Interval {
    from: UtcInstant,
    until: UtcInstant,
    runtime: Option<Runtime>,
    waits: Option<Vec<Wait>>,
}

#[derive(Serialize)]
struct Runtime {
    executions: u64,
    duration_ms: f64,
}

#[derive(Serialize)]
struct Wait {
    name: String,
    class: Option<WaitClass>,
    ms: f64,
}

#[derive(Deserialize)]
struct Counter {
    unit: RuntimeMetricUnit,
    total: f64,
    calls: String,
    category: String,
    name: String,
}

#[derive(Deserialize)]
struct Bucket {
    from: UtcInstant,
    until: UtcInstant,
    source: String,
    collected: UtcInstant,
    comparable: bool,
    throughout: bool,
    references: bool,
    meaning: Option<QueryWaitSemantics>,
    runtime: Option<Vec<Counter>>,
    waits: Option<Vec<Counter>>,
}

impl Bucket {
    fn runtime(&self) -> Option<Runtime> {
        let [total] = self.runtime.as_deref()? else {
            return None;
        };
        let executions = total.calls.parse().ok()?;
        if !total.category.is_empty() || !(1..=MAX_EXACT_COUNT).contains(&executions) {
            return None;
        }
        Some(Runtime {
            executions,
            duration_ms: total.unit.milliseconds(total.total)?,
        })
    }

    fn waits(&self) -> Option<Vec<Wait>> {
        let meaning = self.meaning.as_ref()?;
        if !meaning.is_valid() || meaning.capture != WaitCaptureState::Enabled {
            return None;
        }
        let mut categories = BTreeSet::new();
        let mut measured = Vec::new();
        for row in self.waits.as_ref()? {
            let category = meaning.categories.get(&row.category)?;
            if !categories.insert(&row.category)
                || (!row.name.is_empty() && row.name != category.native_name)
            {
                return None;
            }
            let class = match category.disposition {
                WaitDisposition::Analyze(class) => Some(class),
                WaitDisposition::Ignore => continue,
                WaitDisposition::Unknown => None,
            };
            let ms = row.unit.milliseconds(row.total)?;
            measured.push(Wait {
                name: category.native_name.clone(),
                class,
                ms,
            });
        }
        (!measured.is_empty()).then_some(measured)
    }
}

pub(super) fn project(
    rows: PublishedRows,
    query: &WarehouseWindowQuery,
    cancel: &CancellationToken,
) -> Result<QueryTotals> {
    check_active(cancel)?;
    let start = UtcInstant::parse(&query.window.from)?;
    let end = UtcInstant::parse(&query.window.until)?;
    let cutoff = UtcInstant::parse(&query.as_of)?;
    if let [(kind, data)] = rows.as_slice()
        && kind == "latest_interval"
    {
        let hint: PublishedResourceWindow = decode(data)?;
        let bounds = hint.bounds().ok_or_else(invalid)?;
        if bounds.end > start.datetime() || bounds.end > cutoff.datetime() {
            return Err(invalid());
        }
        return Ok(QueryTotals {
            latest_interval: Some(hint),
            ..Default::default()
        });
    }

    let mut buckets = Vec::with_capacity(rows.len());
    for (kind, data) in rows {
        check_active(cancel)?;
        let bucket: Bucket = decode(&data)?;
        if kind != "history"
            || !valid_digest(&bucket.source)
            || bucket.from >= bucket.until
            || bucket.until > bucket.collected
            || bucket.collected > cutoff
            || bucket.until <= start
            || bucket.from >= end
        {
            return Err(invalid());
        }
        buckets.push(bucket);
    }
    buckets.sort_unstable_by_key(|row| row.from.datetime());
    Ok(select(&buckets, &start, &end))
}

// Keep only disjoint, whole intervals. Compare the furthest preceding end,
// since even a wholly nested bucket invalidates both measurements.
fn select(buckets: &[Bucket], start: &UtcInstant, end: &UtcInstant) -> QueryTotals {
    let mut out = QueryTotals::default();
    let mut previous_end = None;
    for (index, row) in buckets.iter().enumerate() {
        let overlaps = previous_end.is_some_and(|until| until > &row.from)
            || buckets
                .get(index + 1)
                .is_some_and(|next| next.from < row.until);
        previous_end = previous_end.max(Some(&row.until));
        if !row.comparable || overlaps {
            out.incomplete = true;
            continue;
        }
        if &row.from < start || &row.until > end {
            if &row.until <= end {
                out.latest_interval = Some(PublishedResourceWindow {
                    from: row.from.to_string(),
                    until: row.until.to_string(),
                });
            }
            continue;
        }
        let runtime = row.runtime();
        let waits = row.waits();
        out.incomplete |=
            !row.throughout || !row.references || runtime.is_none() || waits.is_none();
        if runtime.is_some() || waits.is_some() {
            out.intervals.push(Interval {
                from: row.from.clone(),
                until: row.until.clone(),
                runtime,
                waits,
            });
        }
    }
    if !out.intervals.is_empty() {
        out.latest_interval = None;
    }
    out
}
