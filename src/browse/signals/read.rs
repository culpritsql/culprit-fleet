//! Avoid planning a full-row comparison across four tables on every page.
//! The normal receipt check detects repeated ordinals. Only that case needs
//! a second read, at the same cutoff, verifying fields absent from this view.
use super::super::{
    rows::{self, PublishedRows},
    source::BrowseSource,
};
use culprit_model::Result;
use culprit_protocol::WarehouseWindowQuery;

const FIRST: &str = concat!(
    include_str!("captures.kql"),
    "let VerifyRetries = true;\nlet UniqueRows = Matching;\n",
    include_str!("../signals.kql")
);

const REPLAY: &str = concat!(
    include_str!("captures.kql"),
    include_str!("replay.kql"),
    include_str!("../signals.kql")
);

pub(in crate::browse) async fn read(
    source: &BrowseSource,
    request: &WarehouseWindowQuery,
) -> Result<PublishedRows> {
    let rows = rows::window(source, request, FIRST, None).await?;
    if matches!(rows.as_slice(), [(kind, data)] if kind == "replay" && data.is_empty()) {
        return rows::window(source, request, REPLAY, None).await;
    }
    Ok(rows)
}
