use crate::core::win32_fonts::FontActivator;
use crate::db::queries::{compute_font_id, normalize_path_key};
use crate::db::Database;
use crate::ipc_types::ActivationScope;
use crate::parser::scan_directory;
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const DEBOUNCE_DELAY: Duration = Duration::from_millis(350);
const MAX_COALESCE_WAIT: Duration = Duration::from_millis(1500);

enum WatcherSignal {
    Changed(PathBuf),
    Stop,
}

pub struct FolderWatcher {
    watcher: Option<RecommendedWatcher>,
    signal_tx: Option<Sender<WatcherSignal>>,
    watched_paths: HashSet<String>,
}

impl FolderWatcher {
    pub fn new(
        app_handle: AppHandle,
        db: Arc<Database>,
        font_manager: Arc<dyn FontActivator>,
    ) -> Result<Self, String> {
        let (signal_tx, signal_rx) = mpsc::channel::<WatcherSignal>();
        let callback_tx = signal_tx.clone();

        let watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| match res {
                Ok(event) => {
                    if should_handle_event(&event) {
                        for path in event.paths {
                            let _ = callback_tx.send(WatcherSignal::Changed(path));
                        }
                    }
                }
                Err(err) => {
                    log::warn!("Filesystem watcher error: {err}");
                }
            },
            Config::default(),
        )
        .map_err(|e| format!("Failed to initialize filesystem watcher: {e}"))?;

        std::thread::Builder::new()
            .name("fontura-fs-watcher".to_string())
            .spawn(move || {
                run_debounce_loop(signal_rx, app_handle, db, font_manager);
            })
            .map_err(|e| format!("Failed to spawn watcher thread: {e}"))?;

        Ok(Self {
            watcher: Some(watcher),
            signal_tx: Some(signal_tx),
            watched_paths: HashSet::new(),
        })
    }

    pub fn disabled() -> Self {
        Self {
            watcher: None,
            signal_tx: None,
            watched_paths: HashSet::new(),
        }
    }

    pub fn watch(&mut self, path: &str) -> Result<(), String> {
        let key = normalize_path_key(path);
        if self.watched_paths.contains(&key) {
            return Ok(());
        }
        let target = Path::new(path);
        if !target.exists() {
            return Err(format!("Watched path does not exist: {path}"));
        }
        if let Some(ref mut watcher) = self.watcher {
            watcher
                .watch(target, RecursiveMode::Recursive)
                .map_err(|e| format!("Failed to watch directory '{path}': {e}"))?;
            self.watched_paths.insert(key);
        }
        Ok(())
    }

    pub fn unwatch(&mut self, path: &str) {
        let key = normalize_path_key(path);
        if self.watched_paths.remove(&key) {
            if let Some(ref mut watcher) = self.watcher {
                if let Err(err) = watcher.unwatch(Path::new(path)) {
                    log::warn!("Failed to unwatch directory '{path}': {err}");
                }
            }
        }
    }
}

impl Drop for FolderWatcher {
    fn drop(&mut self) {
        if let Some(tx) = self.signal_tx.take() {
            let _ = tx.send(WatcherSignal::Stop);
        }
        self.watcher.take();
    }
}

fn is_font_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "ttf" | "otf" | "ttc" | "otc" | "woff" | "woff2"
            )
        })
        .unwrap_or(false)
}

fn is_ignored_temp_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".tmp")
        || lower.ends_with(".part")
        || lower.ends_with(".crdownload")
        || lower.ends_with('~')
        || lower == ".ds_store"
        || lower == "thumbs.db"
        || lower == "desktop.ini"
}

fn should_handle_event(event: &Event) -> bool {
    if !matches!(
        event.kind,
        EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_) | EventKind::Any
    ) {
        return false;
    }

    event.paths.iter().any(|path| {
        if is_ignored_temp_file(path) {
            return false;
        }
        is_font_extension(path)
            || matches!(event.kind, EventKind::Remove(_))
            || path.is_dir()
            || path.extension().is_none()
    })
}

