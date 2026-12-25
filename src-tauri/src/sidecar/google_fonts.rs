use crate::core::win32_fonts::FontActivator;
use crate::db::queries::compute_font_id;
use crate::db::Database;
use crate::ipc_types::{FontRecord, GoogleFontEntry};
use crate::parser::parse_font_file;
use reqwest::header::USER_AGENT;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use walkdir::WalkDir;

const CATALOG_URL: &str = "https://fonts.google.com/metadata/fonts";
const CATALOG_TTL_SECS: u64 = 24 * 60 * 60;
const MAX_CATALOG_RESULTS: usize = 200;
const LEGACY_TTF_USER_AGENT: &str = "Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)";

#[derive(Debug, Deserialize)]
struct GoogleMetadataResponse {
    #[serde(rename = "familyMetadataList", default)]
    family_metadata_list: Vec<GoogleFamilyMetadata>,
}

#[derive(Debug, Deserialize)]
struct GoogleFamilyMetadata {
    family: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    subsets: Vec<String>,
    #[serde(default)]
    fonts: HashMap<String, Value>,
}

pub fn google_fonts_cache_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("google_fonts_cache")
}

fn sanitize_family_dir(family: &str) -> String {
    let mut out = String::with_capacity(family.len());
    for ch in family.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if ch.is_whitespace() {
            if !out.ends_with('_') {
                out.push('_');
            }
        }
    }
    let trimmed = out.trim_matches(|c| c == '_' || c == '-' || c == '.');
    if trimmed.is_empty() {
        "google_font".to_string()
    } else {
        trimmed.to_string()
    }
}

fn sanitize_file_name(name: &str, fallback: &str) -> String {
    let base = name.rsplit('/').next().unwrap_or(name);
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == '_');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn percent_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else if b == b' ' {
            out.push('+');
        } else {
            out.push('%');
            out.push_str(&format!("{b:02X}"));
        }
    }
    out
}

fn has_cached_font_files(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if matches!(ext.as_str(), "ttf" | "otf" | "ttc" | "otc") {
                return true;
            }
        }
    }
    false
}

fn is_cache_fresh(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    let Ok(modified) = meta.modified() else {
        return false;
    };
    let Ok(age) = SystemTime::now().duration_since(modified) else {
        return false;
    };
    age.as_secs() < CATALOG_TTL_SECS
}

fn strip_xssi_prefix(raw: &str) -> &str {
    let no_bom = raw.trim_start_matches('\u{feff}');
    if let Some(rest) = no_bom.strip_prefix(")]}'") {
        rest.trim_start()
    } else {
        no_bom.trim_start()
    }
}

fn normalize_category_key(cat: &str) -> String {
    cat.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn build_http_client(user_agent: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .user_agent(user_agent)
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))
}

async fn load_catalog_json(cache_dir: &Path) -> Result<String, String> {
    let catalog_path = cache_dir.join("catalog.json");
    if is_cache_fresh(&catalog_path) {
        if let Ok(cached) = std::fs::read_to_string(&catalog_path) {
            if !cached.trim().is_empty() {
                return Ok(cached);
            }
        }
    }

    let client = build_http_client("Fontura/1.0")?;
    let fetch_result = async {
        let resp = client
            .get(CATALOG_URL)
            .send()
            .await
            .map_err(|e| format!("Failed to fetch Google Fonts catalog: {e}"))?;
        let resp = resp
            .error_for_status()
            .map_err(|e| format!("Google Fonts catalog returned HTTP error: {e}"))?;
        resp.text()
            .await
            .map_err(|e| format!("Failed to read Google Fonts catalog response: {e}"))
    }
    .await;

    match fetch_result {
        Ok(raw) => {
            let clean = strip_xssi_prefix(&raw).to_string();
            let _ = std::fs::create_dir_all(cache_dir);
            let _ = std::fs::write(&catalog_path, &clean);
            Ok(clean)
        }
        Err(err) => {
            if let Ok(stale) = std::fs::read_to_string(&catalog_path) {
                if !stale.trim().is_empty() {
                    log::warn!("Using stale Google Fonts catalog cache after fetch error: {err}");
                    return Ok(stale);
                }
            }
            Err(err)
        }
    }
}

