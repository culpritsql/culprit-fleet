//! Route already-admitted reads. The response cache coalesces identical work
//! before taking a warehouse slot. The initiating HTTP request owns the load.
use super::{
    Archive, ArchiveDirectory,
    dispatch::within_budget,
    operation::{INVALID, Operation},
};
use crate::{
    auth::Failure,
    browse::Browser,
    pages::{self, Window},
};
use axum::response::Response;
use culprit_archive_web::HttpResponse;

enum Read<'a> {
    Overview(&'a Browser, pages::Overview),
    Window(&'a Archive, Box<Window>),
    Native(&'a Archive, &'static str, &'a [u8]),
}

impl<'a> Read<'a> {
    fn prepare(
        archive: &'a Archive,
        operation: Operation,
        body: &'a [u8],
    ) -> Result<Self, Failure> {
        Ok(match operation {
            Operation::Overview => Self::Overview(
                archive.browser.as_ref().ok_or(INVALID)?,
                pages::Overview::parse(body, &archive.reference)?,
            ),
            Operation::Window => Self::Window(archive, Box::new(Window::parse(body)?)),
            Operation::Fleet => Self::Native(archive, "/api/archive/fleet", body),
            Operation::Incident => Self::Native(archive, "/api/archive/incident", body),
            Operation::Artifacts | Operation::Export => {
                Self::Native(archive, "/api/archive/artifacts", body)
            }
        })
    }

    fn projection(&self) -> Option<&Browser> {
        match self {
            Self::Overview(browser, _) => Some(browser),
            Self::Window(archive, page)
                if page.connection == archive.reference && page.purpose.is_some() =>
            {
                archive.browser.as_ref()
            }
            _ => None,
        }
    }

    async fn load(&self, language: Option<&str>) -> HttpResponse {
        match self {
            Self::Overview(browser, page) => browser
                .overview(&page.request)
                .await
                .unwrap_or_else(|_| pages::unavailable()),
            Self::Native(archive, path, body) => archive.post(path, language, body).await,
            Self::Window(archive, page) => {
                if let Some(browser) = self.projection() {
                    match browser.window(page, language).await {
                        Ok(Some(response)) => return response,
                        Ok(None) => (),
                        Err(_) => return pages::unavailable(),
                    }
                }
                // Remove the UI-only purpose before verified archive dispatch.
                let Ok(native) = serde_json::to_vec(page) else {
                    return pages::unavailable();
                };
                archive.post("/api/archive/window", language, &native).await
            }
        }
    }
}

impl ArchiveDirectory {
    pub(super) async fn read(
        &self,
        archive: &Archive,
        operation: Operation,
        language: Option<&str>,
        body: &[u8],
    ) -> Result<Response, Failure> {
        let page = Read::prepare(archive, operation, body)?;
        let load = || archive.with_capacity(page.load(language));
        let work = async {
            // The native reader can run before the first projected read
            // binds a recovery root. Reusing an earlier unbound response
            // would risk assigning it to the new root at the same endpoint.
            let response = if archive
                .browser
                .as_ref()
                .is_some_and(|b| !b.has_open_namespace())
            {
                pages::respond(load().await)
            } else {
                self.reports
                    .read(operation.name(), language, body, load)
                    .await
            };
            // Every cached answer shares this archive's recovery identity.
            // Verify it even on a hit and when it expired during the load.
            if response.status().is_success()
                && !matches!(operation, Operation::Artifacts | Operation::Export)
                && let Some(browser) = &archive.browser
                && browser.confirm_open_namespace().await.is_err()
            {
                return pages::respond(pages::unavailable());
            }
            response
        };
        within_budget(work).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{archives::ArchiveEntry, config::ArchiveConfig};
    use axum::http::StatusCode;
    use serde_json::json;

    fn saturate(archive: &Archive) -> Vec<crate::capacity::Reservation> {
        std::iter::from_fn(|| archive.capacity.try_enter()).collect()
    }

    fn directory() -> ArchiveDirectory {
        ArchiveDirectory::open(&[ArchiveConfig {
            name: "test".into(),
            region: None,
            evidence_config: "config/archive.azure.example.json".into(),
        }])
        .unwrap()
    }

    async fn cache_fleet_page(directory: &ArchiveDirectory) -> Vec<u8> {
        let archive = &directory.archives["test"];
        assert_eq!(
            serde_json::to_value(ArchiveEntry::from(archive)).unwrap(),
            json!({"reference":archive.reference, "projected":true})
        );
        let body = serde_json::to_vec(&json!({"connection":archive.reference})).unwrap();
        let primed = directory
            .reports
            .read("fleet", None, &body, || async {
                HttpResponse {
                    status: 200,
                    content_type: "application/json; charset=utf-8",
                    body: b"{}".to_vec(),
                }
            })
            .await;
        assert!(primed.status().is_success());
        body
    }

    #[tokio::test]
    async fn a_replaced_recovery_root_invalidates_a_warm_native_page() {
        let mut directory = directory();
        let (browser, replace) = Browser::replaceable_store().await;
        directory.archives.get_mut("test").unwrap().browser = Some(browser);
        let body = cache_fleet_page(&directory).await;
        let archive = &directory.archives["test"];
        let read = || directory.read(archive, Operation::Fleet, None, &body);
        assert_eq!(read().await.unwrap().status(), StatusCode::OK);
        replace.await;
        assert_eq!(
            read().await.unwrap().status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[tokio::test]
    async fn an_unbound_archive_cannot_reuse_a_native_response() {
        let directory = directory();
        let body = cache_fleet_page(&directory).await;
        let archive = &directory.archives["test"];
        let _busy = saturate(archive);
        let result = directory
            .read(archive, Operation::Fleet, None, &body)
            .await
            .unwrap();
        assert_eq!(result.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn only_cache_misses_require_a_warehouse_slot() {
        let mut directory = directory();
        let (browser, _) = Browser::replaceable_store().await;
        directory.archives.get_mut("test").unwrap().browser = Some(browser);
        let body = cache_fleet_page(&directory).await;
        let archive = &directory.archives["test"];
        let _busy = saturate(archive);
        let hit = directory
            .read(archive, Operation::Fleet, None, &body)
            .await
            .unwrap();
        assert_eq!(hit.status(), StatusCode::OK);
        let miss = directory
            .read(archive, Operation::Fleet, Some("fr"), &body)
            .await
            .unwrap();
        assert_eq!(miss.status(), StatusCode::SERVICE_UNAVAILABLE);
    }
}
