//! Expand a compact ADX response only as far as the native validator. No
//! metric positions, database scopes or chart policies are inferred here.
use super::{ResourceMeasurement, Result, invalid};
use culprit_core::telemetry::NativeResourceReplicaRole;
use culprit_model::resources::{DataIoAccounting, ResourceMetricSample};
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct Series {
    data_io_accounting: DataIoAccounting,
    replica_id: Option<String>,
    replica_role: Option<NativeResourceReplicaRole>,
    metrics: Vec<ResourceMetricSample>,
    points: Vec<Point>,
}

#[derive(Deserialize)]
struct Point {
    at: String,
    values: Vec<Option<f64>>,
}

impl Series {
    pub(super) fn append_to(self, rows: &mut Vec<ResourceMeasurement>) -> Result<()> {
        if self.points.is_empty() || self.metrics.iter().any(|metric| metric.value.is_some()) {
            return Err(invalid());
        }
        for point in self.points {
            if point.values.len() != self.metrics.len() {
                return Err(invalid());
            }
            let mut metrics = self.metrics.clone();
            for (metric, value) in metrics.iter_mut().zip(point.values) {
                metric.value = value;
            }
            let measurement = ResourceMeasurement {
                data_io_accounting: self.data_io_accounting,
                at: point.at,
                replica_id: self.replica_id.clone(),
                replica_role: self.replica_role,
                metrics,
            };
            if !measurement.is_valid() {
                return Err(invalid());
            }
            rows.push(measurement);
        }
        Ok(())
    }
}
