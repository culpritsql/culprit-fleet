use super::*;
use crate::{archives::ArchiveDirectory, config::ArchiveConfig};
use axum::body::to_bytes;
use culprit_model::plan::digest;
use serde_json::{Value, json};

const CUTOFF: &str = "2026-01-03T12:05:00Z";

fn connection() -> WarehouseConnectionRef {
    WarehouseConnectionRef {
        name: "test".into(),
        revision: digest(b"current"),
    }
}

fn selector() -> Value {
    json!({"namespace_id":digest(b"namespace"),"database":digest(b"database")})
}

fn window() -> Value {
    json!({"connection":connection(),"purpose":"resources","request":{
        "resource":selector(),
        "window":{"from":"2026-01-03T11:00:00Z","until":"2026-01-03T12:00:00Z"},
        "as_of":CUTOFF,"view":"compatible-workload","page_rows":1,"after":null
    }})
}

fn parse(body: &Value) -> Result<Window, Failure> {
    Window::parse(&serde_json::to_vec(body).unwrap())
}

#[test]
fn the_screen_selects_only_its_declared_view_and_stays_out_of_the_native_envelope() {
    for (screen, view) in [
        ("incident", "compatible-workload"),
        ("timeline", "compatible-workload"),
        ("resources", "compatible-workload"),
        ("coverage", "compatible-workload"),
        ("schema", "compatible-workload"),
        ("workload", "query-history"),
        ("answers", "published-answers"),
        ("incident-index", "published-answers"),
    ] {
        let mut body = window();
        body["purpose"] = json!(screen);
        body["request"]["view"] = json!(view);
        let parsed = parse(&body).unwrap();
        assert!(parsed.purpose.is_some());
        body.as_object_mut().unwrap().remove("purpose");
        assert_eq!(serde_json::to_value(parsed).unwrap(), body);
        assert!(parse(&body).unwrap().purpose.is_none());
        body["purpose"] = json!(screen);
        body["request"]["view"] = json!(if view == "compatible-workload" {
            "query-history"
        } else {
            "compatible-workload"
        });
        assert_eq!(parse(&body).err(), Some(INVALID), "{screen}");
    }
}

#[test]
fn invalid_selectors_clocks_and_extra_authority_are_rejected_before_projection() {
    for (path, value) in [
        ("/request/resource/namespace_id", json!("invalid")),
        ("/request/resource/database", json!("invalid")),
        ("/request/window/until", json!("2026-01-03T10:00:00Z")),
        ("/request/as_of", json!("not a timestamp")),
        ("/request/page_rows", json!(0)),
        ("/purpose", json!("export")),
    ] {
        let mut body = window();
        *body.pointer_mut(path).unwrap() = value;
        assert_eq!(parse(&body).err(), Some(INVALID), "{path}");
    }
    let mut extra = window();
    extra["resource"] = selector();
    assert_eq!(parse(&extra).err(), Some(INVALID));
}

#[test]
fn an_overview_requires_the_current_connection_and_valid_fleet_selectors() {
    let current = connection();
    let mut body = json!({"connection":current,"request":{"as_of":CUTOFF,"rows":[
        {"selector":selector(),"resource_id":digest(b"resource")}
    ]}});
    let read = |body: &Value| Overview::parse(&serde_json::to_vec(body).unwrap(), &current);
    assert!(read(&body).is_ok());
    for (path, value) in [
        ("/connection/name", json!("another")),
        ("/connection/revision", json!(digest(b"stale"))),
        ("/request/rows/0/selector/namespace_id", json!("invalid")),
        ("/request/rows/0/resource_id", json!("invalid")),
    ] {
        let mut invalid = body.clone();
        *invalid.pointer_mut(path).unwrap() = value;
        assert_eq!(read(&invalid).err(), Some(INVALID), "{path}");
    }
    body["purpose"] = json!("resources");
    assert_eq!(read(&body).err(), Some(INVALID));
}

#[tokio::test]
async fn a_stale_window_reaches_the_native_revision_check_without_losing_its_binding() {
    let directory = ArchiveDirectory::open(&[ArchiveConfig {
        name: connection().name,
        region: None,
        evidence_config: "config/archive.azure.example.json".into(),
    }])
    .unwrap();
    let archive = &directory.archives["test"];
    let mut body = window();
    body["connection"] = json!(archive.reference);
    body["connection"]["revision"] = json!(digest(b"stale"));
    let page = parse(&body).unwrap();
    assert_ne!(page.connection, archive.reference);
    let native = serde_json::to_vec(&page).unwrap();
    let response = archive
        .verified("/api/archive/window", None, &native)
        .await
        .unwrap();
    assert_eq!(response.status, 409);
}

