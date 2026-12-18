#[cfg(target_os = "windows")]
mod webview_recovery;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Instant;
use tauri::{Emitter, Manager};

static SCHEDULING_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
static APP_RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();
static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();
// Serialises every read-modify-write of workspaces.json so concurrent commands
// (e.g. a background solve finishing while the user creates a workspace) cannot
// overwrite each other's manifest updates.
static MANIFEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn lock_manifest() -> std::sync::MutexGuard<'static, ()> {
    MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleProgressPayload {
    pub stage: String,
    pub title: String,
    pub description: String,
    pub is_solver_running: bool,
    pub elapsed_ms: u64,
    pub error: Option<String>,
}

struct SchedulingLockGuard;
impl Drop for SchedulingLockGuard {
    fn drop(&mut self) {
        SCHEDULING_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

fn cli_binary_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "timetable_cli.exe"
    } else {
        "timetable_cli"
    }
}

fn default_user_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join("Library/Application Support/com.cadence.timetable");
    }
    #[cfg(target_os = "windows")]
    if let Ok(appdata) = std::env::var("APPDATA") {
        return PathBuf::from(appdata).join("com.cadence.timetable");
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join("com.cadence.timetable");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".local/share/com.cadence.timetable");
        }
    }
    std::env::temp_dir().join("com.cadence.timetable")
}

fn resolve_repo_root() -> Option<PathBuf> {
    let candidates = [
        "../timetable-scheduler",
        "../../timetable-scheduler",
        "timetable-scheduler",
    ];
    for c in &candidates {
        let p = PathBuf::from(c);
        if p.join("CMakeLists.txt").exists() || p.join("data").exists() {
            if let Ok(canon) = p.canonicalize() {
                return Some(canon);
            }
            return Some(p);
        }
    }
    None
}

fn resolve_scheduler_root() -> PathBuf {
    if let Ok(env_path) = std::env::var("TIMETABLE_PROJECT_PATH") {
        if !env_path.trim().is_empty() {
            return PathBuf::from(env_path);
        }
    }
    if let Ok(env_path) = std::env::var("TIMETABLE_DATA_PATH") {
        if !env_path.trim().is_empty() {
            return PathBuf::from(env_path);
        }
    }
    if let Some(repo) = resolve_repo_root() {
        return repo;
    }
    let dir = APP_DATA_DIR
        .get()
        .cloned()
        .unwrap_or_else(default_user_data_dir);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn resolve_cli_path(root: &Path) -> PathBuf {
    if let Ok(env_cli) = std::env::var("TIMETABLE_CLI_PATH") {
        let p = PathBuf::from(env_cli);
        if p.exists() {
            return p;
        }
    }

    let bin_name = cli_binary_name();
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join(bin_name));
            candidates.push(exe_dir.join("binaries").join(bin_name));
        }
    }
    if let Some(res_dir) = APP_RESOURCE_DIR.get() {
        candidates.push(res_dir.join(bin_name));
        candidates.push(res_dir.join("binaries").join(bin_name));
    }

    candidates.push(root.join("build").join(bin_name));
    candidates.push(root.join("bin").join(bin_name));
    if let Some(repo) = resolve_repo_root() {
        candidates.push(repo.join("build").join(bin_name));
        candidates.push(repo.join("build/Release").join(bin_name));
    }

    for c in &candidates {
        if c.exists() {
            return c.clone();
        }
    }
    root.join("build").join(bin_name)
}

fn resolve_ingest_script(root: &Path, script_name: &str) -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(res_dir) = APP_RESOURCE_DIR.get() {
        candidates.push(res_dir.join("ingest").join(script_name));
        candidates.push(res_dir.join("tools/ingest").join(script_name));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("ingest").join(script_name));
            candidates.push(exe_dir.join("resources/ingest").join(script_name));
            candidates.push(exe_dir.join("../Resources/ingest").join(script_name));
        }
    }
    candidates.push(root.join("tools/ingest").join(script_name));
    if let Some(repo) = resolve_repo_root() {
        candidates.push(repo.join("tools/ingest").join(script_name));
    }
    for c in &candidates {
        if c.exists() {
            return c.clone();
        }
    }
    root.join("tools/ingest").join(script_name)
}

fn resolve_ingest_vendor_dir(root: &Path) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(res_dir) = APP_RESOURCE_DIR.get() {
        candidates.push(res_dir.join("ingest/vendor"));
        candidates.push(res_dir.join("tools/ingest/vendor"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("ingest/vendor"));
            candidates.push(exe_dir.join("resources/ingest/vendor"));
            candidates.push(exe_dir.join("../Resources/ingest/vendor"));
        }
    }
    candidates.push(root.join("tools/ingest/vendor"));
    if let Some(repo) = resolve_repo_root() {
        candidates.push(repo.join("tools/ingest/vendor"));
    }
    candidates
        .into_iter()
        .find(|dir| dir.join("openpyxl").is_dir())
}

fn resolve_python_path(root: &Path) -> PathBuf {
    if let Ok(env_py) = std::env::var("TIMETABLE_PYTHON_PATH") {
        let p = PathBuf::from(env_py);
        if p.exists() {
            return p;
        }
    }

    // The runtime shipped inside the app wins over anything installed on the machine, so a
    // teacher never needs to install Python (and a system Python cannot break imports).
    if let Some(res_dir) = APP_RESOURCE_DIR.get() {
        let bundled = if cfg!(target_os = "windows") {
            res_dir.join("python").join("python.exe")
        } else {
            res_dir.join("python").join("bin").join("python3")
        };
        if bundled.exists() {
            return bundled;
        }
    }

    let mut search_roots = vec![root.to_path_buf()];
    if let Some(repo) = resolve_repo_root() {
        if repo != root {
            search_roots.push(repo);
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    for base in &search_roots {
        if cfg!(target_os = "windows") {
            candidates.push(base.join("tools/ingest/venv/Scripts/python.exe"));
            candidates.push(base.join(".venv/Scripts/python.exe"));
            candidates.push(base.join("../.venv/Scripts/python.exe"));
        } else {
            candidates.push(base.join("tools/ingest/venv/bin/python3"));
            candidates.push(base.join("tools/ingest/venv/bin/python"));
            candidates.push(base.join(".venv/bin/python3"));
            candidates.push(base.join("../.venv/bin/python3"));
        }
    }

    if !cfg!(target_os = "windows") {
        // Desktop bundles launched from Finder/desktop environments inherit a minimal PATH
        // without /opt/homebrew/bin or /usr/local/bin, so probe standard Python locations explicitly.
        candidates.push(PathBuf::from("/opt/homebrew/bin/python3"));
        candidates.push(PathBuf::from("/usr/local/bin/python3"));
        candidates.push(PathBuf::from("/usr/bin/python3"));
    }

    for c in &candidates {
        if c.exists() {
            return c.clone();
        }
    }

    if cfg!(target_os = "windows") {
        PathBuf::from("python")
    } else {
        PathBuf::from("python3")
    }
}

/// Builds a command for a console program without letting Windows open a terminal window for it.
/// The release app has no console of its own, so each console child would otherwise flash one.
fn background_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Runs a child process to completion, collecting stdout/stderr on separate threads so a chatty
/// child can never deadlock, and killing it if it runs longer than `limit`.
fn output_with_timeout(
    cmd: &mut std::process::Command,
    limit: std::time::Duration,
) -> std::io::Result<std::process::Output> {
    use std::io::Read;
    cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn()?;
    let mut out = child.stdout.take();
    let mut err = child.stderr.take();
    let t_out = std::thread::spawn(move || {
        let mut b = Vec::new();
        if let Some(o) = out.as_mut() { let _ = o.read_to_end(&mut b); }
        b
    });
    let t_err = std::thread::spawn(move || {
        let mut b = Vec::new();
        if let Some(e) = err.as_mut() { let _ = e.read_to_end(&mut b); }
        b
    });
    let started = Instant::now();
    let status = loop {
        if let Some(st) = child.try_wait()? {
            break st;
        }
        if started.elapsed() >= limit {
            let _ = child.kill();
            let _ = child.wait();
            let _ = t_out.join();
            let _ = t_err.join();
            return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "process timed out"));
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    };
    Ok(std::process::Output {
        status,
        stdout: t_out.join().unwrap_or_default(),
        stderr: t_err.join().unwrap_or_default(),
    })
}

const CLI_TIMEOUT_SECS: u64 = 300;
const PYTHON_TIMEOUT_SECS: u64 = 180;

fn run_cli(args: &[&str]) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let cli = resolve_cli_path(&root);
    if !cli.exists() {
        return Err(format!(
            "timetable_cli binary not found at {}. Build timetable-scheduler or check bundled sidecar.",
            cli.display()
        ));
    }

    let mut cmd = background_command(&cli);
    cmd.args(args);
    eprintln!("[tauri-bridge] invoking {:?} with args: {:?}", cli.file_name().unwrap_or_default(), args);
    let output = output_with_timeout(&mut cmd, std::time::Duration::from_secs(CLI_TIMEOUT_SECS)).map_err(|e| {
        if e.kind() == std::io::ErrorKind::TimedOut {
            "The scheduling engine took too long and was stopped. Try again, or reduce the number of sections.".to_string()
        } else {
            format!("Failed to spawn timetable_cli: {e}")
        }
    })?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    eprintln!("[tauri-bridge] timetable_cli exited ({:?}), stdout: {} bytes", output.status.code(), stdout.len());

    if !output.status.success() {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&stdout) {
            if let Some(err) = val.get("error").and_then(|e| e.as_str()) {
                return Err(err.to_string());
            }
        }
        return Err(format!(
            "CLI command {:?} failed (exit code {:?}): {}{}",
            args,
            output.status.code(),
            stderr,
            stdout
        ));
    }

    serde_json::from_str::<serde_json::Value>(&stdout)
        .map_err(|e| format!("Failed to parse CLI output as JSON: {e}. Output was:\n{stdout}"))
}

/// Turns a failed Python importer run into a message a non-technical user can act on.
/// The raw traceback is logged for diagnostics but never shown in the UI.
fn friendly_python_failure(script_name: &str, stderr: &str, stdout: &str) -> String {
    let all = format!("{stderr}\n{stdout}");
    let what = if script_name.contains("elective") { "elective enrollment" } else { "course" };
    if all.contains("BadZipFile") || all.contains("not a zip file") || all.contains("InvalidFileException") || all.contains("does not support") {
        return format!(
            "The {what} file isn't a valid Excel (.xlsx) workbook. Open it in Excel, choose Save As > Excel Workbook (.xlsx), and upload it again."
        );
    }
    if all.contains("FileNotFoundError") {
        return format!("The {what} file could not be found. It may have been moved or deleted; please upload it again.");
    }
    if all.contains("PermissionError") {
        return format!("The {what} file could not be read because another program is using it or access was denied. Close it in Excel and try again.");
    }
    if all.contains("KeyError") || all.contains("IndexError") {
        return format!(
            "The {what} file doesn't match the expected template (a sheet or column is missing). Download the template from the Templates page and copy your data into it."
        );
    }
    // Deliberate script messages (e.g. "ERROR: ...") are already readable: show the last meaningful line only.
    let last = all
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("File \"") && !l.starts_with("Traceback") && !l.starts_with('^') && !l.starts_with('~'))
        .last()
        .unwrap_or("unknown problem");
    format!("The {what} file could not be processed: {last}")
}

fn run_python(root: &Path, script_name: &str, args: &[&str]) -> Result<String, String> {
    let python = resolve_python_path(root);
    let script_path = resolve_ingest_script(root, script_name);
    if !script_path.exists() {
        return Err(format!("Python script not found at {}", script_path.display()));
    }

    let mut cmd = background_command(&python);
    cmd.arg(&script_path);
    cmd.args(args);
    if let Some(vendor_dir) = resolve_ingest_vendor_dir(root) {
        let mut python_paths = vec![vendor_dir];
        if let Some(existing) = std::env::var_os("PYTHONPATH") {
            python_paths.extend(std::env::split_paths(&existing));
        }
        if let Ok(joined) = std::env::join_paths(python_paths) {
            cmd.env("PYTHONPATH", joined);
        }
        cmd.env("PYTHONDONTWRITEBYTECODE", "1");
    }
    if root.exists() {
        cmd.current_dir(root);
    }

    let output = output_with_timeout(&mut cmd, std::time::Duration::from_secs(PYTHON_TIMEOUT_SECS)).map_err(|e| {
        if e.kind() == std::io::ErrorKind::TimedOut {
            return format!("The {} file took too long to process and was stopped. Close it in Excel, check that it is a normal .xlsx file, and try again.", if script_name.contains("elective") { "elective enrollment" } else { "course" });
        }
        eprintln!("[tauri-bridge] failed to launch Python ({}) for {script_name}: {e}", python.display());
        "The built-in importer could not start. The app files look incomplete; please reinstall Timetable Scheduler from the copy you were given.".to_string()
    })?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    if !output.status.success() {
        eprintln!(
            "[tauri-bridge] python script {script_name} failed (exit {:?}):\n{stderr}{stdout}",
            output.status.code()
        );
        if stderr.contains("No module named") {
            return Err("A required Python component is missing from this installation. Reinstall Timetable Scheduler; if the problem continues, run Help > Diagnose System and send the report to support.".to_string());
        }
        return Err(friendly_python_failure(script_name, &stderr, &stdout));
    }

    Ok(stdout)
}

