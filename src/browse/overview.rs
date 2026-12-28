//! One optional, page-sized projection for the authenticated directory.
//! Resource samples and current episode states have independent coverage.
#[cfg(test)]
mod tests;

use super::source::{BrowseQuery, BrowseSource, columns};
use culprit_core::{ResourceSample, telemetry::NativeResourceReplicaRole};
use culprit_evidence::analytical::schema::samples::Resource;
use culprit_model::{
    MeasurementScope, Result, UtcInstant, error_detail::DeliveryProblem, parse_zero_offset,
    valid_digest,
};
use culprit_protocol::{
    DEFAULT_WAREHOUSE_FLEET_MAX_AGE_SECONDS, MAX_WAREHOUSE_FLEET_PAGE_ROWS,
    PublishedResourceSelector, SampleHistoryDescription, SampleHistoryHeader,
    WarehouseFleetRowTelemetry,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

const SAMPLE_LIMIT: usize = 12;
const RESPONSE_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub as_of: String,
    pub rows: Vec<Target>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Target {
    pub selector: PublishedResourceSelector,
    pub resource_id: String,
}

#[derive(Serialize)]
pub(super) struct Reading {
    selector: PublishedResourceSelector,
    resource_id: String,
    #[serde(flatten)]
    measurement: Option<Measurement>,
    episodes: Option<Episodes>,
}

#[derive(Serialize)]
struct Measurement {
    at: UtcInstant,
    telemetry: WarehouseFleetRowTelemetry,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Episodes {
    active: u32,
    uncertain: u32,
    complete: bool,
}

impl Request {
    pub(crate) fn validate(&self) -> Result<()> {
        parse_zero_offset(&self.as_of)?;
        if self.rows.is_empty() || self.rows.len() > MAX_WAREHOUSE_FLEET_PAGE_ROWS as usize {
            return Err(DeliveryProblem::InvalidContract.error());
        }
        let mut resources = BTreeSet::new();
        for row in &self.rows {
            row.selector.validate()?;
            if row.selector.namespace_id != self.rows[0].selector.namespace_id
                || !valid_digest(&row.resource_id)
                || !resources.insert(&row.resource_id)
            {
                return Err(DeliveryProblem::InvalidContract.error());
            }
        }
        Ok(())
    }
}

struct Bounds {
    since: UtcInstant,
    cutoff: UtcInstant,
}

impl Bounds {
    fn new(as_of: &str) -> Result<Self> {
        let cutoff = UtcInstant::parse(as_of)?;
        let lookback = chrono::Duration::seconds(DEFAULT_WAREHOUSE_FLEET_MAX_AGE_SECONDS.into());
        let since = cutoff
            .datetime()
            .checked_sub_signed(lookback)
            .ok_or_else(|| DeliveryProblem::InvalidContract.error())?;
        Ok(Self {
            since: UtcInstant::from_datetime(since)?,
            cutoff,
        })
    }
}

pub(super) async fn read(source: &BrowseSource, request: &Request) -> Result<Vec<Reading>> {
    request.validate()?;
    let bounds = Bounds::new(&request.as_of)?;
    let from = bounds.since.canonical();
    let query = BrowseQuery {
        incident_revision: None,
        selector: None,
        from: &from,
        until: &request.as_of,
        as_of: &request.as_of,
        projection: concat!(
            include_str!("incidents/revisions.kql"),
            "\n",
            include_str!("overview.kql")
        ),
        columns: columns(&[
            ("DatabaseSelector", "string"),
            ("ResourceId", "string"),
            ("Collected", "string"),
            ("Header", "string"),
            ("Samples", "string"),
            ("Episodes", "string"),
        ]),
        row_limit: request.rows.len(),
        byte_limit: RESPONSE_LIMIT,
    };
    let selectors: Vec<_> = request.rows.iter().map(|row| &row.selector).collect();
    let table = source.query_fleet(query, &selectors).await?;
    Ok(request
        .rows
        .iter()
        .filter_map(|row| row.reading(&table.rows, &bounds))
        .collect())
}

impl Target {
    fn reading(&self, rows: &[Vec<Value>], bounds: &Bounds) -> Option<Reading> {
        // A selector survives restoring or replacing the database. Only the
        // current, unambiguous resource on the same fleet page may be painted.
        let mut matching = rows.iter().filter(|row| {
            row.first().and_then(Value::as_str) == Some(self.selector.database.key())
        });
        let [_, owner, collected, header, samples, episodes] = matching.next()?.as_slice() else {
            return None;
        };
        if matching.next().is_some() || owner.as_str()? != self.resource_id {
            return None;
        }
        let measurement = measured(collected, header, samples, bounds)
            .map(|(at, telemetry)| Measurement { at, telemetry });
        let episodes = episodes
            .as_str()
            .and_then(|json| serde_json::from_str(json).ok());
        (episodes.is_some() || measurement.is_some()).then(|| Reading {
            selector: self.selector.clone(),
            resource_id: self.resource_id.clone(),
            measurement,
            episodes,
        })
    }
}

fn measured(
    collected: &Value,
    header: &Value,
    samples: &Value,
    bounds: &Bounds,
) -> Option<(UtcInstant, WarehouseFleetRowTelemetry)> {
    let collected = UtcInstant::parse(collected.as_str()?).ok()?;
    let history: SampleHistoryDescription = serde_json::from_str(header.as_str()?).ok()?;
    if !history.covers_request()
        || collected > bounds.cutoff
        || UtcInstant::parse(&history.observed_at).ok()? > collected
    {
        return None;
    }
    let raw: Vec<Map<String, Value>> = serde_json::from_str(samples.as_str()?).ok()?;
    if raw.len() > SAMPLE_LIMIT || raw.len() > history.expected_samples as usize {
        return None;
    }
    let period = history.nominal_period_ms;
    let header = SampleHistoryHeader::Retained(history);
    let mut points = raw
        .iter()
        .map(|row| Point::decode(row, &header, bounds))
        .collect::<Option<Vec<_>>>()?;
    points.sort_by(|a, b| b.at.cmp(&a.at));
    if points.windows(2).any(|pair| pair[0].at == pair[1].at) {
        return None;
    }
    let latest = points.first()?;
    let sample = &latest.sample;
    if [
        sample.cpu_pct,
        sample.memory_pct,
        sample.data_io_pct,
        sample.workers_pct,
    ]
    .iter()
    .all(Option::is_none)
    {
        return None;
    }
    Some((
        latest.at.clone(),
        WarehouseFleetRowTelemetry {
            cpu_pct: sample.cpu_pct,
            memory_pct: sample.memory_pct,
            data_io_pct: sample.data_io_pct,
            workers_pct: sample.workers_pct,
            cpu_sparkline: cpu_history(&points, period),
            ..Default::default()
        },
    ))
}

struct Point {
    at: UtcInstant,
    sample: ResourceSample,
}

impl Point {
    fn decode(
        row: &Map<String, Value>,
        header: &SampleHistoryHeader,
        bounds: &Bounds,
    ) -> Option<Self> {
        let (measurement, _) =
            Resource::decode::<NativeResourceReplicaRole, ()>(row, MeasurementScope::Database)
                .ok()?;
        let at = UtcInstant::parse(&measurement.at).ok()?;
        if !measurement.is_valid()
            || !header.accepts_sample(&measurement.at)
            || at < bounds.since
            || at > bounds.cutoff
        {
            return None;
        }
        Some(Self {
            at,
            sample: ResourceSample::from_measurement(measurement),
        })
    }

    fn member(&self) -> Option<(&Option<String>, &Option<NativeResourceReplicaRole>)> {
        self.sample
            .measurement
            .as_ref()
            .map(|row| (&row.replica_id, &row.replica_role))
    }
}

// Keep only the consecutive measured CPU tail. A missing value, a changed
// replica or a gap of two nominal periods breaks the line.
fn cpu_history(newest_first: &[Point], period_ms: Option<u32>) -> Vec<f64> {
    let Some(period) = period_ms else {
        return Vec::new();
    };
    let mut previous: Option<&Point> = None;
    let mut values = Vec::new();
    for point in newest_first {
        if let Some(newer) = previous
            && (newer.member() != point.member()
                || newer.at.millis() - point.at.millis() >= 2 * i64::from(period))
        {
            break;
        }
        let Some(cpu) = point.sample.cpu_pct else {
            break;
        };
        values.push(cpu);
        previous = Some(point);
    }
    if values.len() < 2 {
        return Vec::new();
    }
    values.reverse();
    values
}
