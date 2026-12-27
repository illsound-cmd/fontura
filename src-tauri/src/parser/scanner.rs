use std::collections::{BTreeSet, HashMap};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

use rayon::prelude::*;
use ttf_parser::{name_id, Face, PlatformId, Tag};
use walkdir::WalkDir;

use crate::ipc_types::{ScanReport, VariableAxis};
use crate::parser::classifier::classify_font;
use crate::parser::cmap_lang::detect_language_support;
use crate::parser::ParsedFont;

fn is_supported_font_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "otf" | "ttf" | "ttc" | "otc"))
        .unwrap_or(false)
}

fn read_file_meta(path: &Path) -> Result<(u64, i64), String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Failed to stat file: {}", e))?;
    let size = meta.len();
    let mtime = meta
        .modified()
        .ok()
        .map(|t| match t.duration_since(UNIX_EPOCH) {
            Ok(d) => d.as_secs() as i64,
            Err(e) => -(e.duration().as_secs() as i64),
        })
        .unwrap_or(0);
    Ok((size, mtime))
}

fn read_name(face: &Face<'_>, target_id: u16) -> Option<String> {
    let mut best_win_en: Option<String> = None;
    let mut best_unicode: Option<String> = None;
    let mut best_any: Option<String> = None;

    for name in face.names() {
        if name.name_id != target_id {
            continue;
        }
        let Some(raw) = name.to_string() else {
            continue;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if name.platform_id == PlatformId::Windows && name.language_id == 0x0409 {
            best_win_en = Some(trimmed.to_string());
            break;
        } else if name.is_unicode() && best_unicode.is_none() {
            best_unicode = Some(trimmed.to_string());
        } else if best_any.is_none() {
            best_any = Some(trimmed.to_string());
        }
    }

    best_win_en.or(best_unicode).or(best_any)
}

fn tag_to_ascii_string(tag: Tag) -> Option<String> {
    let bytes = tag.to_bytes();
    if bytes.iter().all(|b| b.is_ascii() && !b.is_ascii_control()) {
        std::str::from_utf8(&bytes).ok().map(|s| s.to_string())
    } else {
        None
    }
}

fn default_axis_name(tag: &str) -> String {
    match tag {
        "wght" => "Weight".to_string(),
        "wdth" => "Width".to_string(),
        "opsz" => "Optical Size".to_string(),
        "slnt" => "Slant".to_string(),
        "ital" => "Italic".to_string(),
        other => other.to_string(),
    }
}

fn collect_opentype_features(face: &Face<'_>) -> Vec<String> {
    let mut features = BTreeSet::new();
    if let Some(ref table) = face.tables().gsub {
        for feature in table.features {
            if let Some(tag) = tag_to_ascii_string(feature.tag) {
                features.insert(tag);
            }
        }
    }
    if let Some(ref table) = face.tables().gpos {
        for feature in table.features {
            if let Some(tag) = tag_to_ascii_string(feature.tag) {
                features.insert(tag);
            }
        }
    }
    features.into_iter().collect()
}

#[allow(clippy::too_many_arguments)]
fn parse_single_face(
    data: &[u8],
    face_index: u32,
    file_path: &str,
    file_name: &str,
    file_stem: &str,
    file_ext: &str,
    file_size: u64,
    file_mtime: i64,
) -> Result<ParsedFont, String> {
    let face =
        Face::parse(data, face_index).map_err(|e| format!("Invalid font face {}: {}", face_index, e))?;

    let family_name = read_name(&face, name_id::TYPOGRAPHIC_FAMILY)
        .or_else(|| read_name(&face, name_id::FAMILY))
        .unwrap_or_else(|| file_stem.to_string());

    let subfamily_name = read_name(&face, name_id::TYPOGRAPHIC_SUBFAMILY)
        .or_else(|| read_name(&face, name_id::SUBFAMILY))
        .unwrap_or_else(|| "Regular".to_string());

    let full_name = read_name(&face, name_id::FULL_NAME)
        .unwrap_or_else(|| format!("{} {}", family_name, subfamily_name));

    let postscript_name =
        read_name(&face, name_id::POST_SCRIPT_NAME).unwrap_or_else(|| family_name.clone());

    let weight = face.weight().to_number();
    let width = face.width().to_number();
    let is_italic = face.is_italic() || face.is_oblique();
    let is_variable = face.is_variable();
    let is_monospaced = face.is_monospaced();
    let glyph_count = face.number_of_glyphs() as u32;

    let variable_axes = if is_variable {
        face.variation_axes()
            .into_iter()
            .map(|axis| {
                let tag = tag_to_ascii_string(axis.tag)
                    .unwrap_or_else(|| axis.tag.to_string());
                let name = read_name(&face, axis.name_id)
                    .unwrap_or_else(|| default_axis_name(&tag));
                VariableAxis {
                    tag,
                    name,
                    min_value: axis.min_value,
                    default_value: axis.def_value,
                    max_value: axis.max_value,
                }
            })
            .collect()
    } else {
        Vec::new()
    };

    let opentype_features = collect_opentype_features(&face);
    let lang = detect_language_support(&face);
    let (category, classification_tier, classification_confidence) =
        classify_font(&face, file_name, &family_name, lang, glyph_count);

    Ok(ParsedFont {
        file_path: file_path.to_string(),
        face_index,
        file_name: file_name.to_string(),
        file_ext: file_ext.to_string(),
        file_size,
        file_mtime,
        family_name,
        subfamily_name,
        full_name,
        postscript_name,
        weight,
        width,
        is_italic,
        is_variable,
        is_monospaced,
        glyph_count,
        variable_axes,
        opentype_features,
        supports_ru: lang.supports_ru,
        supports_ua: lang.supports_ua,
        supports_heb: lang.supports_heb,
        has_niqqud: lang.has_niqqud,
        supports_yid: lang.supports_yid,
        supports_latin: lang.supports_latin,
        category,
        classification_tier,
        classification_confidence,
    })
}

pub fn parse_font_file(path: &Path) -> Result<Vec<ParsedFont>, String> {
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<Vec<ParsedFont>, String> {
        let (file_size, file_mtime) = read_file_meta(path)?;
        if file_size == 0 {
            return Err("Empty font file".to_string());
        }

        let data = std::fs::read(path).map_err(|e| format!("Failed to read file: {}", e))?;
        if data.is_empty() {
            return Err("Empty font file".to_string());
        }

        let file_path = path.to_string_lossy().into_owned();
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let file_stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| file_name.clone());
        let file_ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();

        let collection_count = ttf_parser::fonts_in_collection(&data);
        let face_count = match collection_count {
            Some(0) => return Err("Font collection contains 0 faces".to_string()),
            Some(count) => {
                // Guard against corrupted TTC headers declaring huge bogus face counts.
                let max_possible = data.len().saturating_sub(12) / 4;
                if (count as usize) > max_possible {
                    return Err(format!(
                        "Corrupted font collection header: declared {} faces for {} bytes",
                        count,
                        data.len()
                    ));
                }
                count
            }
            None => 1,
        };

        let mut faces = Vec::with_capacity(face_count.min(32) as usize);
        let mut last_err: Option<String> = None;

        for face_index in 0..face_count {
            let parsed = catch_unwind(AssertUnwindSafe(|| {
                parse_single_face(
                    &data,
                    face_index,
                    &file_path,
                    &file_name,
                    &file_stem,
                    &file_ext,
                    file_size,
                    file_mtime,
                )
            }))
            .map_err(|_| format!("Parser panicked on face {}", face_index))
            .and_then(|res| res);

            match parsed {
                Ok(font) => faces.push(font),
                Err(err) => {
                    if face_count > 1 {
                        log::warn!(
                            "Skipping corrupted face {} in {}: {}",
                            face_index,
                            file_path,
                            err
                        );
                    }
                    last_err = Some(err);
                }
            }
        }

        if faces.is_empty() {
            return Err(last_err.unwrap_or_else(|| "No valid font faces found".to_string()));
        }

        Ok(faces)
    }));

    result.map_err(|_| "Parser panicked on malformed font data".to_string())?
}