pub async fn fetch_google_fonts_catalog(
    cache_dir: PathBuf,
    search: Option<String>,
    subset: Option<String>,
    category: Option<String>,
) -> Result<Vec<GoogleFontEntry>, String> {
    let json_text = load_catalog_json(&cache_dir).await?;
    let clean = strip_xssi_prefix(&json_text);
    let parsed: GoogleMetadataResponse = serde_json::from_str(clean)
        .map_err(|e| format!("Failed to parse Google Fonts catalog JSON: {e}"))?;

    let search_q = search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase());
    let subset_q = subset
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(|s| s.to_ascii_lowercase());
    let category_q = category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(normalize_category_key);

    let mut results = Vec::new();
    for item in parsed.family_metadata_list {
        if let Some(ref q) = search_q {
            if !item.family.to_lowercase().contains(q) {
                continue;
            }
        }
        if let Some(ref s) = subset_q {
            if !item.subsets.iter().any(|sub| sub.eq_ignore_ascii_case(s)) {
                continue;
            }
        }
        if let Some(ref c) = category_q {
            if normalize_category_key(&item.category) != *c {
                continue;
            }
        }

        let mut variants: Vec<String> = item.fonts.into_keys().collect();
        variants.sort();

        let is_cached = has_cached_font_files(&cache_dir.join(sanitize_family_dir(&item.family)));
        results.push(GoogleFontEntry {
            family: item.family,
            category: item.category,
            subsets: item.subsets,
            variants,
            is_cached,
        });

        if results.len() >= MAX_CATALOG_RESULTS {
            break;
        }
    }

    Ok(results)
}

fn parse_css_font_urls(css: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let mut seen = HashSet::new();
    let mut rest = css;

    while let Some(idx) = rest.find("url(") {
        rest = &rest[idx + 4..];
        let Some(end_idx) = rest.find(')') else {
            break;
        };
        let raw_url = rest[..end_idx].trim().trim_matches(|c| c == '"' || c == '\'');
        rest = &rest[end_idx + 1..];

        if !(raw_url.starts_with("https://") || raw_url.starts_with("http://")) {
            continue;
        }
        let path_part = raw_url
            .split(['?', '#'])
            .next()
            .unwrap_or(raw_url)
            .to_ascii_lowercase();
        if path_part.ends_with(".ttf") || path_part.ends_with(".otf") {
            let owned = raw_url.to_string();
            if seen.insert(owned.clone()) {
                urls.push(owned);
            }
        }
    }

    urls
}

fn collect_all_cached_font_paths(cache_dir: &Path) -> Vec<String> {
    let mut paths = Vec::new();
    for entry in WalkDir::new(cache_dir).into_iter().flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if matches!(ext.as_str(), "ttf" | "otf" | "ttc" | "otc") {
            paths.push(p.to_string_lossy().into_owned());
        }
    }
    paths
}

