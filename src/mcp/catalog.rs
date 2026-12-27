//! The JSON schemas advertised by tools/list.
use culprit_protocol::{
    DEFAULT_WAREHOUSE_WINDOW_PAGE_ROWS, MAX_WAREHOUSE_FLEET_PAGE_ROWS,
    MAX_WAREHOUSE_WINDOW_PAGE_ROWS,
};
use serde_json::{Value, json};

fn page_size(default: u32, maximum: u32) -> Value {
    json!({ "type":"integer", "minimum":1, "maximum":maximum, "default":default })
}

fn digest() -> Value {
    json!({ "type": "string", "pattern": "^[0-9a-f]{64}$" })
}

fn fleet_cursor() -> Value {
    json!({
        "type":"object", "description":"Pass the previous next cursor unchanged, with the original as_of and filters.",
        "properties":{ "selection_key":digest(), "resource_id":digest() },
        "required":["selection_key","resource_id"], "additionalProperties":false
    })
}

fn window_cursor() -> Value {
    json!({
        "type":"object", "description":"Continue published-answers with the previous next cursor and unchanged selection.",
        "properties":{
            "selection_key":digest(),
            "position":{
                "type":"object",
                "properties":{ "resource_id":digest(), "source_id":digest(), "range_id":digest() },
                "required":["resource_id","source_id","range_id"], "additionalProperties":false
            }
        },
        "required":["selection_key","position"], "additionalProperties":false
    })
}

pub(super) fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_archives",
            "description": "List authorized Culprit regional scale units / archives, regions, and your RBAC permissions.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "fleet_overview",
            "description": "Review published database activity, current incidents, high-priority findings and freshness at one archive cutoff.",
            "inputSchema": {
                "type": "object",
                "required": ["archive"],
                "properties": {
                    "archive": { "type": "string", "description": "Archive / scale unit name from list_archives." },
                    "as_of": { "type": "string", "description": "Optional RFC3339 UTC cutoff (defaults to now)." },
                    "attention_only": { "type": "boolean", "description": "Filter to databases with active incidents, high findings, or stale coverage." },
                    "environment": { "type": "string" },
                    "engine": { "type": "string", "enum": ["mssql", "postgres", "mysql", "yugabyte", "sqlite"] },
                    "sort": { "type": "string", "enum": ["attention", "resource"] },
                    "page_rows": page_size(MAX_WAREHOUSE_FLEET_PAGE_ROWS, MAX_WAREHOUSE_FLEET_PAGE_ROWS),
                    "after": fleet_cursor()
                },
                "additionalProperties": false
            }
        },
        {
            "name": "investigate_incident",
            "description": "Inspect root cause, blocking owner, victim SQL, recommended developer action, and verification steps for a database around a UTC timestamp.",
            "inputSchema": {
                "type": "object",
                "required": ["archive", "namespace_id", "database", "around"],
                "properties": {
                    "archive": { "type": "string" },
                    "namespace_id": { "type": "string", "description": "64-hex namespace selector from fleet_overview." },
                    "database": { "type": "string", "description": "64-hex database selector from fleet_overview." },
                    "around": { "type": "string", "description": "RFC3339 UTC timestamp around the incident." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "query_database_window",
            "description": "Read archived Top SQL workload + CPU/Memory/Waits/Blocking/Deadlocks ('compatible-workload') or ranked Schema/Index & Operational findings + Fix SQL ('published-answers') for a UTC time window.",
            "inputSchema": {
                "type": "object",
                "required": ["archive", "namespace_id", "database", "from", "until"],
                "properties": {
                    "archive": { "type": "string" },
                    "namespace_id": { "type": "string" },
                    "database": { "type": "string" },
                    "from": { "type": "string", "description": "RFC3339 UTC start timestamp." },
                    "until": { "type": "string", "description": "RFC3339 UTC end timestamp." },
                    "as_of": { "type": "string", "description": "Optional RFC3339 UTC publication cutoff (defaults to until)." },
                    "view": { "type": "string", "enum": ["compatible-workload", "published-answers"], "default": "compatible-workload" },
                    "page_rows": page_size(DEFAULT_WAREHOUSE_WINDOW_PAGE_ROWS, MAX_WAREHOUSE_WINDOW_PAGE_ROWS),
                    "after": window_cursor()
                },
                "additionalProperties": false
            }
        },
        {
            "name": "diff_execution_plans",
            "description": "Parse and compare two native execution plans (SQL Server Showplan XML, PostgreSQL EXPLAIN JSON/text, MySQL JSON) and explain operator & cost regressions.",
            "inputSchema": {
                "type": "object",
                "required": ["plan_a_text", "plan_b_text"],
                "properties": {
                    "plan_a_text": { "type": "string", "description": "Baseline native execution plan text/XML/JSON." },
                    "plan_b_text": { "type": "string", "description": "Comparison native execution plan text/XML/JSON." },
                    "name_a": { "type": "string" },
                    "name_b": { "type": "string" }
                },
                "additionalProperties": false
            }
        }
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mcp_tool_catalog_exposes_five_typed_tools() {
        let defs = tool_definitions();
        let arr = defs.as_array().expect("tools array");
        assert_eq!(arr.len(), 5);
        let names: Vec<&str> = arr
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        assert_eq!(
            names,
            vec![
                "list_archives",
                "fleet_overview",
                "investigate_incident",
                "query_database_window",
                "diff_execution_plans"
            ]
        );
    }
}