async fn read(
    reports: &Reports,
    operation: &str,
    language: Option<&str>,
    body: &[u8],
    status: u16,
    content_type: &'static str,
    number: u32,
) -> u32 {
    let response = reports
        .read(operation, language, body, || async {
            HttpResponse {
                status,
                content_type,
                body: number.to_string().into_bytes(),
            }
        })
        .await;
    assert_eq!(response.status().as_u16(), status);
    assert_eq!(response.headers()[header::CONTENT_TYPE], content_type);
    let bytes = to_bytes(response.into_body(), 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn only_successful_json_responses_can_satisfy_another_read() {
    let reports = Reports::new();
    let body = serde_json::to_vec(&window()).unwrap();
    for (status, kind) in [(403, JSON), (409, JSON), (503, JSON), (200, "text/plain")] {
        assert_eq!(
            read(&reports, "window", None, &body, status, kind, 0).await,
            0
        );
    }
    assert_eq!(read(&reports, "window", None, &body, 200, JSON, 1).await, 1);
    assert_eq!(read(&reports, "window", None, &body, 200, JSON, 2).await, 1);
}

async fn report(
    reports: &Reports,
    operation: &str,
    language: Option<&str>,
    body: &[u8],
    number: u32,
) -> u32 {
    read(reports, operation, language, body, 200, JSON, number).await
}

#[tokio::test]
async fn reuse_is_scoped_to_the_directory_operation_language_and_exact_request() {
    let reports = Reports::new();
    let original = serde_json::to_vec(&window()).unwrap();
    let lang = Some("en");
    assert_eq!(report(&reports, "window", lang, &original, 1).await, 1);
    assert_eq!(
        report(&Reports::new(), "window", lang, &original, 2).await,
        2
    );
    assert_eq!(report(&reports, "overview", lang, &original, 3).await, 3);
    assert_eq!(
        report(&reports, "window", Some("fr"), &original, 4).await,
        4
    );
    assert_eq!(report(&reports, "window", None, &original, 5).await, 5);
    for (path, value) in [
        ("/connection/name", json!("another")),
        ("/connection/revision", json!(digest(b"replacement"))),
        (
            "/request/resource/namespace_id",
            json!(digest(b"new namespace")),
        ),
        (
            "/request/resource/database",
            json!(digest(b"another database")),
        ),
        ("/request/window/from", json!("2026-01-03T10:00:00Z")),
        ("/request/as_of", json!("2026-01-03T12:06:00Z")),
        ("/purpose", json!("timeline")),
    ] {
        let mut changed = window();
        *changed.pointer_mut(path).unwrap() = value;
        let body = serde_json::to_vec(&changed).unwrap();
        assert_eq!(
            report(&reports, "window", lang, &body, 6).await,
            6,
            "{path}"
        );
    }
    let verified = serde_json::to_vec(&parse(&window()).unwrap()).unwrap();
    assert_eq!(report(&reports, "window", lang, &verified, 7).await, 7);
    assert_eq!(report(&reports, "window", lang, &original, 8).await, 1);
}

#[tokio::test]
async fn downloads_and_oversized_lookups_always_run_their_authorized_loader() {
    let reports = Reports::new();
    let mut body = serde_json::to_vec(&window()).unwrap();
    for operation in ["export", "artifacts"] {
        assert_eq!(report(&reports, operation, None, &body, 1).await, 1);
        assert_eq!(report(&reports, operation, None, &body, 2).await, 2);
    }
    body.resize(MAX_LOOKUP_BYTES + 1, b' ');
    assert_eq!(report(&reports, "window", None, &body, 1).await, 1);
    assert_eq!(report(&reports, "window", None, &body, 2).await, 2);
}

#[test]
fn revision_selection_is_exclusive_to_the_bounded_published_incident_index() {
    let mut body = window();
    body["incident_revision"] = json!(digest(b"earlier"));
    assert!(parse(&body).is_err());
    body["request"]["view"] = json!("published-answers");
    body["purpose"] = json!("incident-index");
    let page = parse(&body).unwrap();
    assert_eq!(
        page.incident_revision.as_deref(),
        body["incident_revision"].as_str()
    );
    assert!(
        serde_json::to_value(page)
            .unwrap()
            .get("incident_revision")
            .is_none()
    );
    body["incident_revision"] = json!("invalid");
    assert!(parse(&body).is_err());
    body["incident_revision"] = Value::Null;
    body["request"]["window"]["from"] = json!("2025-12-30T12:00:00Z");
    assert!(parse(&body).is_err());
}
