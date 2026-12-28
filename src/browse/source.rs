//! Read-only ADX projections of publication markers. Full evidence reads still
//! authenticate each original against the recovery archive in the native reader.
use super::display;
use culprit_archive_web::EvidenceConfig;
use culprit_auth::CredentialResolver;
use culprit_core::evidence::NativeRange;
use culprit_evidence::{
    analytical::{
        evidence::{EvidenceReadBudget, resource_namespace_id},
        ranked_answers::OPEN_WITHOUT_NEWS_DAYS,
    },
    delivery::{
        contract::Contract,
        object_store::{TypedRecoveryReader, transport::ObjectReadTransport},
        recovery::RecoveryRead,
    },
};
use culprit_model::{
    Result,
    error_detail::{CollectionStop, DeliveryProblem},
    parse_zero_offset,
};
use culprit_protocol::PublishedResourceSelector;
use culprit_store_adx::{
    catalog::SchemaCatalog,
    client::{AdxClient, AdxConfig, QueryRequest, QueryTransport},
    response::{Column, QueryTable},
};
use serde_json::json;
use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{sync::Mutex, time::Instant};

const ROOT_REUSE: Duration = Duration::from_secs(30);

// The client and verified recovery root are shared. A label belongs to
// exactly one read and never survives a scope change or cancelled request.
pub(crate) struct BrowseSource {
    archive: Arc<BrowseArchive>,
    display: OnceLock<DisplayedDatabase>,
}

// A retry belongs to the same read. Check the selector even when the name
// is absent or two databases happen to share the same name.
#[derive(PartialEq, Eq)]
struct DisplayedDatabase {
    selector: PublishedResourceSelector,
    name: Option<String>,
}

pub(super) struct BrowseArchive {
    client: Arc<dyn QueryTransport>,
    recovery: Arc<dyn ObjectReadTransport>,
    contract: Contract,
    membership: String,
    opened: Mutex<Option<Namespace>>,
}

#[derive(Clone)]
struct Namespace {
    recovery_id: String,
    namespace_id: String,
    checked: Instant,
}

pub(crate) struct BrowseQuery<'a> {
    /// Only an authorized archive-wide request may omit the selector.
    pub selector: Option<&'a PublishedResourceSelector>,
    pub incident_revision: Option<&'a str>,
    pub from: &'a str,
    pub until: &'a str,
    pub as_of: &'a str,
    pub projection: &'static str,
    pub columns: Vec<Column>,
    pub row_limit: usize,
    pub byte_limit: usize,
}

pub(crate) fn columns(fields: &[(&str, &str)]) -> Vec<Column> {
    fields
        .iter()
        .map(|&(name, kind)| Column {
            column_name: name.into(),
            column_type: kind.into(),
        })
        .collect()
}

impl BrowseArchive {
    pub(super) fn read(self: &Arc<Self>) -> BrowseSource {
        BrowseSource {
            archive: Arc::clone(self),
            display: OnceLock::new(),
        }
    }

    pub(crate) fn open(
        evidence: &EvidenceConfig,
        credentials: Arc<dyn CredentialResolver>,
        contract: &Contract,
    ) -> Result<Self> {
        let warehouse = &evidence.warehouse;
        if warehouse.provider != "adx" {
            return Err(DeliveryProblem::UnsupportedSchema.error());
        }
        let config: AdxConfig = serde_json::from_value(warehouse.options.clone())
            .map_err(|_| DeliveryProblem::InvalidContract.error())?;
        let catalog = SchemaCatalog::new()?;
        let expected = Contract::new(
            evidence.pipeline.clone(),
            evidence.shard.clone(),
            config.destination_id()?,
            catalog.digest().to_owned(),
        )?;
        if contract != &expected {
            return Err(DeliveryProblem::DestinationChanged.error());
        }
        let client = AdxClient::new(config, credentials.bearer(&warehouse.credential)?)?;
        let recovery = culprit_store_registry::builtin_recovery_registry()
            .configure(&evidence.recovery, credentials.as_ref())?;
        Ok(Self {
            client: Arc::new(client),
            recovery,
            contract: expected,
            membership: membership(&catalog),
            opened: Mutex::new(None),
        })
    }

