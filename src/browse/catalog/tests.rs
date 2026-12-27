use super::*;
use culprit_model::StateSourceCoverage;
use culprit_protocol::TelemetryStream;
use serde_json::json;

const CLOCK: &str = "2026-02-01T10:00:00Z";
const MODIFIED: &str = "2026-01-03T10:00:00.000";

fn object(id: u32) -> Value {
    json!({"database_id": 7, "object_id": id, "created_without_offset": "2026-01-02T10:00:00.000"})
}

fn table() -> Value {
    let mut temporal = json!({});
    for field in [
        "temporal_type",
        "temporal_type_desc",
        "history_table_id",
        "history_retention_period",
        "history_retention_period_unit",
        "history_retention_period_unit_desc",
    ] {
        temporal[format!("{field}_availability")] = json!("unknown");
        temporal[field] = Value::Null;
    }
    json!({
        "identity": object(9), "schema":"dbo", "name":"Nodes", "modified_without_offset":MODIFIED,
        "has_primary_key":true, "is_heap":false, "size_source":"unavailable", "tracked_by_cdc":null,
        "full_text":{"availability":"unknown"}, "heap_configuration":null,
        "storage_configuration":{"memory_optimized":false, "durability":null, "durability_desc":null},
        "temporal_configuration": temporal, "index_operation":{"availability":"unknown"}
    })
}

fn column() -> Value {
    json!({
        "table":object(9), "schema":"dbo", "table_name":"Nodes", "column_id":1, "name":"Id",
        "table_modified_without_offset": MODIFIED, "user_type_id":56, "system_type_id":56,
        "type_schema":"sys", "type_name":"int", "max_length":4, "precision":10, "scale":0,
        "nullable":false, "identity":true
    })
}

fn index() -> Value {
    json!({
        "parent_kind":"table", "parent_object":object(9), "parent_schema":"dbo", "parent_name":"Nodes",
        "parent_modified_without_offset":MODIFIED, "parent_memory_optimized":false,
        "index_id":1, "name":"pk_nodes", "type_code":1, "native_type":"CLUSTERED",
        "unique":true, "primary_key":true, "disabled":false, "configuration":null,
        "columns":[{"index_column_id":1,"column_id":1,"name":"Id","key_ordinal":1,"descending":false,"included":false}],
        "usage":{"kind":"not-collected"}
    })
}

fn foreign_key() -> Value {
    json!({
        "identity":object(10), "schema":"dbo", "name":"fk_nodes", "modified_without_offset":MODIFIED,
        "parent":object(9), "parent_schema":"dbo", "parent_table":"Nodes",
        "referenced":object(9), "referenced_schema":"dbo", "referenced_table":"Nodes",
        "columns":[{"ordinal":1,"parent_column_id":1,"parent_column":"Id","referenced_column_id":1,"referenced_column":"Id"}],
        "delete_action":"no-action", "update_action":"no-action", "disabled":false,
        "trusted":true, "not_for_replication":false, "system_named":false
    })
}

fn retained_details(fact: &MssqlFact, stream: TelemetryStream, details: Value) -> (String, String) {
    use culprit_evidence::analytical::{
        payloads::{PayloadRetention, PreparedPayloads},
        schema::ProjectedRow,
    };
    use culprit_protocol::DefinitionFields;
    let branch = match stream {
        TelemetryStream::ObjectDefinitions => "fact",
        TelemetryStream::OperationalSamples => "body",
        _ => unreachable!(),
    };
    let path = format!("/record/data/{branch}/data/fact/data");
    let mut document = json!({});
    document["record"]["data"][branch]["data"]["fact"]["data"] = details;
    let mut fields = DefinitionFields::new(&path);
    fact.record_definitions(&mut fields);
    let mut inventory = ProjectedRow::default();
    PreparedPayloads::prepare(
        &mut document,
        fields.into_references().into_iter(),
        PayloadRetention::Preview,
    )
    .unwrap()
    .append_to(&mut inventory)
    .unwrap();
    (
        document.pointer(&path).unwrap().to_string(),
        inventory.get("DefinitionPayloads").unwrap().to_string(),
    )
}

