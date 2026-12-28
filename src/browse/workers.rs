//! Keep page decoding and ranking away from the async HTTP executor.
//! One permit covers the result buffer, worker and JSON encoding, even when
//! the request that owned the worker disappears during computation.
use crate::capacity::{ArchiveCapacity, Capacity, Reservation};
use culprit_model::{
    Result,
    error_detail::{CollectionStop, DeliveryProblem},
};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

// Bound retained result buffers independently of CPU parallelism. A single
// core may overlap network reads while running just one projection at a time.
const MAX_LARGE_PAGES: usize = 4;

pub(crate) struct PagePool {
    buffers: Capacity,
    cpu: Arc<Semaphore>,
}

impl PagePool {
    pub fn new(archive_count: usize) -> Self {
        let parallelism = std::thread::available_parallelism().map_or(1, usize::from);
        Self {
            buffers: Capacity::new(MAX_LARGE_PAGES, archive_count),
            cpu: Arc::new(Semaphore::new(parallelism.min(MAX_LARGE_PAGES))),
        }
    }

    pub fn for_archive(&self) -> Workers {
        Workers {
            buffers: self.buffers.for_archive(),
            cpu: self.cpu.clone(),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Workers {
    buffers: ArchiveCapacity,
    cpu: Arc<Semaphore>,
}

impl Workers {
    /// Compact replies are bounded by HTTP admission and their byte ceiling.
    /// They share CPU capacity without waiting for Triage's larger reads.
    pub(super) fn compact(&self) -> PagePermit {
        PagePermit {
            buffer: None,
            cpu: self.cpu.clone(),
        }
    }

    pub(super) async fn reserve(&self) -> Result<PagePermit> {
        let buffer = self
            .buffers
            .reserve()
            .await
            .ok_or_else(|| CollectionStop::Cancelled.error())?;
        Ok(PagePermit {
            buffer: Some(buffer),
            cpu: self.cpu.clone(),
        })
    }
}

pub(super) struct PagePermit {
    buffer: Option<Reservation>,
    cpu: Arc<Semaphore>,
}

pub(super) fn check_active(cancel: &CancellationToken) -> Result<()> {
    if cancel.is_cancelled() {
        return Err(CollectionStop::Cancelled.error());
    }
    Ok(())
}

impl PagePermit {
    pub(super) async fn render<T, F>(self, render: F) -> Result<T>
    where
        F: FnOnce(&CancellationToken) -> Result<T> + Send + 'static,
        T: Send + 'static,
    {
        let cpu = self
            .cpu
            .acquire_owned()
            .await
            .map_err(|_| CollectionStop::Cancelled.error())?;
        let canceled = CancellationToken::new();
        let _cancel_on_drop = canceled.clone().drop_guard();
        tokio::task::spawn_blocking(move || {
            let _resources = (self.buffer, cpu);
            check_active(&canceled)?;
            render(&canceled)
        })
        .await
        .map_err(|_| DeliveryProblem::Integrity.error())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};
    use tokio::sync::oneshot;

    fn one_worker() -> Workers {
        Workers {
            buffers: Capacity::new(1, 1).for_archive(),
            cpu: Arc::new(Semaphore::new(1)),
        }
    }

    #[tokio::test]
    async fn compact_answers_share_cpu_without_taking_a_large_buffer() {
        let workers = one_worker();
        let held = workers.reserve().await.unwrap();
        let cpu = workers.cpu.clone();
        let available = workers
            .compact()
            .render(move |_| Ok(cpu.available_permits()))
            .await
            .unwrap();
        assert_eq!(available, 0);
        assert!(workers.buffers.try_enter().is_none());
        drop(held);
        assert!(workers.buffers.try_enter().is_some());
        assert_eq!(workers.cpu.available_permits(), 1);
    }

    #[tokio::test]
    async fn cancellation_reaches_the_worker_and_does_not_release_its_slot_early() {
        let workers = one_worker();
        let permit = workers.reserve().await.unwrap();
        let (started, ready) = oneshot::channel();
        let (finish, wait) = mpsc::channel();
        let (observed, result) = oneshot::channel();
        let request = tokio::spawn(permit.render(move |cancel| {
            started.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(5)).unwrap();
            observed.send(check_active(cancel).is_err()).unwrap();
            Ok(())
        }));
        ready.await.unwrap();
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        assert!(workers.buffers.try_enter().is_none());
        assert_eq!(workers.cpu.available_permits(), 0);
        finish.send(()).unwrap();
        assert!(result.await.unwrap());
        let next = workers.reserve().await.unwrap();
        assert_eq!(next.render(|_| Ok(12)).await.unwrap(), 12);
    }

    #[tokio::test]
    async fn an_invalid_page_retains_its_error_and_does_not_block_the_next() {
        let workers = one_worker();
        let result = workers
            .reserve()
            .await
            .unwrap()
            .render::<(), _>(|_| Err(DeliveryProblem::Integrity.error()))
            .await;
        assert_eq!(
            result.unwrap_err().detail,
            DeliveryProblem::Integrity.error().detail
        );
        assert!(workers.buffers.try_enter().is_some());
        assert_eq!(workers.cpu.available_permits(), 1);
    }
}
