//! Bound concurrent work across the directory. With several archives configured,
//! leave at least half the slots free of any single slow archive.
use std::sync::Arc;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

pub(crate) struct Capacity {
    total: Arc<Semaphore>,
    per_archive: usize,
}

impl Capacity {
    pub fn new(limit: usize, archive_count: usize) -> Self {
        let per_archive = if archive_count > 1 {
            limit.div_ceil(2)
        } else {
            limit
        };
        Self {
            total: Arc::new(Semaphore::new(limit)),
            per_archive,
        }
    }

    pub fn for_archive(&self) -> ArchiveCapacity {
        ArchiveCapacity {
            total: self.total.clone(),
            local: Arc::new(Semaphore::new(self.per_archive)),
        }
    }
}

#[derive(Clone)]
pub(crate) struct ArchiveCapacity {
    total: Arc<Semaphore>,
    local: Arc<Semaphore>,
}

pub(crate) struct Reservation {
    _local: OwnedSemaphorePermit,
    _total: OwnedSemaphorePermit,
}

impl ArchiveCapacity {
    /// Reject excess requests immediately, before starting any I/O.
    pub fn try_enter(&self) -> Option<Reservation> {
        Some(Reservation {
            _local: self.local.clone().try_acquire_owned().ok()?,
            _total: self.total.clone().try_acquire_owned().ok()?,
        })
    }

    /// Only admitted requests can queue for a large page. Take the local
    /// turn first so a slow archive never waits while holding a global slot.
    pub async fn reserve(&self) -> Option<Reservation> {
        Some(Reservation {
            _local: self.local.clone().acquire_owned().await.ok()?,
            _total: self.total.clone().acquire_owned().await.ok()?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{future::poll_fn, task::Poll};

    #[tokio::test]
    async fn a_stalled_archive_leaves_space_for_other_archives() {
        let pool = Capacity::new(4, 3);
        let slow = pool.for_archive();
        let other = pool.for_archive();
        let third = pool.for_archive();
        let _one = slow.try_enter().unwrap();
        let _two = slow.clone().try_enter().unwrap();
        assert!(slow.try_enter().is_none());
        let mut queued = Box::pin(slow.reserve());
        poll_fn(|cx| {
            assert!(queued.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        let _three = other.try_enter().unwrap();
        let four = other.try_enter().unwrap();
        assert!(third.try_enter().is_none());
        drop(four);
        assert!(third.try_enter().is_some());
        drop(queued);
        drop(_one);
        assert!(slow.try_enter().is_some());
    }

    #[tokio::test]
    async fn cancelling_a_global_wait_releases_the_local_reservation() {
        let pool = Capacity::new(2, 3);
        let first = pool.for_archive().try_enter().unwrap();
        let _second = pool.for_archive().try_enter().unwrap();
        let third = pool.for_archive();
        let mut waiting = Box::pin(third.reserve());
        poll_fn(|cx| {
            assert!(waiting.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
        drop(waiting);
        drop(first);
        assert!(third.try_enter().is_some());
    }

    #[test]
    fn one_archive_can_use_the_full_budget() {
        let archive = Capacity::new(2, 1).for_archive();
        let _first = archive.try_enter().unwrap();
        let _second = archive.try_enter().unwrap();
        assert!(archive.try_enter().is_none());
    }
}