pub fn scan_directory(
    root: &Path,
    existing_meta: &HashMap<(String, u32), (u64, i64)>,
) -> (Vec<ParsedFont>, Vec<String>, ScanReport) {
    let started = Instant::now();
    let mut report = ScanReport::default();
    let mut live_paths = Vec::new();
    let mut to_parse: Vec<PathBuf> = Vec::new();

    for entry in WalkDir::new(root) {
        let entry = match entry {
            Ok(e) => e,
            Err(err) => {
                log::warn!("WalkDir error under {}: {}", root.display(), err);
                report.errors.push(err.to_string());
                continue;
            }
        };

        if !entry.file_type().is_file() {
            continue;
        }

        let path = entry.path();
        if !is_supported_font_ext(path) {
            continue;
        }

        let path_str = path.to_string_lossy().into_owned();
        live_paths.push(path_str.clone());
        report.scanned_files += 1;

        let (file_size, file_mtime) = match read_file_meta(path) {
            Ok(meta) => meta,
            Err(err) => {
                log::warn!("Failed to stat font {}: {}", path_str, err);
                report.failed_files += 1;
                report.errors.push(format!("{}: {}", path_str, err));
                continue;
            }
        };

        if let Some(&(cached_size, cached_mtime)) = existing_meta.get(&(path_str, 0)) {
            if cached_size == file_size && cached_mtime == file_mtime {
                report.skipped_unchanged += 1;
                continue;
            }
        }

        to_parse.push(path.to_path_buf());
    }

    let parse_results: Vec<(PathBuf, Result<Vec<ParsedFont>, String>)> = to_parse
        .par_iter()
        .map(|path| (path.clone(), parse_font_file(path)))
        .collect();

    let mut parsed_fonts = Vec::new();
    for (path, res) in parse_results {
        match res {
            Ok(faces) => {
                report.indexed_faces += faces.len();
                parsed_fonts.extend(faces);
            }
            Err(err) => {
                log::warn!("Failed to parse font {}: {}", path.display(), err);
                report.failed_files += 1;
                report.errors.push(format!("{}: {}", path.display(), err));
            }
        }
    }

    report.duration_ms = started.elapsed().as_millis() as u64;
    (parsed_fonts, live_paths, report)
}
