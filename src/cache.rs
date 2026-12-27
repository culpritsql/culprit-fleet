//! Short-lived verified response bytes. Callers authorize and audit every read before lookup.
use axum::body::Bytes;
use std::{
    collections::HashMap,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tokio::sync::Notify;

pub(crate) struct ByteCache {
    byte_capacity: usize,
    max_entries: usize,
    entries: Mutex<Entries>,
    changed: Notify,
}

// A reserved key has no value until its owner successfully finishes the read.
type Entries = HashMap<Box<str>, Option<Saved>>;

struct Saved {
    body: Bytes,
    loaded: Instant,
    last_used: Instant,
    ttl: Duration,
}

impl Saved {
    fn fresh(&self, now: Instant, ttl: Duration) -> bool {
        now.duration_since(self.loaded) < self.ttl.min(ttl)
    }
}

enum Lookup<'a> {
    Hit(Bytes),
    Load(Reservation<'a>),
    Wait,
}

impl ByteCache {
    pub(crate) fn new(byte_capacity: usize, max_entries: usize) -> Self {
        Self {
            byte_capacity,
            max_entries,
            entries: Mutex::default(),
            changed: Notify::new(),
        }
    }

    pub(crate) async fn get_or_load<E, F>(
        &self,
        key: String,
        ttl: Duration,
        load: impl FnOnce() -> F,
    ) -> Result<Bytes, E>
    where
        F: Future<Output = Result<Bytes, E>>,
    {
        if ttl.is_zero()
            || self.max_entries == 0
            || self.byte_capacity == 0
            || key.len() > self.byte_capacity
        {
            return load().await;
        }
        loop {
            // Register before checking so a concurrent completion cannot be missed.
            let changed = self.changed.notified();
            match self.lookup(&key, ttl) {
                Lookup::Hit(body) => return Ok(body),
                Lookup::Wait => changed.await,
                Lookup::Load(reservation) => {
                    let body = load().await?;
                    return Ok(reservation.save(body, ttl));
                }
            }
        }
    }

    fn entries(&self) -> MutexGuard<'_, Entries> {
        self.entries
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    fn lookup<'a>(&'a self, key: &'a str, ttl: Duration) -> Lookup<'a> {
        let mut entries = self.entries();
        let now = Instant::now();
        match entries.get_mut(key) {
            Some(None) => return Lookup::Wait,
            Some(Some(saved)) if saved.fresh(now, ttl) => {
                saved.last_used = now;
                return Lookup::Hit(saved.body.clone());
            }
            Some(_) => {
                entries.remove(key);
            }
            None => {}
        }
        if !self.make_room(&mut entries, key.len(), 1) {
            return Lookup::Wait;
        }
        entries.insert(key.into(), None);
        Lookup::Load(Reservation {
            cache: self,
            key,
            saved: false,
        })
    }

    /// Count both pending and completed keys. Only completed reads may be evicted.
    fn make_room(&self, entries: &mut Entries, bytes: usize, slots: usize) -> bool {
        let now = Instant::now();
        entries.retain(|_, slot| {
            slot.as_ref()
                .is_none_or(|saved| saved.fresh(now, saved.ttl))
        });
        let mut used = entries
            .iter()
            .map(|(key, value)| key.len() + value.as_ref().map_or(0, |saved| saved.body.len()))
            .sum::<usize>();
        while entries.len() > self.max_entries - slots || bytes > self.byte_capacity - used {
            let oldest = entries
                .iter()
                .filter_map(|(key, value)| value.as_ref().map(|saved| (key, saved)))
                .min_by_key(|(_, saved)| saved.last_used);
            let Some((key, saved)) = oldest else {
                return false;
            };
            used -= key.len() + saved.body.len();
            let evicted = key.clone();
            entries.remove(&evicted);
        }
        true
    }
}

/// The request owns its load. Cancellation or an error releases its key without
/// publishing a value, so a waiting caller can take over with its own loader.
struct Reservation<'a> {
    cache: &'a ByteCache,
    key: &'a str,
    saved: bool,
}

