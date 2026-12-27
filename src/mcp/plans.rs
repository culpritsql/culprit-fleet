//! Preserve the native plan wire format. Parsing the result into a generic
//! JSON tree here would duplicate large plans and risk numeric conversions.
use super::{Access, Archive, WebState, call};
use serde::{Deserialize, Serialize};
use serde_json::{Value, value::RawValue};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Comparison<'a> {
    plan_a_text: &'a str,
    plan_b_text: &'a str,
    name_a: Option<&'a str>,
    name_b: Option<&'a str>,
}

#[derive(Serialize)]
struct Plan<'a> {
    text: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Pair<'a> {
    a: Box<RawValue>,
    b: Box<RawValue>,
    name_a: &'a str,
    name_b: &'a str,
}

async fn parse(archive: &Archive, text: &str) -> Result<Box<RawValue>, String> {
    let body = call(archive, "/api/plans/parse", &Plan { text }).await?;
    RawValue::from_string(body).map_err(|_| "Could not decode the parsed plan.".into())
}

pub(super) async fn compare(
    state: &WebState,
    access: &Access,
    args: &Value,
) -> Result<String, String> {
    let archive = state
        .plan_reader(access)
        .map_err(|_| "Access denied to plan comparison.")?;
    let input =
        Comparison::deserialize(args).map_err(|_| "Invalid diff_execution_plans arguments.")?;
    let pair = Pair {
        a: parse(archive, input.plan_a_text).await?,
        b: parse(archive, input.plan_b_text).await?,
        name_a: input.name_a.unwrap_or("Baseline plan"),
        name_b: input.name_b.unwrap_or("Comparison plan"),
    };
    call(archive, "/api/plans/diff", &pair).await
}
