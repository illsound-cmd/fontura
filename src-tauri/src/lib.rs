pub mod core;
pub mod db;
pub mod ipc_types;
pub mod parser;
pub mod sidecar;

use crate::core::clean_slate::execute_clean_slate;
use crate::core::sandbox::{
    add_fonts_to_sandbox as core_add_fonts_to_sandbox,
    commit_sandbox_session as core_commit_sandbox_session,
    discard_sandbox_session as core_discard_sandbox_session,
    start_sandbox_session as core_start_sandbox_session,
    toggle_sandbox_keep as core_toggle_sandbox_keep,
};
use crate::core::system_fonts::{
    classify_installed_font_scope, reveal_in_explorer as core_reveal_in_explorer,
    scan_system_fonts as core_scan_system_fonts,
    uninstall_system_fonts as core_uninstall_system_fonts,
};
use crate::core::watcher::FolderWatcher;
use crate::core::win32_fonts::{FontActivator, Win32FontManager};
use crate::core::AppState;
use crate::db::queries::compute_font_id;
use crate::db::Database;
use crate::ipc_types::{
    ActivationBatchResult, AppSettings, CleanSlateResult, CollectionRecord, ConvertRequest,
    ConvertResult, FontActionError, FontFilterQuery, FontRecord, GlyphPage, GoogleFontEntry,
    LibraryStats, OnnxClassifyResult, SandboxCommitResult, SandboxSession, ScanReport,
    SvgInjectRequest, SvgInjectResult, SystemFontsReport, UninstallSystemFontsRequest,
    UninstallSystemFontsResult, WatchedFolderNode, ZipExportRequest, ZipExportResult,
};
use crate::parser::{extract_glyph_page, scan_directory};
use crate::sidecar::converter::convert_fonts as sidecar_convert_fonts;
use crate::sidecar::google_fonts::{
    fetch_google_fonts_catalog as sidecar_fetch_google_fonts_catalog, google_fonts_cache_dir,
    install_google_font as sidecar_install_google_font,
};
use crate::sidecar::onnx::classify_font_visual as sidecar_classify_font_visual;
use crate::sidecar::svg_injector::inject_svg_glyph as sidecar_inject_svg_glyph;
use crate::sidecar::zip_export::export_collection_zip as sidecar_export_collection_zip;
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::http::{Method, Response as HttpResponse, StatusCode};
use tauri::ipc::Response as IpcResponse;
use tauri::{AppHandle, Manager, State};

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "otf" | "otc" => "font/otf",
        "ttf" | "ttc" => "font/ttf",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        _ => "application/octet-stream",
    }
}

fn build_http_response(
    status: StatusCode,
    content_type: &str,
    body: Vec<u8>,
    cache_immutable: bool,
) -> HttpResponse<Vec<u8>> {
    let mut builder = HttpResponse::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, OPTIONS")
        .header("Access-Control-Allow-Headers", "Content-Type")
        .header("Content-Type", content_type);
    if cache_immutable {
        builder = builder.header("Cache-Control", "public, max-age=31536000, immutable");
    }
    builder
        .body(body)
        .unwrap_or_else(|_| HttpResponse::new(Vec::new()))
}

fn extract_font_id_from_uri(uri: &tauri::http::Uri) -> Option<String> {
    let path = uri.path();
    if let Some(rest) = path.strip_prefix("/font/") {
        let id = rest.trim_matches('/');
        if !id.is_empty() {
            return Some(percent_decode(id));
        }
    }
    if uri.host().map(|h| h.eq_ignore_ascii_case("font")) == Some(true) {
        let id = path.trim_matches('/');
        if !id.is_empty() {
            return Some(percent_decode(id));
        }
    }
    None
}

async fn run_blocking<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| format!("Background task join error: {e}"))?
}