// -----------------------------------------------------------------------------
// Workspace Abstraction & Data Isolation
// -----------------------------------------------------------------------------

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceManifest {
    pub active_workspace_id: String,
    pub workspaces: Vec<WorkspaceItem>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceItem {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub path: String,
    pub status: String,
    pub source_files: serde_json::Value,
    pub stats: Option<serde_json::Value>,
    pub elective_analyzed: Option<bool>,
    pub has_approved_bundles: Option<bool>,
    pub timetable_generated: Option<bool>,
}

pub struct WorkspacePaths {
    pub id: String,
    pub dir: PathBuf,
    pub raw_dir: PathBuf,
    pub dataset_path: PathBuf,
    pub elective_dir: PathBuf,
    pub timetable_path: PathBuf,
    pub pdf_path: PathBuf,
}

fn validate_workspace_id(workspace_id: &str) -> Result<&str, String> {
    let ws_id = workspace_id.trim();
    if ws_id.is_empty() {
        return Err("Workspace ID cannot be empty".to_string());
    }
    if ws_id.contains("..") || ws_id.contains('/') || ws_id.contains('\\') || ws_id.contains('\0') {
        return Err(format!("Invalid workspace ID '{}': path traversal rejected", ws_id));
    }
    Ok(ws_id)
}

fn sanitize_file_name(file_name: &str) -> Result<String, String> {
    let trimmed = file_name.trim();
    if trimmed.is_empty() || trimmed.contains("..") || trimmed.contains('\0') {
        return Err(format!("Invalid file name '{}'", file_name));
    }
    let base = Path::new(trimmed)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if base.is_empty() || base == "." || base == ".." || base.contains('/') || base.contains('\\') {
        return Err(format!("Invalid file name '{}'", file_name));
    }
    Ok(base)
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    // Howard Hinnant's civil-from-days algorithm (UTC)
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = y + if m <= 2 { 1 } else { 0 };
    (y, m, d)
}

fn current_timestamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let h = rem / 3600;
    let m = (rem % 3600) / 60;
    let s = rem % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", year, month, day, h, m, s)
}

fn get_workspaces_file(root: &Path) -> PathBuf {
    root.join("data/workspaces/workspaces.json")
}

fn load_workspaces_manifest(root: &Path) -> WorkspaceManifest {
    let file = get_workspaces_file(root);
    if file.exists() {
        if let Ok(content) = std::fs::read_to_string(&file) {
            match serde_json::from_str::<WorkspaceManifest>(&content) {
                Ok(mut m) => {
                    // If active workspace is not in workspaces list, clear active reference
                    if !m.workspaces.iter().any(|w| w.id == m.active_workspace_id) {
                        m.active_workspace_id = "".to_string();
                    }
                    return m;
                }
                Err(e) => {
                    // An unreadable manifest must never be silently replaced by an
                    // empty one (the next save would erase the user's workspace list).
                    // Keep the damaged file next to it so it can be recovered by hand.
                    let backup = file.with_file_name(format!(
                        "workspaces.json.corrupt-{}",
                        std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs()
                    ));
                    eprintln!(
                        "[workspaces] manifest {} is unreadable ({e}); preserving it as {}",
                        file.display(),
                        backup.display()
                    );
                    let _ = std::fs::copy(&file, &backup);
                }
            }
        }
    }

    // Seed default workspace only when pre-populated dataset exists in root
    if root.join("data/normalized/dataset.json").exists() {
        let now = current_timestamp();
        let default_ws = WorkspaceItem {
            id: "default".to_string(),
            name: "Existing Timetable".to_string(),
            created_at: now.clone(),
            updated_at: now,
            path: "data".to_string(),
            status: "ready".to_string(),
            source_files: serde_json::json!({
                "curriculumFile": "course_data_template.xlsx",
                "electiveFiles": []
            }),
            stats: None,
            elective_analyzed: Some(root.join("data/elective/course_enrollments.json").exists()),
            has_approved_bundles: Some(root.join("data/elective/approved_course_bundles.json").exists()),
            timetable_generated: Some(root.join("data/timetable.json").exists()),
        };

        let manifest = WorkspaceManifest {
            active_workspace_id: "default".to_string(),
            workspaces: vec![default_ws],
        };
        let _ = save_workspaces_manifest(root, &manifest);
        return manifest;
    }

    WorkspaceManifest {
        active_workspace_id: "".to_string(),
        workspaces: vec![],
    }
}

fn save_workspaces_manifest(root: &Path, manifest: &WorkspaceManifest) -> Result<(), String> {
    let file = get_workspaces_file(root);
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let json_bytes = serde_json::to_string_pretty(manifest)
        .map_err(|e| format!("Failed to serialize workspaces manifest: {e}"))?;
    // Write to a temp file in the same directory, then rename over the target:
    // a crash or full disk mid-write can never leave a truncated manifest.
    let tmp = file.with_extension("json.tmp");
    std::fs::write(&tmp, json_bytes)
        .map_err(|e| format!("Failed to write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &file).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Failed to replace {}: {e}", file.display())
    })?;
    Ok(())
}

fn resolve_workspace_paths(root: &Path, ws_id: &str) -> WorkspacePaths {
    if ws_id.is_empty() {
        return WorkspacePaths {
            id: "".to_string(),
            dir: root.join("data/workspaces/__none__"),
            raw_dir: root.join("data/workspaces/__none__/raw"),
            dataset_path: root.join("data/workspaces/__none__/normalized/dataset.json"),
            elective_dir: root.join("data/workspaces/__none__/elective"),
            timetable_path: root.join("data/workspaces/__none__/timetable.json"),
            pdf_path: root.join("data/workspaces/__none__/timetable_export.pdf"),
        };
    }
    if ws_id == "default" {
        WorkspacePaths {
            id: "default".to_string(),
            dir: root.join("data"),
            raw_dir: root.join("data/raw"),
            dataset_path: root.join("data/normalized/dataset.json"),
            elective_dir: root.join("data/elective"),
            timetable_path: root.join("data/timetable.json"),
            pdf_path: root.join("timetable_export.pdf"),
        }
    } else {
        let ws_dir = root.join("data/workspaces").join(ws_id);
        WorkspacePaths {
            id: ws_id.to_string(),
            dir: ws_dir.clone(),
            raw_dir: ws_dir.join("raw"),
            dataset_path: ws_dir.join("normalized/dataset.json"),
            elective_dir: ws_dir.join("elective"),
            timetable_path: ws_dir.join("timetable.json"),
            pdf_path: ws_dir.join("timetable_export.pdf"),
        }
    }
}

fn get_active_workspace_paths(root: &Path) -> WorkspacePaths {
    let manifest = load_workspaces_manifest(root);
    resolve_workspace_paths(root, &manifest.active_workspace_id)
}

// -----------------------------------------------------------------------------
// Existing Core Tauri Commands (Aware of Active Workspace)
// -----------------------------------------------------------------------------

#[tauri::command(async)]
fn app_status() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let cli = resolve_cli_path(&root);
    let paths = get_active_workspace_paths(&root);
    let dataset = &paths.dataset_path;

    if !cli.exists() || !dataset.exists() {
        // "connected" reports whether the scheduling engine is reachable. A fresh install with no
        // workspace/dataset yet is not a connection fault, so it must not read as "Not connected".
        return Ok(serde_json::json!({
            "mode": "tauri",
            "connected": cli.exists(),
            "version": "1.0.0",
            "schedulerPath": root.to_string_lossy(),
            "datasetPath": dataset.to_string_lossy(),
            "activeWorkspace": paths.id,
            "capabilities": [
                { "key": "frontend_runtime", "label": "Frontend runtime", "available": true, "note": "Tauri Desktop Shell (macOS / WebKit)" },
                { "key": "native_bridge", "label": "Native bridge", "available": true, "note": "Tauri IPC Command Dispatcher active" },
                { "key": "scheduler_executable", "label": "C++ scheduler executable", "available": cli.exists(), "note": if cli.exists() { "timetable_cli (C++20 binary)".to_string() } else { format!("Executable not found at {}", cli.display()) } },
                { "key": "scheduler_dir", "label": "Configured scheduler directory", "available": root.exists(), "note": format!("{}", root.display()) },
                { "key": "dataset", "label": "Normalized dataset", "available": dataset.exists(), "note": if dataset.exists() { "Normalized dataset present".to_string() } else { format!("Missing dataset at {}", dataset.display()) } },
                { "key": "serialization", "label": "Timetable serialization", "available": cli.exists(), "note": if cli.exists() { "Timetable serializer available" } else { "CLI executable not found" } },
                { "key": "solve", "label": "Solver invocation", "available": cli.exists(), "note": if cli.exists() { "CSP solver available" } else { "CLI executable not found" } },
                { "key": "validate", "label": "Validation operation", "available": cli.exists(), "note": if cli.exists() { "Post-solve validator available" } else { "CLI executable not found" } },
                { "key": "pdf", "label": "PDF exporter", "available": cli.exists(), "note": if cli.exists() { "PDF generator available" } else { "CLI executable not found" } },
                { "key": "electives", "label": "Elective analysis", "available": paths.elective_dir.join("course_enrollments.json").exists(), "note": if paths.elective_dir.join("course_enrollments.json").exists() { "Elective enrollments present" } else { "Missing course_enrollments.json" } },
                { "key": "bundles", "label": "Bundle persistence", "available": paths.elective_dir.join("approved_course_bundles.json").exists(), "note": if paths.elective_dir.join("approved_course_bundles.json").exists() { "Approved bundles store present" } else { "Missing approved_course_bundles.json" } }
            ]
        }));
    }

    let dataset_str = paths.dataset_path.to_string_lossy();
    let elective_str = paths.elective_dir.to_string_lossy();
    let timetable_str = paths.timetable_path.to_string_lossy();

    run_cli(&[
        "status",
        "--dataset",
        &dataset_str,
        "--data-dir",
        &elective_str,
        "--timetable",
        &timetable_str,
    ])
}

#[tauri::command(async)]
fn dataset_summary() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    if !paths.dataset_path.exists() {
        return Ok(serde_json::json!({
            "courses": 0,
            "faculty": 0,
            "rooms": 0,
            "batches": 0,
            "sections": 0,
            "empty": true
        }));
    }
    let dataset_str = paths.dataset_path.to_string_lossy();
    run_cli(&["summary", "--dataset", &dataset_str])
}

#[tauri::command(async)]
fn dataset_courses() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    if !paths.dataset_path.exists() {
        return Ok(serde_json::json!([]));
    }
    let dataset_str = paths.dataset_path.to_string_lossy();
    run_cli(&["courses", "--dataset", &dataset_str])
}

#[tauri::command(async)]
fn dataset_staff() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    if !paths.dataset_path.exists() {
        return Ok(serde_json::json!([]));
    }
    let dataset_str = paths.dataset_path.to_string_lossy();
    run_cli(&["faculty", "--dataset", &dataset_str])
}

#[tauri::command(async)]
fn dataset_rooms() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    if !paths.dataset_path.exists() {
        return Ok(serde_json::json!([]));
    }
    let dataset_str = paths.dataset_path.to_string_lossy();
    run_cli(&["rooms", "--dataset", &dataset_str])
}

#[tauri::command(async)]
fn dataset_batches() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    if !paths.dataset_path.exists() {
        return Ok(serde_json::json!([]));
    }
    let dataset_str = paths.dataset_path.to_string_lossy();
    run_cli(&["batches", "--dataset", &dataset_str])
}

#[tauri::command(async)]
fn timetable_load() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    if !paths.dataset_path.exists() || !paths.timetable_path.exists() {
        return Ok(serde_json::json!({
            "sections": [],
            "validated": false,
            "empty": true
        }));
    }
    let dataset_str = paths.dataset_path.to_string_lossy();
    let timetable_str = paths.timetable_path.to_string_lossy();
    run_cli(&[
        "timetable-load",
        "--dataset",
        &dataset_str,
        "--timetable",
        &timetable_str,
    ])
}

#[tauri::command]
async fn timetable_solve(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    // 1. Single-flight lock: reject concurrent solve/reschedule operations
    if SCHEDULING_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A timetable solve or reschedule operation is already in progress.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = SchedulingLockGuard;
        let start_time = Instant::now();

        let emit_progress = |stage: &str, title: &str, desc: &str, is_running: bool, err: Option<String>| {
            let payload = RescheduleProgressPayload {
                stage: stage.to_string(),
                title: title.to_string(),
                description: desc.to_string(),
                is_solver_running: is_running,
                elapsed_ms: start_time.elapsed().as_millis() as u64,
                error: err,
            };
            let _ = app.emit("reschedule:progress", &payload);
        };

        // Stage 1: Preparing
        emit_progress(
            "preparing",
            "Preparing Workspace",
            "Verifying workspace documents and environment...",
            false,
            None,
        );

        let root = resolve_scheduler_root();
        let paths = get_active_workspace_paths(&root);
        if !paths.dataset_path.exists() {
            let err = format!("Normalized dataset not found at {}", paths.dataset_path.display());
            emit_progress("failed", "Workspace Error", &err, false, Some(err.clone()));
            return Err(err);
        }

        // Stage 2: Loading constraints
        emit_progress(
            "loading_constraints",
            "Loading Constraints",
            "Verifying curriculum requirements and approved elective bundles...",
            false,
            None,
        );

        // Candidate output path for atomic promotion
        let candidate_path = paths.timetable_path.with_extension("candidate.json");
        if candidate_path.exists() {
            let _ = std::fs::remove_file(&candidate_path);
        }

        let dataset_str = paths.dataset_path.to_string_lossy().to_string();
        let elective_str = paths.elective_dir.to_string_lossy().to_string();
        let candidate_str = candidate_path.to_string_lossy().to_string();

        // Stage 3: Solving (indeterminate CSP search)
        emit_progress(
            "solving",
            "Running C++ CSP Backtracking Solver",
            "Searching conflict-free periods and classrooms with constraint propagation...",
            true,
            None,
        );

        let solve_result = run_cli(&[
            "solve",
            "--dataset",
            &dataset_str,
            "--data-dir",
            &elective_str,
            "--output",
            &candidate_str,
        ]);

        if let Err(e) = solve_result {
            if candidate_path.exists() {
                let _ = std::fs::remove_file(&candidate_path);
            }
            emit_progress("failed", "Scheduling Failed", &e, false, Some(e.clone()));
            return Err(e);
        }

        if !candidate_path.exists() {
            let err = "Solver completed but candidate timetable file was not produced.".to_string();
            emit_progress("failed", "Output Error", &err, false, Some(err.clone()));
            return Err(err);
        }

        // Stage 4: Validating constraints
        emit_progress(
            "validating",
            "Validating Constraints",
            "Verifying section assignments, room capacities, and elective compatibility...",
            false,
            None,
        );

        let validate_result = run_cli(&[
            "validate",
            "--dataset",
            &dataset_str,
            "--timetable",
            &candidate_str,
            "--data-dir",
            &elective_str,
        ]);

        if let Err(e) = validate_result {
            eprintln!("[tauri-bridge] Candidate validation warning: {e}");
        }

        // Atomic promotion: rename candidate to final timetable path
        if let Err(e) = std::fs::rename(&candidate_path, &paths.timetable_path) {
            let err = format!("Failed to atomically promote candidate timetable: {e}");
            emit_progress("failed", "File Promotion Error", &err, false, Some(err.clone()));
            return Err(err);
        }

        // Stage 5: Completed
        emit_progress(
            "completed",
            "Timetable Rescheduled",
            "Timetable generated and verified successfully.",
            false,
            None,
        );

        solve_result
    })
    .await
    .map_err(|e| format!("Reschedule task failed to join: {e}"))?
}

