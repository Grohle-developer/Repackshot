//! Sharing the tiles of one still between this computer and its helpers (phase Y13).
//!
//! The tiles wait in one queue. The threads of this computer take one at a time; a thread per
//! helper takes a batch, sends it, and puts the tiles it gets back into the image. A helper that
//! fails (cannot be reached, answers wrongly, takes too long) is dropped for this render and the
//! tiles it held go back to the queue, where this computer's threads (or another helper) take
//! them: the image is the same, the render only takes longer. A tile is delivered once, so no
//! tile is ever counted twice.

use super::link::{Answer, HelperLink};
use super::tiles::{self, Tile};
use crate::sha256::{hex, Sha256};
use rt_core::render::TileRect;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// Longest a helper may take for one batch of tiles.
pub const BATCH_LIMIT: Duration = Duration::from_secs(900);
/// Most tiles in one batch.
pub const MAX_BATCH: usize = 8;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct Queue {
    pending: VecDeque<usize>,
    inflight: usize,
    done: usize,
}

/// What a render shared with helpers did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Report {
    /// Helpers that were asked to take part.
    pub helpers: usize,
    /// Tiles that came back from helpers.
    pub remote: usize,
    /// Tiles this computer rendered.
    pub local: usize,
    /// Helpers dropped during the render.
    pub dropped: usize,
}

/// The tiles of one still and who renders them.
pub struct Fanout {
    queue: Mutex<Queue>,
    changed: Condvar,
    total: usize,
    links: Vec<Arc<HelperLink>>,
    rsb: Arc<Vec<u8>>,
    digest: String,
    batch: usize,
    remote: AtomicUsize,
    dropped: AtomicUsize,
}

impl Fanout {
    /// `total` tiles of the scene `rsb`, shared with `links`.
    pub fn new(links: Vec<Arc<HelperLink>>, rsb: Arc<Vec<u8>>, total: usize) -> Fanout {
        let workers = links.len() + 1;
        Fanout {
            queue: Mutex::new(Queue {
                pending: (0..total).collect(),
                inflight: 0,
                done: 0,
            }),
            changed: Condvar::new(),
            total,
            digest: hex(&Sha256::digest(&rsb)),
            batch: (total / (4 * workers)).clamp(1, MAX_BATCH),
            links,
            rsb,
            remote: AtomicUsize::new(0),
            dropped: AtomicUsize::new(0),
        }
    }

    /// The helpers taking part.
    pub fn links(&self) -> &[Arc<HelperLink>] {
        &self.links
    }

    /// Tiles not delivered yet.
    pub fn remaining(&self) -> usize {
        self.total - lock(&self.queue).done
    }

    /// Tiles delivered.
    pub fn done(&self) -> usize {
        lock(&self.queue).done
    }

    /// Tiles in all.
    pub fn total(&self) -> usize {
        self.total
    }

    /// What was done so far.
    pub fn report(&self) -> Report {
        let remote = self.remote.load(Ordering::Relaxed);
        Report {
            helpers: self.links.len(),
            remote,
            local: lock(&self.queue).done - remote,
            dropped: self.dropped.load(Ordering::Relaxed),
        }
    }

