//! Decode only the collector's published query bodies. The response has its
//! own wire limit. A second, request-scoped limit bounds inflated SQL bytes.
use super::super::rows::{decode, invalid};
use culprit_evidence::analytical::{
    payloads::{PayloadInventory, PayloadRetention},
    schema::{capture::DefinitionInventory, definitions::QueryDefinition},
};
use culprit_model::{
    Engine, NativeQueryIdentity, Result, plan::DefinitionPayload, sql::statement_body_for_grammar,
    workload::StatementOrigin,
};
use culprit_protocol::QueryHistoryDescription;
use culprit_protocol::{DecodedProjection, TelemetryStream};
use culprit_store_adx::schema::Schema;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::sync::LazyLock;

const MAX_TITLE_CHARS: usize = 180;
const MAX_EXPANDED_SQL_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone)]
pub(super) struct Statement {
    pub native: NativeQueryIdentity,
    pub digest: String,
    pub id: String,
    pub origin: StatementOrigin,
    pub text: String,
    pub label: Option<String>,
    pub cut: bool,
}

#[derive(Default)]
pub(super) struct Statements {
    expanded: usize,
}

#[derive(Deserialize)]
struct Published {
    source: String,
    id: String,
    fields: Vec<Value>,
}

fn schema() -> Result<&'static Schema> {
    static SCHEMA: LazyLock<Result<Schema>> = LazyLock::new(|| {
        Schema::new(
            "CulpritQueryDefinitionsV1",
            QueryDefinition::FIELDS
                .iter()
                .chain(DefinitionInventory::FIELDS)
                .copied(),
        )
    });
    SCHEMA.as_ref().map_err(|_| invalid())
}

// The public header contains the scope ID and the retained history rules.
// The private connection target is absent by design. Runtime binds the exact
// native identity and scoped ID before this statement can label any row.
pub(super) struct Scope<'a> {
    pub id: &'a str,
    pub history: &'a QueryHistoryDescription,
}

impl Statements {
    pub(super) fn project(
        &mut self,
        data: &str,
        scope: Scope<'_>,
        engine: &Engine,
    ) -> Result<Option<Statement>> {
        let row: Published = decode(data)?;
        if row.source != scope.id {
            return Err(invalid());
        }
        let Ok(fields) = schema()?.logical_values(&row.fields) else {
            return Ok(None);
        };
        let retention =
            PayloadRetention::for_stream(TelemetryStream::QueryDefinitions, Some(scope.history));
        Ok(self.restore(&fields, retention, &row.id, engine))
    }