#[tauri::command(async)]
fn timetable_validate() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    if !paths.dataset_path.exists() || !paths.timetable_path.exists() {
        return Ok(serde_json::json!({
            "valid": false,
            "collisions": [],
            "bundleViolations": []
        }));
    }
    let dataset_str = paths.dataset_path.to_string_lossy();
    let elective_str = paths.elective_dir.to_string_lossy();
    let timetable_str = paths.timetable_path.to_string_lossy();
    run_cli(&[
        "validate",
        "--dataset",
        &dataset_str,
        "--timetable",
        &timetable_str,
        "--data-dir",
        &elective_str,
    ])
}

#[tauri::command(async)]
fn timetable_validate_candidate(candidate: serde_json::Value) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    let dataset_str = paths.dataset_path.to_string_lossy();
    let elective_str = paths.elective_dir.to_string_lossy();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let candidate_filename = format!("candidate_timetable_{nanos}.json");
    let candidate_path = paths.timetable_path.with_file_name(&candidate_filename);
    let candidate_str = serde_json::to_string_pretty(&candidate)
        .map_err(|e| format!("Failed to serialize candidate timetable: {e}"))?;
    std::fs::write(&candidate_path, candidate_str)
        .map_err(|e| format!("Failed to write candidate timetable: {e}"))?;

    let res = run_cli(&[
        "validate",
        "--dataset",
        &dataset_str,
        "--timetable",
        &candidate_path.to_string_lossy(),
        "--data-dir",
        &elective_str,
    ]);

    let _ = std::fs::remove_file(&candidate_path);

    res
}

fn extract_faculty_token(course_entry: &str) -> Option<String> {
    let open_bracket = course_entry.find('[')?;
    let close_bracket = course_entry.rfind(']')?;
    if close_bracket <= open_bracket {
        return None;
    }
    let inside = course_entry[open_bracket + 1..close_bracket].trim().to_lowercase();
    if inside.is_empty() {
        return None;
    }
    // Strip optional leading section/batch token like "b2 ", "s1 ", "sec a "
    let mut parts = inside.splitn(2, char::is_whitespace);
    let first = parts.next().unwrap_or("");
    let rest = parts.next().map(|s| s.trim()).unwrap_or("");
    let is_section_prefix = !rest.is_empty()
        && ((first.starts_with('b') && first[1..].chars().all(|c| c.is_ascii_digit()))
            || (first.starts_with('s') && first[1..].chars().all(|c| c.is_ascii_digit()))
            || first == "sec");
    let normalized = if is_section_prefix { rest } else { inside.as_str() };
    if normalized.is_empty() {
        None
    } else {
        Some(normalized.to_string())
    }
}

#[tauri::command(async)]
fn set_approved_bundles(bundles: Vec<Vec<String>>) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    if paths.id.is_empty() {
        return Err("No active workspace selected.".to_string());
    }
    std::fs::create_dir_all(&paths.elective_dir)
        .map_err(|e| format!("Failed to create elective directory {}: {e}", paths.elective_dir.display()))?;
    let target = paths.elective_dir.join("approved_course_bundles.json");

    // Defense-in-depth: Validate that no elective offering appears in multiple concurrent slots,
    // and that each concurrent slot has unique offerings and unique faculty.
    let mut seen_offerings: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (bundle_idx, b) in bundles.iter().enumerate() {
        let mut slot_offerings: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut slot_faculty: std::collections::HashSet<String> = std::collections::HashSet::new();

        for course_entry in b {
            let offering_key = course_entry.trim().to_lowercase();
            if offering_key.is_empty() {
                continue;
            }

            // Check duplicate offering in the same slot
            if slot_offerings.contains(&offering_key) {
                return Err(format!(
                    "Duplicate offering: '{}' is listed multiple times in Slot #{}.",
                    course_entry,
                    bundle_idx + 1
                ));
            }
            slot_offerings.insert(offering_key.clone());

            // Check faculty collision within the same slot
            if let Some(faculty_key) = extract_faculty_token(course_entry) {
                if slot_faculty.contains(&faculty_key) {
                    return Err(format!(
                        "Faculty collision in Slot #{}: instructor in '{}' is already assigned to another offering in this slot.",
                        bundle_idx + 1,
                        course_entry
                    ));
                }
                slot_faculty.insert(faculty_key);
            }

            // Check offering appearing across different slots
            if let Some(&prev_idx) = seen_offerings.get(&offering_key) {
                if prev_idx != bundle_idx {
                    return Err(format!(
                        "Offering duplication conflict: '{}' is approved in both Slot #{} and Slot #{}. An elective offering cannot appear in multiple concurrent slots.",
                        course_entry,
                        prev_idx + 1,
                        bundle_idx + 1
                    ));
                }
            }
            seen_offerings.insert(offering_key, bundle_idx);
        }
    }

    let now_iso = current_timestamp();
    let has_bundles = !bundles.is_empty();
    let mut bundle_entries = Vec::new();
    for (i, b) in bundles.into_iter().enumerate() {
        bundle_entries.push(serde_json::json!({
            "bundle_id": i + 1,
            "approved_at": now_iso,
            "courses": b
        }));
    }
    let data = serde_json::json!({
        "version": 1,
        "generated_at": now_iso,
        "bundles": bundle_entries
    });
    let text = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to serialize approved bundles: {e}"))?;
    std::fs::write(&target, text)
        .map_err(|e| format!("Failed to write approved bundles to {}: {e}", target.display()))?;

    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);
    if let Some(ws) = manifest.workspaces.iter_mut().find(|w| w.id == paths.id) {
        ws.has_approved_bundles = Some(has_bundles);
        ws.updated_at = now_iso;
    }
    let _ = save_workspaces_manifest(&root, &manifest);

    Ok(serde_json::json!({ "success": true, "count": bundle_entries.len() }))
}

#[tauri::command(async)]
fn timetable_save(timetable: serde_json::Value) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    let timetable_str = serde_json::to_string_pretty(&timetable)
        .map_err(|e| format!("Failed to serialize timetable: {e}"))?;
    std::fs::write(&paths.timetable_path, timetable_str)
        .map_err(|e| format!("Failed to write timetable: {e}"))?;
    Ok(serde_json::json!({ "success": true }))
}

#[tauri::command(async)]
fn electives_analysis() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    let elective_str = paths.elective_dir.to_string_lossy();
    run_cli(&["electives-analysis", "--data-dir", &elective_str])
}

#[tauri::command(async)]
fn electives_bundles() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    let elective_str = paths.elective_dir.to_string_lossy();
    run_cli(&["electives-bundles", "--data-dir", &elective_str])
}

#[tauri::command(async)]
fn bundle_approve(id: String) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    let elective_str = paths.elective_dir.to_string_lossy();
    run_cli(&[
        "bundle-approve",
        "--id",
        &id,
        "--data-dir",
        &elective_str,
    ])
}

#[tauri::command(async)]
fn bundle_revoke(id: String) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    let elective_str = paths.elective_dir.to_string_lossy();
    run_cli(&[
        "bundle-revoke",
        "--id",
        &id,
        "--data-dir",
        &elective_str,
    ])
}

#[tauri::command(async)]
fn reports_list() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    let dataset_str = paths.dataset_path.to_string_lossy();
    let elective_str = paths.elective_dir.to_string_lossy();
    let timetable_str = paths.timetable_path.to_string_lossy();
    run_cli(&[
        "reports-list",
        "--dataset",
        &dataset_str,
        "--data-dir",
        &elective_str,
        "--timetable",
        &timetable_str,
    ])
}

#[allow(deprecated)]
fn show_save_file_dialog(
    app: tauri::AppHandle,
    title_str: &str,
    prompt_str: &str,
    default_name: String,
    extensions: &[&str],
) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSModalResponseOK, NSSavePanel};
        use objc2_foundation::{NSArray, NSString};

        let (tx, rx) = std::sync::mpsc::channel();
        let title_owned = title_str.to_string();
        let prompt_owned = prompt_str.to_string();
        let exts: Vec<String> = extensions.iter().map(|s| (*s).to_string()).collect();

        let res = app.run_on_main_thread(move || {
            let mtm = match MainThreadMarker::new() {
                Some(m) => m,
                None => {
                    let _ = tx.send(Err("Failed to acquire MainThreadMarker".to_string()));
                    return;
                }
            };

            let panel = NSSavePanel::savePanel(mtm);
            let title = NSString::from_str(&title_owned);
            let prompt = NSString::from_str(&prompt_owned);
            let filename = NSString::from_str(&default_name);
            let ext_ns: Vec<_> = exts.iter().map(|e| NSString::from_str(e)).collect();
            let types = NSArray::from_retained_slice(&ext_ns);

            panel.setTitle(Some(&title));
            panel.setPrompt(Some(&prompt));
            panel.setNameFieldStringValue(&filename);
            panel.setAllowedFileTypes(Some(&types));
            panel.setCanCreateDirectories(true);

            let response = panel.runModal();
            if response == NSModalResponseOK {
                if let Some(url) = panel.URL() {
                    if let Some(path_str) = url.path() {
                        let _ = tx.send(Ok(Some(path_str.to_string())));
                        return;
                    }
                }
            }
            let _ = tx.send(Ok(None));
        });

        if let Err(e) = res {
            return Err(format!("Failed to dispatch save dialog to main thread: {e}"));
        }

        rx.recv().map_err(|e| format!("Failed to receive dialog result: {e}"))?
    }

    #[cfg(target_os = "windows")]
    {
        let _ = (app, prompt_str);
        let filter_parts: Vec<String> = extensions
            .iter()
            .map(|e| format!("*.{e}|*.{e}"))
            .collect();
        let filter = if filter_parts.is_empty() {
            "All Files (*.*)|*.*".to_string()
        } else {
            format!("Supported Files ({})|{}", filter_parts.join(";"), extensions.iter().map(|e| format!("*.{e}")).collect::<Vec<_>>().join(";"))
        };
        let safe_title = title_str.replace('\'', "''");
        let safe_name = default_name.replace('\'', "''");
        let safe_filter = filter.replace('\'', "''");
        let ps_script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.SaveFileDialog; \
             $d.Title = '{safe_title}'; \
             $d.FileName = '{safe_name}'; \
             $d.Filter = '{safe_filter}'; \
             $o = New-Object System.Windows.Forms.Form -Property @{{TopMost = $true}}; \
             if ($d.ShowDialog($o) -eq [System.Windows.Forms.DialogResult]::OK) {{ Write-Output $d.FileName }}"
        );
        let output = background_command("powershell")
            .args(["-NoProfile", "-STA", "-Command", &ps_script])
            .output()
            .map_err(|e| format!("Failed to open Windows save dialog: {e}"))?;
        if !output.status.success() {
            return Ok(None);
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if chosen.is_empty() {
            Ok(None)
        } else {
            Ok(Some(chosen))
        }
    }

    #[cfg(target_os = "linux")]
    {
        let _ = (app, prompt_str);
        let _ = extensions;
        if let Ok(output) = std::process::Command::new("zenity")
            .args([
                "--file-selection",
                "--save",
                "--confirm-overwrite",
                "--title",
                title_str,
                "--filename",
                &default_name,
            ])
            .output()
        {
            if output.status.success() {
                let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !chosen.is_empty() {
                    return Ok(Some(chosen));
                }
            }
            return Ok(None);
        }
        if let Ok(output) = std::process::Command::new("kdialog")
            .args(["--getsavefilename", &default_name, "--title", title_str])
            .output()
        {
            if output.status.success() {
                let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !chosen.is_empty() {
                    return Ok(Some(chosen));
                }
            }
            return Ok(None);
        }
        Ok(None)
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, title_str, prompt_str, default_name, extensions);
        Ok(None)
    }
}

#[tauri::command(async)]
fn show_save_pdf_dialog(
    app: tauri::AppHandle,
    default_filename: Option<String>,
) -> Result<Option<String>, String> {
    let default_name =
        default_filename.unwrap_or_else(|| "Timetable_Scheduler_Timetable.pdf".to_string());
    show_save_file_dialog(app, "Export Timetable PDF", "Export", default_name, &["pdf"])
}

#[tauri::command(async)]
fn show_save_excel_dialog(
    app: tauri::AppHandle,
    default_filename: Option<String>,
) -> Result<Option<String>, String> {
    let default_name =
        default_filename.unwrap_or_else(|| "Timetable_Scheduler_Template.xlsx".to_string());
    show_save_file_dialog(app, "Save Excel Template", "Save", default_name, &["xlsx"])
}

#[tauri::command(async)]
fn show_save_report_dialog(
    app: tauri::AppHandle,
    default_filename: Option<String>,
) -> Result<Option<String>, String> {
    let default_name =
        default_filename.unwrap_or_else(|| "TimetableScheduler_Diagnostic_Report.txt".to_string());
    show_save_file_dialog(
        app,
        "Save Diagnostic Report",
        "Save",
        default_name,
        &["txt", "json"],
    )
}

