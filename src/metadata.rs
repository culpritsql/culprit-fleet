use crate::access::Actor;
use culprit_archive_web::MAX_CONCURRENT_REQUESTS;
use culprit_protocol::{PublishedResourceSelector, WarehouseConnectionRef};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::{
    sync::{Mutex, Semaphore, oneshot},
    time::{Instant, timeout_at},
};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS access_audit (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL DEFAULT(unixepoch()),
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    operation TEXT NOT NULL,
    archive TEXT,
    namespace TEXT,
    database_id TEXT,
    decision TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_views (
    id INTEGER PRIMARY KEY,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    document TEXT NOT NULL,
    UNIQUE(issuer, subject, document)
);";
const RECORD_ACCESS: &str = "
INSERT INTO access_audit (issuer, subject, operation, archive, namespace, database_id, decision)
VALUES (?, ?, ?, ?, ?, ?, ?)";
const MAX_SAVED: i64 = 100;

// Allow one HTTP concurrency window of active and waiting requests across
// audit writes and saved views. Reserve most of the HTTP budget for the
// archive. Queueing and SQLite file contention have independent limits.
const ADMISSION_WAIT: Duration = Duration::from_secs(2);
const SQLITE_BUSY_WAIT: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum View {
    Incident,
    Resources,
    Workload,
    Changes,
    Coverage,
    Timeline,
    Operations,
    Schema,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ArchiveRange {
    from: String,
    until: String,
    recorded_before: String,
}
impl ArchiveRange {
    fn valid(&self) -> bool {
        let parse = chrono::DateTime::parse_from_rfc3339;
        let (Ok(from), Ok(until)) = (parse(&self.from), parse(&self.until)) else {
            return false;
        };
        from < until && parse(&self.recorded_before).is_ok()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedView {
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<ArchiveRange>,
    pub connection: WarehouseConnectionRef,
    pub resource: PublishedResourceSelector,
    pub around: String,
    pub view: View,
    pub incident: Option<String>,
}
impl SavedView {
    pub fn valid(&self) -> bool {
        !self.title.trim().is_empty()
            && self.title.chars().count() <= 120
            && self.bounds.as_ref().is_none_or(ArchiveRange::valid)
            && self.resource.validate().is_ok()
            && self.connection.name.len() <= 256
            && self.connection.revision.len() <= 128
            && self.around.len() <= 40
            && chrono::DateTime::parse_from_rfc3339(&self.around).is_ok()
            && self
                .incident
                .as_ref()
                .is_none_or(|id| !id.is_empty() && id.len() <= 256)
    }
}
#[derive(Serialize)]
pub struct Bookmark {
    pub id: i64,
    #[serde(flatten)]
    pub view: SavedView,
}

#[derive(Clone)]
pub struct Metadata {
    database: Arc<Mutex<Connection>>,
    requests: Arc<Semaphore>,
}
#[derive(Debug)]
pub enum StoreError {
    Unavailable,
    Limit,
}
impl From<rusqlite::Error> for StoreError {
    fn from(_: rusqlite::Error) -> Self {
        Self::Unavailable
    }
}
impl From<serde_json::Error> for StoreError {
    fn from(_: serde_json::Error) -> Self {
        Self::Unavailable
    }
}

impl Metadata {
    pub fn open(path: &Path) -> Result<Self, rusqlite::Error> {
        let db = Connection::open(path)?;
        db.execute_batch(SCHEMA)?;
        db.busy_timeout(SQLITE_BUSY_WAIT)?;
        Ok(Self {
            database: Arc::new(Mutex::new(db)),
            requests: Arc::new(Semaphore::new(MAX_CONCURRENT_REQUESTS)),
        })
    }

    async fn transact<T: Send + 'static>(
        &self,
        job: impl FnOnce(&mut Connection) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, StoreError> {
        let deadline = Instant::now() + ADMISSION_WAIT;
        let request = Arc::clone(&self.requests)
            .try_acquire_owned()
            .map_err(|_| StoreError::Unavailable)?;
        // Queue asynchronously in FIFO order. Only the connection owner may
        // submit work to the runtime's shared blocking pool.
        let mut db = timeout_at(deadline, Arc::clone(&self.database).lock_owned())
            .await
            .map_err(|_| StoreError::Unavailable)?;
        let (start, started) = oneshot::channel();
        let worker = tokio::task::spawn_blocking(move || {
            let _request = request;
            // A disconnected or expired waiter cannot start a late write.
            // Once admitted the worker owns both guards through settlement.
            if Instant::now() >= deadline || start.send(()).is_err() {
                return Err(StoreError::Unavailable);
            }
            job(&mut db)
        });
        if !matches!(timeout_at(deadline, started).await, Ok(Ok(()))) {
            worker.abort();
            return Err(StoreError::Unavailable);
        }
        worker.await.map_err(|_| StoreError::Unavailable)?
    }

    pub async fn audit(
        &self,
        actor: Actor,
        operation: &'static str,
        archive: Option<String>,
        resource: Option<PublishedResourceSelector>,
        decision: &'static str,
    ) -> Result<(), StoreError> {
        self.transact(move |db| {
            let namespace = resource.as_ref().map(|r| r.namespace_id.as_str());
            let database = resource.as_ref().map(|r| r.database.key());
            db.execute(
                RECORD_ACCESS,
                params![
                    actor.issuer,
                    actor.subject,
                    operation,
                    archive,
                    namespace,
                    database,
                    decision
                ],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn list(&self, actor: Actor) -> Result<Vec<Bookmark>, StoreError> {
        self.transact(move |db| {
            let mut select = db.prepare(
                "SELECT id,document FROM saved_views WHERE issuer=? AND subject=? ORDER BY id DESC",
            )?;
            let mut rows = select.query(params![actor.issuer, actor.subject])?;
            let mut result = Vec::new();
            while let Some(row) = rows.next()? {
                result.push(Bookmark {
                    id: row.get(0)?,
                    view: serde_json::from_str(&row.get::<_, String>(1)?)?,
                });
            }
            Ok(result)
        })
        .await
    }

    pub async fn save(&self, actor: Actor, view: SavedView) -> Result<(), StoreError> {
        let document = serde_json::to_string(&view)?;
        self.transact(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let changed = tx.execute(
                "INSERT OR IGNORE INTO saved_views(issuer,subject,document) VALUES(?,?,?)",
                params![actor.issuer, actor.subject, document],
            )?;
            if changed > 0 {
                let count: i64 = tx.query_row(
                    "SELECT count(*) FROM saved_views WHERE issuer=? AND subject=?",
                    params![actor.issuer, actor.subject],
                    |r| r.get(0),
                )?;
                if count > MAX_SAVED {
                    return Err(StoreError::Limit);
                }
            }
            tx.commit()?;
            Ok(())
        })
        .await
    }

    pub async fn remove(&self, actor: Actor, id: i64) -> Result<(), StoreError> {
        self.transact(move |db| {
            db.execute(
                "DELETE FROM saved_views WHERE id=? AND issuer=? AND subject=?",
                params![id, actor.issuer, actor.subject],
            )?;
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn actor(issuer: &str, subject: &str) -> Actor {
        Actor {
            issuer: issuer.into(),
            subject: subject.into(),
        }
    }
    fn view(index: i64) -> SavedView {
        serde_json::from_value(serde_json::json!({
            "title":format!("View {index}"),"connection":{"name":"prod","revision":"revision"},
            "resource":{"namespace_id":"a".repeat(64),"database":"b".repeat(64)},
            "around":"2026-10-11T12:10:00Z","view":"workload","incident":null
        }))
        .unwrap()
    }
    fn assert_pending<F: Future>(future: std::pin::Pin<&mut F>) {
        use std::task::{Context, Waker};
        assert!(
            future
                .poll(&mut Context::from_waker(Waker::noop()))
                .is_pending()
        );
    }

    #[tokio::test]
    async fn a_full_queue_refuses_audits_and_cancelled_waiters_leave_no_writes() {
        let store = Metadata::open(Path::new(":memory:")).unwrap();
        let db = store.database.lock().await;
        let mut queued = Vec::new();
        for _ in 0..MAX_CONCURRENT_REQUESTS {
            let mut request =
                Box::pin(store.audit(actor("issuer", "sam"), "window", None, None, "allowed"));
            assert_pending(request.as_mut());
            queued.push(request);
        }
        let clone = store.clone();
        assert!(matches!(
            clone
                .audit(actor("issuer", "sam"), "export", None, None, "allowed")
                .await,
            Err(StoreError::Unavailable)
        ));
        drop(queued);
        assert_eq!(store.requests.available_permits(), MAX_CONCURRENT_REQUESTS);
        drop(db);
        clone
            .audit(actor("issuer", "sam"), "window", None, None, "denied")
            .await
            .unwrap();
        let db = store.database.lock().await;
        let decisions: i64 = db
            .query_row("SELECT count(*) FROM access_audit", [], |row| row.get(0))
            .unwrap();
        assert_eq!(decisions, 1);
    }

    #[tokio::test]
    async fn a_disconnected_caller_cannot_release_an_active_transaction() {
        let store = Metadata::open(Path::new(":memory:")).unwrap();
        let writer = store.clone();
        let (started, running) = oneshot::channel();
        let (release, wait) = std::sync::mpsc::channel();
        let write = tokio::spawn(async move {
            writer.transact(move |db| {
                let tx = db.transaction()?;
                tx.execute("INSERT INTO access_audit(issuer,subject,operation,decision) VALUES('test','sam','window','allowed')", [])?;
                started.send(()).unwrap();
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
                tx.commit()?;
                Ok(())
            }).await
        });
        running.await.unwrap();
        write.abort();
        assert!(write.await.unwrap_err().is_cancelled());
        assert_eq!(
            store.requests.available_permits(),
            MAX_CONCURRENT_REQUESTS - 1
        );
        assert!(store.database.try_lock().is_err());
        release.send(()).unwrap();
        let count = store
            .transact(|db| {
                Ok(
                    db.query_row("SELECT count(*) FROM access_audit", [], |row| {
                        row.get::<_, i64>(0)
                    })?,
                )
            })
            .await
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(store.requests.available_permits(), MAX_CONCURRENT_REQUESTS);
    }

    #[test]
    fn cancellation_before_a_blocking_worker_starts_skips_the_job() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        runtime.block_on(async {
            let store = Metadata::open(Path::new(":memory:")).unwrap();
            let (started, running) = oneshot::channel();
            let (release, wait) = std::sync::mpsc::channel();
            let busy = tokio::task::spawn_blocking(move || {
                started.send(()).unwrap();
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
            });
            running.await.unwrap();
            let owner = actor("issuer", "sam");
            let mut save = Box::pin(store.save(owner.clone(), view(0)));
            assert_pending(save.as_mut());
            assert!(store.database.try_lock().is_err());
            drop(save);
            release.send(()).unwrap();
            busy.await.unwrap();
            assert!(store.list(owner).await.unwrap().is_empty());
            assert_eq!(store.requests.available_permits(), MAX_CONCURRENT_REQUESTS);
        });
    }

    #[tokio::test]
    async fn external_writer_contention_fails_closed_and_recovers_without_retrying_a_late_write() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("workspace.sqlite3");
        let store = Metadata::open(&path).unwrap();
        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        let owner = actor("issuer", "sam");
        assert!(matches!(
            store
                .audit(owner.clone(), "fleet", None, None, "allowed")
                .await,
            Err(StoreError::Unavailable)
        ));
        other.execute_batch("ROLLBACK").unwrap();
        store
            .audit(owner, "fleet", None, None, "denied")
            .await
            .unwrap();
        let decisions: String = other
            .query_row(
                "SELECT group_concat(decision) FROM access_audit",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(decisions, "denied");
    }

    #[tokio::test]
    async fn saves_are_idempotent_limited_and_owned_by_issuer_and_subject() {
        let store = Metadata::open(Path::new(":memory:")).unwrap();
        let owner = actor("one", "sam");
        for n in 0..MAX_SAVED {
            store.save(owner.clone(), view(n)).await.unwrap();
        }
        store.save(owner.clone(), view(0)).await.unwrap();
        assert!(matches!(
            store.save(owner.clone(), view(MAX_SAVED)).await,
            Err(StoreError::Limit)
        ));
        let private = store.list(owner.clone()).await.unwrap();
        assert_eq!(private.len(), MAX_SAVED as usize);
        for other in [actor("two", "sam"), actor("one", "alex")] {
            assert!(store.list(other.clone()).await.unwrap().is_empty());
            store.remove(other, private[0].id).await.unwrap();
        }
        assert_eq!(
            store.list(owner.clone()).await.unwrap().len(),
            private.len()
        );
        store.remove(owner.clone(), private[0].id).await.unwrap();
        store.save(owner, view(MAX_SAVED)).await.unwrap();
    }
    #[tokio::test]
    async fn decisions_survive_reopening_the_database() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("workspace.sqlite3");
        let store = Metadata::open(&path).unwrap();
        store
            .audit(
                actor("issuer", "sam"),
                "export",
                Some("prod".into()),
                Some(view(0).resource),
                "denied",
            )
            .await
            .unwrap();
        drop(store);
        let db = Connection::open(path).unwrap();
        let result:String=db.query_row("SELECT decision FROM access_audit WHERE issuer='issuer' AND subject='sam' AND operation='export' AND archive='prod'",[],|row|row.get(0)).unwrap();
        assert_eq!(result, "denied");
    }
}