fn rows() -> Vec<Vec<Value>> {
    rows_for(table(), column(), index())
}

fn rows_for(table: Value, column: Value, index: Value) -> Vec<Vec<Value>> {
    let mut rows = Vec::new();
    for (dataset, kind, details) in [
        ("tables", "mssql-table", table),
        ("columns", "mssql-column", column),
        ("indexes", "mssql-index", index),
        ("foreign-keys", "mssql-foreign-key", foreign_key()),
    ] {
        let fact: MssqlFact = serde_json::from_value(json!({"kind":kind,"data":details})).unwrap();
        let (stream, table, key) = match dataset {
            "tables" | "indexes" => (
                TelemetryStream::OperationalSamples,
                "CulpritOperationalV1",
                fact.sample_key(),
            ),
            _ => (
                TelemetryStream::ObjectDefinitions,
                "CulpritObjectsV1",
                fact.definition_key(),
            ),
        };
        let marker = json!({
            "snapshot":{"dataset":dataset,"observed_from":CLOCK,"observed_until":CLOCK,"records":1,
                "sources":[StateSourceCoverage::collected(dataset.into(),1)]},
            "batches":[{"batch_id":"batch","stream":stream,"table":table,"rows":1,"delivery_required":true}],
            "delivered":1
        });
        let (details, payloads) = retained_details(&fact, stream, details);
        let record = json!({
            "FactKind": format!("mssql:{kind}"), "FactKey":key.unwrap(),
            "Details":details, "DetailState":"inline", "DefinitionPayloads":payloads,
            "DetailSha256":culprit_model::plan::digest(details.as_bytes()),
            "NativeSource":dataset, "DefinitionVersion":"v1", "MeasurementScope":"database"
        });
        // ADX does not guarantee that the marker is first.
        rows.push(vec![
            json!(dataset),
            json!(dataset),
            json!("batch"),
            json!(1),
            json!(record.to_string()),
        ]);
        rows.push(vec![
            json!(dataset),
            json!(dataset),
            json!(""),
            json!(0),
            json!(marker.to_string()),
        ]);
    }
    rows
}

fn edit(row: &mut [Value], change: impl FnOnce(&mut Value)) {
    let mut contents: Value = serde_json::from_str(row[4].as_str().unwrap()).unwrap();
    change(&mut contents);
    row[4] = json!(contents.to_string());
}

fn catalog(rows: &[Vec<Value>]) -> Option<Catalog> {
    project(
        rows,
        UtcInstant::parse(CLOCK).unwrap(),
        &CancellationToken::new(),
    )
}

fn shown(rows: &[Vec<Value>]) -> Value {
    serde_json::to_value(catalog(rows).unwrap().schema).unwrap()
}

#[test]
fn owner_projects_the_complete_catalog_without_inventing_usage() {
    let view = shown(&rows());
    assert_eq!(view["tables"][0]["name"], "Nodes");
    assert_eq!(view["columns"][0]["name"], "Id");
    assert_eq!(view["indexes"][0]["columns"], json!(["Id"]));
    assert_eq!(view["indexes"][0].get("reads"), Some(&Value::Null));
    assert_eq!(
        view["foreign_keys"][0],
        json!({
            "schema":"dbo","table":"Nodes","columns":["Id"],
            "ref_schema":"dbo","ref_table":"Nodes","ref_columns":["Id"]
        })
    );
}