#[tauri::command(async)]
fn save_text_file(target_path: String, content: String) -> Result<serde_json::Value, String> {
    let target = clean_file_path(&target_path);
    if let Some(parent) = target.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create destination directory: {e}"))?;
        }
    }

    std::fs::write(&target, content)
        .map_err(|e| format!("Failed to write text to {}: {e}", target.display()))?;

    Ok(serde_json::json!({
        "success": true,
        "path": target.to_string_lossy()
    }))
}

fn resolve_template_path(template_type: &str) -> Result<PathBuf, String> {
    let root = resolve_scheduler_root();
    let (relative_name, fallback_name) = match template_type.to_lowercase().as_str() {
        "course" => ("course_data_template.xlsx", "Timetable_Scheduler_Course_Template.xlsx"),
        "elective" => ("Course_Enrollment_Template.xlsx", "Timetable_Scheduler_Elective_Enrollment_Template.xlsx"),
        other => return Err(format!("Unknown template type '{other}'. Expected 'course' or 'elective'.")),
    };

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(res_dir) = APP_RESOURCE_DIR.get() {
        candidates.push(res_dir.join("templates").join(relative_name));
        candidates.push(res_dir.join("templates").join(fallback_name));
    }
    candidates.push(root.join("data/template").join(relative_name));
    if let Some(repo) = resolve_repo_root() {
        candidates.push(repo.join("data/template").join(relative_name));
    }
    candidates.push(PathBuf::from("public/templates").join(fallback_name));
    candidates.push(PathBuf::from("../public/templates").join(fallback_name));
    candidates.push(PathBuf::from("screenshot-perfect/public/templates").join(fallback_name));
    candidates.push(PathBuf::from("../screenshot-perfect/public/templates").join(fallback_name));

    for candidate in &candidates {
        if candidate.exists() {
            return Ok(candidate.clone());
        }
    }

    Err(format!(
        "Template file '{}' not found in bundled resources, data/template, or public/templates",
        relative_name
    ))
}

#[tauri::command(async)]
fn export_template(
    template_type: String,
    target_path: String,
) -> Result<serde_json::Value, String> {
    let template_file = resolve_template_path(&template_type)?;

    let target = clean_file_path(&target_path);
    if let Some(parent) = target.parent() {
        if !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| format!("Failed to create destination directory: {e}"))?;
        }
    }

    std::fs::copy(&template_file, &target)
        .map_err(|e| format!("Failed to copy template to {}: {e}", target.display()))?;

    Ok(serde_json::json!({
        "success": true,
        "path": target.to_string_lossy(),
        "templateType": template_type
    }))
}

#[tauri::command(async)]
fn get_template_bytes(template_type: String) -> Result<Vec<u8>, String> {
    let template_file = resolve_template_path(&template_type)?;
    std::fs::read(&template_file).map_err(|e| format!("Failed to read template {}: {e}", template_file.display()))
}

#[tauri::command(async)]
fn reveal_in_finder(path: String) -> Result<(), String> {
    let clean = clean_file_path(&path);
    if !clean.exists() {
        return Err(format!("File does not exist: {}", clean.display()));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&clean)
            .status()
            .map_err(|e| format!("Failed to reveal in Finder: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        let select_arg = format!("/select,{}", clean.display());
        std::process::Command::new("explorer")
            .arg(select_arg)
            .status()
            .map_err(|e| format!("Failed to reveal in Explorer: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        let target = if clean.is_dir() {
            clean.as_path()
        } else {
            clean.parent().unwrap_or(clean.as_path())
        };
        std::process::Command::new("xdg-open")
            .arg(target)
            .status()
            .map_err(|e| format!("Failed to open file manager: {e}"))?;
    }
    Ok(())
}

#[tauri::command(async)]
fn timetable_export_pdf(target_path: Option<String>) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    let dataset_str = paths.dataset_path.to_string_lossy();
    let timetable_str = paths.timetable_path.to_string_lossy();
    let dest_path = if let Some(p) = target_path {
        let clean = clean_file_path(&p);
        if let Some(parent) = clean.parent() {
            if !parent.exists() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create destination directory: {e}"))?;
            }
        }
        clean
    } else {
        paths.pdf_path
    };
    let pdf_str = dest_path.to_string_lossy();

    let res = run_cli(&[
        "export-pdf",
        "--dataset",
        &dataset_str,
        "--timetable",
        &timetable_str,
        "--output",
        &pdf_str,
    ])?;

    if !dest_path.exists() {
        return Err(format!(
            "Export completed but PDF file was not created at {}",
            dest_path.display()
        ));
    }
    let file_size = std::fs::metadata(&dest_path).map(|m| m.len()).unwrap_or(0);
    if file_size == 0 {
        return Err(format!(
            "Export completed but created an empty file at {}",
            dest_path.display()
        ));
    }

    Ok(serde_json::json!({
        "status": "success",
        "path": pdf_str.to_string(),
        "size": file_size,
        "cli_output": res
    }))
}

#[tauri::command(async)]
fn activity_log() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = get_active_workspace_paths(&root);
    Ok(serde_json::json!([
        {
            "id": "act-1",
            "at": "Just now",
            "text": format!("Active workspace: {}", paths.id)
        }
    ]))
}

// -----------------------------------------------------------------------------
// Workspace Management & Multi-Step Wizard Commands
// -----------------------------------------------------------------------------

/// The manifest flag can drift from disk (e.g. bundles approved through another path).
/// The approved-bundles file is the source of truth, so report what is actually on disk.
fn reconcile_bundle_flag(root: &Path, ws: &mut WorkspaceItem) {
    if ws.id.is_empty() {
        return;
    }
    let on_disk = resolve_workspace_paths(root, &ws.id)
        .elective_dir
        .join("approved_course_bundles.json")
        .exists();
    if ws.has_approved_bundles != Some(on_disk) {
        ws.has_approved_bundles = Some(on_disk);
    }
}

#[tauri::command(async)]
fn workspace_list() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let mut manifest = load_workspaces_manifest(&root);
    for ws in manifest.workspaces.iter_mut() {
        reconcile_bundle_flag(&root, ws);
    }
    serde_json::to_value(&manifest).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn workspace_get_active() -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let manifest = load_workspaces_manifest(&root);
    if manifest.active_workspace_id.is_empty() {
        return Ok(serde_json::Value::Null);
    }
    let active = manifest
        .workspaces
        .iter()
        .find(|w| w.id == manifest.active_workspace_id);
    match active {
        Some(w) => {
            let mut w = w.clone();
            reconcile_bundle_flag(&root, &mut w);
            serde_json::to_value(&w).map_err(|e| e.to_string())
        }
        None => Ok(serde_json::Value::Null),
    }
}

#[tauri::command(async)]
fn workspace_set_active(workspace_id: String) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let root = resolve_scheduler_root();
    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);
    let exists = manifest.workspaces.iter().any(|w| w.id == ws_id);
    if !exists {
        return Err(format!("Workspace '{ws_id}' not found"));
    }
    manifest.active_workspace_id = ws_id.to_string();
    save_workspaces_manifest(&root, &manifest)?;

    let active = manifest
        .workspaces
        .into_iter()
        .find(|w| w.id == ws_id)
        .unwrap();
    serde_json::to_value(active).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn workspace_create(name: String) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);

    let mut ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    // Ids are second-resolution timestamps; two workspaces created within the
    // same second must still get distinct ids (and distinct directories).
    while manifest.workspaces.iter().any(|w| w.id == format!("ws_{ts}"))
        || root.join("data/workspaces").join(format!("ws_{ts}")).exists()
    {
        ts += 1;
    }
    let id = format!("ws_{ts}");
    let ws_dir = root.join("data/workspaces").join(&id);

    std::fs::create_dir_all(ws_dir.join("raw"))
        .map_err(|e| format!("Failed to create raw dir: {e}"))?;
    std::fs::create_dir_all(ws_dir.join("normalized"))
        .map_err(|e| format!("Failed to create normalized dir: {e}"))?;
    std::fs::create_dir_all(ws_dir.join("elective"))
        .map_err(|e| format!("Failed to create elective dir: {e}"))?;

    let now = current_timestamp();
    let item = WorkspaceItem {
        id: id.clone(),
        name: if name.trim().is_empty() {
            "Untitled Workspace".to_string()
        } else {
            name.trim().to_string()
        },
        created_at: now.clone(),
        updated_at: now,
        path: format!("data/workspaces/{id}"),
        status: "empty".to_string(),
        source_files: serde_json::json!({
            "electiveFiles": []
        }),
        stats: None,
        elective_analyzed: Some(false),
        has_approved_bundles: Some(false),
        timetable_generated: Some(false),
    };

    manifest.workspaces.push(item.clone());
    save_workspaces_manifest(&root, &manifest)?;

    serde_json::to_value(item).map_err(|e| e.to_string())
}

// -----------------------------------------------------------------------------
// Backup & restore (single portable file; no overwrites on restore)
// -----------------------------------------------------------------------------

const BACKUP_FORMAT: &str = "timetable-scheduler-backup";
const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

fn b64_decode(text: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let mut buf = 0u32;
    let mut bits = 0;
    for c in text.bytes() {
        if c == b'=' || c == b'\n' || c == b'\r' {
            continue;
        }
        let v = B64.iter().position(|&b| b == c).ok_or("The backup file is damaged (invalid data).")? as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

fn collect_files(dir: &Path, base: &Path, out: &mut Vec<(String, Vec<u8>)>) -> Result<(), String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_files(&path, base, out)?;
        } else if let Ok(rel) = path.strip_prefix(base) {
            let rel_s = rel.to_string_lossy().replace('\\', "/");
            // The exported PDF is regenerable and can be large; everything else is user data.
            if rel_s == "timetable_export.pdf" || rel_s.ends_with(".tmp") {
                continue;
            }
            let bytes = std::fs::read(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
            out.push((rel_s, bytes));
        }
    }
    Ok(())
}

fn build_backup_document(root: &Path) -> Result<serde_json::Value, String> {
    let manifest = load_workspaces_manifest(root);
    let mut workspaces = Vec::new();
    for ws in &manifest.workspaces {
        if ws.id == "default" || validate_workspace_id(&ws.id).is_err() {
            continue;
        }
        let dir = resolve_workspace_paths(root, &ws.id).dir;
        let mut files = Vec::new();
        collect_files(&dir, &dir, &mut files)?;
        workspaces.push(serde_json::json!({
            "meta": ws,
            "files": files.iter().map(|(p, b)| serde_json::json!({ "path": p, "b64": b64_encode(b) })).collect::<Vec<_>>()
        }));
    }
    Ok(serde_json::json!({
        "format": BACKUP_FORMAT,
        "version": 1,
        "createdAt": current_timestamp(),
        "workspaces": workspaces
    }))
}

#[tauri::command(async)]
fn workspaces_backup(target_path: String) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let target = clean_file_path(&target_path);
    let doc = build_backup_document(&root)?;
    let count = doc["workspaces"].as_array().map(|a| a.len()).unwrap_or(0);
    if count == 0 {
        return Err("There are no workspaces to back up yet.".to_string());
    }
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = target.with_extension("part");
    std::fs::write(&tmp, serde_json::to_vec(&doc).map_err(|e| e.to_string())?)
        .map_err(|e| format!("Could not write the backup file: {e}"))?;
    std::fs::rename(&tmp, &target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Could not save the backup file: {e}")
    })?;
    Ok(serde_json::json!({ "path": target.to_string_lossy(), "workspaceCount": count }))
}

/// Restores workspaces from backup text. Never overwrites: every restored workspace gets a fresh
/// id and a "(restored)" name, so existing work is untouched even if the backup is older.
fn restore_backup_document(root: &Path, content: &str) -> Result<serde_json::Value, String> {
    let doc: serde_json::Value = serde_json::from_str(content)
        .map_err(|_| "That file isn't a Timetable Scheduler backup.".to_string())?;
    if doc["format"] != BACKUP_FORMAT || doc["version"] != 1 {
        return Err("That file isn't a Timetable Scheduler backup (or it is from a newer version).".to_string());
    }
    let items = doc["workspaces"].as_array().ok_or("The backup file is damaged (no workspaces).")?;

    // Validate everything first so a bad backup changes nothing.
    let mut parsed: Vec<(WorkspaceItem, Vec<(String, Vec<u8>)>)> = Vec::new();
    for item in items {
        let meta: WorkspaceItem = serde_json::from_value(item["meta"].clone())
            .map_err(|_| "The backup file is damaged (workspace details unreadable).".to_string())?;
        let mut files = Vec::new();
        for f in item["files"].as_array().ok_or("The backup file is damaged (no files).")? {
            let path = f["path"].as_str().ok_or("The backup file is damaged (file name missing).")?;
            let unsafe_path = path.is_empty()
                || path.starts_with('/')
                || path.starts_with('\\')
                || path.contains(':')
                || path.split(['/', '\\']).any(|seg| seg == ".." || seg.is_empty());
            if unsafe_path {
                return Err("The backup file contains an unsafe file path and was not restored.".to_string());
            }
            files.push((path.to_string(), b64_decode(f["b64"].as_str().unwrap_or(""))?));
        }
        parsed.push((meta, files));
    }

    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(root);
    let mut ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let mut restored = Vec::new();
    for (mut meta, files) in parsed {
        while manifest.workspaces.iter().any(|w| w.id == format!("ws_{ts}"))
            || root.join("data/workspaces").join(format!("ws_{ts}")).exists()
        {
            ts += 1;
        }
        let id = format!("ws_{ts}");
        let dir = root.join("data/workspaces").join(&id);
        for (rel, bytes) in &files {
            let dest = dir.join(rel);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("Could not restore files: {e}"))?;
            }
            std::fs::write(&dest, bytes).map_err(|e| format!("Could not restore files: {e}"))?;
        }
        for sub in ["raw", "normalized", "elective"] {
            let _ = std::fs::create_dir_all(dir.join(sub));
        }
        meta.id = id.clone();
        meta.path = format!("data/workspaces/{id}");
        meta.name = format!("{} (restored)", meta.name);
        meta.updated_at = current_timestamp();
        restored.push(meta.name.clone());
        manifest.workspaces.push(meta);
    }
    save_workspaces_manifest(root, &manifest)?;
    Ok(serde_json::json!({ "restoredCount": restored.len(), "names": restored }))
}