fn rescan_single_folder(
    db: &Database,
    font_manager: &dyn FontActivator,
    folder_id: &str,
    folder_path: &str,
) -> Result<ScanReport, String> {
    let root = Path::new(folder_path);
    if !root.exists() {
        return Err(format!("Watched folder does not exist: {folder_path}"));
    }

    let existing_meta = db.existing_file_meta_for_folder(folder_id)?;
    let (parsed, live_paths, report) = scan_directory(root, &existing_meta);
    let vanished_active =
        db.upsert_parsed_fonts(folder_id, folder_path, &parsed, &live_paths, "local")?;

    if !vanished_active.is_empty() {
        let scope = db
            .get_settings()
            .map(|s| s.activation_scope)
            .unwrap_or(crate::ipc_types::ActivationScope::Session);
        let items: Vec<(String, String)> = vanished_active
            .into_iter()
            .map(|p| (compute_font_id(&p, 0), p))
            .collect();
        let _ = font_manager.deactivate_batch(&items, scope);
    }

    Ok(report)
}

// ============================================================================
// Library & Scanning Commands
// ============================================================================

#[tauri::command]
async fn get_library_stats(state: State<'_, AppState>) -> Result<LibraryStats, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.get_library_stats()).await
}

#[tauri::command]
async fn query_fonts(
    state: State<'_, AppState>,
    query: FontFilterQuery,
) -> Result<Vec<FontRecord>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.query_fonts(&query)).await
}

#[tauri::command]
async fn get_font_by_id(
    state: State<'_, AppState>,
    font_id: String,
) -> Result<Option<FontRecord>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.get_font_by_id(&font_id)).await
}

#[tauri::command]
async fn get_watched_folders(state: State<'_, AppState>) -> Result<Vec<WatchedFolderNode>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.get_watched_folder_tree()).await
}

#[tauri::command]
async fn add_watched_folder(state: State<'_, AppState>, path: String) -> Result<ScanReport, String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);
    let watcher = Arc::clone(&state.watcher);

    run_blocking(move || {
        let p = Path::new(&path);
        if !p.exists() || !p.is_dir() {
            return Err(format!("Selected path is not an accessible directory: {path}"));
        }
        let folder = db.upsert_watched_folder(&path)?;
        let report = rescan_single_folder(&db, font_manager.as_ref(), &folder.id, &folder.path)?;

        if let Ok(mut w) = watcher.lock() {
            if let Err(err) = w.watch(&folder.path) {
                log::warn!("Could not register OS watcher for '{}': {err}", folder.path);
            }
        }

        Ok(report)
    })
    .await
}

#[tauri::command]
async fn remove_watched_folder(
    state: State<'_, AppState>,
    folder_id: String,
) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);
    let watcher = Arc::clone(&state.watcher);

    run_blocking(move || {
        let removed = db.remove_watched_folder(&folder_id)?;
        if let Some((path, active_items)) = removed {
            if let Ok(mut w) = watcher.lock() {
                w.unwatch(&path);
            }
            if !active_items.is_empty() {
                let scope = db.get_settings()?.activation_scope;
                let _ = font_manager.deactivate_batch(&active_items, scope);
            }
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn rescan_folders(
    state: State<'_, AppState>,
    folder_id: Option<String>,
) -> Result<ScanReport, String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);

    run_blocking(move || {
        let folders = db.list_watched_folders()?;
        let target_id = folder_id.filter(|s| !s.trim().is_empty());

        let selected: Vec<_> = match target_id {
            Some(ref id) => folders.into_iter().filter(|f| &f.id == id).collect(),
            None => folders,
        };

        if target_id.is_some() && selected.is_empty() {
            return Err("Watched folder not found".to_string());
        }

        let mut total = ScanReport::default();
        for folder in selected {
            match rescan_single_folder(&db, font_manager.as_ref(), &folder.id, &folder.path) {
                Ok(rep) => {
                    total.scanned_files += rep.scanned_files;
                    total.indexed_faces += rep.indexed_faces;
                    total.skipped_unchanged += rep.skipped_unchanged;
                    total.failed_files += rep.failed_files;
                    total.errors.extend(rep.errors);
                    total.duration_ms += rep.duration_ms;
                }
                Err(err) => {
                    total.failed_files += 1;
                    total.errors.push(err);
                }
            }
        }
        Ok(total)
    })
    .await
}

#[tauri::command]
async fn get_font_bytes(state: State<'_, AppState>, font_id: String) -> Result<IpcResponse, String> {
    let db = Arc::clone(&state.db);
    let bytes = run_blocking(move || {
        let font = db
            .get_font_by_id(&font_id)?
            .ok_or_else(|| format!("Font not found: {font_id}"))?;
        std::fs::read(&font.file_path)
            .map_err(|e| format!("Failed to read font file '{}': {e}", font.file_path))
    })
    .await?;
    Ok(IpcResponse::new(bytes))
}

#[tauri::command]
async fn get_font_glyphs(
    state: State<'_, AppState>,
    font_id: String,
    block: String,
    offset: usize,
    limit: usize,
) -> Result<GlyphPage, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let font = db
            .get_font_by_id(&font_id)?
            .ok_or_else(|| format!("Font not found: {font_id}"))?;
        extract_glyph_page(
            Path::new(&font.file_path),
            font.face_index,
            &font.id,
            &block,
            offset,
            limit,
        )
    })
    .await
}

