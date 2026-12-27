//! An allowlist for the catalog browser. The SQL Server owner supplies the
//! display text. Equality witnesses, physical identities and native options
//! never enter a browser row.
use super::{CancellationToken, capture::Capture};
use culprit_model::{
    IndexState, UtcInstant,
    catalog::{ColumnInfo, ForeignKey, IndexStat, TableStat},
};
use culprit_mssql::synthesis::catalog_projection::RetainedCatalog;
use culprit_protocol::{ProjectedCatalogRow as Row, saved_catalog::CatalogUse};
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct Schema {
    observed_at: UtcInstant,
    tables: Vec<Table>,
    indexes: Vec<Index>,
    columns: Vec<Column>,
    foreign_keys: Vec<Reference>,
}

impl Schema {
    pub(super) fn project(
        captures: &[Capture],
        observed_at: UtcInstant,
        cancel: &CancellationToken,
    ) -> Option<Self> {
        let mut schema = Self {
            observed_at,
            tables: Vec::new(),
            indexes: Vec::new(),
            columns: Vec::new(),
            foreign_keys: Vec::new(),
        };
        let mut owner = RetainedCatalog::default();
        for read in captures {
            let facts = read.facts.iter().take_while(|_| !cancel.is_cancelled());
            let projected = owner.project(read.dataset, CatalogUse::Shown, facts.map(Some));
            if cancel.is_cancelled() || !projected.complete {
                return None;
            }
            for (_, row) in projected.rows {
                match row {
                    Row::Table(table) => schema.tables.push(table.row.into()),
                    Row::Index(index) => schema.indexes.push(index.row.into()),
                    Row::Column(column) => schema.columns.push(column.into()),
                    Row::ForeignKey(key) => schema.foreign_keys.push(key.into()),
                    Row::Constraint(_) => (),
                    _ => return None,
                }
            }
        }
        // Four complete empty reads establish an empty catalog. Omitted
        // indexed views alone cannot make the same claim.
        if schema.tables.is_empty()
            && schema.indexes.is_empty()
            && captures.iter().any(|capture| !capture.facts.is_empty())
        {
            return None;
        }
        schema.order();
        Some(schema)
    }

    fn order(&mut self) {
        self.tables
            .sort_by(|a, b| (&a.schema, &a.name).cmp(&(&b.schema, &b.name)));
        self.indexes
            .sort_by(|a, b| (&a.schema, &a.table, &a.name).cmp(&(&b.schema, &b.table, &b.name)));
        self.columns.sort_by(|a, b| {
            (&a.schema, &a.table, a.ordinal).cmp(&(&b.schema, &b.table, b.ordinal))
        });
        self.foreign_keys.sort();
    }
}

#[derive(Serialize)]
struct Table {
    schema: String,
    name: String,
    rows: Option<f64>,
    data_bytes: Option<f64>,
    index_bytes: Option<f64>,
    has_primary_key: bool,
    is_heap: Option<bool>,
    seq_scans: Option<f64>,
    index_scans: Option<f64>,
    dead_rows: Option<f64>,
    forwarded_records: Option<f64>,
    partition_of: Option<String>,
}

impl From<TableStat> for Table {
    fn from(row: TableStat) -> Self {
        Self {
            schema: row.schema,
            name: row.name,
            rows: row.rows,
            data_bytes: row.data_bytes,
            index_bytes: row.index_bytes,
            has_primary_key: row.has_primary_key,
            is_heap: row.is_heap,
            seq_scans: row.seq_scans,
            index_scans: row.index_scans,
            dead_rows: row.dead_rows,
            forwarded_records: row.forwarded_records,
            partition_of: row.partition_of,
        }
    }
}

#[derive(Serialize)]
struct Index {
    schema: String,
    table: String,
    name: String,
    kind: String,
    columns: Vec<String>,
    include: Vec<String>,
    filter: Option<String>,
    is_unique: bool,
    is_primary_key: bool,
    is_exclusion: bool,
    is_clustered: bool,
    is_disabled: bool,
    state: Option<IndexState>,
    maintained: Option<bool>,
    size_bytes: Option<f64>,
    reads: Option<f64>,
    writes: Option<f64>,
    seeks: Option<f64>,
    scans: Option<f64>,
    lookups: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unread_days: Option<f64>,
    partition_of: Option<String>,
}

impl From<IndexStat> for Index {
    fn from(row: IndexStat) -> Self {
        Self {
            schema: row.schema,
            table: row.table,
            name: row.name,
            kind: row.kind,
            columns: row.columns,
            include: row.include,
            filter: row.filter,
            is_unique: row.is_unique,
            is_primary_key: row.is_primary_key,
            is_exclusion: row.is_exclusion,
            is_clustered: row.is_clustered,
            is_disabled: row.is_disabled,
            state: row.state,
            maintained: row.maintained,
            size_bytes: row.size_bytes,
            reads: row.reads,
            writes: row.writes,
            seeks: row.seeks,
            scans: row.scans,
            lookups: row.lookups,
            unread_days: row.unread_days,
            partition_of: row.partition_of,
        }
    }
}

#[derive(Serialize)]
struct Column {
    schema: String,
    table: String,
    name: String,
    data_type: String,
    nullable: bool,
    default: Option<String>,
    generated: bool,
    ordinal: u32,
}

impl From<ColumnInfo> for Column {
    fn from(row: ColumnInfo) -> Self {
        Self {
            schema: row.schema,
            table: row.table,
            name: row.name,
            data_type: row.data_type,
            nullable: row.nullable,
            default: row.default,
            generated: row.generated,
            ordinal: row.ordinal,
        }
    }
}

#[derive(Serialize, PartialEq, Eq, PartialOrd, Ord)]
struct Reference {
    schema: String,
    table: String,
    columns: Vec<String>,
    ref_schema: String,
    ref_table: String,
    ref_columns: Vec<String>,
}

impl From<ForeignKey> for Reference {
    fn from(row: ForeignKey) -> Self {
        Self {
            schema: row.schema,
            table: row.table,
            columns: row.columns,
            ref_schema: row.ref_schema,
            ref_table: row.ref_table,
            ref_columns: row.ref_columns,
        }
    }
}
