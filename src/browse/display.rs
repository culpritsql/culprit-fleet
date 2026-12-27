//! Validate the single display proof from ADX, then discard the private
//! identity before any result is handed to a view or encoded for the client.
use culprit_model::{
    EngineId, REDACTED_PLACEHOLDER, Result, derived_diagnosis::valid_derived_label,
    error_detail::DeliveryProblem, valid_digest,
};
use culprit_protocol::{CollectionTarget, IncidentDatabaseSelector, PublishedResourceSelector};
use culprit_store_adx::{
    client::QueryRequest,
    response::{Column, QueryTable},
};
use serde::Deserialize;
use serde_json::Value;

const COLUMN: &str = "BrowseDisplay";

pub(super) fn include(request: &mut QueryRequest) {
    // Preserve row and byte ceilings as well as workload cursor ordering.
    // Even a long report carries only one copy of the proof.
    request
        .text
        .push_str("\n| serialize BrowseDisplay=iff(row_number() == 1, SelectedDisplay, \"\")");
    request.columns.push(Column {
        column_name: COLUMN.into(),
        column_type: "string".into(),
    });
}

pub(super) fn extract(
    table: &mut QueryTable,
    selector: &PublishedResourceSelector,
) -> Result<Option<String>> {
    let invalid = || DeliveryProblem::Integrity.error();
    if !table
        .columns
        .pop()
        .is_some_and(|c| c.column_name == COLUMN && c.column_type == "string")
    {
        return Err(invalid());
    }
    let mut name = None;
    for (index, row) in table.rows.iter_mut().enumerate() {
        let Some(Value::String(proof)) = row.pop() else {
            return Err(invalid());
        };
        if index == 0 {
            name = verified_name(&proof, selector);
        } else if !proof.is_empty() {
            return Err(invalid());
        }
    }
    Ok(name)
}

// Never serialized or logged. A published name takes precedence over the
// physical name, just as in the native Fleet reader.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DisplayProof {
    name: String,
    target_json: Option<String>,
    resource: String,
    engine: EngineId,
}

fn verified_name(proof: &str, selector: &PublishedResourceSelector) -> Option<String> {
    let DisplayProof {
        name,
        target_json,
        resource,
        engine,
    } = serde_json::from_str(proof).ok()?;
    if !valid_digest(&resource) || engine.as_str().is_empty() {
        return None;
    }
    let target = target_json
        .as_deref()
        .map(serde_json::from_str::<CollectionTarget>)
        .transpose()
        .ok()?;
    let mut label = name.as_str();
    if let Some(target) = &target {
        let database = target.database()?;
        if database.engine != engine
            || IncidentDatabaseSelector::from_route(database).ok()? != selector.database
            || target.telemetry_id().ok()? != resource
        {
            return None;
        }
        if label.is_empty() {
            label = &database.database;
        }
    }
    (valid_derived_label(label)
        && !label.trim().is_empty()
        && label != REDACTED_PLACEHOLDER
        && !valid_digest(label.trim()))
    .then(|| label.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browse::source::columns;
    use culprit_model::DatabaseIdentity;
    use serde_json::json;

    fn fixture() -> (PublishedResourceSelector, Value) {
        let engine = EngineId::from_static("mssql");
        let mut identity =
            DatabaseIdentity::server(engine.clone(), "Orders", "internal.invalid", 1433, None);
        identity.incarnation = Some("748E3BCD-D53F-4F85-9BEF-EFEFB80B744D".into());
        let selector = PublishedResourceSelector {
            namespace_id: "a".repeat(64),
            database: IncidentDatabaseSelector::from_route(&identity).unwrap(),
        };
        let resource = identity.telemetry_id().unwrap();
        let target = CollectionTarget::Database(identity);
        (
            selector,
            json!({"engine":engine, "name":"", "resource":resource, "target_json":serde_json::to_string(&target).unwrap()}),
        )
    }

    #[test]
    fn published_name_wins_then_the_same_physical_owner_can_supply_the_name() {
        let (selector, mut proof) = fixture();
        assert_eq!(
            verified_name(&proof.to_string(), &selector).as_deref(),
            Some("Orders")
        );
        proof["name"] = json!("Orders Europe");
        assert_eq!(
            verified_name(&proof.to_string(), &selector).as_deref(),
            Some("Orders Europe")
        );
        proof["target_json"] = Value::Null;
        assert_eq!(
            verified_name(&proof.to_string(), &selector).as_deref(),
            Some("Orders Europe")
        );
        proof["name"] = json!("");
        assert_eq!(verified_name(&proof.to_string(), &selector), None);
    }

    #[test]
    fn a_foreign_route_engine_or_incarnation_cannot_label_a_window() {
        let (selector, proof) = fixture();
        let mut different_route = selector.clone();
        different_route.database = IncidentDatabaseSelector::from_key(&"b".repeat(64)).unwrap();
        assert_eq!(verified_name(&proof.to_string(), &different_route), None);
        for (field, replacement) in [
            ("resource", json!("c".repeat(64))),
            ("engine", json!("postgres")),
        ] {
            let mut invalid = proof.clone();
            invalid[field] = replacement;
            assert_eq!(verified_name(&invalid.to_string(), &selector), None);
        }
        let mut restored = proof;
        let mut target: Value =
            serde_json::from_str(restored["target_json"].as_str().unwrap()).unwrap();
        let lower = target["identity"]["incarnation"]
            .as_str()
            .unwrap()
            .to_ascii_lowercase();
        target["identity"]["incarnation"] = json!(lower);
        restored["target_json"] = json!(target.to_string());
        assert_eq!(verified_name(&restored.to_string(), &selector), None);
    }

    #[test]
    fn malformed_names_and_identifiers_never_become_labels() {
        let (selector, mut proof) = fixture();
        for rejected in [
            selector.database.key(),
            REDACTED_PLACEHOLDER,
            " ",
            "two\nlines",
            &"x".repeat(1025),
        ] {
            proof["name"] = json!(rejected);
            assert_eq!(verified_name(&proof.to_string(), &selector), None);
        }
        for malformed in ["", "not-json", "{}"] {
            assert_eq!(verified_name(malformed, &selector), None);
        }
    }

    #[test]
    fn proof_is_consumed_before_projection_without_moving_rows_or_continuation() {
        let (selector, proof) = fixture();
        let mut table = QueryTable {
            columns: columns(&[("Kind", "string"), ("Data", "string"), (COLUMN, "string")]),
            rows: vec![
                vec![json!("runtime"), json!("first"), json!(proof.to_string())],
                vec![json!("earlier"), json!("cutoff"), json!("")],
            ],
            response_bytes: 4096,
        };
        let mut duplicate = QueryTable {
            columns: table.columns.clone(),
            rows: vec![table.rows[0].clone(), table.rows[0].clone()],
            response_bytes: 4096,
        };
        assert!(extract(&mut duplicate, &selector).is_err());
        assert_eq!(
            extract(&mut table, &selector).unwrap().as_deref(),
            Some("Orders")
        );
        assert_eq!(table.columns.len(), 2);
        assert_eq!(
            table.rows,
            vec![
                vec![json!("runtime"), json!("first")],
                vec![json!("earlier"), json!("cutoff")]
            ]
        );
    }
}