    fn restore(
        &mut self,
        fields: &Map<String, Value>,
        retention: PayloadRetention,
        id: &str,
        engine: &Engine,
    ) -> Option<Statement> {
        let [payload] = fields.get("DefinitionPayloads")?.as_array()?.as_slice() else {
            return None;
        };
        let bytes = usize::try_from(payload.get("bytes")?.as_u64()?).ok()?;
        let expanded = self.expanded.checked_add(bytes)?;
        if expanded > MAX_EXPANDED_SQL_BYTES {
            return None;
        }
        // Charge before decompression, including malformed bodies. An unusable
        // definition leaves the native runtime counters and identity intact.
        self.expanded = expanded;
        let inventory = PayloadInventory::from_row(fields, retention).ok()?;
        let DecodedProjection::Record(definition) = QueryDefinition::decode(&inventory).ok()?
        else {
            return None;
        };
        if !definition.is_valid()
            || definition.identity.query_id != fields.get("NativeQueryId")?.as_str()?
            || definition.id != id
        {
            return None;
        }
        let DefinitionPayload::Available {
            text,
            sha256,
            is_cut,
            ..
        } = definition.sql
        else {
            return None;
        };
        if text.len() != bytes || text.trim().is_empty() {
            return None;
        }
        // Preserve the collector's exact masked text for inspection and copy.
        // Parameter declarations only move out of the way in the list title.
        let body = statement_body_for_grammar(&text, engine.grammar());
        let label = (!body.is_empty() && body != text.trim_start())
            .then(|| body.chars().take(MAX_TITLE_CHARS).collect());
        Some(Statement {
            native: definition.identity,
            digest: sha256.into_string(),
            id: definition.id,
            origin: definition.origin,
            text,
            label,
            cut: is_cut,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use culprit_core::telemetry::{CollectionDescription, SourceObservation};
    use culprit_evidence::analytical::{payloads::PreparedPayloads, schema::ProjectedRow};
    use culprit_model::{TelemetryInterval, identity::DatabaseIdentity};
    use culprit_protocol::{
        DefinitionContentKind, DefinitionReference, IntervalRecording, QueryHistoryDescription,
        QueryHistoryPopulationBinding, QueryIdGeneration, SourcePartition,
        query_definitions::{NativeDefinitionIdentity, QueryDefinition as NativeDefinition},
    };
    use culprit_store_adx::projection::ScalarType;
    use serde_json::json;

    fn engine() -> Engine {
        culprit_portable_roster::builtin_roster()
            .require(&culprit_mssql::ID)
            .unwrap()
    }

    fn source() -> CollectionDescription {
        let mut target =
            DatabaseIdentity::server(culprit_mssql::ID, "shop", "fixture.invalid", 1433, None);
        target.incarnation = Some("fixture-generation".into());
        CollectionDescription::of_read(
            target.into(),
            SourcePartition::Target,
            "native-query-history",
            SourceObservation::QueryHistory(QueryHistoryDescription {
                interval: TelemetryInterval {
                    native_id: "1".into(),
                    from: "2026-01-03T10:00:00Z".into(),
                    until: "2026-01-03T11:00:00Z".into(),
                },
                recording: IntervalRecording::Throughout,
                query_ids: QueryIdGeneration::InTarget,
                acquisition_owner: None,
                population_binding: QueryHistoryPopulationBinding::Unknown,
                population_catalog: None,
                waits: None,
                dimensions: Default::default(),
                native_properties: [(
                    QueryHistoryDescription::DEFINITION_MODE.into(),
                    QueryHistoryDescription::VERSIONED_DEFINITIONS.into(),
                )]
                .into(),
            }),
        )
    }

    // Send a real collector projection through the ADX wire representation.
    fn published(source: &CollectionDescription, sql: DefinitionPayload) -> Value {
        let identity = NativeQueryIdentity {
            query_id: "42".into(),
            qualifiers: [(
                "initial_compile_at".into(),
                "2025-11-12T10:05:00.012000000Z".into(),
            )]
            .into(),
        };
        let definition = NativeDefinition {
            id: identity.definition_id(source).unwrap(),
            identity,
            origin: StatementOrigin::Application,
            monitoring_template_id: None,
            variant_family: None,
            context: Default::default(),
            context_available: false,
            source_text_bytes: None,
            sql,
        };
        let mut row = ProjectedRow::default();
        QueryDefinition::project(&definition, &mut row).unwrap();
        let reference = DefinitionReference {
            kind: DefinitionContentKind::Sql,
            pointer: NativeDefinition::PAYLOAD_POINTER.into(),
            payload: &definition.sql,
        };
        PreparedPayloads::prepare(
            &mut Value::Null,
            [reference].into_iter(),
            PayloadRetention::VersionedQuery,
        )
        .unwrap()
        .append_to(&mut row)
        .unwrap();
        let schema = schema().unwrap();
        let mut fields = schema.project(&row).unwrap();
        for (field, column) in fields.iter_mut().zip(schema.columns()) {
            if column.kind == ScalarType::JsonContainer && !field.is_null() {
                *field = json!(field.to_string());
            }
        }
        json!({"source": source.captured_range().unwrap().scope_id, "id":definition.id, "fields": fields})
    }

    fn read_statement(
        reader: &mut Statements,
        data: &str,
        source: &CollectionDescription,
    ) -> Result<Option<Statement>> {
        let SourceObservation::QueryHistory(history) = &source.observation else {
            panic!()
        };
        reader.project(
            data,
            Scope {
                id: &source.captured_range()?.scope_id,
                history,
            },
            &engine(),
        )
    }

    #[test]
    fn published_text_is_shared_only_across_final_population_rows() {
        use super::super::{
            fixtures::{clock, header, interval, runtime, sample},
            project,
        };
        use tokio_util::sync::CancellationToken;

        let source = source();
        let text = "(@id int) SELECT @id AS [café]  \r\n";
        let mut sql = published(
            &source,
            DefinitionPayload::from_redacted_text(text.into()).with_cut(true),
        );
        let statement = read_statement(&mut Statements::default(), &sql.to_string(), &source)
            .unwrap()
            .unwrap();
        let mut range = interval(10);
        let SourceObservation::QueryHistory(history) = &source.observation else {
            panic!()
        };
        range.description.native_properties = history.native_properties.clone();
        range.source = sql["source"].as_str().unwrap().into();
        range.original.source_scope_id = range.source.clone();
        sql["range"] = json!(range.range);
        let mut row = runtime(3, 5.);
        row.source = range.source.clone();
        row.query = statement.id.clone();
        let native = row.identities.query.as_mut().unwrap();
        native.definition_id = Some(row.query.clone());
        native.native.qualifiers = statement.native.qualifiers;
        let mut rows = vec![
            ("sql".into(), sql.to_string()),
            sample(&range, &row),
            sample(&range, &row),
        ];
        let roster = culprit_portable_roster::builtin_roster();
        let report = |mut rows: Vec<_>, range: &super::super::Interval| {
            rows.push(header(range));
            serde_json::to_value(
                project(
                    rows,
                    &clock(9),
                    &clock(12),
                    &roster,
                    &CancellationToken::new(),
                )
                .unwrap(),
            )
            .unwrap()
        };
        range.runtime = 2;
        let inline = report(rows.clone(), &range);
        assert!(inline.get("statement_texts").is_none());
        let ordinary = &inline["sections"][0];
        assert!(ordinary.get("statement_indexes").is_none());
        assert_eq!(ordinary["queries"][0]["text"], text);
        assert_eq!(ordinary["queries"][0]["executions"], 6.);

        for cohort in ["aborted", "exception"] {
            row.cohort = culprit_model::NativeIdentity::new(cohort);
            rows.push(sample(&range, &row));
        }
        range.runtime = 4;
        let shared = report(rows, &range);
        assert_eq!(shared["partial"], false);
        assert_eq!(
            shared["statement_texts"],
            json!([{"id":row.query, "source":range.source,"text":text}])
        );
        let sections = shared["sections"].as_array().unwrap();
        assert_eq!(sections.len(), 3);
        let mut calls = 0.;
        for section in sections {
            let item = &section["queries"][0];
            assert_eq!(item["id"], row.query);
            assert_eq!(item["text"], "");
            assert_eq!(item["text_is_cut"], true);
            assert_eq!(section["statement_indexes"][&row.query], 0);
            assert_eq!(section["origins"], ordinary["origins"]);
            assert_eq!(section["labels"], ordinary["labels"]);
            calls += item["executions"].as_f64().unwrap();
        }
        assert_eq!(calls, 12.);
    }

    #[test]
    fn wire_columns_follow_the_native_decoder() {
        let query = include_str!("../workload.kql")
            .split_whitespace()
            .collect::<String>();
        let order = schema()
            .unwrap()
            .columns()
            .iter()
            .map(|column| {
                if column.kind == ScalarType::ExactCounter {
                    format!("tostring({})", column.name)
                } else {
                    column.name.clone()
                }
            })
            .collect::<Vec<_>>()
            .join(",");
        assert!(query.contains(&format!("'fields',pack_array({order})")));
    }

    #[test]
    fn a_long_parameter_list_never_replaces_the_label_or_changes_the_collectors_sql() {
        let source = source();
        let parameters = (0..100)
            .map(|id| format!("@p{id} nvarchar(50)"))
            .collect::<Vec<_>>()
            .join(",");
        let title = "UPDATE dbo.Items SET kind = … WHERE id = @p1";
        let sql = format!("({parameters}) /* application */\n{title}");
        let data =
            published(&source, DefinitionPayload::from_redacted_text(sql.clone())).to_string();
        let mut reader = Statements::default();
        let statement = read_statement(&mut reader, &data, &source)
            .unwrap()
            .unwrap();
        assert_eq!(statement.text, sql);
        assert_eq!(
            statement.digest,
            culprit_model::plan::digest(sql.as_bytes())
        );
        assert_eq!(statement.label.as_deref(), Some(title));
        assert!(!statement.cut);
        assert_eq!(reader.expanded, sql.len());
    }

    #[test]
    fn the_request_charges_expanded_bytes_and_keeps_the_collectors_cut_flag() {
        let source = source();
        let text = "SELECT [Order] FROM [Items] WHERE [Name] = …";
        let sql = DefinitionPayload::from_redacted_text(text.into()).with_cut(true);
        let data = published(&source, sql).to_string();
        let mut reader = Statements {
            expanded: MAX_EXPANDED_SQL_BYTES - text.len(),
        };
        let statement = read_statement(&mut reader, &data, &source)
            .unwrap()
            .unwrap();
        assert_eq!(statement.text, text);
        assert!(statement.cut && statement.label.is_none());
        assert!(
            read_statement(&mut reader, &data, &source)
                .unwrap()
                .is_none()
        );
        assert_eq!(reader.expanded, MAX_EXPANDED_SQL_BYTES);
        assert!(
            read_statement(&mut Statements::default(), &data, &source)
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn wrong_source_identity_metadata_or_version_never_returns_sql() {
        let source = source();
        let row = published(
            &source,
            DefinitionPayload::from_redacted_text("SELECT …".into()),
        );
        let mut reader = Statements::default();
        for (column, bad) in [
            ("NativeQueryId", json!("43")),
            (
                "DefinitionId",
                json!(culprit_model::plan::digest(b"foreign")),
            ),
            (
                "SqlPayloadSha256",
                json!(culprit_model::plan::digest(b"other")),
            ),
            ("SqlRedactionVersion", json!(0)),
            ("DefinitionPayloads", json!("[]")),
        ] {
            let mut changed = row.clone();
            let index = schema()
                .unwrap()
                .columns()
                .iter()
                .position(|field| field.name == column)
                .unwrap();
            changed["fields"][index] = bad;
            assert!(
                read_statement(&mut reader, &changed.to_string(), &source)
                    .unwrap()
                    .is_none()
            );
        }
        let mut other = source.clone();
        other.source = "another-history".into();
        assert!(read_statement(&mut reader, &row.to_string(), &other).is_err());
    }

    #[test]
    fn a_damaged_body_costs_budget_and_never_promotes_its_preview() {
        let source = source();
        let text = "SELECT [Id] FROM [Items] WHERE [Kind] = …;\n".repeat(80);
        let mut row = published(&source, DefinitionPayload::from_redacted_text(text.clone()));
        let fields = row["fields"].as_array_mut().unwrap();
        let payloads = fields.last_mut().unwrap();
        let mut inventory: Value = serde_json::from_str(payloads.as_str().unwrap()).unwrap();
        assert_eq!(inventory[0]["preview_truncated"], true);
        inventory[0]["body"]["chunks"][0] = json!("broken");
        *payloads = json!(inventory.to_string());
        let mut reader = Statements::default();
        assert!(
            read_statement(&mut reader, &row.to_string(), &source)
                .unwrap()
                .is_none()
        );
        assert_eq!(reader.expanded, text.len());
    }
}
