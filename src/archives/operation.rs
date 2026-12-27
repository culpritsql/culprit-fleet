//! Admission is shared by verified and projected reads. Nothing below this
//! boundary can choose a different database, principal or export privilege.
use super::{Archive, WebState};
use crate::{
    access::{Access, ArchiveAccess},
    auth::Failure,
};
use axum::http::StatusCode;
use culprit_protocol::{PublishedResourceSelector, WarehouseConnectionRef};
use serde::Deserialize;

pub(super) const DENIED: Failure = (
    StatusCode::FORBIDDEN,
    "You do not have access to this archive or resource.",
);
pub(super) const INVALID: Failure = (StatusCode::BAD_REQUEST, "Invalid archive request.");

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Operation {
    Fleet,
    Overview,
    Incident,
    Window,
    Artifacts,
    Export,
}

#[derive(Deserialize)]
struct Connection {
    connection: WarehouseConnectionRef,
}

#[derive(Deserialize)]
struct Resource {
    resource: PublishedResourceSelector,
}

#[derive(Deserialize)]
struct ResourceRequest {
    request: Resource,
}

impl Operation {
    pub(super) fn from_path(name: &str) -> Result<Self, Failure> {
        [
            Self::Fleet,
            Self::Overview,
            Self::Incident,
            Self::Window,
            Self::Artifacts,
            Self::Export,
        ]
        .into_iter()
        .find(|action| action.name() == name)
        .ok_or((StatusCode::NOT_FOUND, "Unknown archive route."))
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Fleet => "fleet",
            Self::Overview => "overview",
            Self::Incident => "incident",
            Self::Window => "window",
            Self::Artifacts => "artifacts",
            Self::Export => "export",
        }
    }

    fn is_fleet(self) -> bool {
        matches!(self, Self::Fleet | Self::Overview)
    }

    fn selector(self, body: &[u8]) -> Option<PublishedResourceSelector> {
        match self {
            Self::Fleet | Self::Overview => None,
            Self::Incident => serde_json::from_slice::<Resource>(body)
                .ok()
                .map(|r| r.resource),
            Self::Window | Self::Artifacts | Self::Export => {
                serde_json::from_slice::<ResourceRequest>(body)
                    .ok()
                    .map(|r| r.request.resource)
            }
        }
    }

    fn allowed(self, grant: &ArchiveAccess, selected: Option<&PublishedResourceSelector>) -> bool {
        match self {
            Self::Fleet | Self::Overview => grant.view_fleet,
            Self::Export => selected.is_some_and(|resource| grant.may_export(resource)),
            Self::Incident | Self::Window | Self::Artifacts => {
                selected.is_some_and(|resource| grant.may_inspect(resource))
            }
        }
    }

    pub(super) async fn admit<'a>(
        self,
        state: &'a WebState,
        access: Access,
        body: &[u8],
    ) -> Result<&'a Archive, Failure> {
        let connection = serde_json::from_slice::<Connection>(body)
            .ok()
            .map(|v| v.connection);
        let name = connection.as_ref().map(|value| value.name.as_str());
        let selected = self.selector(body);
        self.authorize(state, &access, self.name(), name, selected.as_ref())
            .await
    }

    /// Both transports resolve grants against the exact selector they'll
    /// send. Access is recorded before any cache or archive can answer.
    pub(crate) async fn authorize<'a>(
        self,
        state: &'a WebState,
        access: &Access,
        action: &'static str,
        name: Option<&str>,
        selected: Option<&PublishedResourceSelector>,
    ) -> Result<&'a Archive, Failure> {
        let archive = name.and_then(|name| state.directory.archives.get(name));
        let grant = name.and_then(|name| access.archives.get(name));
        let allowed = archive.is_some() && grant.is_some_and(|grant| self.allowed(grant, selected));

        if let Some(store) = &state.metadata {
            store
                .audit(
                    access.actor.clone(),
                    action,
                    archive.map(|a| a.reference.name.clone()),
                    selected.filter(|r| r.validate().is_ok()).cloned(),
                    if allowed { "allowed" } else { "denied" },
                )
                .await
                .map_err(crate::bookmarks::storage_error)?;
        }

        // A fleet viewer without inspection rights cannot probe a selector
        // by varying the shape of an invalid incident or evidence envelope.
        if allowed {
            return archive.ok_or(DENIED);
        }
        if name.is_none() {
            if !self.is_fleet()
                && !access
                    .archives
                    .values()
                    .any(ArchiveAccess::has_inspection_grant)
            {
                return Err(DENIED);
            }
            return Err(INVALID);
        }
        if grant.is_some() && !self.is_fleet() && selected.is_none() {
            return Err(INVALID);
        }
        Err(DENIED)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::{AssignedResource, NamedResource};
    use culprit_protocol::IncidentDatabaseSelector;

    fn selector(namespace: &str) -> PublishedResourceSelector {
        PublishedResourceSelector {
            namespace_id: namespace.repeat(64),
            database: IncidentDatabaseSelector::from_key(&"a".repeat(64)).unwrap(),
        }
    }

    #[test]
    fn overview_access_is_separate_from_inspection_and_export() {
        let resource = selector("b");
        let viewer = ArchiveAccess {
            view_fleet: true,
            ..Default::default()
        };
        let scoped = ArchiveAccess {
            resources: vec![AssignedResource {
                resource: NamedResource {
                    label: "Orders".into(),
                    selector: resource.clone(),
                },
                inspect_evidence: true,
                export_evidence: false,
            }],
            ..Default::default()
        };
        for action in [Operation::Fleet, Operation::Overview] {
            assert!(action.allowed(&viewer, None));
            assert!(!action.allowed(&scoped, None));
        }
        for action in [Operation::Window, Operation::Incident, Operation::Artifacts] {
            assert!(!action.allowed(&viewer, Some(&resource)));
            assert!(action.allowed(&scoped, Some(&resource)));
            assert!(!action.allowed(&scoped, Some(&selector("c"))));
            assert!(!action.allowed(&scoped, None));
        }
        assert!(!Operation::Export.allowed(&scoped, Some(&resource)));
        assert!(Operation::from_path("unknown").is_err());
    }

    #[test]
    fn both_incident_clocks_use_only_the_top_level_resource() {
        let top = selector("b");
        let other = selector("c");
        let body =
            serde_json::to_vec(&serde_json::json!({"resource":top, "request":{"resource":other}}))
                .unwrap();
        assert_eq!(Operation::Incident.selector(&body), Some(top));
        assert_eq!(Operation::Window.selector(&body), Some(other));
        assert_eq!(Operation::Overview.selector(&body), None);
    }
}