    pub(super) fn has_open_namespace(&self) -> bool {
        // A caller racing the initial bind or its refresh can still read
        // through its own reader, but cannot reuse an unbound reply.
        self.opened.try_lock().is_ok_and(|opened| opened.is_some())
    }

    /// Only recheck a root this archive has used. A pure native read already
    /// opens the recovery reader, so it needn't open another one for browsing.
    pub(super) async fn confirm_open_namespace(&self) -> Result<()> {
        bounded(async {
            let mut opened = self.opened.lock().await;
            if opened.is_some() {
                self.current_namespace(&mut opened).await?;
            }
            Ok(())
        })
        .await
    }

    async fn namespace(&self) -> Result<Namespace> {
        let mut opened = self.opened.lock().await;
        self.current_namespace(&mut opened).await
    }

    // The request owns the root read. Cancellation releases the next reader
    // and a failed refresh never falls back to expired identity information.
    async fn current_namespace(&self, opened: &mut Option<Namespace>) -> Result<Namespace> {
        if let Some(known) = opened
            .as_ref()
            .filter(|known| known.checked.elapsed() < ROOT_REUSE)
        {
            return Ok(known.clone());
        }
        let reader =
            TypedRecoveryReader::<NativeRange>::open(self.recovery.clone(), self.contract.clone())
                .await?;
        if opened
            .as_ref()
            .is_some_and(|known| known.recovery_id != reader.id())
        {
            return Err(DeliveryProblem::DestinationChanged.error());
        }
        let namespace = Namespace {
            recovery_id: reader.id().into(),
            namespace_id: resource_namespace_id(&self.contract, reader.id())?,
            checked: Instant::now(),
        };
        *opened = Some(namespace.clone());
        Ok(namespace)
    }

    async fn execute(
        &self,
        query: BrowseQuery<'_>,
        members: &[&PublishedResourceSelector],
    ) -> Result<QueryTable> {
        query.validate()?;
        bounded(async {
            let namespace = self.namespace().await?;
            if members
                .iter()
                .any(|selector| selector.namespace_id != namespace.namespace_id)
            {
                return Err(DeliveryProblem::DestinationChanged.error());
            }
            let mut request = self.request(query, &namespace)?;
            if !members.is_empty() {
                let keys: Vec<_> = members
                    .iter()
                    .map(|selector| selector.database.key())
                    .collect();
                request
                    .parameters
                    .insert("pVisible".into(), json!(json!(keys).to_string()));
            }
            self.client.query(request).await
        })
        .await
    }

    fn request(&self, query: BrowseQuery<'_>, namespace: &Namespace) -> Result<QueryRequest> {
        let database = match query.selector {
            Some(selector) if selector.namespace_id != namespace.namespace_id => {
                return Err(DeliveryProblem::DestinationChanged.error());
            }
            Some(selector) => selector.database.key(),
            None => "",
        };
        let mut request = QueryRequest {
            text: format!("{}\n{}", self.membership, query.projection),
            parameters: [
                ("pContract".into(), json!(self.contract.id()?)),
                ("pSchema".into(), json!(self.contract.schema_digest())),
                ("pRecovery".into(), json!(namespace.recovery_id)),
                ("pDatabase".into(), json!(database)),
                ("pFrom".into(), json!(query.from)),
                ("pUntil".into(), json!(query.until)),
                ("pAsOf".into(), json!(query.as_of)),
            ]
            .into(),
            columns: query.columns,
            row_limit: query.row_limit,
            byte_limit: query.byte_limit,
        };
        if let Some(id) = query.incident_revision {
            request.parameters.insert("pRevision".into(), json!(id));
        }
        if query.selector.is_some() {
            display::include(&mut request);
        }
        Ok(request)
    }
}

impl BrowseSource {
    pub(super) fn database_name(&self) -> Option<&str> {
        self.display.get()?.name.as_deref()
    }

    #[cfg(test)]
    async fn namespace_id(&self) -> Result<String> {
        Ok(bounded(self.archive.namespace()).await?.namespace_id)
    }

