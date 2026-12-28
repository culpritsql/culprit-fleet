//! Bound SQL Server charts to the selected publication. A receipt proves
//! delivery separately from the native source's claim of coverage.
use super::{
    rows::{decode, invalid},
    workers::check_active,
};
use culprit_core::{
    ResourceSample, WindowResourceCapture, WindowTelemetry, telemetry::ResourceMeasurement,
};
use culprit_evidence::original_projection::wait_intervals::WaitIntervals;
use culprit_model::{
    Counter, MeasurementScope, ResetMarker, Result, UtcInstant, WaitClass, valid_digest,
};
use culprit_protocol::{
    DiagnosticCaptureRef, WarehouseWindowQuery, WindowActivityPoint, WindowNativeClock,
    wait_semantics::WaitCounterObservation,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, btree_map::Entry};
use std::ops::Range;
use tokio_util::sync::CancellationToken;

mod read;
pub(super) use read::read;
mod samples;
#[cfg(test)]
mod tests;

#[derive(Default, Serialize)]
pub(super) struct Signals {
    telemetry: WindowTelemetry,
    coverage: Vec<Coverage>,
    deadlocks: Vec<Deadlock>,
    partial: bool,
    wait_reset_unknown: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
enum Family {
    Activity,
    RetainedSamples,
    RetainedEvents,
    WaitCounters,
}

#[derive(Serialize)]
struct Coverage {
    source: String,
    family: Family,
    captures: usize,
    rows: u64,
    first: UtcInstant,
    last: UtcInstant,
    complete: bool,
}

#[derive(Deserialize)]
struct Capture {
    id: String,
    family: Family,
    source: String,
    original: DiagnosticCaptureRef,
    from: UtcInstant,
    until: UtcInstant,
    collected: UtcInstant,
    rows: u64,
    delivered: bool,
    read_complete: bool,
    history_complete: bool,
    unknown_waits: u64,
    activity: Option<Activity>,
}

impl Capture {
    fn observation(&self) -> WindowNativeClock {
        WindowNativeClock::Observation {
            from: self.from.clone(),
            until: self.until.clone(),
        }
    }

    fn accepts(&self, at: &UtcInstant) -> bool {
        &self.from <= at && at < &self.until
    }
}

#[derive(Clone, Copy, Deserialize, Default, PartialEq)]
struct Activity {
    rows: u64,
    active: u32,
    blocked: u32,
    idle_tx: u32,
    waiting: u32,
    elapsed: Option<u64>,
    waited: Option<u64>,
    age: Option<u64>,
}

#[derive(Deserialize, Serialize, PartialEq)]
struct Deadlock {
    at: UtcInstant,
    processes: u64,
    victims: u64,
    resources: u64,
    #[serde(skip_serializing)]
    position: String,
    #[serde(skip_serializing)]
    ordinal: u32,
}

#[derive(Deserialize)]
struct Measured<T> {
    id: String,
    #[serde(flatten)]
    value: T,
}

type CounterReading = (WaitCounterObservation, WaitClass);

#[derive(Default)]
struct Observations {
    captures: Vec<Capture>,
    samples: BTreeMap<String, Vec<ResourceMeasurement>>,
    waits: BTreeMap<String, Vec<CounterReading>>,
    events: BTreeMap<String, Vec<Deadlock>>,
}

type Points<'a, K, T> = BTreeMap<K, Option<(&'a Capture, T)>>;

// Equal measurements may be returned by overlapping capture windows. A conflict
// is a gap and stays a gap even if another copy of either value arrives later.
fn observe<'a, K: Ord, T: PartialEq>(
    points: &mut Points<'a, K, T>,
    key: K,
    cap: &'a Capture,
    value: T,
) -> bool {
    match points.entry(key) {
        Entry::Vacant(slot) => {
            slot.insert(Some((cap, value)));
            true
        }
        Entry::Occupied(mut slot) => {
            if let Some((previous, point)) = slot.get_mut()
                && previous.id != cap.id
                && *point == value
            {
                if (cap.read_complete, &cap.collected)
                    > (previous.read_complete, &previous.collected)
                {
                    *previous = cap;
                }
                return true;
            }
            slot.insert(None);
            false
        }
    }
}

