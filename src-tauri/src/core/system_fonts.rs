use crate::core::win32_fonts::Win32FontManager;
use crate::db::queries::compute_font_id;
use crate::ipc_types::{
    SystemFontEntry, SystemFontScope, SystemFontsReport, UninstallFontOutcome,
    UninstallSystemFontsRequest, UninstallSystemFontsResult,
};
use crate::parser::parse_font_file;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::time::Instant;

const FONT_EXTS: &[&str] = &["ttf", "otf", "ttc", "otc"];
#[cfg(windows)]
const TRUSTED_INSTALLER_SID: &str = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
#[cfg(windows)]
const FONTS_REG_SUBKEY: &str = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts";

const CORE_FILE_PREFIXES: &[&str] = &[
    "segoe",
    "segmdl2",
    "segui",
    "holomdl2",
    "arial",
    "ariblk",
    "times",
    "tahoma",
    "verdana",
    "trebuc",
    "georgia",
    "consola",
    "calibri",
    "cambria",
    "candara",
    "constan",
    "corbel",
    "comic",
    "impact",
    "lucon",
    "l_10646",
    "marlett",
    "micross",
    "symbol",
    "wingding",
    "webdings",
    "bahnschrift",
    "cascadia",
    "msyh",
    "msjh",
    "malgun",
    "meiryo",
    "yugoth",
    "simsun",
    "mingliu",
    "nirmala",
    "leelaw",
    "ebrima",
    "gadugi",
    "javatext",
    "mmrtext",
    "mvboli",
    "ntailu",
    "phagspa",
    "sylfaen",
    "taile",
    "david",
    "frank",
    "gisha",
    "nrkis",
    "ahron",
    "lvnm",
    "mriam",
    "8514",
    "dosapp",
    "sserife",
    "serife",
    "coure",
    "smalle",
    "mstmc",
    "palabi",
    "framd",
    "framdit",
    "inkfree",
    "sitka",
    "gabriola",
    "sansserifcollection",
];

const CORE_EXACT_STEMS: &[&str] = &[
    "cour",
    "courbd",
    "courbi",
    "couri",
    "pala",
    "palab",
    "palabi",
    "palai",
    "rod",
    "modern",
    "roman",
    "script",
];

const CORE_FAMILY_PREFIXES: &[&str] = &[
    "segoe ui",
    "segoe mdl2",
    "segoe fluent",
    "microsoft sans serif",
    "marlett",
    "wingdings",
    "webdings",
    "symbol",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ElevatedUninstallJob {
    file_paths: Vec<String>,
    schedule_reboot_on_lock: bool,
}

fn strip_verbatim_and_normalize(raw: &str) -> String {
    let mut s = raw.trim().replace('/', "\\");
    if let Some(rest) = s.strip_prefix("\\\\?\\UNC\\") {
        s = format!("\\\\{rest}");
    } else if let Some(rest) = s.strip_prefix("\\\\?\\") {
        s = rest.to_string();
    }
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

fn normalize_lower(path: &Path) -> String {
    strip_verbatim_and_normalize(&path.to_string_lossy()).to_ascii_lowercase()
}

pub fn windows_system_fonts_dir() -> PathBuf {
    let windir = std::env::var_os("WINDIR")
        .or_else(|| std::env::var_os("SystemRoot"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    windir.join("Fonts")
}

pub fn windows_user_fonts_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|p| p.join("Microsoft").join("Windows").join("Fonts"))
}

fn is_strictly_inside_dir(candidate: &Path, root: &Path) -> bool {
    let cand_norm = normalize_lower(candidate);
    let root_norm = normalize_lower(root);
    if cand_norm == root_norm {
        return false;
    }
    let prefix = if root_norm.ends_with('\\') {
        root_norm
    } else {
        format!("{root_norm}\\")
    };
    cand_norm.starts_with(&prefix)
}

pub fn has_parent_traversal(path: &Path) -> bool {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return true;
    }
    let s = path.to_string_lossy();
    s.split(['\\', '/']).any(|seg| seg == "..")
}

pub fn classify_installed_font_scope(path: &Path) -> Option<SystemFontScope> {
    if has_parent_traversal(path) {
        return None;
    }
    let sys_dir = windows_system_fonts_dir();
    classify_installed_font_scope_with_roots(path, &sys_dir, windows_user_fonts_dir().as_deref())
}

fn classify_installed_font_scope_with_roots(
    path: &Path,
    sys_dir: &Path,
    user_dir: Option<&Path>,
) -> Option<SystemFontScope> {
    if has_parent_traversal(path) {
        return None;
    }
    if is_strictly_inside_dir(path, sys_dir) {
        return Some(SystemFontScope::System);
    }
    if let Some(ud) = user_dir {
        if is_strictly_inside_dir(path, ud) {
            return Some(SystemFontScope::User);
        }
    }
    None
}

pub fn is_core_windows_font(file_name: &str, family_name: &str) -> bool {
    let file_lc = file_name.to_ascii_lowercase();
    let stem = file_lc
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(file_lc.as_str());
    let fam_lc = family_name.trim().to_ascii_lowercase();

    for prefix in CORE_FAMILY_PREFIXES {
        if fam_lc == *prefix || fam_lc.starts_with(prefix) {
            return true;
        }
    }

    if CORE_EXACT_STEMS.contains(&stem) {
        return true;
    }

    for prefix in CORE_FILE_PREFIXES {
        if stem == *prefix || stem.starts_with(prefix) {
            return true;
        }
    }

    false
}

fn check_font_protection(
    path: &Path,
    file_name: &str,
    family_name: &str,
    scope: SystemFontScope,
) -> (bool, Option<String>) {
    if is_core_windows_font(file_name, family_name) {
        return (true, Some("Core Windows system font".to_string()));
    }
    if matches!(scope, SystemFontScope::System) && is_trusted_installer_owned(path) {
        return (
            true,
            Some("Protected by Windows TrustedInstaller".to_string()),
        );
    }
    (false, None)
}

fn is_font_file_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| FONT_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn copy_font_to_library_dir(src: &Path, dest_dir: &Path) -> Result<PathBuf, String> {
    if !src.is_file() {
        return Err(format!("Source font file not found: {}", src.display()));
    }
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed to create destination folder '{}': {e}", dest_dir.display()))?;

    let src_len = std::fs::metadata(src)
        .map_err(|e| format!("Failed to read source metadata '{}': {e}", src.display()))?
        .len();

    let file_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("Invalid font filename: {}", src.display()))?;

    let (stem, ext) = match file_name.rsplit_once('.') {
        Some((s, e)) => (s, Some(e)),
        None => (file_name, None),
    };

    let mut target = dest_dir.join(file_name);
    let mut counter: u32 = 1;
    while target.exists() {
        let candidate_name = match ext {
            Some(e) => format!("{stem}-{counter}.{e}"),
            None => format!("{stem}-{counter}"),
        };
        target = dest_dir.join(candidate_name);
        counter += 1;
        if counter > 10_000 {
            return Err(format!("Too many colliding filenames in {}", dest_dir.display()));
        }
    }

    let copied = std::fs::copy(src, &target).map_err(|e| {
        format!(
            "Failed to copy '{}' to '{}': {e}",
            src.display(),
            target.display()
        )
    })?;

    if copied != src_len {
        let _ = std::fs::remove_file(&target);
        return Err(format!(
            "Copy size mismatch for '{}': expected {src_len} bytes, copied {copied} bytes",
            src.display()
        ));
    }

    Ok(target)
}

