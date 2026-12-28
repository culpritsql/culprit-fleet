//! Bounds shared by ADX screens. Ask for one extra row to distinguish a
//! complete page at the limit from a truncated interval.
use super::source::{BrowseQuery, BrowseSource, columns};
use culprit_model::{Result, error_detail::DeliveryProblem};
use culprit_protocol::WarehouseWindowQuery;
use serde::de::DeserializeOwned;
use serde_json::Value;

const MAX_ROWS: usize = 10_000;
const MAX_BYTES: usize = 16 * 1024 * 1024;

pub(super) fn invalid() -> culprit_model::Error {
    DeliveryProblem::Integrity.error()
}

pub(super) type PublishedRows = Vec<(String, String)>;

pub(super) async fn window(
    source: &BrowseSource,
    request: &WarehouseWindowQuery,
    projection: &'static str,
    incident_revision: Option<&str>,
) -> Result<PublishedRows> {
    let table = source
        .query(BrowseQuery {
            selector: Some(&request.resource),
            incident_revision,
            from: &request.window.from,
            until: &request.window.until,
            as_of: &request.as_of,
            projection,
            columns: columns(&[("Kind", "string"), ("Data", "string")]),
            row_limit: MAX_ROWS + 1,
            byte_limit: MAX_BYTES,
        })
        .await?;
    if table.rows.len() > MAX_ROWS {
        return Err(DeliveryProblem::Capacity.error());
    }
    table
        .rows
        .into_iter()
        .map(|row| {
            let [Value::String(kind), Value::String(data)] =
                <[Value; 2]>::try_from(row).map_err(|_| invalid())?
            else {
                return Err(invalid());
            };
            Ok((kind, data))
        })
        .collect()
}

pub(super) fn decode<T: DeserializeOwned>(data: &str) -> Result<T> {
    serde_json::from_str(data).map_err(|_| invalid())
}