    pub(crate) async fn query(&self, query: BrowseQuery<'_>) -> Result<QueryTable> {
        let selector = query.selector;
        let mut table = self.archive.execute(query, &[]).await?;
        if let Some(selector) = selector {
            let database = DisplayedDatabase {
                selector: selector.clone(),
                name: display::extract(&mut table, selector)?,
            };
            if let Err(retry) = self.display.set(database)
                && self.display.get() != Some(&retry)
            {
                return Err(DeliveryProblem::Integrity.error());
            }
        }
        Ok(table)
    }

    pub(crate) async fn query_fleet(
        &self,
        query: BrowseQuery<'_>,
        members: &[&PublishedResourceSelector],
    ) -> Result<QueryTable> {
        if query.selector.is_some() || members.is_empty() {
            return Err(DeliveryProblem::InvalidContract.error());
        }
        for selector in members {
            selector.validate()?;
        }
        self.archive.execute(query, members).await
    }
}

impl BrowseQuery<'_> {
    fn validate(&self) -> Result<()> {
        if let Some(selector) = self.selector {
            selector.validate()?;
        }
        if parse_zero_offset(self.from)? >= parse_zero_offset(self.until)? {
            return Err(DeliveryProblem::InvalidContract.error());
        }
        parse_zero_offset(self.as_of)?;
        Ok(())
    }
}