impl Reservation<'_> {
    fn save(mut self, body: Bytes, ttl: Duration) -> Bytes {
        if body.len() > self.cache.byte_capacity - self.key.len() {
            return body;
        }
        // A tiny Bytes slice can pin a much larger buffer. Convert outside the lock,
        // reusing an already exact, uniquely owned response allocation.
        let body = Bytes::from(Vec::<u8>::from(body).into_boxed_slice());
        let mut entries = self.cache.entries();
        if self.cache.make_room(&mut entries, body.len(), 0) {
            let now = Instant::now();
            let slot = entries.get_mut(self.key).expect("reserved key");
            *slot = Some(Saved {
                body: body.clone(),
                loaded: now,
                last_used: now,
                ttl,
            });
            self.saved = true;
        }
        body
    }
}

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        if !self.saved {
            self.cache.entries().remove(self.key);
        }
        self.cache.changed.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        future::{pending, ready},
        pin::Pin,
        task::{Context, Poll, Waker},
    };

    const TTL: Duration = Duration::from_secs(60);

    async fn read(cache: &ByteCache, key: &str, body: &'static str) -> Bytes {
        cache
            .get_or_load(key.to_owned(), TTL, || {
                ready(Ok::<_, ()>(Bytes::from(body)))
            })
            .await
            .unwrap()
    }

    // Poll in a specified order so cancellation and races need no sleeps or spawned tasks.
    fn poll<F: Future>(future: &mut Pin<Box<F>>) -> Poll<F::Output> {
        future
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
    }

    #[test]
    fn same_key_shares_a_read_while_other_keys_are_independent() {
        let cache = ByteCache::new(100, 2);
        let (send, receive) = tokio::sync::oneshot::channel();
        let mut owner = Box::pin(cache.get_or_load("first".into(), TTL, || async {
            receive.await.map(Bytes::from)
        }));
        let mut waiting = Box::pin(read(&cache, "first", "duplicate"));
        assert!(poll(&mut owner).is_pending());
        assert!(poll(&mut waiting).is_pending());
        assert_eq!(
            poll(&mut Box::pin(read(&cache, "second", "other"))),
            Poll::Ready(Bytes::from("other"))
        );
        send.send("loaded").unwrap();
        assert!(matches!(poll(&mut owner), Poll::Ready(Ok(_))));
        assert_eq!(poll(&mut waiting), Poll::Ready(Bytes::from("loaded")));
    }

    #[test]
    fn cancelling_an_owner_releases_its_key_and_a_waiting_reader_takes_over() {
        let cache = ByteCache::new(10, 1);
        let mut owner =
            Box::pin(cache.get_or_load("key".into(), TTL, pending::<Result<Bytes, ()>>));
        let mut waiting = Box::pin(read(&cache, "key", "next"));
        assert!(poll(&mut owner).is_pending());
        assert!(poll(&mut waiting).is_pending());
        drop(owner);
        assert_eq!(poll(&mut waiting), Poll::Ready(Bytes::from("next")));
    }

    #[test]
    fn admission_bounds_pending_keys_by_count_and_bytes() {
        for cache in [ByteCache::new(100, 1), ByteCache::new(5, 2)] {
            let mut first =
                Box::pin(cache.get_or_load("aaa".into(), TTL, pending::<Result<Bytes, ()>>));
            let mut next = Box::pin(read(&cache, "bbb", "ok"));
            assert!(poll(&mut first).is_pending());
            assert!(poll(&mut next).is_pending());
            assert_eq!(cache.entries().len(), 1);
            drop(first);
            assert_eq!(poll(&mut next), Poll::Ready(Bytes::from("ok")));
        }
    }

    #[tokio::test]
    async fn failures_and_oversized_results_are_not_cached() {
        let cache = ByteCache::new(5, 2);
        let failed = cache
            .get_or_load("key".into(), TTL, || ready(Err("failed")))
            .await;
        assert_eq!(failed, Err("failed"));
        assert!(cache.entries().is_empty());
        assert_eq!(read(&cache, "key", "big").await, "big");
        assert_eq!(read(&cache, "longer", "x").await, "x");
        assert!(cache.entries().is_empty());
        assert_eq!(read(&cache, "key", "ok").await, "ok");
        assert_eq!(read(&cache, "key", "other").await, "ok");
    }

    #[tokio::test]
    async fn a_small_slice_cannot_keep_its_large_backing_buffer_in_the_cache() {
        let cache = ByteCache::new(4, 1);
        let original = Bytes::from(vec![42; 4096]);
        let small = original.slice(..1);
        let reply = cache
            .get_or_load("key".into(), TTL, || ready(Ok::<_, ()>(small)))
            .await
            .unwrap();
        assert_eq!(reply.as_ref(), &[42]);
        assert!(original.is_unique());
        assert_eq!(read(&cache, "key", "changed").await, reply);
    }

    #[tokio::test]
    async fn eviction_accounts_for_keys_and_prefers_recently_used_replies() {
        for cache in [ByteCache::new(100, 2), ByteCache::new(6, 8)] {
            read(&cache, "aa", "a").await;
            read(&cache, "bb", "b").await;
            assert_eq!(read(&cache, "aa", "new").await, "a");
            read(&cache, "cc", "c").await;
            assert_eq!(read(&cache, "aa", "new").await, "a");
            assert_eq!(read(&cache, "bb", "r").await, "r");
        }
    }

    #[tokio::test]
    async fn expiry_runs_from_completion_and_a_longer_lookup_cannot_extend_it() {
        let cache = ByteCache::new(100, 2);
        read(&cache, "key", "old").await;
        cache
            .entries()
            .get_mut("key")
            .unwrap()
            .as_mut()
            .unwrap()
            .loaded -= TTL;
        let expired = cache
            .get_or_load("key".into(), TTL * 2, || {
                ready(Ok::<_, ()>(Bytes::from("new")))
            })
            .await;
        assert_eq!(expired.unwrap(), "new");
        let bypass = cache
            .get_or_load("key".into(), Duration::ZERO, || {
                ready(Ok::<_, ()>(Bytes::from("fresh")))
            })
            .await;
        assert_eq!(bypass.unwrap(), "fresh");
        assert_eq!(read(&cache, "key", "unexpected").await, "new");
    }
}