struct Projection<'a> {
    window: Range<UtcInstant>,
    coverage: BTreeMap<(String, Family), Coverage>,
    sessions: Points<'a, (UtcInstant, UtcInstant), Activity>,
    samples: Points<'a, (UtcInstant, Option<String>), ResourceMeasurement>,
    events: Points<'a, (String, u32), Deadlock>,
    waits: WaitIntervals<'a>,
    signals: Signals,
}

impl<'a> Projection<'a> {
    fn new(window: Range<UtcInstant>) -> Self {
        Self {
            window,
            coverage: BTreeMap::new(),
            sessions: BTreeMap::new(),
            samples: BTreeMap::new(),
            events: BTreeMap::new(),
            waits: WaitIntervals::default(),
            signals: Signals::default(),
        }
    }

    fn record(&mut self, cap: &Capture, count: u64, consistent: bool) -> Result<()> {
        let complete = cap.read_complete && consistent;
        // A healthy ring buffer can return positive events without promising
        // that all earlier graphs survived. This does not invalidate activity.
        self.signals.partial |= !complete;
        let item = self
            .coverage
            .entry((cap.source.clone(), cap.family))
            .or_insert_with(|| Coverage {
                source: cap.source.clone(),
                family: cap.family,
                first: cap.from.clone(),
                last: cap.until.clone(),
                rows: 0,
                captures: 0,
                complete: true,
            });
        item.first = item.first.clone().min(cap.from.clone());
        item.last = item.last.clone().max(cap.until.clone());
        item.captures += 1;
        item.rows = item.rows.checked_add(count).ok_or_else(invalid)?;
        item.complete &= complete && cap.history_complete;
        Ok(())
    }

    fn activity(&mut self, cap: &'a Capture) -> bool {
        let row = cap.activity.unwrap_or_default();
        if [row.active, row.blocked, row.idle_tx]
            .into_iter()
            .any(|n| u64::from(n) > row.rows)
            || row.waiting > row.blocked
        {
            return false;
        }
        // Only a successful empty roster proves zero sessions.
        if (row.rows == 0 && !cap.read_complete) || !self.window.contains(&cap.from) {
            return true;
        }
        observe(
            &mut self.sessions,
            (cap.from.clone(), cap.until.clone()),
            cap,
            row,
        )
    }

    fn resources(
        &mut self,
        cap: &'a Capture,
        values: Vec<ResourceMeasurement>,
        cancel: &CancellationToken,
    ) -> Result<bool> {
        let mut valid = true;
        for value in values {
            check_active(cancel)?;
            let at = UtcInstant::parse(&value.at)?;
            if !cap.accepts(&at) {
                valid = false;
                continue;
            }
            if self.window.contains(&at) {
                valid &= observe(
                    &mut self.samples,
                    (at, value.replica_id.clone()),
                    cap,
                    value,
                );
            }
        }
        Ok(valid)
    }

    fn deadlocks(
        &mut self,
        cap: &'a Capture,
        values: Vec<Deadlock>,
        cancel: &CancellationToken,
    ) -> Result<bool> {
        let mut valid = true;
        for event in values {
            check_active(cancel)?;
            if !cap.accepts(&event.at)
                || !valid_digest(&event.position)
                || event.processes == 0
                || event.victims > event.processes
            {
                valid = false;
                continue;
            }
            if self.window.contains(&event.at) {
                valid &= observe(
                    &mut self.events,
                    (event.position.clone(), event.ordinal),
                    cap,
                    event,
                );
            }
        }
        Ok(valid)
    }