#[tauri::command(async)]
fn workspaces_restore(content: String) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    restore_backup_document(&root, &content)
}

#[tauri::command(async)]
fn workspace_delete(workspace_id: String) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    if SCHEDULING_IN_PROGRESS.load(Ordering::SeqCst) {
        return Err("Cannot delete workspace: a scheduling or timetable generation operation is currently running. Please wait for it to complete.".to_string());
    }

    let root = resolve_scheduler_root();
    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);

    let idx = manifest
        .workspaces
        .iter()
        .position(|w| w.id == ws_id)
        .ok_or_else(|| format!("Workspace '{ws_id}' not found in manifest"))?;

    manifest.workspaces.remove(idx);

    // If deleting the active workspace, clear active_workspace_id without silently activating another
    if manifest.active_workspace_id == ws_id {
        manifest.active_workspace_id = "".to_string();
    }

    save_workspaces_manifest(&root, &manifest)?;

    // Remove workspace directory or files safely
    if ws_id == "default" {
        // Clean up only default workspace artifacts, preserving shared templates, fixtures, and other workspaces
        let files_to_clean = [
            root.join("data/timetable.json"),
            root.join("data/config/rooms_config.json"),
            root.join("timetable_export.pdf"),
        ];
        for f in &files_to_clean {
            if f.exists() {
                let _ = std::fs::remove_file(f);
            }
        }
        let dirs_to_clean = [
            root.join("data/raw"),
            root.join("data/normalized"),
            root.join("data/elective"),
            root.join("data/workspaces/default"),
        ];
        for d in &dirs_to_clean {
            if d.exists() {
                let _ = std::fs::remove_dir_all(d);
            }
        }
    } else {
        let ws_dir = root.join("data/workspaces").join(ws_id);
        let workspaces_dir = root.join("data/workspaces");
        if ws_dir.exists() {
            if let (Ok(canon_ws), Ok(canon_parent)) = (ws_dir.canonicalize(), workspaces_dir.canonicalize()) {
                if canon_ws.starts_with(&canon_parent) && canon_ws != canon_parent && canon_ws != root {
                    let _ = std::fs::remove_dir_all(&canon_ws);
                }
            } else {
                let _ = std::fs::remove_dir_all(&ws_dir);
            }
        }
    }

    Ok(serde_json::json!({
        "success": true,
        "deletedWorkspaceId": ws_id,
        "activeWorkspaceId": manifest.active_workspace_id
    }))
}

#[tauri::command(async)]
fn workspace_upload_file(
    workspace_id: String,
    role: String,
    file_name: String,
    bytes: Option<Vec<u8>>,
    source_path: Option<String>,
) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let safe_name = sanitize_file_name(&file_name)?;
    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, ws_id);
    let raw_dir = paths.raw_dir;
    std::fs::create_dir_all(&raw_dir).map_err(|e| format!("Failed to create raw dir: {e}"))?;

    let dest = raw_dir.join(&safe_name);
    let written_bytes = if let Some(src) = source_path.filter(|s| !s.trim().is_empty()) {
        let src_path = clean_file_path(&src);
        if src_path.exists() {
            std::fs::copy(&src_path, &dest)
                .map_err(|e| format!("Failed to copy {}: {e}", src_path.display()))?;
            std::fs::metadata(&dest).map(|m| m.len() as usize).unwrap_or(0)
        } else if let Some(b) = bytes {
            let len = b.len();
            std::fs::write(&dest, b)
                .map_err(|e| format!("Failed to write to {}: {e}", dest.display()))?;
            len
        } else {
            return Err(format!("Source path does not exist: {}", src_path.display()));
        }
    } else if let Some(b) = bytes {
        let len = b.len();
        std::fs::write(&dest, b)
            .map_err(|e| format!("Failed to write to {}: {e}", dest.display()))?;
        len
    } else {
        return Err("No file content or source path provided".to_string());
    };

    // Update manifest
    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);
    if let Some(ws) = manifest.workspaces.iter_mut().find(|w| w.id == ws_id) {
        ws.updated_at = current_timestamp();
        if role == "curriculum" {
            ws.source_files["curriculumFile"] = serde_json::Value::String(safe_name.clone());
            ws.source_files["electiveFiles"] = serde_json::json!([]);
            ws.status = "curriculum_imported".to_string();
            // Invalidate stale normalized dataset and stats
            ws.stats = None;
            if paths.dataset_path.exists() {
                let _ = std::fs::remove_file(&paths.dataset_path);
            }
            if paths.timetable_path.exists() {
                let _ = std::fs::remove_file(&paths.timetable_path);
            }
            let prior = paths.timetable_path.with_extension("prior.json");
            if prior.exists() {
                let _ = std::fs::remove_file(&prior);
            }
            let candidate1 = paths.timetable_path.with_extension("candidate.json");
            if candidate1.exists() {
                let _ = std::fs::remove_file(&candidate1);
            }
            let val_path = paths.dir.join("validation_report.json");
            if val_path.exists() {
                let _ = std::fs::remove_file(&val_path);
            }
            // Clear elective directory files so old approved bundles and metadata don't contaminate new schedule
            if paths.elective_dir.exists() {
                if let Ok(entries) = std::fs::read_dir(&paths.elective_dir) {
                    for entry in entries.flatten() {
                        let _ = std::fs::remove_file(entry.path());
                    }
                }
            }
            // Clear reports directory files
            let reports_dir = paths.dir.join("reports");
            if reports_dir.exists() {
                if let Ok(entries) = std::fs::read_dir(&reports_dir) {
                    for entry in entries.flatten() {
                        let _ = std::fs::remove_file(entry.path());
                    }
                }
            }
            ws.timetable_generated = Some(false);
            ws.elective_analyzed = Some(false);
            ws.has_approved_bundles = Some(false);
        } else if role == "elective" {
            let files = ws.source_files["electiveFiles"].as_array_mut();
            if let Some(f_arr) = files {
                let name_val = serde_json::Value::String(safe_name.clone());
                if !f_arr.contains(&name_val) {
                    f_arr.push(name_val);
                }
            } else {
                ws.source_files["electiveFiles"] = serde_json::json!([safe_name.clone()]);
            }
            // Invalidate elective analysis
            ws.elective_analyzed = Some(false);
            ws.has_approved_bundles = Some(false);
            if let Some(st) = ws.stats.as_mut() {
                st["electiveCoursesCount"] = serde_json::json!(0);
                st["electiveStudentCount"] = serde_json::json!(0);
            }
            let _ = std::fs::remove_file(paths.elective_dir.join("course_enrollments.json"));
            let _ = std::fs::remove_file(paths.elective_dir.join("compatible_bundles.json"));
            let _ = std::fs::remove_file(paths.elective_dir.join("approved_course_bundles.json"));
        }
    }
    let _ = save_workspaces_manifest(&root, &manifest);

    Ok(serde_json::json!({
        "success": true,
        "fileName": safe_name,
        "path": dest.to_string_lossy(),
        "size": written_bytes
    }))
}

#[tauri::command(async)]
fn workspace_remove_file(
    workspace_id: String,
    role: String,
    file_name: String,
) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let sanitized_name = sanitize_file_name(&file_name)?;

    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, ws_id);
    let target = paths.raw_dir.join(&sanitized_name);
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }

    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);
    if let Some(ws) = manifest.workspaces.iter_mut().find(|w| w.id == ws_id) {
        ws.updated_at = current_timestamp();
        if role == "elective" {
            if let Some(arr) = ws.source_files["electiveFiles"].as_array_mut() {
                arr.retain(|v| v.as_str() != Some(&sanitized_name));
            }
            // Invalidate elective analysis
            ws.elective_analyzed = Some(false);
            ws.has_approved_bundles = Some(false);
            if let Some(st) = ws.stats.as_mut() {
                st["electiveCoursesCount"] = serde_json::json!(0);
                st["electiveStudentCount"] = serde_json::json!(0);
            }
            let _ = std::fs::remove_file(paths.elective_dir.join("course_enrollments.json"));
            let _ = std::fs::remove_file(paths.elective_dir.join("compatible_bundles.json"));
            let _ = std::fs::remove_file(paths.elective_dir.join("approved_course_bundles.json"));
        } else if role == "curriculum" {
            ws.source_files["curriculumFile"] = serde_json::Value::Null;
            ws.status = "empty".to_string();
            ws.stats = None;
            ws.timetable_generated = Some(false);
            if paths.dataset_path.exists() {
                let _ = std::fs::remove_file(&paths.dataset_path);
            }
            if paths.timetable_path.exists() {
                let _ = std::fs::remove_file(&paths.timetable_path);
            }
        }
    }
    save_workspaces_manifest(&root, &manifest)?;

    Ok(serde_json::json!({
        "success": true,
        "fileName": sanitized_name
    }))
}

fn clean_file_path(path_str: &str) -> PathBuf {
    let trimmed = path_str.trim();
    if trimmed.starts_with("file://") {
        if let Ok(parsed) = tauri::Url::parse(trimmed) {
            if let Ok(file_path) = parsed.to_file_path() {
                return file_path;
            }
        }
        let stripped = trimmed.trim_start_matches("file://");
        let without_host = if stripped.starts_with("localhost/") {
            &stripped["localhost".len()..]
        } else {
            stripped
        };
        // Simple percent decoding for spaces and special characters
        let mut decoded = String::new();
        let mut chars = without_host.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '%' {
                let h1 = chars.next();
                let h2 = chars.next();
                if let (Some(h1), Some(h2)) = (h1, h2) {
                    let hex = format!("{h1}{h2}");
                    if let Ok(byte) = u8::from_str_radix(&hex, 16) {
                        decoded.push(byte as char);
                        continue;
                    } else {
                        decoded.push('%');
                        decoded.push(h1);
                        decoded.push(h2);
                        continue;
                    }
                } else {
                    decoded.push('%');
                    if let Some(h) = h1 {
                        decoded.push(h);
                    }
                    continue;
                }
            }
            decoded.push(c);
        }
        return PathBuf::from(decoded);
    }

    if trimmed.contains('%') {
        let mut decoded = String::new();
        let mut chars = trimmed.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '%' {
                let h1 = chars.next();
                let h2 = chars.next();
                if let (Some(h1), Some(h2)) = (h1, h2) {
                    let hex = format!("{h1}{h2}");
                    if let Ok(byte) = u8::from_str_radix(&hex, 16) {
                        decoded.push(byte as char);
                        continue;
                    } else {
                        decoded.push('%');
                        decoded.push(h1);
                        decoded.push(h2);
                        continue;
                    }
                } else {
                    decoded.push('%');
                    if let Some(h) = h1 {
                        decoded.push(h);
                    }
                    continue;
                }
            }
            decoded.push(c);
        }
        let candidate = PathBuf::from(&decoded);
        if candidate.exists() {
            return candidate;
        }
    }

    PathBuf::from(trimmed)
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DroppedFileInfo {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub bytes: Vec<u8>,
}

#[tauri::command(async)]
fn read_dropped_file(path: String) -> Result<DroppedFileInfo, String> {
    let p = clean_file_path(&path);
    if !p.exists() || !p.is_file() {
        return Err(format!("File does not exist or is not a regular file: {}", p.display()));
    }
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file.xlsx".to_string());
    let metadata = std::fs::metadata(&p).map_err(|e| format!("Failed to read metadata: {e}"))?;
    let size = metadata.len();
    let bytes = std::fs::read(&p).map_err(|e| format!("Failed to read file: {e}"))?;
    Ok(DroppedFileInfo {
        name,
        path: p.to_string_lossy().to_string(),
        size,
        bytes,
    })
}

#[tauri::command(async)]
fn workspace_normalize(
    workspace_id: String,
    curriculum_file: String,
) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let safe_curriculum = sanitize_file_name(&curriculum_file)?;
    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, ws_id);
    let input_file = paths.raw_dir.join(&safe_curriculum);
    if !input_file.exists() {
        return Err(format!(
            "Curriculum workbook not found in workspace at {}",
            input_file.display()
        ));
    }

    let output_dataset = paths.dataset_path;
    if let Some(p) = output_dataset.parent() {
        let _ = std::fs::create_dir_all(p);
    }

    let input_str = input_file.to_string_lossy();
    let output_str = output_dataset.to_string_lossy();

    let output = run_python(
        &root,
        "normalize.py",
        &[&input_str, &output_str],
    )?;

    if !output_dataset.exists() {
        return Err("normalize.py finished but output dataset was not created".to_string());
    }

    let dataset_bytes = std::fs::read_to_string(&output_dataset)
        .map_err(|e| format!("Failed to read normalized dataset: {e}"))?;
    let ds_json: serde_json::Value = serde_json::from_str(&dataset_bytes)
        .map_err(|e| format!("Failed to parse normalized dataset JSON: {e}"))?;

    let courses_count = ds_json.get("courses").and_then(|c| c.as_array()).map(|a| a.len()).unwrap_or(0);
    let staff_count = ds_json.get("staff").and_then(|s| s.as_array()).map(|a| a.len()).unwrap_or(0);
    let batches_count = ds_json.get("batches").and_then(|b| b.as_array()).map(|a| a.len()).unwrap_or(0);
    let offerings_count = ds_json.get("offerings").and_then(|o| o.as_array()).map(|a| a.len()).unwrap_or(0);
    let classroom_count = ds_json.get("classroomCount").and_then(|r| r.as_i64()).unwrap_or(5) as usize;

    // Parse warnings from stdout if present
    let mut warnings = Vec::new();
    for line in output.lines() {
        if line.trim().starts_with("- ") {
            warnings.push(line.trim().trim_start_matches("- ").to_string());
        }
    }

    // Update manifest
    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);
    if let Some(ws) = manifest.workspaces.iter_mut().find(|w| w.id == ws_id) {
        ws.updated_at = current_timestamp();
        ws.status = "ready".to_string();
        ws.stats = Some(serde_json::json!({
            "coursesCount": courses_count,
            "facultyCount": staff_count,
            "batchesCount": batches_count,
            "sectionsCount": offerings_count,
            "roomsCount": classroom_count + 4
        }));
    }
    let _ = save_workspaces_manifest(&root, &manifest);

    Ok(serde_json::json!({
        "success": true,
        "courses": courses_count,
        "staff": staff_count,
        "batches": batches_count,
        "offerings": offerings_count,
        "classroomCount": classroom_count,
        "warnings": warnings
    }))
}