// ============================================================================
// Activation & Clean Slate Commands
// ============================================================================

#[tauri::command]
async fn set_fonts_active(
    state: State<'_, AppState>,
    font_ids: Vec<String>,
    active: bool,
) -> Result<ActivationBatchResult, String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);

    run_blocking(move || {
        let scope = db.get_settings()?.activation_scope;
        let found = db.get_fonts_by_ids(&font_ids)?;
        let found_ids: HashSet<String> = found.iter().map(|f| f.id.clone()).collect();

        let mut failed = Vec::new();
        for requested_id in &font_ids {
            if !found_ids.contains(requested_id) {
                failed.push(FontActionError {
                    font_id: requested_id.clone(),
                    file_path: String::new(),
                    message: "Font not found in library".to_string(),
                });
            }
        }

        let mut items = Vec::new();
        let mut system_passthrough = Vec::new();
        for font in found {
            if font.is_system {
                if !active {
                    failed.push(FontActionError {
                        font_id: font.id,
                        file_path: font.file_path,
                        message: "Windows system fonts cannot be deactivated".to_string(),
                    });
                } else {
                    system_passthrough.push(font.id);
                }
            } else {
                items.push((font.id, font.file_path));
            }
        }

        let mut batch = if active {
            font_manager.activate_batch(&items, scope)
        } else {
            font_manager.deactivate_batch(&items, scope)
        };

        db.set_font_active_flags(&batch.succeeded_ids, active)?;
        if active && !system_passthrough.is_empty() {
            batch.succeeded_ids.extend(system_passthrough);
        }
        batch.failed.extend(failed);
        Ok(batch)
    })
    .await
}

#[tauri::command]
async fn set_font_pinned(
    state: State<'_, AppState>,
    font_id: String,
    pinned: bool,
) -> Result<bool, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.set_font_pinned(&font_id, pinned)).await
}

#[tauri::command]
async fn clean_slate(state: State<'_, AppState>) -> Result<CleanSlateResult, String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);
    run_blocking(move || {
        let scope = db.get_settings()?.activation_scope;
        execute_clean_slate(&db, font_manager.as_ref(), scope)
    })
    .await
}

// ============================================================================
// Collections & Tags Commands
// ============================================================================

#[tauri::command]
async fn list_collections(state: State<'_, AppState>) -> Result<Vec<CollectionRecord>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.list_collections()).await
}

#[tauri::command]
async fn create_collection(
    state: State<'_, AppState>,
    name: String,
    color: Option<String>,
) -> Result<CollectionRecord, String> {
    let db = Arc::clone(&state.db);
    let col_color = color.unwrap_or_else(|| "#EAEAEA".to_string());
    run_blocking(move || db.create_collection(&name, &col_color)).await
}

