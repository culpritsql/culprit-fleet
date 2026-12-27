use super::*;
use crate::mcp::catalog::tool_definitions;
use culprit_protocol::MAX_WAREHOUSE_WINDOW_PAGE_ROWS;
use serde_json::json;

const START: &str = "2026-01-19T10:00:00Z";
const END: &str = "2026-01-19T11:00:00Z";

fn window_args() -> Value {
    json!({
        "archive": "west", "namespace_id":"b".repeat(64), "database":"c".repeat(64),
        "from":START, "until":END,
    })
}

fn window_request(args: &Value) -> Result<WarehouseWindowQuery, &'static str> {
    Window::deserialize(args).map_err(|_| "invalid")?.request()
}

fn fleet_request(args: &Value) -> Result<WarehouseFleetRequest, &'static str> {
    Fleet::deserialize(args).map_err(|_| "invalid")?.request()
}

fn assert_page_rows(
    name: &str,
    mut args: Value,
    default: u32,
    maximum: u32,
    parse: impl Fn(&Value) -> Option<u32>,
) {
    let tools = tool_definitions();
    let schema = &tools
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["name"] == name)
        .unwrap()["inputSchema"]["properties"];
    assert_eq!(
        schema["page_rows"],
        json!({
            "type":"integer", "minimum":1, "maximum":maximum, "default":default
        })
    );
    assert_eq!(schema["after"]["additionalProperties"], false);
    assert_eq!(parse(&args), Some(default));
    for n in [1, maximum - 1, maximum] {
        args["page_rows"] = json!(n);
        assert_eq!(parse(&args), Some(n));
    }
    for n in json!([null, false, "1", 1.5, -1, 0, maximum + 1, u64::MAX])
        .as_array()
        .unwrap()
    {
        args["page_rows"] = n.clone();
        assert_eq!(parse(&args), None, "{name} accepted {n}");
    }
}

#[test]
fn fleet_page_rows_match_the_warehouse_default_and_limit() {
    assert_page_rows(
        "fleet_overview",
        json!({"archive":"west"}),
        WarehouseFleetRequest::default().page_rows,
        MAX_WAREHOUSE_FLEET_PAGE_ROWS,
        |v| fleet_request(v).ok().map(|request| request.page_rows),
    );
}

#[test]
fn window_page_rows_match_the_warehouse_default_and_limit() {
    assert_page_rows(
        "query_database_window",
        window_args(),
        DEFAULT_WAREHOUSE_WINDOW_PAGE_ROWS,
        MAX_WAREHOUSE_WINDOW_PAGE_ROWS,
        |v| window_request(v).ok().map(|request| request.page_rows),
    );
}

#[test]
fn fleet_cursor_requires_a_fixed_cutoff_and_preserves_every_filter() {
    let cursor = json!({"selection_key":"a".repeat(64), "resource_id":"b".repeat(64)});
    let mut args = json!({"archive":"west","after":cursor,"sort":"resource","attention_only":true,"environment":"demo"});
    assert!(fleet_request(&args).is_err());
    args["as_of"] = json!(END);
    let request = fleet_request(&args).unwrap();
    assert_eq!(request.as_of, END);
    assert_eq!(json!(request.after), cursor);
    assert_eq!(request.sort, WarehouseFleetSort::Resource);
    assert_eq!(request.filter.environment.as_deref(), Some("demo"));
    assert!(request.filter.attention_only);
    args["after"]["resource_id"] = json!("invalid");
    assert!(fleet_request(&args).is_err());
}

#[test]
fn window_cursor_is_only_for_published_answers_and_never_ignored() {
    let mut args = window_args();
    let initial = window_request(&args).unwrap();
    assert_eq!(initial.view, WarehouseWindowView::CompatibleWorkload);
    assert_eq!(initial.as_of, END);
    let cursor = json!({
        "selection_key":"a".repeat(64),
        "position":{"resource_id":"b".repeat(64), "source_id":"c".repeat(64), "range_id":"d".repeat(64)}
    });
    args["after"] = cursor.clone();
    assert!(window_request(&args).is_err());
    args["view"] = json!("published-answers");
    let request = window_request(&args).unwrap();
    assert_eq!(json!(request.after), cursor);
    args["after"]["position"]["source_id"] = json!("invalid");
    assert!(window_request(&args).is_err());
    args["after"] = Value::Null;
    args["view"] = json!("early-warnings");
    assert!(window_request(&args).is_err());
}