pub async fn install_google_font(
    app_data_dir: PathBuf,
    db: Arc<Database>,
    font_manager: Arc<dyn FontActivator>,
    family: String,
    activate_now: bool,
) -> Result<Vec<FontRecord>, String> {
    let trimmed = family.trim();
    if trimmed.is_empty() {
        return Err("Google Font family name cannot be empty.".to_string());
    }

    let cache_dir = google_fonts_cache_dir(&app_data_dir);
    let safe_family = sanitize_family_dir(trimmed);
    let family_dir = cache_dir.join(&safe_family);
    std::fs::create_dir_all(&family_dir)
        .map_err(|e| format!("Failed to create Google Fonts cache directory: {e}"))?;

    let encoded = percent_encode_component(trimmed);
    let candidate_urls = [
        format!("https://fonts.googleapis.com/css2?family={encoded}:wght@400;700&display=swap"),
        format!("https://fonts.googleapis.com/css2?family={encoded}&display=swap"),
        format!("https://fonts.googleapis.com/css2?family={encoded}:wght@100..900&display=swap"),
    ];

    let client = build_http_client(LEGACY_TTF_USER_AGENT)?;
    let mut font_urls = Vec::new();
    let mut last_err = None;

    for css_url in &candidate_urls {
        let resp = match client
            .get(css_url)
            .header(USER_AGENT, LEGACY_TTF_USER_AGENT)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                last_err = Some(format!("Failed to request Google Fonts CSS: {e}"));
                continue;
            }
        };
        if !resp.status().is_success() {
            last_err = Some(format!("Google Fonts CSS returned HTTP {}", resp.status()));
            continue;
        }
        let css_text = match resp.text().await {
            Ok(t) => t,
            Err(e) => {
                last_err = Some(format!("Failed to read Google Fonts CSS response: {e}"));
                continue;
            }
        };
        let urls = parse_css_font_urls(&css_text);
        if !urls.is_empty() {
            font_urls = urls;
            break;
        }
    }

    if font_urls.is_empty() {
        return Err(last_err.unwrap_or_else(|| {
            format!("No downloadable TTF/OTF URLs returned by Google Fonts for '{trimmed}'.")
        }));
    }

    let mut downloaded_paths = Vec::new();
    for (idx, font_url) in font_urls.iter().enumerate() {
        let resp = client
            .get(font_url)
            .send()
            .await
            .map_err(|e| format!("Failed to download font file from Google Fonts: {e}"))?;
        let resp = resp
            .error_for_status()
            .map_err(|e| format!("Google Fonts file download HTTP error: {e}"))?;
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed to read downloaded font bytes: {e}"))?;
        if bytes.is_empty() {
            return Err(format!("Downloaded font file for '{trimmed}' was empty."));
        }

        let url_path = font_url.split(['?', '#']).next().unwrap_or(font_url);
        let ext = if url_path.to_ascii_lowercase().ends_with(".otf") {
            "otf"
        } else {
            "ttf"
        };
        let fallback_name = format!("{safe_family}-{idx}.{ext}");
        let mut file_name = sanitize_file_name(url_path, &fallback_name);
        if !file_name.to_ascii_lowercase().ends_with(".ttf")
            && !file_name.to_ascii_lowercase().ends_with(".otf")
        {
            file_name = format!("{file_name}.{ext}");
        }

        let dest = family_dir.join(&file_name);
        std::fs::write(&dest, &bytes)
            .map_err(|e| format!("Failed to write cached Google Font '{}': {e}", dest.display()))?;
        downloaded_paths.push(dest);
    }

    let cache_dir_for_db = cache_dir.clone();
    tokio::task::spawn_blocking(move || {
        let mut parsed = Vec::new();
        let mut new_ids = Vec::new();
        for path in &downloaded_paths {
            let faces = parse_font_file(path)
                .map_err(|e| format!("Failed to parse downloaded Google Font '{}': {e}", path.display()))?;
            for face in faces {
                new_ids.push(compute_font_id(&face.file_path, face.face_index));
                parsed.push(face);
            }
        }
        if parsed.is_empty() {
            return Err("Downloaded Google Font files contained no readable faces.".to_string());
        }

        let cache_dir_str = cache_dir_for_db.to_string_lossy().into_owned();
        let folder = db.upsert_watched_folder(&cache_dir_str)?;
        // Pass all cached Google Font paths as live_paths so previously installed families are kept.
        let live_paths = collect_all_cached_font_paths(&cache_dir_for_db);
        db.upsert_parsed_fonts(&folder.id, &folder.path, &parsed, &live_paths, "google")?;

        if activate_now {
            let scope = db.get_settings()?.activation_scope;
            let records = db.get_fonts_by_ids(&new_ids)?;
            let items: Vec<(String, String)> = records
                .into_iter()
                .map(|f| (f.id, f.file_path))
                .collect();
            let batch = font_manager.activate_batch(&items, scope);
            if !batch.succeeded_ids.is_empty() {
                db.set_font_active_flags(&batch.succeeded_ids, true)?;
            }
        }

        db.get_fonts_by_ids(&new_ids)
    })
    .await
    .map_err(|e| format!("Background Google Font install join error: {e}"))?
}
