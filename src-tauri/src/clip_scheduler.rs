//! 双位置的后台同步由一个托盘线程串行驱动。写入方可能持有文件锁，只发送库标识。
//! 仅在自动同步已开启时工作。启动、重连和定时检查都从实际文件恢复，不依赖内存队列。
use crate::quick_clip::{
    library::sync,
    locations::{self, Locations},
};
use std::{
    sync::{mpsc, OnceLock},
    time::{Duration, Instant},
};
use tauri::AppHandle;

const POLL: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_secs(1);
static EVENTS: OnceLock<mpsc::Sender<String>> = OnceLock::new();

pub fn changed(loc: &Locations) {
    if let Some(tx) = EVENTS.get() {
        let _ = tx.send(loc.identity());
    }
}

#[derive(PartialEq)]
struct Config {
    identity: String,
    interval: Duration,
    on_change: bool,
    research: bool,
}
impl Config {
    fn from(loc: &Locations) -> Option<Self> {
        loc.auto_sync().then(|| Self {
            identity: loc.identity(),
            interval: Duration::from_secs(u64::from(loc.prefs.sync_minutes) * 60),
            on_change: !loc.prefs.scheduled_only,
            research: loc.prefs.sync_research,
        })
    }
}

struct Schedule {
    config: Config,
    periodic: Instant,
    probe: Instant,
    revision: Option<String>,
    disconnected: bool,
    dirty: Option<Instant>,
    retry: Option<Instant>,
    backoff: Duration,
}
impl Schedule {
    fn new(config: Config, now: Instant) -> Self {
        Self {
            periodic: now + config.interval,
            probe: now,
            revision: None,
            disconnected: false,
            dirty: config.on_change.then_some(now + QUIET),
            retry: None,
            backoff: POLL,
            config,
        }
    }
    fn notify(&mut self, identity: &str, now: Instant) {
        if self.config.on_change && identity == self.config.identity {
            // 首次写入后最多等一秒，避免连续保存导致一直不上传。
            self.dirty.get_or_insert(now + QUIET);
        }
    }
    fn observed(&mut self, now: Instant, result: Result<Option<String>, String>) {
        match result {
            Ok(revision) => {
                // 只记录同步前看到的值。若同步期间有另一台设备写入，下次探测仍会发现。
                // 自己上传引起的回显最多再核对一次，不修改相同内容，也不刷新阅读区。
                if self.disconnected || (revision.is_some() && self.revision != revision) {
                    self.dirty = Some(now);
                    self.retry = None;
                    self.backoff = POLL;
                }
                self.revision = revision;
                self.probe = now
                    + if self.revision.is_some() {
                        POLL
                    } else {
                        self.config.interval
                    };
                self.disconnected = false;
            }
            Err(_) => {
                self.disconnected = true;
                self.probe = now + POLL;
            }
        }
    }
    fn due(&self, now: Instant) -> bool {
        if let Some(retry) = self.retry {
            return now >= retry;
        }
        now >= self.periodic || self.dirty.is_some_and(|at| now >= at)
    }
    fn finished(&mut self, now: Instant, ok: bool) {
        self.dirty = None;
        if now >= self.periodic {
            self.periodic = now + self.config.interval;
        }
        if ok {
            self.retry = None;
            self.backoff = POLL;
        } else {
            self.retry = Some(now + self.backoff);
            self.backoff = (self.backoff * 2).min(Duration::from_secs(60));
        }
    }
}

pub fn start(app: AppHandle) {
    let (tx, rx) = mpsc::channel();
    if EVENTS.set(tx).is_err() {
        return;
    }
    std::thread::spawn(move || {
        worker(
            rx,
            || locations::current(&app),
            |loc| tauri::async_runtime::block_on(sync::run_and_report(&app, loc, true)),
        );
    });
}

pub(crate) fn worker(
    rx: mpsc::Receiver<String>,
    current: impl Fn() -> Result<Locations, String>,
    run: impl Fn(&Locations) -> Result<sync::Report, String>,
) {
    let mut active: Option<Schedule> = None;
    loop {
        let event = match rx.recv_timeout(QUIET) {
            Ok(id) => Some(id),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        let Ok(loc) = current() else {
            continue;
        };
        let Some(config) = Config::from(&loc) else {
            active = None;
            continue;
        };
        let now = Instant::now();
        if active.as_ref().map(|s| &s.config) != Some(&config) {
            active = Some(Schedule::new(config, now));
        }
        let plan = active.as_mut().unwrap();
        for id in event.into_iter().chain(rx.try_iter()) {
            plan.notify(&id, now);
        }
        if plan.config.on_change && now >= plan.probe {
            let revision = tauri::async_runtime::block_on(loc.sync_revision());
            plan.observed(Instant::now(), revision);
        }
        if !plan.due(Instant::now()) {
            continue;
        }
        let result = run(&loc);
        // 冲突需要用户判断，留给下一次更改或定时核对。网络错误、写入中断和锁竞争才重试。
        let ok = result.is_ok_and(|report| {
            report.skipped.is_empty()
                || !report.conflicts.is_empty()
                || !report.research_conflicts.is_empty()
        });
        plan.finished(Instant::now(), ok);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config() -> Config {
        Config {
            identity: "A".into(),
            interval: Duration::from_secs(900),
            on_change: true,
            research: true,
        }
    }
    #[test]
    fn coalesces_only_active_library_and_preserves_periodic_check() {
        let t = Instant::now();
        let mut s = Schedule::new(config(), t);
        s.finished(t, true);
        s.notify("B", t);
        assert!(!s.due(t + POLL));
        s.notify("A", t);
        s.notify("A", t + QUIET / 2);
        assert!(!s.due(t + QUIET / 2));
        assert!(s.due(t + QUIET));
        s.finished(t + QUIET, true);
        assert!(!s.due(t + POLL));
        assert!(s.due(t + config().interval));
        let mut slow = Schedule::new(
            Config {
                on_change: false,
                ..config()
            },
            t,
        );
        slow.notify("A", t);
        assert!(!slow.due(t + POLL));
        assert!(slow.due(t + config().interval));
    }
    #[test]
    fn change_during_sync_and_reconnect_are_not_lost() {
        let t = Instant::now();
        let mut s = Schedule::new(config(), t);
        s.observed(t, Ok(Some("first".into())));
        assert!(s.due(t));
        s.finished(t, true);
        s.observed(t + POLL, Ok(Some("second".into())));
        assert!(s.due(t + POLL));
        s.finished(t + POLL, false);
        s.observed(t + POLL, Ok(Some("second".into())));
        assert!(!s.due(t + POLL));
        assert!(s.due(t + POLL * 2));
        s.finished(t + POLL * 2, true);
        s.observed(t + POLL * 3, Ok(Some("second".into())));
        assert!(!s.due(t + POLL * 3));
        s.observed(t + POLL * 4, Err("offline".into()));
        s.observed(t + POLL * 5, Ok(Some("second".into())));
        assert!(s.due(t + POLL * 5));
    }
}