fn membership(catalog: &SchemaCatalog) -> String {
    let fields = catalog
        .publication()
        .columns()
        .iter()
        .map(|column| column.name.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    include_str!("membership.kql")
        .replace("$FIELDS", &fields)
        .replace("$OPEN_FOR", &format!("{OPEN_WITHOUT_NEWS_DAYS}d"))
}

// Bound waiting for root discovery, credentials and ADX together. The native
// transports retain their own permits and timeouts for any unfinished I/O.
async fn bounded<T>(work: impl Future<Output = Result<T>>) -> Result<T> {
    let limit = Duration::from_millis(EvidenceReadBudget::default().timeout_ms.into());
    let deadline = Instant::now() + limit;
    let result = tokio::time::timeout_at(deadline, work).await;
    if Instant::now() >= deadline {
        return Err(CollectionStop::TimedOut.error());
    }
    result.map_err(|_| CollectionStop::TimedOut.error())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use culprit_evidence::delivery::object_store::{
        state::{ROOT_KEY, Root},
        transport::ObjectRead,
    };
    use culprit_protocol::{
        IncidentDatabaseSelector, PublishedResourceWindow, WarehouseWindowQuery,
        WarehouseWindowView,
    };
    use std::{
        collections::VecDeque,
        io::Cursor,
        sync::{
            Mutex as SyncMutex,
            atomic::{AtomicUsize, Ordering},
        },
    };

    type ResponseRows = Vec<Vec<serde_json::Value>>;

    struct Archive {
        root: SyncMutex<Root>,
        reads: AtomicUsize,
        requests: SyncMutex<Vec<QueryRequest>>,
        responses: SyncMutex<VecDeque<ResponseRows>>,
    }

    impl Archive {
        fn respond(&self, rows: ResponseRows) {
            self.responses.lock().unwrap().push_back(rows);
        }
    }

    #[async_trait::async_trait]
    impl ObjectReadTransport for Archive {
        async fn get(&self, key: &str) -> Result<Option<ObjectRead>> {
            assert_eq!(key, ROOT_KEY);
            self.reads.fetch_add(1, Ordering::SeqCst);
            tokio::task::yield_now().await;
            let bytes = serde_json::to_vec(&*self.root.lock().unwrap()).unwrap();
            Ok(Some(ObjectRead {
                etag: "fixture".into(),
                bytes: bytes.len() as u64,
                body: Box::pin(Cursor::new(bytes)),
            }))
        }
    }

    #[async_trait::async_trait]
    impl QueryTransport for Archive {
        fn destination(&self) -> &str {
            "fixture"
        }

        async fn query(&self, request: QueryRequest) -> Result<QueryTable> {
            request.encode("fixture", "request")?;
            let columns = request.columns.clone();
            self.requests.lock().unwrap().push(request);
            Ok(QueryTable {
                columns,
                rows: self
                    .responses
                    .lock()
                    .unwrap()
                    .pop_front()
                    .unwrap_or_default(),
                response_bytes: 256,
            })
        }
    }

    fn fixture() -> (BrowseSource, Arc<Archive>) {
        let catalog = SchemaCatalog::new().unwrap();
        let contract = Contract::new(
            "pipeline".into(),
            "shard".into(),
            "fixture".into(),
            catalog.digest().into(),
        )
        .unwrap();
        let archive = Arc::new(Archive {
            root: SyncMutex::new(Root::new(contract.clone()).unwrap()),
            reads: AtomicUsize::new(0),
            requests: SyncMutex::default(),
            responses: SyncMutex::default(),
        });
        let source = Arc::new(BrowseArchive {
            client: archive.clone(),
            recovery: archive.clone(),
            contract,
            membership: membership(&catalog),
            opened: Mutex::new(None),
        })
        .read();
        (source, archive)
    }

    impl crate::browse::Browser {
        /// An opened recovery store plus an operator replacing its root
        /// after the reuse period. The directory uses its ordinary read path.
        pub(crate) async fn replaceable_store() -> (Self, impl Future<Output = ()>) {
            let (source, archive) = fixture();
            source.namespace_id().await.unwrap();
            let browser = Self {
                archive: source.archive.clone(),
                workers: crate::browse::PagePool::new(1).for_archive(),
                roster: Arc::new(culprit_portable_roster::builtin_roster()),
            };
            let replace = async move {
                source.archive.opened.lock().await.as_mut().unwrap().checked -= ROOT_REUSE;
                *archive.root.lock().unwrap() = Root::new(source.archive.contract.clone()).unwrap();
            };
            (browser, replace)
        }
    }

    fn browse(selector: Option<&PublishedResourceSelector>) -> BrowseQuery<'_> {
        BrowseQuery {
            selector,
            incident_revision: None,
            from: "2026-01-01T00:00:00Z",
            until: "2026-01-01T01:00:00Z",
            as_of: "2026-01-01T02:00:00Z",
            projection: "Published | project DatabaseSelector | take 3",
            columns: columns(&[("DatabaseSelector", "string")]),
            row_limit: 3,
            byte_limit: 4096,
        }
    }

    // Run this test with --nocapture to obtain the standalone Kusto regression
    // query. On any ADX database it must report five passes and no failures.
    #[test]
    fn marker_conflict_rehearsal_needs_no_live_tables() {
        let retries = include_str!("membership.kql")
            .split_once("let Repeated =")
            .unwrap()
            .1
            .split_once("let SelectedDisplay =")
            .unwrap()
            .0;
        // The inline table already contains just the published columns.
        let retries = retries
            .replace(" | project $FIELDS", "")
            .replace("distinct $FIELDS", "distinct *");
        let heads = crate::browse::catalog::QUERY
            .split_once("let Start =")
            .expect("catalog heads end where the physical read starts")
            .0;
        let query = include_str!("marker_cases.kql")
            .replace("$RETRIES", &format!("let Repeated ={retries}"))
            .replace("$CATALOG_HEADS", heads);
        assert!(!query.contains('$'));
        assert!(!query.contains("CulpritPublishedRangesV1"));
        assert!(!query.contains("let Rows ="));
        assert!(query.contains("let Stored = datatable"));
        println!("{query}");
    }

    #[tokio::test]
    async fn fleet_telemetry_is_confined_to_valid_member_selectors() {
        let (source, archive) = fixture();
        let visible = PublishedResourceSelector {
            namespace_id: source.namespace_id().await.unwrap(),
            database: IncidentDatabaseSelector::from_key(&"a".repeat(64)).unwrap(),
        };
        let other = PublishedResourceSelector {
            namespace_id: "b".repeat(64),
            ..visible.clone()
        };
        assert!(source.query_fleet(browse(None), &[]).await.is_err());
        assert!(
            source
                .query_fleet(browse(None), &[&visible, &other])
                .await
                .is_err()
        );
        assert!(
            source
                .query_fleet(browse(Some(&visible)), &[&visible])
                .await
                .is_err()
        );
        source.query_fleet(browse(None), &[&visible]).await.unwrap();
        let requests = archive.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(
            requests[0].parameters["pVisible"],
            json!([visible.database.key()]).to_string()
        );
    }

    fn proof(name: &str) -> serde_json::Value {
        let display =
            json!({"engine":"mssql","name":name,"target_json":null,"resource":"d".repeat(64)});
        json!(display.to_string())
    }

    #[tokio::test]
    async fn signal_replay_verifies_both_responses_at_the_original_database_and_cutoff() {
        let (source, archive) = fixture();
        let bounds = browse(None);
        let request = WarehouseWindowQuery {
            resource: PublishedResourceSelector {
                namespace_id: source.namespace_id().await.unwrap(),
                database: IncidentDatabaseSelector::from_key(&"a".repeat(64)).unwrap(),
            },
            window: PublishedResourceWindow {
                from: bounds.from.into(),
                until: bounds.until.into(),
            },
            as_of: bounds.as_of.into(),
            view: WarehouseWindowView::CompatibleWorkload,
            page_rows: 1,
            after: None,
        };
        archive.respond(vec![vec![json!("replay"), json!(""), proof("Orders")]]);
        archive.respond(vec![vec![
            json!("capture"),
            json!("verified"),
            proof("Orders"),
        ]]);
        let rows = crate::browse::signals::read(&source, &request)
            .await
            .unwrap();
        assert_eq!(rows, [("capture".to_owned(), "verified".to_owned())]);
        assert_eq!(source.database_name(), Some("Orders"));
        let requests = archive.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].parameters, requests[1].parameters);
        assert_ne!(requests[0].text, requests[1].text);
        assert_eq!(archive.reads.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_retry_cannot_change_the_selected_database_or_its_display_name() {
        let (source, archive) = fixture();
        let selector = PublishedResourceSelector {
            namespace_id: source.namespace_id().await.unwrap(),
            database: IncidentDatabaseSelector::from_key(&"a".repeat(64)).unwrap(),
        };
        archive.respond(vec![vec![json!("first"), proof("Orders")]]);
        source.query(browse(Some(&selector))).await.unwrap();
        archive.respond(vec![vec![json!("changed"), proof("Inventory")]]);
        assert!(source.query(browse(Some(&selector))).await.is_err());
        let other = PublishedResourceSelector {
            database: IncidentDatabaseSelector::from_key(&"b".repeat(64)).unwrap(),
            ..selector
        };
        archive.respond(vec![vec![json!("other"), proof("Orders")]]);
        assert!(source.query(browse(Some(&other))).await.is_err());
        assert_eq!(source.database_name(), Some("Orders"));
    }

    #[tokio::test]
    async fn a_database_name_belongs_only_to_the_read_that_published_it() {
        let (first, archive) = fixture();
        let second = first.archive.read();
        let selector = PublishedResourceSelector {
            namespace_id: first.namespace_id().await.unwrap(),
            database: IncidentDatabaseSelector::from_key(&"a".repeat(64)).unwrap(),
        };
        archive.respond(vec![vec![json!("result"), proof("Orders")]]);
        let table = first.query(browse(Some(&selector))).await.unwrap();
        assert_eq!(table.rows, vec![vec![json!("result")]]);
        assert_eq!(first.database_name(), Some("Orders"));
        let other = PublishedResourceSelector {
            namespace_id: selector.namespace_id,
            database: IncidentDatabaseSelector::from_key(&"b".repeat(64)).unwrap(),
        };
        assert_eq!(second.database_name(), None);
        second.query(browse(Some(&other))).await.unwrap();
        assert_eq!(second.database_name(), None);
        assert_eq!(first.database_name(), Some("Orders"));
        assert_eq!(archive.requests.lock().unwrap().len(), 2);
        assert_eq!(archive.reads.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn an_older_revision_is_bound_only_on_the_selected_database_read() {
        let (source, archive) = fixture();
        let selector = PublishedResourceSelector {
            namespace_id: source.namespace_id().await.unwrap(),
            database: IncidentDatabaseSelector::from_key(&"a".repeat(64)).unwrap(),
        };
        let revision = culprit_model::plan::digest(b"earlier revision");
        let mut query = browse(Some(&selector));
        query.projection = crate::browse::incidents::INDEX;
        query.incident_revision = Some(&revision);
        source.query(query).await.unwrap();
        source
            .archive
            .read()
            .query(browse(Some(&selector)))
            .await
            .unwrap();

        let sent = archive.requests.lock().unwrap();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0].parameters["pDatabase"], selector.database.key());
        assert_eq!(sent[0].parameters["pRevision"], revision);
        assert!(!sent[0].text.contains(&revision));
        assert!(!sent[0].text.contains("$FIELDS"));
        assert!(!sent[0].text.contains("$OPEN_FOR"));
        assert!(!sent[1].parameters.contains_key("pRevision"));
    }

    #[tokio::test]
    async fn concurrent_views_share_the_validated_root_and_bind_only_the_selected_database() {
        let (source, archive) = fixture();
        let (namespace, fleet) = tokio::join!(source.namespace_id(), source.query(browse(None)));
        fleet.unwrap();
        let selector = PublishedResourceSelector {
            namespace_id: namespace.unwrap(),
            database: IncidentDatabaseSelector::from_key(&"a".repeat(64)).unwrap(),
        };
        source.query(browse(Some(&selector))).await.unwrap();
        assert_eq!(archive.reads.load(Ordering::SeqCst), 1);
        let expected = archive.root.lock().unwrap().store_id.clone();
        assert_eq!(
            selector.namespace_id,
            resource_namespace_id(&source.archive.contract, &expected).unwrap()
        );
        let requests = archive.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].parameters["pDatabase"], "");
        assert_eq!(requests[0].columns.len(), 1);
        assert!(!requests[0].text.contains("serialize BrowseDisplay"));
        let query = &requests[1];
        assert_eq!(query.parameters["pDatabase"], selector.database.key());
        assert_eq!(query.columns.len(), 2);
        assert!(query.text.contains("serialize BrowseDisplay"));
        assert_eq!(query.parameters["pRecovery"], expected);
        assert_eq!(
            query.parameters["pContract"],
            source.archive.contract.id().unwrap()
        );
        assert_eq!(
            query.parameters["pSchema"],
            source.archive.contract.schema_digest()
        );
        assert_eq!(query.parameters["pFrom"], browse(None).from);
        assert_eq!(query.parameters["pUntil"], browse(None).until);
        assert_eq!(query.parameters["pAsOf"], browse(None).as_of);
        assert_eq!((query.row_limit, query.byte_limit), (3, 4096));
        assert!(!query.text.contains("$FIELDS"));
        assert!(!query.text.contains(selector.database.key()));
    }

    #[tokio::test]
    async fn bad_clocks_wrong_namespaces_and_replaced_stores_never_reach_adx() {
        let (source, archive) = fixture();
        let mut bad = browse(None);
        bad.until = bad.from;
        assert!(source.query(bad).await.is_err());
        assert_eq!(archive.reads.load(Ordering::SeqCst), 0);
        let mut selector = PublishedResourceSelector {
            namespace_id: "b".repeat(64),
            database: IncidentDatabaseSelector::from_key(&"a".repeat(64)).unwrap(),
        };
        assert!(source.query(browse(Some(&selector))).await.is_err());
        selector.namespace_id = source.namespace_id().await.unwrap();
        source.archive.opened.lock().await.as_mut().unwrap().checked -= ROOT_REUSE;
        *archive.root.lock().unwrap() = Root::new(source.archive.contract.clone()).unwrap();
        assert!(source.query(browse(Some(&selector))).await.is_err());
        assert!(source.namespace_id().await.is_err());
        assert!(archive.requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cancelled_root_read_does_not_strand_the_next_reader() {
        let (source, archive) = fixture();
        tokio::select! {
            biased;
            _ = source.namespace_id() => panic!("fixture must yield before returning the root"),
            _ = std::future::ready(()) => {}
        }
        source.namespace_id().await.unwrap();
        assert_eq!(archive.reads.load(Ordering::SeqCst), 2);
    }
}
