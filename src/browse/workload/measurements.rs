//! Combine like-for-like counters within a single source and execution cohort.
//! An absent measurement makes that total unknown, not zero.
use super::{Runtime, invalid};
use culprit_model::{
    Result, UtcInstant, native_counters::MAX_EXACT_COUNT,
    runtime_measurement::RuntimeMetricKey as Key,
};
use std::collections::BTreeSet;

#[derive(Debug, Clone)]
pub(super) struct Totals {
    pub count: u64,
    pub duration: f64,
    pub cpu: Option<f64>,
    pub logical: Option<f64>,
    pub physical: Option<f64>,
    pub rows: Option<f64>,
    pub first: Option<UtcInstant>,
    pub last: Option<UtcInstant>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub forced: Option<bool>,
}

impl Totals {
    pub fn from(row: &Runtime) -> Result<Self> {
        let mut keys = BTreeSet::new();
        if row
            .metrics
            .iter()
            .any(|metric| !metric.is_valid() || !keys.insert(&metric.key))
        {
            return Err(invalid());
        }
        let count = row.count()?;
        let metric = |key| row.metrics.iter().find(|m| m.key == key);
        let duration = metric(Key::Duration).ok_or_else(invalid)?;
        let time = |value| duration.unit.milliseconds(value);
        let total = |key| metric(key)?.average.map(|avg| avg * count as f64);
        let cpu = metric(Key::CpuTime).and_then(|cpu| cpu.unit.milliseconds(cpu.average?));
        let result = Self {
            count,
            duration: time(duration.average.ok_or_else(invalid)?).ok_or_else(invalid)?
                * count as f64,
            cpu: cpu.map(|avg| avg * count as f64),
            logical: total(Key::LogicalReads),
            physical: total(Key::PhysicalReads),
            rows: total(Key::Rows),
            min: duration.minimum.as_ref().and_then(|n| time(n.rounded())),
            max: duration.maximum.as_ref().and_then(|n| time(n.rounded())),
            first: row.first.clone(),
            last: row.last.clone(),
            forced: row.forced,
        };
        result.check()?;
        Ok(result)
    }

    pub fn mean(&self) -> f64 {
        self.duration / self.count as f64
    }

    pub fn include(&mut self, next: &Self) -> Result<()> {
        self.count = self.count.checked_add(next.count).ok_or_else(invalid)?;
        self.duration += next.duration;
        self.cpu = add(self.cpu, next.cpu);
        self.logical = add(self.logical, next.logical);
        self.physical = add(self.physical, next.physical);
        self.rows = add(self.rows, next.rows);
        self.min = self.min.zip(next.min).map(|(a, b)| a.min(b));
        self.max = self.max.zip(next.max).map(|(a, b)| a.max(b));
        if self.forced != next.forced {
            self.forced = None;
        }
        self.first = self
            .first
            .take()
            .zip(next.first.clone())
            .map(|(a, b)| a.min(b));
        self.last = self
            .last
            .take()
            .zip(next.last.clone())
            .map(|(a, b)| a.max(b));
        self.check()
    }

    fn check(&self) -> Result<()> {
        if self.count == 0
            || self.count > MAX_EXACT_COUNT
            || !self.duration.is_finite()
            || [self.cpu, self.logical, self.physical, self.rows]
                .into_iter()
                .flatten()
                .any(|v| !v.is_finite())
        {
            return Err(invalid());
        }
        Ok(())
    }
}
fn add(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    Some(a? + b?)
}

#[cfg(test)]
mod tests {
    use super::super::fixtures::{clock, runtime};
    use super::*;
    use culprit_model::runtime_measurement::{
        MeasurementValue, RuntimeMetric, RuntimeMetricUnit as Unit,
    };

    fn at(hour: u8) -> UtcInstant {
        UtcInstant::parse(&clock(hour)).unwrap()
    }