#[tauri::command]
async fn delete_collection(
    state: State<'_, AppState>,
    collection_id: String,
) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.delete_collection(&collection_id)).await
}

#[tauri::command]
async fn add_fonts_to_collection(
    state: State<'_, AppState>,
    collection_id: String,
    font_ids: Vec<String>,
) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.add_fonts_to_collection(&collection_id, &font_ids)).await
}

#[tauri::command]
async fn remove_font_from_collection(
    state: State<'_, AppState>,
    collection_id: String,
    font_id: String,
) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.remove_font_from_collection(&collection_id, &font_id)).await
}

#[tauri::command]
async fn set_font_tags(
    state: State<'_, AppState>,
    font_id: String,
    tags: Vec<String>,
) -> Result<Vec<String>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.set_font_tags(&font_id, &tags)).await
}

// ============================================================================
// Sandbox Mode Commands
// ============================================================================

#[tauri::command]
async fn list_sandbox_sessions(state: State<'_, AppState>) -> Result<Vec<SandboxSession>, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.list_sandbox_sessions()).await
}

#[tauri::command]
async fn start_sandbox_session(
    state: State<'_, AppState>,
    name: String,
    initial_font_ids: Vec<String>,
) -> Result<SandboxSession, String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);
    run_blocking(move || {
        let scope = db.get_settings()?.activation_scope;
        core_start_sandbox_session(&db, font_manager.as_ref(), scope, &name, &initial_font_ids)
    })
    .await
}

#[tauri::command]
async fn add_fonts_to_sandbox(
    state: State<'_, AppState>,
    session_id: String,
    font_ids: Vec<String>,
) -> Result<SandboxSession, String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);
    run_blocking(move || {
        let scope = db.get_settings()?.activation_scope;
        core_add_fonts_to_sandbox(&db, font_manager.as_ref(), scope, &session_id, &font_ids)
    })
    .await
}

#[tauri::command]
async fn toggle_sandbox_keep(
    state: State<'_, AppState>,
    session_id: String,
    font_id: String,
    kept: bool,
) -> Result<SandboxSession, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || core_toggle_sandbox_keep(&db, &session_id, &font_id, kept)).await
}

#[tauri::command]
async fn commit_sandbox_session(
    state: State<'_, AppState>,
    session_id: String,
    target_collection_name: String,
    target_collection_id: Option<String>,
) -> Result<SandboxCommitResult, String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);
    run_blocking(move || {
        let scope = db.get_settings()?.activation_scope;
        core_commit_sandbox_session(
            &db,
            font_manager.as_ref(),
            scope,
            &session_id,
            &target_collection_name,
            target_collection_id.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn discard_sandbox_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<ActivationBatchResult, String> {
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);
    run_blocking(move || {
        let scope = db.get_settings()?.activation_scope;
        core_discard_sandbox_session(&db, font_manager.as_ref(), scope, &session_id)
    })
    .await
}

// ============================================================================
// Settings Commands
// ============================================================================

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.get_settings()).await
}

#[tauri::command]
async fn update_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || db.update_settings(&settings)).await
}

// ============================================================================
// Phase 2 — Sidecar Tools & Power Utilities Commands
// ============================================================================

#[tauri::command]
async fn convert_fonts(
    state: State<'_, AppState>,
    request: ConvertRequest,
) -> Result<ConvertResult, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || sidecar_convert_fonts(&db, request)).await
}

#[tauri::command]
async fn inject_svg_glyph(
    state: State<'_, AppState>,
    request: SvgInjectRequest,
) -> Result<SvgInjectResult, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || sidecar_inject_svg_glyph(&db, request)).await
}

#[tauri::command]
async fn fetch_google_fonts_catalog(
    app_handle: AppHandle,
    search: Option<String>,
    subset: Option<String>,
    category: Option<String>,
) -> Result<Vec<GoogleFontEntry>, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;
    let cache_dir = google_fonts_cache_dir(&app_data_dir);
    sidecar_fetch_google_fonts_catalog(cache_dir, search, subset, category).await
}

