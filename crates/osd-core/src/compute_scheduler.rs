//! Bounded workers shared by background calculations in this workspace.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const MAX_HOST_WORKERS: usize = 16;

struct WorkerPoolState {
    queue: VecDeque<Box<dyn FnOnce() + Send + 'static>>,
    spawned: usize,
    idle: usize,
    in_flight: usize,
    closed: bool,
}

pub(crate) struct HostWorkerPool {
    shared: Arc<(Mutex<WorkerPoolState>, Condvar, Condvar)>,
}

impl HostWorkerPool {
    pub(crate) fn new() -> Self {
        Self {
            shared: Arc::new((
                Mutex::new(WorkerPoolState {
                    queue: VecDeque::new(),
                    spawned: 0,
                    idle: 0,
                    in_flight: 0,
                    closed: false,
                }),
                Condvar::new(),
                Condvar::new(),
            )),
        }
    }

    pub(crate) fn submit(&self, task: impl FnOnce() + Send + 'static) -> Result<(), String> {
        let (lock, work_cv, _idle_cv) = &*self.shared;
        let mut state = lock
            .lock()
            .map_err(|_| "Workflow worker pool lock poisoned".to_string())?;
        if state.closed {
            return Err("Workflow worker pool is shutting down".into());
        }
        state.in_flight += 1;
        state.queue.push_back(Box::new(task));
        if state.queue.len() > state.idle && state.spawned < MAX_HOST_WORKERS {
            state.spawned += 1;
            let shared = Arc::clone(&self.shared);
            if let Err(err) = std::thread::Builder::new()
                .name("workflow-compute".into())
                .spawn(move || Self::worker_loop(shared))
            {
                state.spawned -= 1;
                state.in_flight = state.in_flight.saturating_sub(1);
                let _ = state.queue.pop_back();
                return Err(err.to_string());
            }
        }
        work_cv.notify_one();
        Ok(())
    }

    fn worker_loop(shared: Arc<(Mutex<WorkerPoolState>, Condvar, Condvar)>) {
        let (lock, work_cv, idle_cv) = &*shared;
        loop {
            let task = {
                let mut state = match lock.lock() {
                    Ok(g) => g,
                    Err(e) => e.into_inner(),
                };
                loop {
                    if let Some(job) = state.queue.pop_front() {
                        break Some(job);
                    }
                    if state.closed {
                        state.spawned = state.spawned.saturating_sub(1);
                        break None;
                    }
                    state.idle += 1;
                    state = match work_cv.wait(state) {
                        Ok(g) => g,
                        Err(e) => e.into_inner(),
                    };
                    state.idle = state.idle.saturating_sub(1);
                }
            };
            let Some(job) = task else {
                break;
            };
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
            let mut state = match lock.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            state.in_flight = state.in_flight.saturating_sub(1);
            if state.in_flight == 0 {
                idle_cv.notify_all();
            }
        }
    }

    pub(crate) fn wait_idle(&self, timeout: Duration) -> bool {
        let (lock, _work_cv, idle_cv) = &*self.shared;
        let deadline = Instant::now() + timeout;
        let mut state = match lock.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        while state.in_flight > 0 {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let (guard, result) = match idle_cv.wait_timeout(state, remaining) {
                Ok(res) => res,
                Err(e) => e.into_inner(),
            };
            state = guard;
            if result.timed_out() && state.in_flight > 0 {
                return false;
            }
        }
        true
    }
}

impl Drop for HostWorkerPool {
    fn drop(&mut self) {
        let (lock, work_cv, _) = &*self.shared;
        if let Ok(mut state) = lock.lock() {
            state.closed = true;
            work_cv.notify_all();
        }
    }
}