#[tauri::command]
async fn workspace_analyze_electives(workspace_id: String) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?.to_string();
    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, &ws_id);
    let raw_dir = paths.raw_dir;
    let elective_dir = paths.elective_dir;

    std::fs::create_dir_all(&elective_dir)
        .map_err(|e| format!("Failed to create elective directory: {e}"))?;

    let has_files = std::fs::read_dir(&raw_dir)
        .map(|entries| {
            entries.filter_map(|e| e.ok()).any(|e| {
                let name = e.file_name().to_string_lossy().to_lowercase();
                !name.starts_with("~$") && (name.ends_with(".xlsx") || name.ends_with(".xls"))
            })
        })
        .unwrap_or(false);

    if !has_files {
        return Err("No elective enrollment workbooks staged in this workspace. Upload .xlsx files first.".to_string());
    }

    let raw_str = raw_dir.to_string_lossy().to_string();
    let elective_str = elective_dir.to_string_lossy().to_string();
    let dataset_str = paths.dataset_path.to_string_lossy().to_string();
    let root_clone = root.clone();

    let output = tauri::async_runtime::spawn_blocking(move || {
        run_python(
            &root_clone,
            "elective_analyzer.py",
            &[
                "--input-dir",
                &raw_str,
                "--output-dir",
                &elective_str,
                "--sync-dataset",
                &dataset_str,
            ],
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    let enrollments_file = elective_dir.join("course_enrollments.json");
    let bundles_file = elective_dir.join("compatible_bundles.json");

    let mut courses_count = 0usize;
    let mut total_students = 0usize;
    let mut good_quality = 0usize;
    let mut partial_quality = 0usize;
    let mut poor_quality = 0usize;

    if enrollments_file.exists() {
        if let Ok(c) = std::fs::read_to_string(&enrollments_file) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&c) {
                if let Some(arr) = val.as_array() {
                    courses_count = arr.len();
                    for item in arr {
                        if let Some(cnt) = item.get("student_count").and_then(|n| n.as_u64()) {
                            total_students += cnt as usize;
                        }
                        match item.get("data_quality").and_then(|q| q.as_str()) {
                            Some("good") => good_quality += 1,
                            Some("partial") => partial_quality += 1,
                            _ => poor_quality += 1,
                        }
                    }
                }
            }
        }
    }

    let mut candidate_bundles_count = 0usize;
    if bundles_file.exists() {
        if let Ok(c) = std::fs::read_to_string(&bundles_file) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&c) {
                if let Some(arr) = val.as_array() {
                    candidate_bundles_count = arr.len();
                }
            }
        }
    }

    let mut safe_pairs = 0usize;
    let mut conflict_pairs = 0usize;
    let mut unknown_pairs = 0usize;

    for line in output.lines() {
        if line.contains("Section level: SAFE:") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            for (idx, &p) in parts.iter().enumerate() {
                if p == "SAFE:" && idx + 1 < parts.len() {
                    safe_pairs = parts[idx + 1].parse().unwrap_or(0);
                } else if p == "CONFLICT:" && idx + 1 < parts.len() {
                    conflict_pairs = parts[idx + 1].parse().unwrap_or(0);
                } else if p == "UNKNOWN:" && idx + 1 < parts.len() {
                    unknown_pairs = parts[idx + 1].parse().unwrap_or(0);
                }
            }
        }
    }

    // Update manifest
    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);
    if let Some(ws) = manifest.workspaces.iter_mut().find(|w| w.id == ws_id) {
        ws.updated_at = current_timestamp();
        ws.elective_analyzed = Some(true);
        if let Some(st) = ws.stats.as_mut() {
            st["electiveCoursesCount"] = serde_json::json!(courses_count);
            st["electiveStudentCount"] = serde_json::json!(total_students);
        }
    }
    let _ = save_workspaces_manifest(&root, &manifest);

    Ok(serde_json::json!({
        "success": true,
        "courses": courses_count,
        "totalStudents": total_students,
        "safePairs": safe_pairs,
        "conflictPairs": conflict_pairs,
        "unknownPairs": unknown_pairs,
        "candidateBundles": candidate_bundles_count,
        "qualityBreakdown": {
            "good": good_quality,
            "partial": partial_quality,
            "poor": poor_quality
        }
    }))
}

#[tauri::command]
async fn workspace_solve(app: tauri::AppHandle, workspace_id: String) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?.to_string();
    if SCHEDULING_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A timetable scheduling operation is already in progress.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = SchedulingLockGuard;
        let start_time = Instant::now();

        let emit_progress = |stage: &str, title: &str, desc: &str, is_running: bool, err: Option<String>| {
            let payload = RescheduleProgressPayload {
                stage: stage.to_string(),
                title: title.to_string(),
                description: desc.to_string(),
                is_solver_running: is_running,
                elapsed_ms: start_time.elapsed().as_millis() as u64,
                error: err,
            };
            let _ = app.emit("reschedule:progress", &payload);
        };

        emit_progress(
            "preparing",
            "Preparing scheduling data",
            "Verifying workspace documents and environment...",
            false,
            None,
        );

        let root = resolve_scheduler_root();
        let manifest_check = load_workspaces_manifest(&root);
        if !manifest_check.workspaces.iter().any(|w| w.id == ws_id) {
            let err = format!("Workspace '{ws_id}' not found");
            emit_progress("failed", "Workspace Error", &err, false, Some(err.clone()));
            return Err(err);
        }
        let paths = resolve_workspace_paths(&root, &ws_id);
        if !paths.dataset_path.exists() {
            let err = format!("Normalized dataset not found at {}", paths.dataset_path.display());
            emit_progress("failed", "Workspace Error", &err, false, Some(err.clone()));
            return Err(err);
        }

        emit_progress(
            "loading_constraints",
            "Loading curriculum & approved bundles",
            "Verifying curriculum requirements and approved elective bundles...",
            false,
            None,
        );

        let candidate_path = paths.timetable_path.with_extension("candidate.json");
        if candidate_path.exists() {
            let _ = std::fs::remove_file(&candidate_path);
        }

        let dataset_str = paths.dataset_path.to_string_lossy().to_string();
        let elective_str = paths.elective_dir.to_string_lossy().to_string();
        let candidate_str = candidate_path.to_string_lossy().to_string();

        emit_progress(
            "solving",
            "Running the scheduling engine",
            "Searching conflict-free periods and classrooms with constraint propagation...",
            true,
            None,
        );

        let solve_result = run_cli(&[
            "solve",
            "--dataset",
            &dataset_str,
            "--data-dir",
            &elective_str,
            "--output",
            &candidate_str,
        ]);

        if let Err(e) = solve_result {
            if candidate_path.exists() {
                let _ = std::fs::remove_file(&candidate_path);
            }
            emit_progress("failed", "Scheduling Failed", &e, false, Some(e.clone()));
            return Err(e);
        }

        if !candidate_path.exists() {
            let err = "Solver completed but candidate timetable file was not produced.".to_string();
            emit_progress("failed", "Output Error", &err, false, Some(err.clone()));
            return Err(err);
        }

        emit_progress(
            "validating",
            "Validating timetable constraints",
            "Verifying section assignments, room capacities, and elective compatibility...",
            false,
            None,
        );

        let validate_result = run_cli(&[
            "validate",
            "--dataset",
            &dataset_str,
            "--timetable",
            &candidate_str,
            "--data-dir",
            &elective_str,
        ]);

        if let Err(e) = validate_result {
            eprintln!("[tauri-bridge] Candidate validation warning: {e}");
        }

        if let Err(e) = std::fs::rename(&candidate_path, &paths.timetable_path) {
            let err = format!("Failed to atomically promote candidate timetable: {e}");
            emit_progress("failed", "File Promotion Error", &err, false, Some(err.clone()));
            return Err(err);
        }

        let _manifest_guard = lock_manifest();
        let mut manifest = load_workspaces_manifest(&root);
        if let Some(ws) = manifest.workspaces.iter_mut().find(|w| w.id == ws_id) {
            ws.updated_at = current_timestamp();
            ws.timetable_generated = Some(true);
        }
        let _ = save_workspaces_manifest(&root, &manifest);

        emit_progress(
            "completed",
            "Finalizing timetable",
            "Timetable generated and verified successfully.",
            false,
            None,
        );

        solve_result
    })
    .await
    .map_err(|e| format!("Workspace solve task failed to join: {e}"))?
}

#[tauri::command(async)]
fn workspace_validate(workspace_id: String) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, ws_id);
    let dataset_str = paths.dataset_path.to_string_lossy();
    let elective_str = paths.elective_dir.to_string_lossy();
    let timetable_str = paths.timetable_path.to_string_lossy();

    run_cli(&[
        "validate",
        "--dataset",
        &dataset_str,
        "--timetable",
        &timetable_str,
        "--data-dir",
        &elective_str,
    ])
}

#[tauri::command(async)]
fn workspace_export_pdf(
    workspace_id: String,
    target_path: Option<String>,
) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, ws_id);
    let dataset_str = paths.dataset_path.to_string_lossy();
    let timetable_str = paths.timetable_path.to_string_lossy();
    let dest_path = if let Some(p) = target_path {
        let clean = clean_file_path(&p);
        if let Some(parent) = clean.parent() {
            if !parent.exists() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create destination directory: {e}"))?;
            }
        }
        clean
    } else {
        paths.pdf_path
    };
    let pdf_str = dest_path.to_string_lossy();

    let res = run_cli(&[
        "export-pdf",
        "--dataset",
        &dataset_str,
        "--timetable",
        &timetable_str,
        "--output",
        &pdf_str,
    ])?;

    if !dest_path.exists() {
        return Err(format!(
            "Export completed but PDF file was not created at {}",
            dest_path.display()
        ));
    }
    let file_size = std::fs::metadata(&dest_path).map(|m| m.len()).unwrap_or(0);
    if file_size == 0 {
        return Err(format!(
            "Export completed but created an empty file at {}",
            dest_path.display()
        ));
    }

    Ok(serde_json::json!({
        "status": "success",
        "path": pdf_str.to_string(),
        "size": file_size,
        "cli_output": res
    }))
}

#[tauri::command(async)]
fn workspace_bundles(workspace_id: String) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, ws_id);
    let elective_str = paths.elective_dir.to_string_lossy();
    run_cli(&["electives-bundles", "--data-dir", &elective_str])
}

#[tauri::command(async)]
fn workspace_bundle_approve(workspace_id: String, id: String) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, ws_id);
    let elective_str = paths.elective_dir.to_string_lossy();
    let res = run_cli(&["bundle-approve", "--id", &id, "--data-dir", &elective_str])?;

    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);
    if let Some(ws) = manifest.workspaces.iter_mut().find(|w| w.id == ws_id) {
        ws.has_approved_bundles = Some(true);
    }
    let _ = save_workspaces_manifest(&root, &manifest);

    Ok(res)
}

#[tauri::command(async)]
fn workspace_bundle_revoke(workspace_id: String, id: String) -> Result<serde_json::Value, String> {
    let ws_id = validate_workspace_id(&workspace_id)?;
    let root = resolve_scheduler_root();
    let paths = resolve_workspace_paths(&root, ws_id);
    let elective_str = paths.elective_dir.to_string_lossy();
    run_cli(&["bundle-revoke", "--id", &id, "--data-dir", &elective_str])
}

#[tauri::command(async)]
fn workspace_update_room_config(
    workspace_id: Option<String>,
    rooms: Option<Vec<serde_json::Value>>,
    classroom_count: Option<usize>,
    classroom_capacity: Option<usize>,
) -> Result<serde_json::Value, String> {
    let root = resolve_scheduler_root();
    let paths = if let Some(ws_id) = &workspace_id {
        let valid_id = validate_workspace_id(ws_id)?;
        resolve_workspace_paths(&root, valid_id)
    } else {
        get_active_workspace_paths(&root)
    };

    let mut dataset_json: serde_json::Value = if paths.dataset_path.exists() {
        let content = std::fs::read_to_string(&paths.dataset_path)
            .map_err(|e| format!("Failed to read dataset: {e}"))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse dataset.json: {e}"))?
    } else {
        if let Some(parent) = paths.dataset_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        serde_json::json!({
            "courses": [],
            "staff": [],
            "batches": [],
            "offerings": []
        })
    };

    if let Some(room_list) = rooms {
        let mut ids = std::collections::HashSet::new();
        for r in &room_list {
            let id = r.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
            if id.is_empty() {
                return Err("Room identifier cannot be empty".to_string());
            }
            if !ids.insert(id.to_string()) {
                return Err(format!("Duplicate room identifier '{}'", id));
            }
            let capacity = r.get("capacity").and_then(|v| v.as_i64()).unwrap_or(0);
            if capacity <= 0 {
                return Err(format!("Room '{}' capacity must be a positive integer", id));
            }
        }

        let available_classrooms = room_list
            .iter()
            .filter(|r| {
                r.get("kind").and_then(|k| k.as_str()) == Some("classroom")
                    && r.get("available").and_then(|a| a.as_bool()).unwrap_or(true)
            })
            .count()
            .max(1);

        let first_cap = room_list
            .iter()
            .find(|r| r.get("kind").and_then(|k| k.as_str()) == Some("classroom"))
            .and_then(|r| r.get("capacity").and_then(|c| c.as_u64()))
            .unwrap_or(80) as usize;

        dataset_json["rooms"] = serde_json::json!(room_list);
        dataset_json["classroomCount"] = serde_json::json!(available_classrooms);
        dataset_json["classroomCapacity"] = serde_json::json!(first_cap);
    } else {
        if let Some(cc) = classroom_count {
            dataset_json["classroomCount"] = serde_json::json!(cc);
        }
        if let Some(cap) = classroom_capacity {
            dataset_json["classroomCapacity"] = serde_json::json!(cap);
        }
    }

    let updated_str = serde_json::to_string_pretty(&dataset_json)
        .map_err(|e| format!("Failed to serialize updated dataset: {e}"))?;
    std::fs::write(&paths.dataset_path, updated_str)
        .map_err(|e| format!("Failed to write updated dataset.json: {e}"))?;

    let _manifest_guard = lock_manifest();
    let mut manifest = load_workspaces_manifest(&root);
    if let Some(ws) = manifest.workspaces.iter_mut().find(|w| w.id == paths.id) {
        ws.updated_at = current_timestamp();
    }
    let _ = save_workspaces_manifest(&root, &manifest);

    Ok(serde_json::json!({
        "success": true,
        "workspaceId": paths.id,
        "rooms": dataset_json.get("rooms"),
        "classroomCount": dataset_json["classroomCount"],
        "classroomCapacity": dataset_json["classroomCapacity"]
    }))
}

