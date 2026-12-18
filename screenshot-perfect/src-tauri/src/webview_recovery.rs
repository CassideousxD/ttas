//! Recovers from WebView2 crashes on Windows.
//!
//! The whole UI is drawn by separate WebView2 processes. If one dies (for example because an
//! overlay tool injected a faulty DLL into it) the app process survives with a blank window.
//! A dead page is reloaded in place; a dead browser process cannot be reused, so the app relaunches.

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::ProcessFailedEventHandler;
use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
use windows::core::HSTRING;

/// Carries the number of back-to-back recoveries over to the relaunched process.
const ATTEMPTS_ENV: &str = "TIMETABLE_WEBVIEW_RECOVERIES";
const MAX_ATTEMPTS: u32 = 3;
/// A crash after running this long is treated as a new problem, not part of a crash loop.
const STABLE_AFTER: Duration = Duration::from_secs(60);

static ATTEMPTS: AtomicU32 = AtomicU32::new(0);

/// Returns the number of this recovery attempt, or `None` when the app is stuck in a crash loop.
fn next_attempt(previous: u32, ran_for: Duration) -> Option<u32> {
    let attempt = if ran_for >= STABLE_AFTER { 1 } else { previous + 1 };
    (attempt <= MAX_ATTEMPTS).then_some(attempt)
}

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let previous = std::env::var(ATTEMPTS_ENV).ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    ATTEMPTS.store(previous, Ordering::SeqCst);

    let app = tauri::Manager::app_handle(window).clone();
    window.with_webview(move |webview| {
        let last_start = std::sync::Mutex::new(Instant::now());
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            unsafe { args.ProcessFailedKind(&mut kind)? };
            let browser_died = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
            // WebView2 restarts its GPU and utility processes by itself, and an unresponsive
            // page may still recover, so neither needs any action here.
            if !browser_died && kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                return Ok(());
            }

            let ran_for = {
                let mut start = last_start.lock().unwrap_or_else(|e| e.into_inner());
                std::mem::replace(&mut *start, Instant::now()).elapsed()
            };
            let Some(attempt) = next_attempt(ATTEMPTS.load(Ordering::SeqCst), ran_for) else {
                give_up(app.clone());
                return Ok(());
            };
            ATTEMPTS.store(attempt, Ordering::SeqCst);
            eprintln!("[webview-recovery] WebView2 failed (kind {}), recovery attempt {attempt}", kind.0);

            if browser_died {
                relaunch(app.clone(), attempt);
            } else if let Some(webview) = sender {
                unsafe { webview.Reload()? };
            }
            Ok(())
        }));

        let mut token = 0;
        let added = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.add_ProcessFailed(&handler, &mut token))
        };
        if let Err(e) = added {
            eprintln!("[webview-recovery] could not watch WebView2: {e}");
        }
    })
}

fn relaunch(app: AppHandle, attempt: u32) {
    std::thread::spawn(move || {
        // Let a running solve save its result first; it does not need the window.
        while crate::SCHEDULING_IN_PROGRESS.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(200));
        }
        let started = std::env::current_exe().and_then(|exe| {
            std::process::Command::new(exe)
                .args(std::env::args_os().skip(1))
                .env(ATTEMPTS_ENV, attempt.to_string())
                .spawn()
        });
        match started {
            Ok(_) => app.exit(0),
            Err(e) => {
                eprintln!("[webview-recovery] relaunch failed: {e}");
                give_up(app);
            }
        }
    });
}

fn give_up(app: AppHandle) {
    std::thread::spawn(move || {
        let text = HSTRING::from(
            "The part of Windows that draws this app's window (WebView2) keeps crashing, so the app has to close. Your saved timetables are safe.\n\n\
             Overlay tools such as RivaTuner Statistics Server or MSI Afterburner are a common cause. Close them and open Timetable Scheduler again.",
        );
        unsafe { MessageBoxW(None, &text, &HSTRING::from("Timetable Scheduler"), MB_OK | MB_ICONERROR) };
        app.exit(1);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_after_repeated_quick_crashes() {
        let quick = Duration::from_secs(4);
        assert_eq!(next_attempt(0, quick), Some(1));
        assert_eq!(next_attempt(2, quick), Some(3));
        assert_eq!(next_attempt(3, quick), None);
    }

    #[test]
    fn a_stable_run_resets_the_count() {
        assert_eq!(next_attempt(3, STABLE_AFTER), Some(1));
    }
}