    fn finish(mut self, cancel: &CancellationToken) -> Result<Signals> {
        check_active(cancel)?;
        self.signals.coverage = self.coverage.into_values().collect();
        let telemetry = &mut self.signals.telemetry;
        telemetry.wait_intervals = self.waits.finish(&|| check_active(cancel))?;
        for (cap, row) in self.sessions.into_values().flatten() {
            check_active(cancel)?;
            telemetry.activity.push(WindowActivityPoint {
                original: cap.original.clone(),
                native_clock: cap.observation(),
                read_complete: cap.read_complete,
                active_sessions: row.active,
                blocked_sessions: row.blocked,
                idle_in_transaction_sessions: row.idle_tx,
                waiting_on_lock_sessions: row.waiting,
                max_elapsed_ms: row.elapsed,
                max_transaction_age_ms: row.age,
                max_wait_ms: row.waited,
                blocking: None,
            });
        }
        for (cap, sample) in self.samples.into_values().flatten() {
            check_active(cancel)?;
            let group = telemetry
                .resources
                .last_mut()
                .filter(|last| last.original == cap.original);
            // The archive owns full measurements. Only chart values travel
            // to the browser after the native owner resolves their semantics.
            let mut sample = ResourceSample::from_measurement(sample);
            sample.measurement = None;
            if let Some(group) = group {
                group.samples.push(sample);
            } else {
                telemetry.resources.push(WindowResourceCapture {
                    original: cap.original.clone(),
                    native_clock: WindowNativeClock::Interval {
                        from: cap.from.clone(),
                        until: cap.until.clone(),
                    },
                    read_complete: cap.read_complete,
                    samples: vec![sample],
                });
            }
        }
        self.signals.deadlocks = self
            .events
            .into_values()
            .flatten()
            .map(|(_, event)| event)
            .collect();
        self.signals.deadlocks.sort_by(|a, b| a.at.cmp(&b.at));
        withhold_recovery_digests(telemetry);
        Ok(self.signals)
    }
}

// ADX binds each delivery to its recovery manifest. Only the native reader
// knows the original capture digest. Keep full references until validation,
// wait pairing and sample grouping have all finished.
fn withhold_recovery_digests(telemetry: &mut WindowTelemetry) {
    for point in &mut telemetry.activity {
        point.original = point.original.without_digests();
    }
    for capture in &mut telemetry.resources {
        capture.original = capture.original.without_digests();
    }
    for pair in &mut telemetry.wait_intervals {
        pair.baseline = pair.baseline.without_digests();
        pair.current = pair.current.without_digests();
    }
}

impl Observations {
    fn add(&mut self, kind: &str, data: &str) -> Result<()> {
        match kind {
            "capture" => self.captures.push(decode(data)?),
            "samples" => {
                let row: Measured<samples::Series> = decode(data)?;
                row.value
                    .append_to(self.samples.entry(row.id).or_default())?;
            }
            "wait" => {
                let row: Measured<Wait> = decode(data)?;
                self.waits
                    .entry(row.id)
                    .or_default()
                    .push(row.value.counter()?);
            }
            "deadlock" => {
                let row: Measured<Deadlock> = decode(data)?;
                self.events.entry(row.id).or_default().push(row.value);
            }
            _ => return Err(invalid()),
        }
        Ok(())
    }

    fn count(&self, cap: &Capture) -> Result<u64> {
        Ok(match cap.family {
            Family::RetainedSamples => self.samples.get(&cap.id).map_or(0, Vec::len) as u64,
            Family::Activity => cap.activity.map_or(0, |row| row.rows),
            Family::RetainedEvents => self.events.get(&cap.id).map_or(0, Vec::len) as u64,
            Family::WaitCounters => cap
                .unknown_waits
                .checked_add(self.waits.get(&cap.id).map_or(0, Vec::len) as u64)
                .ok_or_else(invalid)?,
        })
    }