#[test]
fn expressions_keep_the_collectors_display_and_never_its_original_or_hashes() {
    use culprit_model::catalog::{CatalogExpression, MAX_CATALOG_EXPRESSION_BYTES};
    use culprit_protocol::saved_catalog::CatalogUse;
    let roster = culprit_portable_roster::builtin_roster();
    let grammar = roster.require(&culprit_mssql::ID).unwrap().grammar();
    let capture = |text: &str| {
        CatalogExpression::sql_for_grammar(text, grammar, MAX_CATALOG_EXPRESSION_BYTES)
    };
    let default = capture("(N'synthetic-private-default')");
    let filter = capture("([Id] = N'synthetic-private-filter')");
    let display = CatalogUse::Shown;
    let shown_default = display.text(&default).unwrap();
    let shown_filter = display.text(&filter).unwrap();
    assert!(shown_default.contains('?'));
    assert!(shown_filter.contains("[Id]"));
    let mut col = column();
    col["identity"] = json!(false);
    col["user_type_id"] = json!(231);
    col["system_type_id"] = json!(231);
    col["type_name"] = json!("nvarchar");
    col["max_length"] = json!(128);
    col["precision"] = json!(0);
    col["default"] = json!(default);
    let mut idx = index();
    idx["index_id"] = json!(2);
    idx["name"] = json!("ix_nodes");
    idx["unique"] = json!(false);
    idx["primary_key"] = json!(false);
    idx["type_code"] = json!(2);
    idx["native_type"] = json!("NONCLUSTERED");
    idx["filter"] = json!(filter);
    idx["reserved_bytes"] = json!("4096");
    idx["usage"] = json!({"kind":"observed","data":{"row_present":true,"user_seeks":"11",
        "user_scans":"5","user_lookups":"3","user_updates":"0","reset":{"kind":"unknown"}}});
    let mut table = table();
    table["estimated_rows"] = json!("10257");
    table["size_source"] = json!("partition-statistics");
    table["data_bytes"] = json!("16384");
    table["index_bytes"] = json!("4096");
    let records = rows_for(table, col, idx);
    let view = shown(&records);
    assert_eq!(view["columns"][0]["default"], shown_default);
    assert_eq!(view["indexes"][0]["filter"], shown_filter);
    assert_eq!(view["tables"][0]["rows"], json!(10257.0));
    assert_eq!(view["tables"][0]["data_bytes"], json!(16384.0));
    assert_eq!(view["indexes"][0]["size_bytes"], json!(4096.0));
    assert_eq!(view["indexes"][0]["reads"], json!(19.0));
    assert_eq!(view["indexes"][0]["writes"], json!(0.0));
    let response = view.to_string();
    for private in [
        "synthetic-private",
        "native_sha256",
        "filter_facts",
        "fingerprint",
        "sha256",
        "object_id",
        "parent_object",
        "definition",
        "configuration",
        "payload",
    ] {
        assert!(!response.contains(private), "{private}");
    }
    for expression in [default, filter] {
        let fingerprint = json!(expression.native_sha256);
        let fingerprint = fingerprint.as_str().unwrap();
        assert!(json!(records).to_string().contains(fingerprint));
        assert!(!response.contains(fingerprint));
    }
}

fn mark_empty(row: &mut [Value]) {
    let source = row[0].as_str().unwrap().to_owned();
    edit(row, |marker| {
        marker["snapshot"]["records"] = json!(0);
        marker["snapshot"]["sources"] = json!([StateSourceCoverage::collected(source, 0)]);
        marker["delivered"] = json!(0);
        marker["batches"] = json!([]);
    });
}

#[test]
fn four_complete_empty_reads_are_an_observed_catalog_without_a_fallback() {
    let mut markers = rows();
    markers.retain(|row| row[3] == json!(0));
    for marker in &mut markers {
        mark_empty(marker);
    }
    let snapshot = Snapshot {
        rows: markers.clone(),
        cutoff: UtcInstant::parse(CLOCK).unwrap(),
    };
    let catalog_page = snapshot
        .project(&CancellationToken::new())
        .unwrap()
        .unwrap();
    let schema = serde_json::to_value(catalog_page.schema).unwrap();
    assert_eq!(
        schema["observed_at"],
        json!(UtcInstant::parse(CLOCK).unwrap())
    );
    for dataset in ["tables", "indexes", "columns", "foreign_keys"] {
        assert_eq!(schema[dataset], json!([]));
    }
    assert!(catalog(&markers[1..]).is_none());
    edit(&mut markers[0], |marker| {
        marker["snapshot"]["sources"] =
            json!([StateSourceCoverage::observed("tables".into(), 0, false)]);
    });
    assert!(catalog(&markers).is_none());
}