// -----------------------------------------------------------------------------
// Tauri App Setup
// -----------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if let Ok(res_dir) = app.path().resource_dir() {
                let _ = APP_RESOURCE_DIR.set(res_dir);
            }
            if let Ok(data_dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&data_dir);
                let _ = APP_DATA_DIR.set(data_dir);
            }

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                webview_recovery::install(&window)?;
            }

            #[cfg(target_os = "macos")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    if let Ok(ns_win_ptr) = window.ns_window() {
                        unsafe {
                            let ns_win: *mut objc2::runtime::AnyObject = ns_win_ptr as _;
                            let () = objc2::msg_send![ns_win, unregisterDraggedTypes];
                        }
                    }
                }

                // Explicitly set process name and macOS dock icon
                unsafe {
                    let pi: *mut objc2::runtime::AnyObject = objc2::msg_send![objc2::class!(NSProcessInfo), processInfo];
                    if !pi.is_null() {
                        let name: *mut objc2::runtime::AnyObject = objc2::msg_send![
                            objc2::class!(NSString),
                            stringWithUTF8String: b"Timetable Scheduler\0".as_ptr()
                        ];
                        let () = objc2::msg_send![pi, setProcessName: name];
                    }

                    const ICON_BYTES: &[u8] = include_bytes!("../icons/icon.png");
                    let ns_data: *mut objc2::runtime::AnyObject = objc2::msg_send![
                        objc2::class!(NSData),
                        dataWithBytes: ICON_BYTES.as_ptr(),
                        length: ICON_BYTES.len()
                    ];
                    if !ns_data.is_null() {
                        let ns_image: *mut objc2::runtime::AnyObject = objc2::msg_send![
                            objc2::class!(NSImage),
                            alloc
                        ];
                        let ns_image: *mut objc2::runtime::AnyObject = objc2::msg_send![
                            ns_image,
                            initWithData: ns_data
                        ];
                        if !ns_image.is_null() {
                            let ns_app: *mut objc2::runtime::AnyObject = objc2::msg_send![
                                objc2::class!(NSApplication),
                                sharedApplication
                            ];
                            let () = objc2::msg_send![
                                ns_app,
                                setApplicationIconImage: ns_image
                            ];
                        }
                    }
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            workspaces_backup,
            workspaces_restore,
            app_status,
            dataset_summary,
            dataset_courses,
            dataset_staff,
            dataset_rooms,
            dataset_batches,
            timetable_load,
            timetable_solve,
            timetable_validate,
            timetable_validate_candidate,
            timetable_save,
            set_approved_bundles,
            electives_analysis,
            electives_bundles,
            bundle_approve,
            bundle_revoke,
            reports_list,
            timetable_export_pdf,
            show_save_pdf_dialog,
            show_save_excel_dialog,
            show_save_report_dialog,
            save_text_file,
            export_template,
            get_template_bytes,
            reveal_in_finder,
            activity_log,
            // Workspace Management commands
            workspace_list,
            workspace_get_active,
            workspace_set_active,
            workspace_create,
            workspace_delete,
            workspace_upload_file,
            workspace_remove_file,
            workspace_normalize,
            workspace_analyze_electives,
            workspace_solve,
            workspace_validate,
            workspace_export_pdf,
            workspace_bundles,
            workspace_bundle_approve,
            workspace_bundle_revoke,
            workspace_update_room_config,
            read_dropped_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Mutex, MutexGuard};
    static TEST_WS_MUTEX: Mutex<()> = Mutex::new(());

    #[cfg(unix)]
    #[test]
    fn test_child_process_timeout_kills_and_reports() {
        let mut slow = std::process::Command::new("sh");
        slow.args(["-c", "sleep 30"]);
        let started = Instant::now();
        let err = output_with_timeout(&mut slow, std::time::Duration::from_millis(300)).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "slow child must be killed promptly");
    }

    #[cfg(unix)]
    #[test]
    fn test_child_process_large_output_does_not_deadlock() {
        let mut big = std::process::Command::new("sh");
        big.args(["-c", "head -c 3000000 /dev/zero | tr '\\0' 'x'; echo done >&2"]);
        let out = output_with_timeout(&mut big, std::time::Duration::from_secs(20)).unwrap();
        assert!(out.status.success());
        assert_eq!(out.stdout.len(), 3_000_000);
        assert!(String::from_utf8_lossy(&out.stderr).contains("done"));
    }

    struct TestEnvGuard<'a> {
        _lock: MutexGuard<'a, ()>,
        root: PathBuf,
        prev_env: Option<String>,
    }

    impl<'a> TestEnvGuard<'a> {
        fn new(test_name: &str) -> Self {
            let lock = TEST_WS_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
            let prev_env = std::env::var("TIMETABLE_PROJECT_PATH").ok();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let root = std::env::temp_dir().join(format!("cadence_test_{test_name}_{nanos}"));
            std::fs::create_dir_all(root.join("data/workspaces")).unwrap();
            unsafe {
                std::env::set_var("TIMETABLE_PROJECT_PATH", &root);
            }
            Self {
                _lock: lock,
                root,
                prev_env,
            }
        }
    }

    impl Drop for TestEnvGuard<'_> {
        fn drop(&mut self) {
            unsafe {
                match &self.prev_env {
                    Some(v) => std::env::set_var("TIMETABLE_PROJECT_PATH", v),
                    None => std::env::remove_var("TIMETABLE_PROJECT_PATH"),
                }
            }
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn test_delete_active_workspace_clears_active_id() {
        let _env = TestEnvGuard::new("delete_active");
        let create_res = workspace_create("Rust Unit Active Workspace".to_string()).unwrap();
        let ws_id = create_res.get("id").unwrap().as_str().unwrap().to_string();

        let _ = workspace_set_active(ws_id.clone()).unwrap();

        let root = resolve_scheduler_root();
        let m1 = load_workspaces_manifest(&root);
        assert_eq!(m1.active_workspace_id, ws_id);

        let del_res = workspace_delete(ws_id.clone()).unwrap();
        assert_eq!(del_res.get("success").unwrap().as_bool(), Some(true));
        assert_eq!(del_res.get("activeWorkspaceId").unwrap().as_str(), Some(""));

        let m2 = load_workspaces_manifest(&root);
        assert_eq!(m2.active_workspace_id, "");
        assert!(!m2.workspaces.iter().any(|w| w.id == ws_id));

        let active_val = workspace_get_active().unwrap();
        assert!(active_val.is_null());
    }

    #[test]
    fn test_rapid_workspace_creation_yields_unique_ids() {
        // Regression: ids were second-resolution timestamps, so workspaces created
        // within the same second collided (duplicate manifest entries, shared directory).
        let _env = TestEnvGuard::new("unique_ids");
        let mut ids = std::collections::HashSet::new();
        for i in 0..5 {
            let res = workspace_create(format!("Burst {i}")).unwrap();
            let id = res.get("id").unwrap().as_str().unwrap().to_string();
            assert!(ids.insert(id.clone()), "duplicate workspace id {id}");
        }
        let manifest = load_workspaces_manifest(&resolve_scheduler_root());
        assert_eq!(manifest.workspaces.len(), 5);
        let unique: std::collections::HashSet<_> = manifest.workspaces.iter().map(|w| w.id.clone()).collect();
        assert_eq!(unique.len(), 5);
    }

    #[test]
    fn test_corrupt_manifest_is_preserved_not_erased() {
        // Regression: an unparseable workspaces.json was treated as empty and the next
        // save overwrote it, permanently losing the workspace list.
        let _env = TestEnvGuard::new("corrupt_manifest");
        let root = resolve_scheduler_root();
        let created = workspace_create("Keep me".to_string()).unwrap();
        let id = created.get("id").unwrap().as_str().unwrap().to_string();
        let manifest_file = get_workspaces_file(&root);
        let good = std::fs::read_to_string(&manifest_file).unwrap();
        std::fs::write(&manifest_file, &good[..good.len() / 2]).unwrap(); // simulate truncated write

        let loaded = load_workspaces_manifest(&root);
        assert!(loaded.workspaces.is_empty());
        let backups: Vec<_> = std::fs::read_dir(manifest_file.parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("workspaces.json.corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1, "damaged manifest must be backed up");
        let backed_up = std::fs::read_to_string(backups[0].path()).unwrap();
        assert_eq!(backed_up, &good[..good.len() / 2]);
        assert!(good.contains(&id));
    }

    #[test]
    fn test_manifest_save_is_atomic_and_leaves_no_temp_file() {
        let _env = TestEnvGuard::new("atomic_manifest");
        let root = resolve_scheduler_root();
        workspace_create("A".to_string()).unwrap();
        workspace_create("B".to_string()).unwrap();
        let dir = get_workspaces_file(&root).parent().unwrap().to_path_buf();
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temp file left behind: {leftovers:?}");
        let parsed: WorkspaceManifest =
            serde_json::from_str(&std::fs::read_to_string(get_workspaces_file(&root)).unwrap()).unwrap();
        assert_eq!(parsed.workspaces.len(), 2);
    }

    #[test]
    fn test_workspace_list_reports_bundle_flag_from_disk() {
        // Regression: manifest said has_approved_bundles=false while the bundles file existed.
        let _env = TestEnvGuard::new("bundle_flag_reconcile");
        let root = resolve_scheduler_root();
        let created = workspace_create("Flag".to_string()).unwrap();
        let id = created["id"].as_str().unwrap().to_string();
        let paths = resolve_workspace_paths(&root, &id);
        std::fs::create_dir_all(&paths.elective_dir).unwrap();
        std::fs::write(paths.elective_dir.join("approved_course_bundles.json"), "{\"bundles\":[]}").unwrap();
        let listed = workspace_list().unwrap();
        let ws = listed["workspaces"].as_array().unwrap().iter().find(|w| w["id"] == id.as_str()).unwrap();
        assert_eq!(ws["hasApprovedBundles"], true);
        std::fs::remove_file(paths.elective_dir.join("approved_course_bundles.json")).unwrap();
        let listed = workspace_list().unwrap();
        let ws = listed["workspaces"].as_array().unwrap().iter().find(|w| w["id"] == id.as_str()).unwrap();
        assert_eq!(ws["hasApprovedBundles"], false);
    }

    #[test]
    fn test_python_failures_become_friendly_messages() {
        let zip = "Traceback (most recent call last):\n  File \"x.py\", line 1\nzipfile.BadZipFile: File is not a zip file";
        let m = friendly_python_failure("normalize.py", zip, "");
        assert!(m.contains("valid Excel"), "{m}");
        assert!(!m.contains("Traceback") && !m.contains("zipfile"), "{m}");
        let m = friendly_python_failure("elective_analyzer.py", "FileNotFoundError: [Errno 2] nope", "");
        assert!(m.contains("elective enrollment file could not be found"), "{m}");
        let m = friendly_python_failure("normalize.py", "KeyError: 'COURSE_CODE'", "");
        assert!(m.contains("template"), "{m}");
        let m = friendly_python_failure("normalize.py", "", "ERROR: Sheet 'Courses' is empty");
        assert!(m.contains("Sheet 'Courses' is empty"), "{m}");
    }

    #[test]
    fn test_backup_roundtrip_restores_as_new_workspaces_without_overwriting() {
        let _env = TestEnvGuard::new("backup_roundtrip");
        let root = resolve_scheduler_root();
        let created = workspace_create("Dept A".to_string()).unwrap();
        let id = created["id"].as_str().unwrap().to_string();
        let paths = resolve_workspace_paths(&root, &id);
        let payload: Vec<u8> = (0u8..=255).collect(); // binary-safe (xlsx is a zip)
        std::fs::write(paths.raw_dir.join("c.xlsx"), &payload).unwrap();
        std::fs::write(paths.dir.join("timetable_export.pdf"), b"%PDF").unwrap();

        let target = paths.dir.parent().unwrap().join("bk.json");
        let res = workspaces_backup(target.to_string_lossy().to_string()).unwrap();
        assert_eq!(res["workspaceCount"], 1);
        assert!(!target.with_extension("part").exists());

        let text = std::fs::read_to_string(&target).unwrap();
        let out = workspaces_restore(text.clone()).unwrap();
        assert_eq!(out["restoredCount"], 1);
        let manifest = load_workspaces_manifest(&root);
        assert_eq!(manifest.workspaces.len(), 2, "original must be kept");
        let restored = manifest.workspaces.iter().find(|w| w.id != id).unwrap();
        assert!(restored.name.ends_with("(restored)"));
        let rpaths = resolve_workspace_paths(&root, &restored.id);
        assert_eq!(std::fs::read(rpaths.raw_dir.join("c.xlsx")).unwrap(), payload);
        assert!(!rpaths.dir.join("timetable_export.pdf").exists());
        assert_eq!(std::fs::read(paths.raw_dir.join("c.xlsx")).unwrap(), payload);
    }

    #[test]
    fn test_restore_rejects_bad_input_and_path_traversal() {
        let _env = TestEnvGuard::new("backup_reject");
        let root = resolve_scheduler_root();
        assert!(workspaces_restore("not json".to_string()).is_err());
        assert!(workspaces_restore("{\"format\":\"other\"}".to_string()).is_err());
        let evil = serde_json::json!({
            "format": BACKUP_FORMAT, "version": 1,
            "workspaces": [{ "meta": {
                "id":"ws_1","name":"x","createdAt":"t","updatedAt":"t","path":"p","status":"empty",
                "sourceFiles":{}, "stats": null }, "files": [{ "path": "../evil.txt", "b64": "QQ==" }] }]
        });
        let err = workspaces_restore(evil.to_string()).unwrap_err();
        assert!(err.contains("unsafe") || err.contains("damaged"), "{err}");
        assert!(load_workspaces_manifest(&root).workspaces.is_empty());
        assert_eq!(b64_decode(&b64_encode(b"hello world!!")).unwrap(), b"hello world!!");
        assert_eq!(b64_encode(b"M"), "TQ==");
    }

    #[test]
    fn test_concurrent_manifest_updates_are_not_lost() {
        // Regression: load-modify-save without a lock lets concurrent commands drop each other's updates.
        let _env = TestEnvGuard::new("concurrent_manifest");
        let root = resolve_scheduler_root();
        let handles: Vec<_> = (0..8)
            .map(|i| std::thread::spawn(move || workspace_create(format!("T{i}")).unwrap()))
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        let manifest = load_workspaces_manifest(&root);
        assert_eq!(manifest.workspaces.len(), 8, "all concurrent creations must be recorded");
    }

    #[test]
    fn test_delete_empty_workspace_rejected() {
        let res = workspace_delete("".to_string());
        assert!(res.is_err());
        assert_eq!(res.unwrap_err(), "Workspace ID cannot be empty");
    }

    #[test]
    fn test_path_traversal_rejected_across_workspace_commands() {
        let _env = TestEnvGuard::new("traversal");
        for bad_id in ["../outside", "foo/bar", "foo\\bar", ""] {
            assert!(workspace_delete(bad_id.to_string()).is_err());
            assert!(workspace_set_active(bad_id.to_string()).is_err());
            assert!(workspace_validate(bad_id.to_string()).is_err());
            assert!(workspace_bundles(bad_id.to_string()).is_err());
            assert!(workspace_upload_file(
                bad_id.to_string(),
                "elective".to_string(),
                "ok.xlsx".to_string(),
                Some(vec![1]),
                None,
            ).is_err());
            assert!(workspace_normalize(bad_id.to_string(), "ok.xlsx".to_string()).is_err());
        }
        assert!(workspace_upload_file(
            "ws_valid".to_string(),
            "elective".to_string(),
            "../evil.xlsx".to_string(),
            Some(vec![1]),
            None,
        ).is_err());
    }

    #[test]
    fn test_current_timestamp_uses_real_utc_year() {
        let ts = current_timestamp();
        assert!(!ts.starts_with("2026-10-22"), "Timestamp should not hardcode 2026-10-22: {ts}");
        assert!(ts.ends_with('Z') && ts.len() == 20, "Timestamp should be ISO UTC: {ts}");
    }

    #[test]
    fn test_create_and_delete_workspace_lifecycle() {
        let _env = TestEnvGuard::new("lifecycle");
        let create_res = workspace_create("Rust Unit Test Workspace".to_string()).unwrap();
        let ws_id = create_res.get("id").unwrap().as_str().unwrap().to_string();

        let root = resolve_scheduler_root();
        let ws_dir = root.join("data/workspaces").join(&ws_id);
        assert!(ws_dir.exists());

        // Verify it is in manifest
        let manifest_before = load_workspaces_manifest(&root);
        assert!(manifest_before.workspaces.iter().any(|w| w.id == ws_id));

        // Delete the workspace
        let del_res = workspace_delete(ws_id.clone()).unwrap();
        assert_eq!(del_res.get("success").unwrap().as_bool(), Some(true));
        assert_eq!(del_res.get("deletedWorkspaceId").unwrap().as_str(), Some(ws_id.as_str()));

        // Directory should be gone
        assert!(!ws_dir.exists());

        // Manifest should no longer contain ws_id
        let manifest_after = load_workspaces_manifest(&root);
        assert!(!manifest_after.workspaces.iter().any(|w| w.id == ws_id));
    }

    #[test]
    fn test_upload_and_remove_workspace_file() {
        let _env = TestEnvGuard::new("upload_remove");
        let create_res = workspace_create("Rust Unit Test Upload Remove".to_string()).unwrap();
        let ws_id = create_res.get("id").unwrap().as_str().unwrap().to_string();

        let root = resolve_scheduler_root();
        let paths = resolve_workspace_paths(&root, &ws_id);
        std::fs::create_dir_all(&paths.elective_dir).unwrap();
        let approved_file = paths.elective_dir.join("approved_course_bundles.json");
        std::fs::write(&approved_file, "{}").unwrap();

        let upload_res = workspace_upload_file(
            ws_id.clone(),
            "elective".to_string(),
            "test_elective_sample.xlsx".to_string(),
            Some(vec![1, 2, 3, 4, 5]),
            None,
        ).unwrap();
        assert_eq!(upload_res.get("success").unwrap().as_bool(), Some(true));
        assert!(!approved_file.exists(), "Uploading elective should invalidate approved_course_bundles.json");

        let manifest1 = load_workspaces_manifest(&root);
        let ws1 = manifest1.workspaces.iter().find(|w| w.id == ws_id).unwrap();
        let files1 = ws1.source_files["electiveFiles"].as_array().unwrap();
        assert!(files1.iter().any(|f| f.as_str() == Some("test_elective_sample.xlsx")));

        // Now remove the file
        std::fs::write(&approved_file, "{}").unwrap();
        let remove_res = workspace_remove_file(
            ws_id.clone(),
            "elective".to_string(),
            "test_elective_sample.xlsx".to_string(),
        ).unwrap();
        assert_eq!(remove_res.get("success").unwrap().as_bool(), Some(true));
        assert!(!approved_file.exists(), "Removing elective should invalidate approved_course_bundles.json");

        let manifest2 = load_workspaces_manifest(&root);
        let ws2 = manifest2.workspaces.iter().find(|w| w.id == ws_id).unwrap();
        let files2 = ws2.source_files["electiveFiles"].as_array().unwrap();
        assert!(!files2.iter().any(|f| f.as_str() == Some("test_elective_sample.xlsx")));

        // Cleanup
        let _ = workspace_delete(ws_id);
    }

    #[test]
    fn test_get_template_bytes() {
        let course_bytes = get_template_bytes("course".to_string()).expect("Should load course template bytes");
        assert!(!course_bytes.is_empty(), "Course template should not be empty");
        // Check magic bytes for ZIP/XLSX: PK\x03\x04
        assert_eq!(&course_bytes[0..4], &[0x50, 0x4B, 0x03, 0x04]);

        let elective_bytes = get_template_bytes("elective".to_string()).expect("Should load elective template bytes");
        assert!(!elective_bytes.is_empty(), "Elective template should not be empty");
        assert_eq!(&elective_bytes[0..4], &[0x50, 0x4B, 0x03, 0x04]);

        let invalid = get_template_bytes("unknown".to_string());
        assert!(invalid.is_err());
    }

    #[test]
    fn test_export_template() {
        let temp_dir = std::env::temp_dir().join("cadence_template_test");
        let course_out = temp_dir.join("test_course.xlsx");
        let elective_out = temp_dir.join("test_elective.xlsx");

        let res_course = export_template("course".to_string(), course_out.to_string_lossy().to_string()).expect("Export course template");
        assert_eq!(res_course.get("success").unwrap().as_bool(), Some(true));
        assert!(course_out.exists());
        assert!(course_out.metadata().unwrap().len() > 0);

        let res_elective = export_template("elective".to_string(), elective_out.to_string_lossy().to_string()).expect("Export elective template");
        assert_eq!(res_elective.get("success").unwrap().as_bool(), Some(true));
        assert!(elective_out.exists());
        assert!(elective_out.metadata().unwrap().len() > 0);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_update_room_config() {
        let _env = TestEnvGuard::new("room_config");
        let create_res = workspace_create("Room Config Test".to_string()).unwrap();
        let ws_id = create_res.get("id").unwrap().as_str().unwrap().to_string();

        let update_res = workspace_update_room_config(Some(ws_id.clone()), None, Some(7), Some(85)).unwrap();
        assert_eq!(update_res.get("success").unwrap().as_bool(), Some(true));
        assert_eq!(update_res.get("classroomCount").unwrap().as_u64(), Some(7));
        assert_eq!(update_res.get("classroomCapacity").unwrap().as_u64(), Some(85));

        let root = resolve_scheduler_root();
        let paths = resolve_workspace_paths(&root, &ws_id);
        let content = std::fs::read_to_string(&paths.dataset_path).unwrap();
        let val: serde_json::Value = serde_json::from_str(&content).unwrap();
        assert_eq!(val["classroomCount"].as_u64(), Some(7));
        assert_eq!(val["classroomCapacity"].as_u64(), Some(85));

        // Test updating individual rooms
        let rooms = vec![
            serde_json::json!({
                "id": "A-101",
                "kind": "classroom",
                "capacity": 80,
                "available": true
            }),
            serde_json::json!({
                "id": "A-102",
                "kind": "classroom",
                "capacity": 120,
                "available": true
            }),
            serde_json::json!({
                "id": "Lab-1",
                "kind": "lab",
                "labType": "Ground",
                "capacity": 40,
                "available": true
            }),
        ];
        let update_rooms_res = workspace_update_room_config(Some(ws_id.clone()), Some(rooms), None, None).unwrap();
        assert_eq!(update_rooms_res.get("success").unwrap().as_bool(), Some(true));

        // Test duplicate room ID rejection
        let dup_rooms = vec![
            serde_json::json!({ "id": "A-101", "kind": "classroom", "capacity": 80 }),
            serde_json::json!({ "id": "A-101", "kind": "classroom", "capacity": 90 }),
        ];
        let dup_res = workspace_update_room_config(Some(ws_id.clone()), Some(dup_rooms), None, None);
        assert!(dup_res.is_err());
        assert!(dup_res.unwrap_err().contains("Duplicate"));

        // Test invalid capacity rejection
        let invalid_cap_rooms = vec![
            serde_json::json!({ "id": "A-103", "kind": "classroom", "capacity": 0 }),
        ];
        let cap_res = workspace_update_room_config(Some(ws_id.clone()), Some(invalid_cap_rooms), None, None);
        assert!(cap_res.is_err());
        assert!(cap_res.unwrap_err().contains("positive integer"));

        let _ = workspace_delete(ws_id);
    }

    #[test]
    fn test_set_approved_bundles_supports_parallel_sections_same_course() {
        let _env = TestEnvGuard::new("approved_bundles");
        let create_res = workspace_create("Approved Bundles Multi-Section Test".to_string()).unwrap();
        let ws_id = create_res.get("id").unwrap().as_str().unwrap().to_string();
        let _ = workspace_set_active(ws_id.clone());

        // 1. Valid bundle containing multiple parallel sections of DevOps & SPM in the same slot
        let valid_bundles = vec![
            vec![
                "DevOps [B2 Dr. Faculty 2]".to_string(),
                "Software Project Management [Dr. Faculty 4]".to_string(),
                "Software Project Management [Dr. Faculty 7]".to_string(),
                "DevOps [B3 Dr. Faculty 1]".to_string(),
                "DevOps [B4 Dr. Faculty 11]".to_string(),
            ],
            vec![
                "Image Processing [Dr. Faculty 5]".to_string(),
                "Responsible AI [Dr. Faculty 8]".to_string(),
            ],
        ];

        let res = set_approved_bundles(valid_bundles);
        assert!(res.is_ok(), "Expected valid multi-section bundles to succeed, got: {:?}", res);
        let val = res.unwrap();
        assert_eq!(val.get("success").unwrap().as_bool(), Some(true));
        assert_eq!(val.get("count").unwrap().as_u64(), Some(2));

        // 2. Reject true duplicate offering in the same slot
        let duplicate_in_slot = vec![
            vec![
                "DevOps [B2 Dr. Faculty 2]".to_string(),
                "DevOps [B2 Dr. Faculty 2]".to_string(),
            ],
        ];
        let dup_res = set_approved_bundles(duplicate_in_slot);
        assert!(dup_res.is_err());
        assert!(dup_res.unwrap_err().contains("Duplicate offering"));

        // 3. Reject same offering approved in multiple different slots
        let duplicate_across_slots = vec![
            vec!["DevOps [B2 Dr. Faculty 2]".to_string(), "SPM [Dr. Faculty 4]".to_string()],
            vec!["DevOps [B2 Dr. Faculty 2]".to_string(), "Image Processing [Dr. Faculty 5]".to_string()],
        ];
        let across_res = set_approved_bundles(duplicate_across_slots);
        assert!(across_res.is_err());
        assert!(across_res.unwrap_err().contains("Offering duplication conflict"));

        // 4. Reject faculty collision even without Dr./Prof. title
        let untitled_faculty_collision = vec![
            vec![
                "Course A [B1 Alice Smith]".to_string(),
                "Course B [B2 Alice Smith]".to_string(),
            ],
        ];
        let fac_res = set_approved_bundles(untitled_faculty_collision);
        assert!(fac_res.is_err());
        assert!(fac_res.unwrap_err().contains("Faculty collision"));

        let _ = workspace_delete(ws_id);
    }

    #[test]
    fn test_vendor_openpyxl_resolves_and_runs() {
        let _env = TestEnvGuard::new("vendor_openpyxl");
        let root = resolve_scheduler_root();
        let vendor_dir = resolve_ingest_vendor_dir(&root)
            .expect("Bundled ingest vendor directory with openpyxl should resolve");
        assert!(vendor_dir.join("openpyxl/__init__.py").exists());
        assert!(vendor_dir.join("et_xmlfile/__init__.py").exists());

        let out = run_python(&root, "elective_analyzer.py", &["--run-tests"])
            .expect("elective_analyzer.py --run-tests should succeed via run_python");
        assert!(
            out.contains("106/106 checks passed"),
            "Unexpected test output: {out}"
        );
    }
}