pub fn reveal_in_explorer(file_path: &str) -> Result<(), String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("Empty file path".to_string());
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        let clean = strip_verbatim_and_normalize(trimmed);
        let path = Path::new(&clean);
        if path.is_file() {
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{clean}\""))
                .spawn()
                .map_err(|e| format!("Failed to launch explorer.exe: {e}"))?;
            return Ok(());
        }
        if path.is_dir() {
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("\"{clean}\""))
                .spawn()
                .map_err(|e| format!("Failed to open directory in explorer.exe: {e}"))?;
            return Ok(());
        }
        if let Some(parent) = path.parent() {
            if parent.exists() {
                let parent_clean = strip_verbatim_and_normalize(&parent.to_string_lossy());
                std::process::Command::new("explorer.exe")
                    .raw_arg(format!("\"{parent_clean}\""))
                    .spawn()
                    .map_err(|e| format!("Failed to open parent directory in explorer.exe: {e}"))?;
                return Ok(());
            }
        }
        Err(format!("Path does not exist on disk: {clean}"))
    }

    #[cfg(not(windows))]
    {
        let path = Path::new(trimmed);
        let target = if path.is_dir() {
            path
        } else {
            path.parent()
                .ok_or_else(|| format!("File path not accessible: {trimmed}"))?
        };
        if !target.exists() {
            return Err(format!("Path does not exist: {trimmed}"));
        }
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Failed to open folder on non-Windows platform: {e}"))?;
        Ok(())
    }
}