#[test]
fn cancellation_does_not_trigger_a_second_catalog_read() {
    let cancel = CancellationToken::new();
    cancel.cancel();
    let snapshot = Snapshot {
        rows: rows(),
        cutoff: UtcInstant::parse(CLOCK).unwrap(),
    };
    let Err(error) = snapshot.project(&cancel) else {
        panic!("expected cancellation")
    };
    assert_eq!(
        error.detail,
        culprit_model::error_detail::CollectionStop::Cancelled
            .error()
            .detail
    );
}

#[test]
fn an_empty_snapshot_needs_positive_evidence() {
    let mut rows = rows();
    rows.remove(6);
    assert!(catalog(&rows).is_none());
    mark_empty(rows.last_mut().unwrap());
    assert!(shown(&rows)["foreign_keys"] == json!([]));
    rows.pop();
    assert!(catalog(&rows).is_none());
}

#[test]
fn a_partial_conflicting_or_misaddressed_delivery_falls_back() {
    let mut partial = rows();
    edit(&mut partial[1], |marker| {
        marker["snapshot"]["sources"] =
            json!([StateSourceCoverage::observed("tables".into(), 1, false)])
    });
    assert!(catalog(&partial).is_none());
    let mut duplicate = rows();
    duplicate.push(duplicate[1].clone());
    assert!(catalog(&duplicate).is_none());
    let mut mismatch = rows();
    edit(&mut mismatch[1], |marker| {
        marker["batches"][0]["rows"] = json!(2)
    });
    assert!(catalog(&mismatch).is_none());
    for (cell, value) in [
        (0, json!("indexes")),
        (1, json!("other")),
        (2, json!("other")),
        (3, json!(2)),
    ] {
        let mut wrong = rows();
        wrong[0][cell] = value;
        assert!(catalog(&wrong).is_none());
    }
}

#[test]
fn unavailable_details_changed_table_generation_and_wrong_keys_are_rejected() {
    let mut original = rows();
    edit(&mut original[0], |fact| {
        fact["DetailState"] = json!("recovery")
    });
    assert!(catalog(&original).is_none());
    let mut changed = rows();
    edit(&mut changed[2], |fact| {
        let mut details = column();
        details["table_modified_without_offset"] = json!("2026-02-01T00:00:00.000");
        let raw = details.to_string();
        fact["Details"] = json!(raw);
        fact["DetailSha256"] = json!(culprit_model::plan::digest(raw.as_bytes()));
    });
    assert!(catalog(&changed).is_none());
    let mut wrong_key = rows();
    edit(&mut wrong_key[4], |fact| {
        fact["FactKey"] = json!("another-key")
    });
    assert!(catalog(&wrong_key).is_none());
    assert!(
        project(
            &rows(),
            UtcInstant::parse("2026-01-01T00:00:00Z").unwrap(),
            &CancellationToken::new()
        )
        .is_none()
    );
}

#[test]
fn requires_the_exact_published_json_without_kusto_datetime_conversion() {
    let mut adjusted = rows();
    edit(&mut adjusted[2], |fact| {
        let raw = fact["Details"].as_str().unwrap();
        fact["Details"] = json!(raw.replace(MODIFIED, &format!("{MODIFIED}Z")));
    });
    assert!(catalog(&adjusted).is_none());
    let mut changed = rows();
    edit(&mut changed[2], |fact| {
        let mut details = column();
        details["nullable"] = json!(true);
        fact["Details"] = json!(details.to_string());
    });
    assert!(catalog(&changed).is_none());
}