    fn project(
        mut self,
        query: &WarehouseWindowQuery,
        cancel: &CancellationToken,
    ) -> Result<Signals> {
        let cutoff = UtcInstant::parse(&query.as_of)?;
        let from = UtcInstant::parse(&query.window.from)?;
        let until = UtcInstant::parse(&query.window.until)?;
        let mut projection = Projection::new(from..until);
        let mut seen = BTreeSet::new();
        for cap in &self.captures {
            check_active(cancel)?;
            if cap.until < cap.from
                || cap.until > cap.collected
                || cap.collected > cutoff
                || !cap.original.is_valid()
                || !seen.insert(&cap.id)
            {
                return Err(invalid());
            }
            let count = self.count(cap)?;
            let delivered = cap.delivered && count == cap.rows;
            let consistent = match cap.family {
                Family::WaitCounters => {
                    // Missing, failed and unknown-reset snapshots must interrupt
                    // adjacency rather than silently bridge the prior baseline.
                    let usable = delivered && cap.read_complete;
                    projection.signals.wait_reset_unknown |= delivered && cap.unknown_waits > 0;
                    let waits = self
                        .waits
                        .get(&cap.id)
                        .filter(|_| usable)
                        .into_iter()
                        .flatten()
                        .map(|(row, class)| (row, *class));
                    projection.waits.include(
                        cap.original.clone(),
                        &cap.observation(),
                        usable,
                        waits,
                    )?;
                    delivered
                }
                _ if !delivered => false,
                Family::Activity => projection.activity(cap),
                Family::RetainedSamples => projection.resources(
                    cap,
                    self.samples.remove(&cap.id).unwrap_or_default(),
                    cancel,
                )?,
                Family::RetainedEvents => projection.deadlocks(
                    cap,
                    self.events.remove(&cap.id).unwrap_or_default(),
                    cancel,
                )?,
            };
            projection.record(cap, if delivered { count } else { 0 }, consistent)?;
        }
        projection.finish(cancel)
    }
}

#[derive(Deserialize)]
struct Wait {
    source: String,
    wait_type: String,
    scope: MeasurementScope,
    reset_kind: String,
    reset_value: String,
    waiting_tasks_count: Counter,
    wait_time_ms: Counter,
    signal_wait_time_ms: Counter,
    max_wait_time_ms: Counter,
}

impl Wait {
    fn counter(self) -> Result<CounterReading> {
        let rules = &culprit_mssql::activity::waits::RULES;
        let reset = match self.reset_kind.as_str() {
            "at" => ResetMarker::At(self.reset_value),
            "generation" => ResetMarker::Generation(self.reset_value),
            _ => return Err(invalid()),
        };
        let class = rules.class(&self.wait_type).unwrap_or(WaitClass::Other);
        let row = WaitCounterObservation {
            mechanism: rules.mechanism(&self.wait_type),
            source: self.source,
            wait_type: self.wait_type,
            scope: self.scope,
            reset,
            waiting_tasks_count: self.waiting_tasks_count,
            wait_time_ms: self.wait_time_ms,
            signal_wait_time_ms: self.signal_wait_time_ms,
            max_wait_time_ms: self.max_wait_time_ms,
        };
        if !row.is_valid() {
            return Err(invalid());
        }
        Ok((row, class))
    }
}

pub(super) fn project(
    rows: Vec<(String, String)>,
    request: &WarehouseWindowQuery,
    cancel: &CancellationToken,
) -> Result<Option<Signals>> {
    let mut engine = None;
    let mut observations = Observations::default();
    for (kind, data) in rows {
        check_active(cancel)?;
        if kind == "engine" {
            if engine.replace(data).is_some() {
                return Err(invalid());
            }
        } else {
            observations.add(&kind, &data)?;
        }
    }
    check_active(cancel)?;
    match engine.as_deref() {
        Some("mssql") => observations.project(request, cancel).map(Some),
        Some("") => Ok(Some(Signals {
            partial: true,
            ..Signals::default()
        })),
        Some(_) => Ok(None),
        None => Err(invalid()),
    }
}