#[tauri::command]
async fn install_google_font(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    family: String,
    activate_now: bool,
) -> Result<Vec<FontRecord>, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;
    let db = Arc::clone(&state.db);
    let font_manager = Arc::clone(&state.font_manager);
    sidecar_install_google_font(app_data_dir, db, font_manager, family, activate_now).await
}

#[tauri::command]
async fn export_collection_zip(
    state: State<'_, AppState>,
    request: ZipExportRequest,
) -> Result<ZipExportResult, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || sidecar_export_collection_zip(&db, request)).await
}

#[tauri::command]
async fn classify_font_visual(
    state: State<'_, AppState>,
    font_id: String,
) -> Result<OnnxClassifyResult, String> {
    let db = Arc::clone(&state.db);
    run_blocking(move || sidecar_classify_font_visual(&db, &font_id)).await
}

// ============================================================================
// v1.1.0 — Explorer Integration & Windows Fonts Manager Commands
// ============================================================================

#[tauri::command]
async fn reveal_in_explorer(file_path: String) -> Result<(), String> {
    run_blocking(move || core_reveal_in_explorer(&file_path)).await
}

#[tauri::command]
async fn scan_system_fonts() -> Result<SystemFontsReport, String> {
    run_blocking(core_scan_system_fonts).await
}

#[tauri::command]
async fn uninstall_system_fonts(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    request: UninstallSystemFontsRequest,
) -> Result<UninstallSystemFontsResult, String> {
    let has_move_dir = request
        .move_to_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some();
    let res = run_blocking(move || core_uninstall_system_fonts(request)).await?;

    if has_move_dir
        && res
            .outcomes
            .iter()
            .any(|o| o.moved_to_path.is_some())
    {
        let db = Arc::clone(&state.db);
        let font_manager = Arc::clone(&state.font_manager);
        let _ = run_blocking(move || {
            if let Ok(folders) = db.list_watched_folders() {
                for folder in folders {
                    let _ = rescan_single_folder(&db, font_manager.as_ref(), &folder.id, &folder.path);
                }
            }
            Ok(())
        })
        .await;
        use tauri::Emitter;
        let _ = app_handle.emit("fontura://library-updated", ());
    }

    Ok(res)
}

