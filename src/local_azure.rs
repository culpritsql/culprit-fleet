//! Interactive archive reads on a developer machine. The normal image omits this module.
use culprit_auth::{
    BearerTokenProvider, CommandRunner, ConfiguredProvider, CredentialProfileKind,
    CredentialProfileProvider,
};
use culprit_auth_azure::is_guid;
use culprit_model::{Error, ErrorCode, Result, Secret};
use culprit_process::{ProgramRunner, program::Cli};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Mutex;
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
        let token = ProfileCredential::new(profile, Arc::new(runner))?;
        Ok(ConfiguredProvider::new(self.kind()).with_bearer(Arc::new(token)))
    }
}

// A developer may change accounts between reads. Bound reuse even for a long-lived token.
const MAX_REUSE: Duration = Duration::from_secs(120);
const REFRESH_MARGIN: Duration = Duration::from_secs(60);
const FAILURE_BACKOFF: Duration = Duration::from_secs(2);
const MAX_TOKEN_BYTES: usize = 32 * 1024;

struct ProfileCredential {
    profile: Profile,
    runner: Arc<dyn CommandRunner>,
    now: Box<dyn Fn() -> Moment + Send + Sync>,
    cached: Mutex<Option<CachedReply>>,
}

impl ProfileCredential {
    fn new(profile: Profile, runner: Arc<dyn CommandRunner>) -> Result<Self> {
        if !is_guid(&profile.tenant_id) {
            return Err(Error::invalid("Expected an Azure tenant ID"));
        }
        Ok(Self {
            profile,
            runner,
            now: Box::new(Moment::now),
            cached: Mutex::new(None),
        })
    }

    async fn request(&self) -> Result<CliReply> {
        // The token-only Azure CLI provider cannot tell us when to stop reusing the token.
        // Azure CLI 2.54+ supplies UTC expires_on alongside the ambiguous local expiresOn.
        let args = [
            "account",
            "get-access-token",
            "--resource",
            self.profile.service.audience(),
            "--tenant",
            &self.profile.tenant_id,
            "--output",
            "json",
            "--only-show-errors",
        ];
        let output = self
            .runner
            .output(&args, &[])
            .await
            .map_err(|_| unavailable())?;
        let stdout = Secret::new(output.stdout);
        let _stderr = Secret::new(output.stderr);
        if !output.status.success() {
            return Err(unavailable());
        }
        serde_json::from_slice(stdout.expose_secret()).map_err(|_| unavailable())
    }
}

#[async_trait::async_trait]
impl BearerTokenProvider for ProfileCredential {
    async fn bearer_token(&self, resource: &str) -> Result<Secret> {
        if resource != self.profile.service.audience() {
            return Err(Error::invalid("Unexpected Azure service for this profile"));
        }
        // One refresh per profile. Dropping this future cancels the owned CLI call and
        // releases the lock, so the next reader can retry without a detached login.
        let mut cached = self.cached.lock().await;
        if let Some(reply) = cached.as_ref().filter(|reply| reply.fresh((self.now)())) {
            return reply.answer();
        }
        *cached = None;
        let result = self.request().await;
        let at = (self.now)();
        let reply = result.and_then(|reply| reply.admit(&self.profile.tenant_id, at.wall));
        let (value, lifetime) = match reply {
            Ok((token, lifetime)) => (Ok(token), lifetime),
            Err(error) => (Err(error), FAILURE_BACKOFF),
        };
        cached
            .insert(CachedReply {
                at,
                lifetime,
                value,
            })
            .answer()
    }
}

#[derive(Deserialize)]
struct CliReply {
    #[serde(rename = "accessToken")]
    token: Secret,
    #[serde(rename = "tokenType")]
    token_type: String,
    tenant: String,
    expires_on: u64,
}

impl CliReply {
    fn admit(self, tenant: &str, now: SystemTime) -> Result<(Secret, Duration)> {
        let token = self.token.expose_secret();
        if !self.tenant.eq_ignore_ascii_case(tenant)
            || !self.token_type.eq_ignore_ascii_case("Bearer")
            || token.is_empty()
            || token.len() > MAX_TOKEN_BYTES
            || !token.bytes().all(|byte| byte.is_ascii_graphic())
        {
            return Err(unavailable());
        }
        let lifetime = UNIX_EPOCH
            .checked_add(Duration::from_secs(self.expires_on))
            .and_then(|expiry| expiry.duration_since(now).ok())
            .and_then(|left| left.checked_sub(REFRESH_MARGIN))
            .filter(|left| !left.is_zero())
            .ok_or_else(unavailable)?;
        Ok((self.token, lifetime.min(MAX_REUSE)))
    }
}