fn path_belongs_to_folder(changed_key: &str, folder_key: &str) -> bool {
    if changed_key == folder_key {
        return true;
    }
    if folder_key.ends_with('/') {
        changed_key.starts_with(folder_key)
    } else {
        changed_key
            .strip_prefix(folder_key)
            .map(|rest| rest.starts_with('/'))
            .unwrap_or(false)
    }
}

fn run_debounce_loop(
    rx: mpsc::Receiver<WatcherSignal>,
    app_handle: AppHandle,
    db: Arc<Database>,
    font_manager: Arc<dyn FontActivator>,
) {
    let mut pending_paths: HashSet<PathBuf> = HashSet::new();
    let mut debounce_deadline: Option<Instant> = None;
    let mut first_event_at: Option<Instant> = None;

    loop {
        let maybe_signal = match debounce_deadline {
            None => match rx.recv() {
                Ok(sig) => Some(sig),
                Err(_) => break,
            },
            Some(deadline) => {
                let now = Instant::now();
                let wait = deadline.saturating_duration_since(now);
                match rx.recv_timeout(wait) {
                    Ok(sig) => Some(sig),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
        };

        match maybe_signal {
            Some(WatcherSignal::Stop) => break,
            Some(WatcherSignal::Changed(path)) => {
                let now = Instant::now();
                let first = *first_event_at.get_or_insert(now);
                pending_paths.insert(path);
                let max_deadline = first + MAX_COALESCE_WAIT;
                debounce_deadline = Some((now + DEBOUNCE_DELAY).min(max_deadline));
            }
            None => {
                let batch_paths = std::mem::take(&mut pending_paths);
                debounce_deadline = None;
                first_event_at = None;
                if !batch_paths.is_empty() {
                    process_changed_paths(&batch_paths, &app_handle, &db, &font_manager);
                }
            }
        }
    }
}

fn process_changed_paths(
    changed_paths: &HashSet<PathBuf>,
    app_handle: &AppHandle,
    db: &Arc<Database>,
    font_manager: &Arc<dyn FontActivator>,
) {
    let folders = match db.list_watched_folders() {
        Ok(list) => list,
        Err(err) => {
            log::error!("Watcher failed to list watched folders: {err}");
            return;
        }
    };

    let changed_keys: Vec<String> = changed_paths
        .iter()
        .map(|p| normalize_path_key(&p.to_string_lossy()))
        .collect();

    let scope = db
        .get_settings()
        .map(|s| s.activation_scope)
        .unwrap_or(ActivationScope::Session);

    for folder in folders {
        let folder_key = normalize_path_key(&folder.path);
        let matches = changed_keys
            .iter()
            .any(|ck| path_belongs_to_folder(ck, &folder_key));
        if !matches {
            continue;
        }

        let root_path = Path::new(&folder.path);
        if !root_path.exists() {
            log::warn!("Watched folder no longer exists: {}", folder.path);
            continue;
        }

        let existing_meta = match db.existing_file_meta_for_folder(&folder.id) {
            Ok(m) => m,
            Err(err) => {
                log::error!("Watcher failed to read existing meta for {}: {err}", folder.path);
                continue;
            }
        };

        let (parsed, live_paths, report) = scan_directory(root_path, &existing_meta);

        match db.upsert_parsed_fonts(&folder.id, &folder.path, &parsed, &live_paths, "local") {
            Ok(vanished_active_paths) => {
                let deactivated_vanished = vanished_active_paths.len();
                if !vanished_active_paths.is_empty() {
                    let items: Vec<(String, String)> = vanished_active_paths
                        .into_iter()
                        .map(|p| (compute_font_id(&p, 0), p))
                        .collect();
                    let batch = font_manager.deactivate_batch(&items, scope);
                    if !batch.failed.is_empty() {
                        log::warn!(
                            "Watcher could not deactivate {} vanished font(s) in Win32",
                            batch.failed.len()
                        );
                    }
                }

                let _ = app_handle.emit(
                    "fontura://library-updated",
                    json!({
                        "folderId": folder.id,
                        "path": folder.path,
                        "report": report,
                        "deactivatedVanished": deactivated_vanished,
                    }),
                );
            }
            Err(err) => {
                log::error!("Watcher failed to upsert scanned fonts for {}: {err}", folder.path);
            }
        }
    }
}