    #[test]
    fn converts_each_time_unit_before_weighting_by_executions() {
        let mut row = runtime(3, 0.);
        row.first = Some(at(11));
        row.last = Some(at(12));
        row.forced = Some(true);
        let mut duration = RuntimeMetric::average(Key::Duration, Unit::Microseconds, 1_500.);
        duration.minimum = Some(MeasurementValue::count(500));
        duration.maximum = Some(MeasurementValue::count(3_000));
        row.metrics = vec![
            duration,
            RuntimeMetric::average(Key::CpuTime, Unit::Seconds, 0.001),
            RuntimeMetric::average(
                Key::LogicalReads,
                Unit::Pages {
                    bytes_per_page: 8192,
                },
                2.,
            ),
            RuntimeMetric::average(Key::Rows, Unit::Count, 0.),
        ];
        let mut totals = Totals::from(&row).unwrap();
        assert_eq!((totals.min, totals.max), (Some(0.5), Some(3.)));
        assert_eq!(
            (totals.cpu, totals.logical, totals.rows),
            (Some(3.), Some(6.), Some(0.))
        );
        assert!(totals.physical.is_none());

        // Older input can arrive later. It has a different execution count
        // and no CPU or rows measurement, so neither total is known.
        let mut older = runtime(1, 9.5);
        older.first = Some(at(10));
        older.last = Some(at(11));
        older.forced = Some(false);
        older.metrics[0].minimum = Some(MeasurementValue::count(9));
        older.metrics[0].maximum = Some(MeasurementValue::count(10));
        older.metrics.push(RuntimeMetric::average(
            Key::LogicalReads,
            Unit::Pages {
                bytes_per_page: 8192,
            },
            0.,
        ));
        totals.include(&Totals::from(&older).unwrap()).unwrap();
        assert_eq!(
            (totals.count, totals.duration, totals.mean()),
            (4, 14., 3.5)
        );
        assert_eq!((totals.min, totals.max), (Some(0.5), Some(10.)));
        assert_eq!((totals.first, totals.last), (Some(at(10)), Some(at(12))));
        assert_eq!(
            (totals.cpu, totals.logical, totals.rows),
            (None, Some(6.), None)
        );
        assert!(totals.forced.is_none());
    }

    #[test]
    fn measured_zero_is_valid_but_missing_invalid_or_duplicate_metrics_are_not() {
        let mut row = runtime(3, 0.);
        assert_eq!(Totals::from(&row).unwrap().duration, 0.);
        let duration = row.metrics.pop().unwrap();
        assert!(Totals::from(&row).is_err());
        let optional = RuntimeMetric::average(Key::PhysicalReads, Unit::Count, 4.);
        for metrics in [
            vec![RuntimeMetric {
                average: None,
                ..duration.clone()
            }],
            vec![RuntimeMetric {
                unit: Unit::Bytes,
                ..duration.clone()
            }],
            vec![duration.clone(), duration.clone()],
            vec![duration.clone(), optional.clone(), optional.clone()],
            vec![
                duration.clone(),
                RuntimeMetric {
                    average: Some(-1.),
                    ..optional.clone()
                },
            ],
            vec![
                duration,
                RuntimeMetric {
                    average: Some(f64::NAN),
                    ..optional
                },
            ],
        ] {
            row.metrics = metrics;
            assert!(Totals::from(&row).is_err());
        }
    }

    #[test]
    fn rejects_inexact_counts_and_numeric_overflow_in_one_row_or_the_aggregate() {
        for executions in ["0".into(), "1.5".into(), (MAX_EXACT_COUNT + 1).to_string()] {
            let mut row = runtime(1, 1.);
            row.executions = executions;
            assert!(Totals::from(&row).is_err());
        }
        let mut exact = Totals::from(&runtime(MAX_EXACT_COUNT, 1.)).unwrap();
        assert!(
            exact
                .include(&Totals::from(&runtime(1, 1.)).unwrap())
                .is_err()
        );
        assert!(Totals::from(&runtime(2, f64::MAX)).is_err());
        let mut row = runtime(1, 1.);
        row.metrics
            .push(RuntimeMetric::average(Key::Rows, Unit::Count, f64::MAX));
        let one = Totals::from(&row).unwrap();
        let mut total = one.clone();
        assert!(total.include(&one).is_err());
    }
}
