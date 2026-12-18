//! 知识库窗口关闭后托盘进程仍运行。只在用户启用定时同步且当前已连接时工作。
use crate::quick_clip::{library::sync, locations};
use std::time::{Duration, Instant};
use tauri::AppHandle;

pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut active = None;
        let mut last = Instant::now();
        loop {
            std::thread::sleep(Duration::from_secs(15));
            let Ok(loc) = locations::current(&app) else {
                continue;
            };
            let mins = loc.prefs.sync_minutes;
            if mins == 0 || loc.order().len() != 2 || !loc.connected() {
                active = None;
                continue;
            }
            let identity = (loc.label(), loc.prefs.user.clone(), mins);
            if active.as_ref() != Some(&identity) {
                active = Some(identity);
                last = Instant::now();
            }
            if last.elapsed() < Duration::from_secs(u64::from(mins) * 60) {
                continue;
            }
            let _ = tauri::async_runtime::block_on(sync::run_and_report(&app, &loc));
            last = Instant::now();
        }
    });
}