#[tauri::command]
async fn get_system_font_bytes(file_path: String) -> Result<IpcResponse, String> {
    let bytes = run_blocking(move || {
        let p = Path::new(&file_path);
        if classify_installed_font_scope(p).is_none() {
            return Err("Refused: path is outside Windows Fonts directories".to_string());
        }
        std::fs::read(p).map_err(|e| format!("Failed to read system font file: {e}"))
    })
    .await?;
    Ok(IpcResponse::new(bytes))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .register_uri_scheme_protocol("fontura", |ctx, request| {
            if request.method() == Method::OPTIONS {
                return build_http_response(StatusCode::NO_CONTENT, "text/plain", Vec::new(), false);
            }

            let Some(font_id) = extract_font_id_from_uri(request.uri()) else {
                return build_http_response(
                    StatusCode::BAD_REQUEST,
                    "text/plain",
                    b"Expected /font/<font_id>".to_vec(),
                    false,
                );
            };

            let Some(state) = ctx.app_handle().try_state::<AppState>() else {
                return build_http_response(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "text/plain",
                    b"Application state not initialized".to_vec(),
                    false,
                );
            };

            let font = match state.db.get_font_by_id(&font_id) {
                Ok(Some(f)) => f,
                Ok(None) => {
                    return build_http_response(
                        StatusCode::NOT_FOUND,
                        "text/plain",
                        b"Font not found".to_vec(),
                        false,
                    );
                }
                Err(err) => {
                    log::error!("fontura:// DB error for {font_id}: {err}");
                    return build_http_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "text/plain",
                        err.into_bytes(),
                        false,
                    );
                }
            };

            match std::fs::read(&font.file_path) {
                Ok(bytes) => build_http_response(
                    StatusCode::OK,
                    mime_for_ext(&font.file_ext),
                    bytes,
                    true,
                ),
                Err(err) => {
                    log::warn!("fontura:// failed to read '{}': {err}", font.file_path);
                    build_http_response(
                        StatusCode::NOT_FOUND,
                        "text/plain",
                        format!("Font file unreadable: {err}").into_bytes(),
                        false,
                    )
                }
            }
        })
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_data_dir)?;
            let db_path = app_data_dir.join("fontura.db");

            let db = Arc::new(Database::open(&db_path).map_err(|e| {
                std::io::Error::new(std::io::ErrorKind::Other, e)
            })?);
            let font_manager: Arc<dyn FontActivator> = Arc::new(Win32FontManager::new());

            let settings = db.get_settings().unwrap_or_default();

            if settings.restore_active_on_startup {
                if let Ok(active_fonts) = db.get_active_non_system_fonts() {
                    let items: Vec<(String, String)> = active_fonts
                        .into_iter()
                        .map(|(id, path, _)| (id, path))
                        .collect();
                    if !items.is_empty() {
                        let batch = font_manager.activate_batch(&items, settings.activation_scope);
                        #[cfg(windows)]
                        {
                            let failed_ids: Vec<String> =
                                batch.failed.iter().map(|e| e.font_id.clone()).collect();
                            if !failed_ids.is_empty() {
                                let _ = db.set_font_active_flags(&failed_ids, false);
                            }
                        }
                        #[cfg(not(windows))]
                        let _ = batch;
                    }
                }
            } else {
                let _ = db.reset_non_pinned_active_flags();
                if let Ok(pinned_fonts) = db.get_pinned_non_system_fonts() {
                    if !pinned_fonts.is_empty() {
                        let batch =
                            font_manager.activate_batch(&pinned_fonts, settings.activation_scope);
                        #[cfg(windows)]
                        {
                            if !batch.succeeded_ids.is_empty() {
                                let _ = db.set_font_active_flags(&batch.succeeded_ids, true);
                            }
                            let failed_ids: Vec<String> =
                                batch.failed.iter().map(|e| e.font_id.clone()).collect();
                            if !failed_ids.is_empty() {
                                let _ = db.set_font_active_flags(&failed_ids, false);
                            }
                        }
                        #[cfg(not(windows))]
                        let _ = batch;
                    }
                }
            }

            let mut watcher = match FolderWatcher::new(
                app.handle().clone(),
                Arc::clone(&db),
                Arc::clone(&font_manager),
            ) {
                Ok(w) => w,
                Err(err) => {
                    log::error!("Continuing without live folder watcher: {err}");
                    FolderWatcher::disabled()
                }
            };

            if let Ok(folders) = db.list_watched_folders() {
                for folder in folders {
                    if let Err(err) = watcher.watch(&folder.path) {
                        log::warn!("Startup watch skipped for '{}': {err}", folder.path);
                    }
                }
            }

            app.manage(AppState {
                db,
                font_manager,
                watcher: Arc::new(Mutex::new(watcher)),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_library_stats,
            query_fonts,
            get_font_by_id,
            get_watched_folders,
            add_watched_folder,
            remove_watched_folder,
            rescan_folders,
            get_font_bytes,
            get_font_glyphs,
            set_fonts_active,
            set_font_pinned,
            clean_slate,
            list_collections,
            create_collection,
            delete_collection,
            add_fonts_to_collection,
            remove_font_from_collection,
            set_font_tags,
            list_sandbox_sessions,
            start_sandbox_session,
            add_fonts_to_sandbox,
            toggle_sandbox_keep,
            commit_sandbox_session,
            discard_sandbox_session,
            get_settings,
            update_settings,
            convert_fonts,
            inject_svg_glyph,
            fetch_google_fonts_catalog,
            install_google_font,
            export_collection_zip,
            classify_font_visual,
            reveal_in_explorer,
            scan_system_fonts,
            uninstall_system_fonts,
            get_system_font_bytes,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Fontura");
}