pub fn scan_system_fonts() -> Result<SystemFontsReport, String> {
    let started = Instant::now();
    let mut candidate_files: Vec<(PathBuf, SystemFontScope)> = Vec::new();

    let sys_dir = windows_system_fonts_dir();
    if sys_dir.is_dir() {
        if let Ok(rd) = std::fs::read_dir(&sys_dir) {
            for entry in rd.flatten() {
                let path = entry.path();
                if path.is_file() && is_font_file_ext(&path) {
                    candidate_files.push((path, SystemFontScope::System));
                }
            }
        }
    }

    if let Some(user_dir) = windows_user_fonts_dir() {
        if user_dir.is_dir() {
            if let Ok(rd) = std::fs::read_dir(&user_dir) {
                for entry in rd.flatten() {
                    let path = entry.path();
                    if path.is_file() && is_font_file_ext(&path) {
                        candidate_files.push((path, SystemFontScope::User));
                    }
                }
            }
        }
    }

    let sys_reg = read_registry_font_map(SystemFontScope::System);
    let user_reg = read_registry_font_map(SystemFontScope::User);

    let parsed_groups: Vec<Vec<SystemFontEntry>> = candidate_files
        .par_iter()
        .map(|(path, scope)| {
            let faces = match parse_font_file(path) {
                Ok(f) => f,
                Err(err) => {
                    log::debug!("Skipping unreadable installed font '{}': {err}", path.display());
                    return Vec::new();
                }
            };

            let reg_map = match scope {
                SystemFontScope::System => &sys_reg,
                SystemFontScope::User => &user_reg,
            };

            let norm_path = normalize_lower(path);
            let file_name_lc = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_ascii_lowercase())
                .unwrap_or_default();

            let reg_name = reg_map
                .get(&norm_path)
                .or_else(|| reg_map.get(&file_name_lc))
                .and_then(|names| names.first().cloned());

            faces
                .into_iter()
                .map(|pf| {
                    let (is_protected_os, protection_reason) =
                        check_font_protection(path, &pf.file_name, &pf.family_name, *scope);
                    let id = compute_font_id(&pf.file_path, pf.face_index);
                    SystemFontEntry {
                        id,
                        file_path: pf.file_path,
                        file_name: pf.file_name,
                        file_ext: pf.file_ext,
                        file_size: pf.file_size,
                        installed_at: pf.file_mtime,
                        face_index: pf.face_index,
                        family_name: pf.family_name,
                        subfamily_name: pf.subfamily_name,
                        full_name: pf.full_name,
                        weight: pf.weight,
                        width: pf.width,
                        is_italic: pf.is_italic,
                        is_variable: pf.is_variable,
                        variable_axes: pf.variable_axes,
                        glyph_count: pf.glyph_count,
                        scope: *scope,
                        registry_value_name: reg_name.clone(),
                        is_protected_os,
                        protection_reason,
                    }
                })
                .collect()
        })
        .collect();

    let entries: Vec<SystemFontEntry> = parsed_groups.into_iter().flatten().collect();

    // Aggregate per-file statistics so .ttc/.otc multi-face collections aren't double-counted.
    let mut seen_files: HashSet<String> = HashSet::new();
    let mut total_bytes: u64 = 0;
    let mut variable_files: HashSet<String> = HashSet::new();
    let mut user_files: HashSet<String> = HashSet::new();
    let mut protected_files: HashSet<String> = HashSet::new();

    for entry in &entries {
        let key = normalize_lower(Path::new(&entry.file_path));
        if seen_files.insert(key.clone()) {
            total_bytes = total_bytes.saturating_add(entry.file_size);
        }
        if entry.is_variable {
            variable_files.insert(key.clone());
        }
        if matches!(entry.scope, SystemFontScope::User) {
            user_files.insert(key.clone());
        }
        if entry.is_protected_os {
            protected_files.insert(key);
        }
    }

    Ok(SystemFontsReport {
        entries,
        total_files: seen_files.len(),
        total_bytes,
        variable_count: variable_files.len(),
        user_installed_count: user_files.len(),
        protected_count: protected_files.len(),
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

fn validate_file_for_uninstall(path: &Path) -> Result<SystemFontScope, (String, String)> {
    let scope = classify_installed_font_scope(path).ok_or_else(|| {
        (
            "failed".to_string(),
            "Refused: path is outside Windows Fonts directories".to_string(),
        )
    })?;

    if !path.is_file() {
        return Err(("failed".to_string(), "Font file does not exist".to_string()));
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();

    let mut families: Vec<String> = Vec::new();
    if let Ok(faces) = parse_font_file(path) {
        for f in faces {
            families.push(f.family_name);
        }
    }
    if families.is_empty() {
        families.push(String::new());
    }

    for fam in &families {
        let (is_prot, reason) = check_font_protection(path, file_name, fam, scope);
        if is_prot {
            return Err((
                "protected".to_string(),
                reason.unwrap_or_else(|| "Protected Windows OS font".to_string()),
            ));
        }
    }

    Ok(scope)
}

fn summarize_outcomes(
    outcomes: Vec<UninstallFontOutcome>,
    freed_bytes: u64,
    broadcast_sent: bool,
    used_elevation: bool,
) -> UninstallSystemFontsResult {
    let mut removed_count = 0usize;
    let mut scheduled_reboot_count = 0usize;
    let mut failed_count = 0usize;

    for o in &outcomes {
        match o.status.as_str() {
            "removed" => removed_count += 1,
            "scheduled_on_reboot" => scheduled_reboot_count += 1,
            _ => failed_count += 1,
        }
    }

    UninstallSystemFontsResult {
        removed_count,
        scheduled_reboot_count,
        failed_count,
        freed_bytes,
        broadcast_sent,
        used_elevation,
        outcomes,
    }
}

pub fn uninstall_system_fonts(
    request: UninstallSystemFontsRequest,
) -> Result<UninstallSystemFontsResult, String> {
    let mut outcomes: Vec<UninstallFontOutcome> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut user_items: Vec<(PathBuf, u64, Option<String>)> = Vec::new();
    let mut sys_items: Vec<(PathBuf, u64, Option<String>)> = Vec::new();

    let move_dir = request
        .move_to_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    if let Some(ref dest) = move_dir {
        std::fs::create_dir_all(dest)
            .map_err(|e| format!("Cannot create target library folder '{}': {e}", dest.display()))?;
    }

    for raw_path in &request.file_paths {
        let clean_str = strip_verbatim_and_normalize(raw_path);
        let path = PathBuf::from(&clean_str);
        let key = normalize_lower(&path);
        if !seen.insert(key) {
            continue;
        }
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&clean_str)
            .to_string();

        let scope = match validate_file_for_uninstall(&path) {
            Ok(s) => s,
            Err((status, msg)) => {
                outcomes.push(UninstallFontOutcome {
                    file_path: clean_str,
                    file_name,
                    status,
                    moved_to_path: None,
                    registry_removed: false,
                    error: Some(msg),
                });
                continue;
            }
        };

        let file_size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);

        // Always copy in the non-elevated user process BEFORE uninstalling.
        let moved_to = if let Some(ref dest) = move_dir {
            match copy_font_to_library_dir(&path, dest) {
                Ok(copied_path) => Some(copied_path.to_string_lossy().to_string()),
                Err(err) => {
                    outcomes.push(UninstallFontOutcome {
                        file_path: clean_str,
                        file_name,
                        status: "failed".to_string(),
                        moved_to_path: None,
                        registry_removed: false,
                        error: Some(format!("Move skipped; uninstall aborted: {err}")),
                    });
                    continue;
                }
            }
        } else {
            None
        };

        match scope {
            SystemFontScope::User => user_items.push((path, file_size, moved_to)),
            SystemFontScope::System => sys_items.push((path, file_size, moved_to)),
        }
    }

    let mut freed_bytes: u64 = 0;
    let mut needs_broadcast = false;

    for (path, size, moved_to) in &user_items {
        let mut outcome = uninstall_single_font_in_process(
            path,
            SystemFontScope::User,
            request.schedule_reboot_on_lock,
        );
        outcome.moved_to_path = moved_to.clone();
        if outcome.status == "removed" || outcome.status == "scheduled_on_reboot" {
            needs_broadcast = true;
            if outcome.status == "removed" {
                freed_bytes = freed_bytes.saturating_add(*size);
            }
        }
        outcomes.push(outcome);
    }

    let mut used_elevation = false;
    if !sys_items.is_empty() {
        let (sys_outcomes, elevated_flag, sys_broadcast) =
            run_system_batch_uninstall(&sys_items, request.schedule_reboot_on_lock);
        used_elevation = elevated_flag;
        if sys_broadcast {
            needs_broadcast = true;
        }
        let size_map: HashMap<String, (u64, Option<String>)> = sys_items
            .into_iter()
            .map(|(p, sz, mv)| (normalize_lower(&p), (sz, mv)))
            .collect();

        for mut out in sys_outcomes {
            if let Some((sz, mv)) = size_map.get(&normalize_lower(Path::new(&out.file_path))) {
                out.moved_to_path = mv.clone();
                if out.status == "removed" {
                    freed_bytes = freed_bytes.saturating_add(*sz);
                }
            }
            outcomes.push(out);
        }
    }

    let broadcast_sent = if needs_broadcast {
        use crate::core::win32_fonts::FontActivator;
        Win32FontManager::new().broadcast_font_change()
    } else {
        false
    };

    Ok(summarize_outcomes(
        outcomes,
        freed_bytes,
        broadcast_sent,
        used_elevation,
    ))
}

pub fn run_elevated_uninstall_job(job_path: &Path, result_path: &Path) -> i32 {
    let raw = match std::fs::read_to_string(job_path) {
        Ok(s) => s,
        Err(e) => {
            let _ = std::fs::write(
                result_path,
                serde_json::to_string(&vec![UninstallFontOutcome {
                    file_path: job_path.to_string_lossy().to_string(),
                    file_name: "job.json".to_string(),
                    status: "failed".to_string(),
                    moved_to_path: None,
                    registry_removed: false,
                    error: Some(format!("Failed to read elevated job file: {e}")),
                }])
                .unwrap_or_default(),
            );
            return 1;
        }
    };

    let job: ElevatedUninstallJob = match serde_json::from_str(&raw) {
        Ok(j) => j,
        Err(e) => {
            let _ = std::fs::write(
                result_path,
                serde_json::to_string(&vec![UninstallFontOutcome {
                    file_path: job_path.to_string_lossy().to_string(),
                    file_name: "job.json".to_string(),
                    status: "failed".to_string(),
                    moved_to_path: None,
                    registry_removed: false,
                    error: Some(format!("Invalid elevated job JSON: {e}")),
                }])
                .unwrap_or_default(),
            );
            return 1;
        }
    };

    let mut outcomes = Vec::with_capacity(job.file_paths.len());
    let mut changed = false;

    for raw_path in &job.file_paths {
        let clean = strip_verbatim_and_normalize(raw_path);
        let path = PathBuf::from(&clean);
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&clean)
            .to_string();

        // Defense-in-depth re-validation inside the elevated worker process.
        let scope = match validate_file_for_uninstall(&path) {
            Ok(s) => s,
            Err((status, msg)) => {
                outcomes.push(UninstallFontOutcome {
                    file_path: clean,
                    file_name,
                    status,
                    moved_to_path: None,
                    registry_removed: false,
                    error: Some(msg),
                });
                continue;
            }
        };

        let out = uninstall_single_font_in_process(&path, scope, job.schedule_reboot_on_lock);
        if out.status == "removed" || out.status == "scheduled_on_reboot" {
            changed = true;
        }
        outcomes.push(out);
    }

    if changed {
        use crate::core::win32_fonts::FontActivator;
        let _ = Win32FontManager::new().broadcast_font_change();
    }

    if let Ok(json) = serde_json::to_string(&outcomes) {
        let _ = std::fs::write(result_path, json);
    }
    0
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{
        CloseHandle, LocalFree, ERROR_CANCELLED, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS,
        ERROR_SUCCESS, HLOCAL,
    };
    use windows::Win32::Graphics::Gdi::RemoveFontResourceW;
    use windows::Win32::Security::Authorization::{
        ConvertSidToStringSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID};
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_DELAY_UNTIL_REBOOT};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER,
        HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, REG_EXPAND_SZ, REG_SZ,
    };
    use windows::Win32::System::Threading::{WaitForSingleObject, INFINITE};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    fn to_wide_null_str(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn to_wide_null_path(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn root_hkey(scope: SystemFontScope) -> HKEY {
        match scope {
            SystemFontScope::System => HKEY_LOCAL_MACHINE,
            SystemFontScope::User => HKEY_CURRENT_USER,
        }
    }

    fn decode_reg_sz(bytes: &[u8]) -> String {
        let mut units = Vec::with_capacity(bytes.len() / 2);
        for chunk in bytes.chunks_exact(2) {
            units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        while units.last() == Some(&0) {
            units.pop();
        }
        String::from_utf16_lossy(&units)
    }

    pub fn is_trusted_installer_owned(path: &Path) -> bool {
        let wide = to_wide_null_path(path);
        let mut owner_sid = PSID::default();
        let mut sd = PSECURITY_DESCRIPTOR::default();

        let status = unsafe {
            GetNamedSecurityInfoW(
                PCWSTR::from_raw(wide.as_ptr()),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                Some(&mut owner_sid),
                None,
                None,
                None,
                Some(&mut sd),
            )
        };

        if status != ERROR_SUCCESS || owner_sid.0.is_null() {
            if !sd.0.is_null() {
                let _ = unsafe { LocalFree(HLOCAL(sd.0)) };
            }
            return false;
        }

        let mut sid_pwstr = PWSTR::null();
        let is_ti = if unsafe { ConvertSidToStringSidW(owner_sid, &mut sid_pwstr) }.is_ok()
            && !sid_pwstr.0.is_null()
        {
            let sid_str = unsafe { sid_pwstr.to_string() }.unwrap_or_default();
            let _ = unsafe { LocalFree(HLOCAL(sid_pwstr.0 as *mut c_void)) };
            sid_str.eq_ignore_ascii_case(TRUSTED_INSTALLER_SID)
        } else {
            false
        };

        if !sd.0.is_null() {
            let _ = unsafe { LocalFree(HLOCAL(sd.0)) };
        }
        is_ti
    }

    pub fn read_registry_font_map(scope: SystemFontScope) -> HashMap<String, Vec<String>> {
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        let subkey = to_wide_null_str(FONTS_REG_SUBKEY);
        let mut hkey = HKEY::default();

        let open_res = unsafe {
            RegOpenKeyExW(
                root_hkey(scope),
                PCWSTR::from_raw(subkey.as_ptr()),
                0,
                KEY_READ,
                &mut hkey,
            )
        };
        if open_res != ERROR_SUCCESS {
            return map;
        }

        let mut index: u32 = 0;
        let mut name_buf: Vec<u16> = vec![0u16; 512];
        let mut data_buf: Vec<u8> = vec![0u8; 2048];

        loop {
            let mut name_len = name_buf.len() as u32;
            let mut data_len = data_buf.len() as u32;
            let mut val_type: u32 = 0;

            let res = unsafe {
                RegEnumValueW(
                    hkey,
                    index,
                    PWSTR::from_raw(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    Some(&mut val_type),
                    Some(data_buf.as_mut_ptr()),
                    Some(&mut data_len),
                )
            };

            if res == ERROR_NO_MORE_ITEMS {
                break;
            }
            if res == ERROR_MORE_DATA {
                if name_len as usize >= name_buf.len() {
                    name_buf.resize(name_len as usize + 64, 0);
                }
                if data_len as usize > data_buf.len() {
                    data_buf.resize(data_len as usize + 64, 0);
                }
                continue;
            }
            index += 1;
            if res != ERROR_SUCCESS {
                continue;
            }
            if val_type != REG_SZ.0 && val_type != REG_EXPAND_SZ.0 {
                continue;
            }

            let val_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            let val_data = decode_reg_sz(&data_buf[..data_len as usize]);
            let key_norm = strip_verbatim_and_normalize(&val_data).to_ascii_lowercase();
            map.entry(key_norm.clone())
                .or_default()
                .push(val_name.clone());
            if let Some(file_only) = Path::new(&key_norm).file_name().and_then(|n| n.to_str()) {
                if file_only != key_norm {
                    map.entry(file_only.to_string())
                        .or_default()
                        .push(val_name);
                }
            }
        }

        let _ = unsafe { RegCloseKey(hkey) };
        map
    }

    pub fn delete_registry_entries_for_file(scope: SystemFontScope, file_path: &Path) -> bool {
        let subkey = to_wide_null_str(FONTS_REG_SUBKEY);
        let mut hkey = HKEY::default();

        let open_res = unsafe {
            RegOpenKeyExW(
                root_hkey(scope),
                PCWSTR::from_raw(subkey.as_ptr()),
                0,
                KEY_READ | KEY_SET_VALUE,
                &mut hkey,
            )
        };
        if open_res != ERROR_SUCCESS {
            return false;
        }

        let target_full = normalize_lower(file_path);
        let target_file = file_path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.to_ascii_lowercase())
            .unwrap_or_default();

        let mut to_delete: Vec<String> = Vec::new();
        let mut index: u32 = 0;
        let mut name_buf: Vec<u16> = vec![0u16; 512];
        let mut data_buf: Vec<u8> = vec![0u8; 2048];

        loop {
            let mut name_len = name_buf.len() as u32;
            let mut data_len = data_buf.len() as u32;
            let mut val_type: u32 = 0;

            let res = unsafe {
                RegEnumValueW(
                    hkey,
                    index,
                    PWSTR::from_raw(name_buf.as_mut_ptr()),
                    &mut name_len,
                    None,
                    Some(&mut val_type),
                    Some(data_buf.as_mut_ptr()),
                    Some(&mut data_len),
                )
            };

            if res == ERROR_NO_MORE_ITEMS {
                break;
            }
            if res == ERROR_MORE_DATA {
                if name_len as usize >= name_buf.len() {
                    name_buf.resize(name_len as usize + 64, 0);
                }
                if data_len as usize > data_buf.len() {
                    data_buf.resize(data_len as usize + 64, 0);
                }
                continue;
            }
            index += 1;
            if res != ERROR_SUCCESS {
                continue;
            }
            if val_type != REG_SZ.0 && val_type != REG_EXPAND_SZ.0 {
                continue;
            }

            let val_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            let val_data = decode_reg_sz(&data_buf[..data_len as usize]);
            let data_norm = strip_verbatim_and_normalize(&val_data).to_ascii_lowercase();
            let matches_file = match scope {
                SystemFontScope::System => {
                    data_norm == target_full || (!target_file.is_empty() && data_norm == target_file)
                }
                SystemFontScope::User => {
                    data_norm == target_full || (!target_file.is_empty() && data_norm == target_file)
                }
            };
            if matches_file {
                to_delete.push(val_name);
            }
        }

        let mut deleted_any = false;
        for name in to_delete {
            let wide_name = to_wide_null_str(&name);
            let del_res =
                unsafe { RegDeleteValueW(hkey, PCWSTR::from_raw(wide_name.as_ptr())) };
            if del_res == ERROR_SUCCESS {
                deleted_any = true;
            }
        }

        let _ = unsafe { RegCloseKey(hkey) };
        deleted_any
    }

    pub fn uninstall_single_font_in_process(
        path: &Path,
        scope: SystemFontScope,
        schedule_reboot_on_lock: bool,
    ) -> UninstallFontOutcome {
        let clean_str = strip_verbatim_and_normalize(&path.to_string_lossy());
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&clean_str)
            .to_string();

        let wide = to_wide_null_path(path);
        let _ = unsafe { RemoveFontResourceW(PCWSTR::from_raw(wide.as_ptr())).as_bool() };
        let registry_removed = delete_registry_entries_for_file(scope, path);

        match std::fs::remove_file(path) {
            Ok(()) => UninstallFontOutcome {
                file_path: clean_str,
                file_name,
                status: "removed".to_string(),
                moved_to_path: None,
                registry_removed,
                error: None,
            },
            Err(err) => {
                if schedule_reboot_on_lock {
                    let scheduled = unsafe {
                        MoveFileExW(
                            PCWSTR::from_raw(wide.as_ptr()),
                            PCWSTR::null(),
                            MOVEFILE_DELAY_UNTIL_REBOOT,
                        )
                    };
                    if scheduled.is_ok() {
                        return UninstallFontOutcome {
                            file_path: clean_str,
                            file_name,
                            status: "scheduled_on_reboot".to_string(),
                            moved_to_path: None,
                            registry_removed,
                            error: Some(format!(
                                "File is in use ({err}); scheduled for removal on next reboot"
                            )),
                        };
                    }
                }
                UninstallFontOutcome {
                    file_path: clean_str,
                    file_name,
                    status: "locked".to_string(),
                    moved_to_path: None,
                    registry_removed,
                    error: Some(format!("Could not delete font file: {err}")),
                }
            }
        }
    }

    pub fn run_system_batch_uninstall(
        sys_items: &[(PathBuf, u64, Option<String>)],
        schedule_reboot_on_lock: bool,
    ) -> (Vec<UninstallFontOutcome>, bool, bool) {
        let paths: Vec<String> = sys_items
            .iter()
            .map(|(p, _, _)| strip_verbatim_and_normalize(&p.to_string_lossy()))
            .collect();

        // Try direct in-process removal only if we already hold write permissions / admin token.
        let job_id = uuid::Uuid::new_v4().to_string();
        let temp_dir = std::env::temp_dir();
        let job_path = temp_dir.join(format!("fontura_uninstall_job_{job_id}.json"));
        let result_path = temp_dir.join(format!("fontura_uninstall_res_{job_id}.json"));

        let job = ElevatedUninstallJob {
            file_paths: paths.clone(),
            schedule_reboot_on_lock,
        };

        let make_all_failed = |msg: String| {
            paths
                .iter()
                .map(|p| {
                    let fn_str = Path::new(p)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(p)
                        .to_string();
                    UninstallFontOutcome {
                        file_path: p.clone(),
                        file_name: fn_str,
                        status: "failed".to_string(),
                        moved_to_path: None,
                        registry_removed: false,
                        error: Some(msg.clone()),
                    }
                })
                .collect::<Vec<_>>()
        };

        let job_json = match serde_json::to_string(&job) {
            Ok(s) => s,
            Err(e) => return (make_all_failed(format!("Failed to serialize job: {e}")), false, false),
        };
        if let Err(e) = std::fs::write(&job_path, job_json) {
            return (make_all_failed(format!("Failed to write temp job file: {e}")), false, false);
        }

        let exe_path = match std::env::current_exe() {
            Ok(p) => p,
            Err(e) => {
                let _ = std::fs::remove_file(&job_path);
                return (make_all_failed(format!("Cannot resolve current executable: {e}")), false, false);
            }
        };

        let verb_w = to_wide_null_str("runas");
        let exe_w = to_wide_null_path(&exe_path);
        let params = format!(
            "--uninstall-fonts \"{}\" \"{}\"",
            job_path.to_string_lossy(),
            result_path.to_string_lossy()
        );
        let params_w = to_wide_null_str(&params);

        let mut exec_info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS,
            lpVerb: PCWSTR::from_raw(verb_w.as_ptr()),
            lpFile: PCWSTR::from_raw(exe_w.as_ptr()),
            lpParameters: PCWSTR::from_raw(params_w.as_ptr()),
            nShow: SW_HIDE.0,
            ..Default::default()
        };

        let exec_res = unsafe { ShellExecuteExW(&mut exec_info) };
        if let Err(err) = exec_res {
            let _ = std::fs::remove_file(&job_path);
            let _ = std::fs::remove_file(&result_path);
            let msg = if err.code() == ERROR_CANCELLED.to_hresult() {
                "UAC elevation was cancelled by user.".to_string()
            } else {
                format!("Failed to elevate Fontura uninstall helper: {err}")
            };
            return (make_all_failed(msg), false, false);
        }

        if !exec_info.hProcess.is_invalid() {
            unsafe {
                let _ = WaitForSingleObject(exec_info.hProcess, INFINITE);
                let _ = CloseHandle(exec_info.hProcess);
            }
        }

        let outcomes = match std::fs::read_to_string(&result_path) {
            Ok(raw) => serde_json::from_str::<Vec<UninstallFontOutcome>>(&raw)
                .unwrap_or_else(|e| make_all_failed(format!("Invalid worker result JSON: {e}"))),
            Err(e) => make_all_failed(format!("Elevated helper produced no result file: {e}")),
        };

        let _ = std::fs::remove_file(&job_path);
        let _ = std::fs::remove_file(&result_path);

        // Elevated worker already broadcasts WM_FONTCHANGE if any font changed.
        (outcomes, true, false)
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn is_trusted_installer_owned(_path: &Path) -> bool {
        false
    }

    pub fn read_registry_font_map(_scope: SystemFontScope) -> HashMap<String, Vec<String>> {
        HashMap::new()
    }

    pub fn uninstall_single_font_in_process(
        path: &Path,
        _scope: SystemFontScope,
        _schedule_reboot_on_lock: bool,
    ) -> UninstallFontOutcome {
        let clean = path.to_string_lossy().to_string();
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&clean)
            .to_string();
        UninstallFontOutcome {
            file_path: clean,
            file_name,
            status: "failed".to_string(),
            moved_to_path: None,
            registry_removed: false,
            error: Some("Windows Fonts uninstallation is only available on Windows".to_string()),
        }
    }

    pub fn run_system_batch_uninstall(
        sys_items: &[(PathBuf, u64, Option<String>)],
        _schedule_reboot_on_lock: bool,
    ) -> (Vec<UninstallFontOutcome>, bool, bool) {
        let out = sys_items
            .iter()
            .map(|(p, _, _)| UninstallFontOutcome {
                file_path: p.to_string_lossy().to_string(),
                file_name: p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default()
                    .to_string(),
                status: "failed".to_string(),
                moved_to_path: None,
                registry_removed: false,
                error: Some("Elevated Windows Fonts removal is only available on Windows".to_string()),
            })
            .collect();
        (out, false, false)
    }
}