    /// A tile for this computer's threads. Waits while the queue is empty and tiles are still out
    /// (a helper that fails gives them back); `None` when every tile is delivered or `cancelled`.
    pub fn claim_local(&self, cancelled: &dyn Fn() -> bool) -> Option<usize> {
        let mut q = lock(&self.queue);
        loop {
            if cancelled() || q.done >= self.total {
                return None;
            }
            if let Some(i) = q.pending.pop_front() {
                q.inflight += 1;
                return Some(i);
            }
            q = self
                .changed
                .wait_timeout(q, Duration::from_millis(50))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    /// This computer rendered the tile it claimed.
    pub fn local_done(&self) {
        let mut q = lock(&self.queue);
        q.inflight -= 1;
        q.done += 1;
        drop(q);
        self.changed.notify_all();
    }

    /// Whether every tile is delivered (or the render was cancelled): the threads may leave.
    pub fn over(&self, cancelled: &dyn Fn() -> bool) -> bool {
        cancelled() || self.remaining() == 0
    }

    fn take_batch(&self, cancelled: &dyn Fn() -> bool) -> Vec<usize> {
        let mut q = lock(&self.queue);
        loop {
            if cancelled() || q.done >= self.total {
                return Vec::new();
            }
            if !q.pending.is_empty() {
                let n = self.batch.min(q.pending.len());
                let at = q.pending.len() - n;
                let batch: Vec<usize> = q.pending.drain(at..).collect();
                q.inflight += batch.len();
                return batch;
            }
            q = self
                .changed
                .wait_timeout(q, Duration::from_millis(50))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    fn give_back(&self, batch: &[usize]) {
        let mut q = lock(&self.queue);
        q.inflight -= batch.len();
        for &i in batch.iter().rev() {
            q.pending.push_front(i);
        }
        drop(q);
        self.changed.notify_all();
    }

    fn delivered(&self, n: usize) {
        let mut q = lock(&self.queue);
        q.inflight -= n;
        q.done += n;
        drop(q);
        self.remote.fetch_add(n, Ordering::Relaxed);
        self.changed.notify_all();
    }

    /// The loop of the thread that serves `link`: batches of tiles out, tiles back through
    /// `deliver(index, tile)`, until the render is over or the helper fails.
    pub fn drive(
        &self,
        link: &HelperLink,
        grid: &[TileRect],
        samples: u32,
        mask: u32,
        cancelled: &(dyn Fn() -> bool + Sync),
        deliver: &(dyn Fn(usize, Tile) + Sync),
    ) {
        loop {
            let batch = self.take_batch(cancelled);
            if batch.is_empty() {
                return;
            }
            match self.ask(link, &batch, grid, samples, mask, cancelled) {
                Ok(got) => {
                    let n = got.len();
                    for (i, tile) in got {
                        deliver(i, tile);
                    }
                    self.delivered(n);
                }
                Err(why) => {
                    self.give_back(&batch);
                    if !cancelled() {
                        crate::log!(
                            "network render: helper {} dropped for this render: {why}",
                            link.peer.name
                        );
                        self.dropped.fetch_add(1, Ordering::Relaxed);
                    }
                    return;
                }
            }
        }
    }

    fn ask(
        &self,
        link: &HelperLink,
        batch: &[usize],
        grid: &[TileRect],
        samples: u32,
        mask: u32,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<(usize, Tile)>, String> {
        let list: Vec<String> = batch.iter().map(usize::to_string).collect();
        let target = format!(
            "/net/tiles?scene={}&mask={mask}&samples={samples}&tiles={}",
            self.digest,
            list.join(",")
        );
        let mut answer = link.call("POST", &target, b"", cancelled, BATCH_LIMIT)?;
        if answer.status == 404 && answer.code().as_deref() == Some("no-scene") {
            let up = format!("/net/scene?scene={}", self.digest);
            let stored: Answer = link.call("PUT", &up, &self.rsb, cancelled, BATCH_LIMIT)?;
            if stored.status != 200 {
                return Err(stored.problem());
            }
            answer = link.call("POST", &target, b"", cancelled, BATCH_LIMIT)?;
        }
        if answer.status != 200 {
            return Err(answer.problem());
        }
        let wanted: Vec<(usize, TileRect)> = batch.iter().map(|&i| (i, grid[i])).collect();
        tiles::decode(&answer.body, &wanted, mask)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fanout(total: usize) -> Fanout {
        Fanout::new(Vec::new(), Arc::new(vec![1, 2, 3]), total)
    }

    #[test]
    fn local_threads_take_every_tile_once_and_then_stop() {
        let f = fanout(5);
        let never = || false;
        let mut got = Vec::new();
        while let Some(i) = f.claim_local(&never) {
            got.push(i);
            f.local_done();
        }
        assert_eq!(got, vec![0, 1, 2, 3, 4]);
        assert_eq!(f.remaining(), 0);
        assert_eq!(
            f.report(),
            Report {
                helpers: 0,
                remote: 0,
                local: 5,
                dropped: 0
            }
        );
    }

    #[test]
    fn the_tiles_of_a_failed_batch_go_back_to_be_taken_again() {
        let f = fanout(10);
        let batch = f.take_batch(&|| false);
        assert_eq!(batch, vec![8, 9]);
        // Another batch is taken from the end too; both fail.
        let second = f.take_batch(&|| false);
        f.give_back(&second);
        f.give_back(&batch);
        let mut got = Vec::new();
        while let Some(i) = f.claim_local(&|| false) {
            got.push(i);
            f.local_done();
        }
        got.sort_unstable();
        assert_eq!(got, (0..10).collect::<Vec<_>>(), "every tile exactly once");
    }

    #[test]
    fn a_delivered_batch_counts_as_remote() {
        let f = fanout(4);
        let batch = f.take_batch(&|| false);
        f.delivered(batch.len());
        while let Some(_i) = f.claim_local(&|| false) {
            f.local_done();
        }
        let r = f.report();
        assert_eq!(r.remote, batch.len());
        assert_eq!(r.remote + r.local, 4);
    }

    #[test]
    fn a_cancelled_render_releases_waiting_threads() {
        let f = fanout(2);
        let a = f.claim_local(&|| false);
        let b = f.claim_local(&|| false);
        assert!(a.is_some() && b.is_some());
        // Both tiles are out and not delivered: a third claim would wait, unless cancelled.
        assert_eq!(f.claim_local(&|| true), None);
        assert!(f.take_batch(&|| true).is_empty());
        assert!(f.over(&|| true));
    }

    #[test]
    fn batches_are_small_when_there_are_few_tiles() {
        assert_eq!(fanout(3).batch, 1);
        assert_eq!(fanout(1000).batch, MAX_BATCH);
    }
}