#[derive(Clone, Copy)]
struct Moment {
    wall: SystemTime,
    monotonic: Instant,
}

impl Moment {
    fn now() -> Self {
        Self {
            wall: SystemTime::now(),
            monotonic: Instant::now(),
        }
    }
}

struct CachedReply {
    at: Moment,
    lifetime: Duration,
    value: Result<Secret>,
}

impl CachedReply {
    fn fresh(&self, now: Moment) -> bool {
        now.wall
            .duration_since(self.at.wall)
            .is_ok_and(|age| age < self.lifetime)
            && now.monotonic.duration_since(self.at.monotonic) < self.lifetime
    }

    fn answer(&self) -> Result<Secret> {
        self.value
            .as_ref()
            .map(Secret::copy_secret)
            .map_err(Clone::clone)
    }
}

fn unavailable() -> Error {
    Error::new(
        ErrorCode::AuthFailed,
        "Azure CLI could not provide a current token for this tenant and service.",
    )
    .with_hint("Sign in to the configured tenant using Azure CLI 2.54 or later.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{collections::VecDeque, process::Output, sync::Mutex as SyncMutex};

    const TENANT: &str = "00000000-0000-4000-8000-000000000001";
    const OTHER_TENANT: &str = "00000000-0000-4000-8000-000000000002";
    const ADX: &str = "https://kusto.kusto.windows.net";
    const BLOB: &str = "https://storage.azure.com/";
    const START: u64 = 1_700_000_000;

    fn token(value: &str, lifetime: u64) -> Value {
        json!({
            "accessToken": value, "tokenType": "Bearer", "tenant": TENANT,
            "expires_on": START + lifetime,
        })
    }

    struct Runner {
        replies: SyncMutex<VecDeque<Result<Value>>>,
        calls: SyncMutex<Vec<Vec<String>>>,
    }

    #[async_trait::async_trait]
    impl CommandRunner for Runner {
        async fn output(&self, arguments: &[&str], environment: &[(&str, &str)]) -> Result<Output> {
            assert!(environment.is_empty());
            self.calls
                .lock()
                .unwrap()
                .push(arguments.iter().map(|arg| arg.to_string()).collect());
            let reply = self
                .replies
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected CLI call");
            tokio::task::yield_now().await;
            Ok(Output {
                status: Default::default(),
                stdout: serde_json::to_vec(&reply?).unwrap(),
                stderr: b"private fixture message".to_vec(),
            })
        }
    }

    struct Fixture {
        credential: ProfileCredential,
        runner: Arc<Runner>,
        clock: Arc<SyncMutex<Moment>>,
    }

    impl Fixture {
        fn new(service: Service, replies: impl IntoIterator<Item = Result<Value>>) -> Self {
            let runner = Arc::new(Runner {
                replies: SyncMutex::new(replies.into_iter().collect()),
                calls: SyncMutex::default(),
            });
            let profile = Profile {
                tenant_id: TENANT.into(),
                service,
            };
            let mut credential = ProfileCredential::new(profile, runner.clone()).unwrap();
            let clock = Arc::new(SyncMutex::new(Moment {
                wall: UNIX_EPOCH + Duration::from_secs(START),
                monotonic: Instant::now(),
            }));
            let current = clock.clone();
            credential.now = Box::new(move || *current.lock().unwrap());
            Self {
                credential,
                runner,
                clock,
            }
        }

        fn advance(&self, wall: Duration, monotonic: Duration) {
            let mut clock = self.clock.lock().unwrap();
            clock.wall += wall;
            clock.monotonic += monotonic;
        }

        async fn read(&self, resource: &str) -> Result<Secret> {
            self.credential.bearer_token(resource).await
        }
    }

    #[tokio::test]
    async fn concurrent_reads_share_one_cli_call_only_for_the_configured_audience() {
        let adx = Fixture::new(Service::Adx, [Ok(token("query", 3600))]);
        let blob = Fixture::new(Service::Blob, [Ok(token("storage", 3600))]);
        assert!(adx.read(BLOB).await.is_err());
        let (first, second, other) = tokio::join!(adx.read(ADX), adx.read(ADX), blob.read(BLOB));
        assert_eq!(first.unwrap().expose_secret(), "query");
        assert_eq!(second.unwrap().expose_secret(), "query");
        assert_eq!(other.unwrap().expose_secret(), "storage");
        assert!(blob.read(ADX).await.is_err());
        assert!(adx.read(BLOB).await.is_err());
        for (fixture, audience) in [(adx, ADX), (blob, BLOB)] {
            let calls = fixture.runner.calls.lock().unwrap();
            assert_eq!(calls.len(), 1);
            assert_eq!(
                calls[0],
                [
                    "account",
                    "get-access-token",
                    "--resource",
                    audience,
                    "--tenant",
                    TENANT,
                    "--output",
                    "json",
                    "--only-show-errors"
                ]
            );
        }
    }

    #[tokio::test]
    async fn reuse_ends_at_the_earlier_of_the_local_limit_and_the_cli_refresh_margin_on_either_clock()
     {
        for (lifetime, limit) in [
            (3600, MAX_REUSE),
            (90, Duration::from_secs(90) - REFRESH_MARGIN),
        ] {
            for (wall, monotonic) in [(limit, Duration::ZERO), (Duration::ZERO, limit)] {
                let fixture = Fixture::new(
                    Service::Adx,
                    [Ok(token("first", lifetime)), Ok(token("new", 3600))],
                );
                assert_eq!(fixture.read(ADX).await.unwrap().expose_secret(), "first");
                fixture.advance(wall / 2, monotonic / 2);
                assert_eq!(fixture.read(ADX).await.unwrap().expose_secret(), "first");
                fixture.advance(wall / 2, monotonic / 2);
                assert_eq!(fixture.read(ADX).await.unwrap().expose_secret(), "new");
            }
        }
    }

    #[tokio::test]
    async fn failed_refresh_cannot_reuse_stale_credentials_or_expose_cli_output() {
        let fixture = Fixture::new(
            Service::Adx,
            [
                Ok(token("stale", 3600)),
                Err(Error::internal("private fixture message")),
                Ok(token("replacement", 3600)),
            ],
        );
        assert!(fixture.read(ADX).await.is_ok());
        fixture.advance(MAX_REUSE, MAX_REUSE);
        let (first, second) = tokio::join!(fixture.read(ADX), fixture.read(ADX));
        for result in [first, second] {
            let error = result.err().expect("failed refresh");
            assert_eq!(error.code, ErrorCode::AuthFailed);
            assert!(!error.to_string().contains("private"));
        }
        assert_eq!(fixture.runner.calls.lock().unwrap().len(), 2);
        fixture.advance(FAILURE_BACKOFF, FAILURE_BACKOFF);
        assert_eq!(
            fixture.read(ADX).await.unwrap().expose_secret(),
            "replacement"
        );
    }

    #[tokio::test]
    async fn abandoning_the_refresh_releases_its_turn_for_the_next_reader() {
        let fixture = Fixture::new(
            Service::Adx,
            [Ok(token("abandoned", 3600)), Ok(token("next", 3600))],
        );
        tokio::select! {
            biased;
            _ = fixture.read(ADX) => panic!("the runner must yield before returning"),
            _ = std::future::ready(()) => {}
        }
        assert_eq!(fixture.runner.calls.lock().unwrap().len(), 1);
        assert_eq!(fixture.read(ADX).await.unwrap().expose_secret(), "next");
    }

    #[tokio::test]
    async fn invalid_or_nearly_expired_replies_are_never_returned() {
        let mut other = token("private", 3600);
        other["tenant"] = json!(OTHER_TENANT);
        let mut local_time_only = token("private", 3600);
        local_time_only
            .as_object_mut()
            .unwrap()
            .remove("expires_on");
        local_time_only["expiresOn"] = json!("2099-01-01 01:23:45");
        let mut wrong_type = token("private", 3600);
        wrong_type["tokenType"] = json!("Basic");
        for reply in [
            other,
            local_time_only,
            wrong_type,
            token("private", 0),
            token("private", REFRESH_MARGIN.as_secs()),
            token("", 3600),
            token("private\nvalue", 3600),
            token(&"a".repeat(MAX_TOKEN_BYTES + 1), 3600),
        ] {
            let fixture = Fixture::new(Service::Adx, [Ok(reply)]);
            let error = fixture.read(ADX).await.err().expect("rejected reply");
            assert_eq!(error.code, ErrorCode::AuthFailed);
            assert!(!error.to_string().contains("private"));
        }
    }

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
