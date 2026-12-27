//! Interactive archive reads on a developer machine. The normal image omits this module.
use culprit_auth::{ConfiguredProvider, CredentialProfileKind, CredentialProfileProvider};
use culprit_auth_azure::cli::AzureCliCredential;
use culprit_model::{Error, Result};
use culprit_process::{ProgramRunner, program::Cli};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::{net::SocketAddr, path::PathBuf, sync::Arc};
use url::Url;

pub fn require_loopback(bind: &str, public_url: &Url) -> std::result::Result<(), &'static str> {
    if bind
        .parse::<SocketAddr>()
        .is_ok_and(|s| s.ip().is_loopback())
        && matches!(
            public_url.host_str(),
            Some("127.0.0.1" | "[::1]" | "localhost")
        )
    {
        return Ok(());
    }
    Err("Local Azure CLI builds require a loopback listener and public URL")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    tenant_id: String,
    service: Service,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Service {
    Adx,
    Blob,
}

impl Service {
    fn audience(&self) -> &'static str {
        match self {
            Self::Adx => "https://kusto.kusto.windows.net",
            Self::Blob => "https://storage.azure.com/",
        }
    }
}

pub struct LocalAzureCli;

impl CredentialProfileProvider for LocalAzureCli {
    fn kind(&self) -> CredentialProfileKind {
        CredentialProfileKind::from_static("local-azure-cli")
    }

    fn configure(&self, options: &Map<String, Value>) -> Result<ConfiguredProvider> {
        let profile: Profile = serde_json::from_value(Value::Object(options.clone()))
            .map_err(|_| Error::invalid("Expected an Azure tenant ID and an archive service"))?;
        let runner = ProgramRunner::with_builder(|| {
            let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .map(PathBuf::from);
            Cli::Azure.command(home.as_deref(), &[])
        });
        let token = AzureCliCredential::for_audience(
            Arc::new(runner),
            profile.service.audience().into(),
            Some(profile.tenant_id),
        )?;
        Ok(ConfiguredProvider::new(self.kind()).with_bearer(Arc::new(token)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TENANT: &str = "00000000-0000-4000-8000-000000000001";

    #[test]
    fn cli_readers_require_both_addresses_to_be_local() {
        let local = Url::parse("http://127.0.0.1:8080").unwrap();
        let remote = Url::parse("https://fleet.example.com").unwrap();
        assert!(require_loopback("127.0.0.1:8080", &local).is_ok());
        assert!(require_loopback("0.0.0.0:8080", &local).is_err());
        assert!(require_loopback("[::]:8080", &local).is_err());
        assert!(require_loopback("[::1]:8080", &remote).is_err());
    }

    #[test]
    fn only_a_named_tenant_and_known_service_can_be_configured() {
        for service in ["adx", "blob"] {
            let config = json!({"tenant_id": TENANT, "service": service});
            assert!(LocalAzureCli.configure(config.as_object().unwrap()).is_ok());
        }
        for config in [
            json!({"tenant_id": "not-a-tenant", "service": "adx"}),
            json!({"service":"adx"}),
            json!({"tenant_id": TENANT, "service": "https://example.com"}),
            json!({"tenant_id": TENANT, "service": "blob", "command": "az"}),
        ] {
            assert!(
                LocalAzureCli
                    .configure(config.as_object().unwrap())
                    .is_err()
            );
        }
    }
}