use platform::{
    is_trusted_installer_owned, read_registry_font_map, run_system_batch_uninstall,
    uninstall_single_font_in_process,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_protected_os_core_font_detection() {
        assert!(is_core_windows_font("segoeui.ttf", "Segoe UI"));
        assert!(is_core_windows_font("segmdl2.ttf", "Segoe MDL2 Assets"));
        assert!(is_core_windows_font("arial.ttf", "Arial"));
        assert!(is_core_windows_font("consola.ttf", "Consolas"));
        assert!(is_core_windows_font("marlett.ttf", "Marlett"));
        assert!(is_core_windows_font("custom_name.ttf", "Segoe UI Variable"));
        assert!(!is_core_windows_font("Inter-Variable.ttf", "Inter"));
        assert!(!is_core_windows_font("HelveticaNeue.otf", "Helvetica Neue"));
    }

    #[test]
    fn test_path_whitelist_rejects_outside_and_traversal() {
        let sys = Path::new(r"C:\Windows\Fonts");
        let usr = Path::new(r"C:\Users\Alex\AppData\Local\Microsoft\Windows\Fonts");

        assert_eq!(
            classify_installed_font_scope_with_roots(
                Path::new(r"C:\Windows\Fonts\Inter.ttf"),
                sys,
                Some(usr),
            ),
            Some(SystemFontScope::System)
        );
        assert_eq!(
            classify_installed_font_scope_with_roots(
                Path::new(r"c:\users\alex\appdata\local\microsoft\windows\fonts\MyFont.otf"),
                sys,
                Some(usr),
            ),
            Some(SystemFontScope::User)
        );
        assert_eq!(
            classify_installed_font_scope_with_roots(
                Path::new(r"C:\Windows\Fonts\..\System32\kernel32.dll"),
                sys,
                Some(usr),
            ),
            None
        );
        assert_eq!(
            classify_installed_font_scope_with_roots(
                Path::new(r"D:\Fonts\MyFont.ttf"),
                sys,
                Some(usr),
            ),
            None
        );
        assert_eq!(
            classify_installed_font_scope_with_roots(sys, sys, Some(usr)),
            None
        );
    }

    #[test]
    fn test_copy_font_to_library_deduplicates_and_verifies_size() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let src_dir = tmp.path().join("src");
        let dst_dir = tmp.path().join("dst");
        std::fs::create_dir_all(&src_dir).expect("mkdir src");
        std::fs::create_dir_all(&dst_dir).expect("mkdir dst");

        let src = src_dir.join("Demo.ttf");
        std::fs::write(&src, b"font-payload-12345").expect("write src");
        std::fs::write(dst_dir.join("Demo.ttf"), b"existing").expect("write existing");

        let copied = copy_font_to_library_dir(&src, &dst_dir).expect("copy font");
        assert_eq!(copied.file_name().and_then(|n| n.to_str()), Some("Demo-1.ttf"));
        assert_eq!(std::fs::read(&copied).expect("read copy"), b"font-payload-12345");
    }

    #[cfg(windows)]
    #[test]
    fn test_scan_system_fonts_live_on_windows() {
        let report = scan_system_fonts().expect("scan_system_fonts should succeed on Windows");
        assert!(report.total_files > 0, "Expected Windows Fonts to contain fonts");
        assert!(report.protected_count > 0, "Expected core OS fonts to be protected");
        assert!(report.total_bytes > 0, "Expected nonzero total font bytes");
    }

    #[cfg(windows)]
    #[test]
    fn test_hkcu_user_font_uninstall_roundtrip() {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::ERROR_SUCCESS;
        use windows::Win32::System::Registry::{
            RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegSetValueExW, HKEY,
            HKEY_CURRENT_USER, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ,
        };

        let sys_dir = windows_system_fonts_dir();
        let src_font = std::fs::read_dir(&sys_dir)
            .expect("read C:\\Windows\\Fonts")
            .flatten()
            .map(|e| e.path())
            .find(|p| {
                p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("ttf"))
                    .unwrap_or(false)
            })
            .expect("find a sample .ttf in Windows Fonts");

        let user_dir = windows_user_fonts_dir().expect("LOCALAPPDATA user fonts dir");
        std::fs::create_dir_all(&user_dir).expect("create user fonts dir");

        let tag = uuid::Uuid::new_v4().simple().to_string();
        let test_file = user_dir.join(format!("fontura_ci_test_{tag}.ttf"));
        std::fs::copy(&src_font, &test_file).expect("copy sample font to user fonts dir");
        let expected_len = std::fs::metadata(&test_file).expect("meta").len();

        let reg_val_name = format!("FonturaCITest_{tag} (TrueType)");
        let subkey_w: Vec<u16> = FONTS_REG_SUBKEY
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let val_name_w: Vec<u16> = reg_val_name
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let val_data_w: Vec<u16> = test_file
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut hkey = HKEY::default();
        let create_res = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR::from_raw(subkey_w.as_ptr()),
                0,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut hkey,
                None,
            )
        };
        assert_eq!(create_res, ERROR_SUCCESS, "create HKCU Fonts key");

        let data_bytes: &[u8] = unsafe {
            std::slice::from_raw_parts(
                val_data_w.as_ptr() as *const u8,
                val_data_w.len() * std::mem::size_of::<u16>(),
            )
        };
        let set_res = unsafe {
            RegSetValueExW(
                hkey,
                PCWSTR::from_raw(val_name_w.as_ptr()),
                0,
                REG_SZ,
                Some(data_bytes),
            )
        };
        let _ = unsafe { RegCloseKey(hkey) };
        assert_eq!(set_res, ERROR_SUCCESS, "set HKCU test font value");

        let move_tmp = tempfile::tempdir().expect("temp move dir");
        let req = UninstallSystemFontsRequest {
            file_paths: vec![test_file.to_string_lossy().to_string()],
            move_to_dir: Some(move_tmp.path().to_string_lossy().to_string()),
            schedule_reboot_on_lock: false,
        };

        let result = uninstall_system_fonts(req);

        // Best-effort cleanup if anything fails before asserting.
        let _ = std::fs::remove_file(&test_file);
        let mut hkey_clean = HKEY::default();
        let open_clean = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR::from_raw(subkey_w.as_ptr()),
                0,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                None,
                &mut hkey_clean,
                None,
            )
        };
        if open_clean == ERROR_SUCCESS {
            let _ = unsafe { RegDeleteValueW(hkey_clean, PCWSTR::from_raw(val_name_w.as_ptr())) };
            let _ = unsafe { RegCloseKey(hkey_clean) };
        }

        let res = result.expect("uninstall_system_fonts should succeed");
        assert_eq!(res.removed_count, 1, "outcomes={:?}", res.outcomes);
        assert!(!res.used_elevation, "HKCU uninstall must not request UAC");
        assert!(!test_file.exists(), "user font file should be removed");
        let moved_path = res.outcomes[0]
            .moved_to_path
            .as_deref()
            .expect("moved_to_path should be recorded");
        assert_eq!(
            std::fs::metadata(moved_path).expect("moved copy meta").len(),
            expected_len,
            "moved copy byte length must match source"
        );
        assert!(res.outcomes[0].registry_removed, "HKCU registry value should be removed");
    }
}
