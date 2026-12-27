use crate::db::Database;
use crate::ipc_types::{ZipExportRequest, ZipExportResult};
use std::collections::HashSet;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

fn unique_entry_name(path: &Path, used_lower: &mut HashSet<String>) -> String {
    let base_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("font.bin");

    let initial_key = base_name.to_ascii_lowercase();
    if used_lower.insert(initial_key) {
        return base_name.to_string();
    }

    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("font");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");

    let mut counter = 2usize;
    loop {
        let candidate = if ext.is_empty() {
            format!("{stem} ({counter})")
        } else {
            format!("{stem} ({counter}).{ext}")
        };
        if used_lower.insert(candidate.to_ascii_lowercase()) {
            return candidate;
        }
        counter += 1;
    }
}

pub fn export_collection_zip(
    db: &Database,
    request: ZipExportRequest,
) -> Result<ZipExportResult, String> {
    let _collection = db
        .get_collection_by_id(&request.collection_id)?
        .ok_or_else(|| format!("Collection not found: {}", request.collection_id))?;

    let out_str = request.output_zip_path.trim();
    if out_str.is_empty() {
        return Err("Output ZIP path cannot be empty.".to_string());
    }
    let out_path = Path::new(out_str);
    if let Some(parent) = out_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create ZIP output directory: {e}"))?;
        }
    }

    let font_paths = db.get_collection_font_paths(&request.collection_id)?;
    let file = File::create(out_path)
        .map_err(|e| format!("Failed to create ZIP archive '{out_str}': {e}"))?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let mut used_names = HashSet::new();
    let mut included_files = 0usize;

    for font_path_str in &font_paths {
        let font_path = Path::new(font_path_str);
        if !font_path.is_file() {
            log::warn!("Skipping missing font file during ZIP export: {font_path_str}");
            continue;
        }
        let bytes = match std::fs::read(font_path) {
            Ok(b) => b,
            Err(err) => {
                log::warn!("Skipping unreadable font file '{font_path_str}': {err}");
                continue;
            }
        };

        let entry_name = unique_entry_name(font_path, &mut used_names);
        writer
            .start_file(entry_name.as_str(), options)
            .map_err(|e| format!("Failed to add '{entry_name}' to ZIP archive: {e}"))?;
        writer
            .write_all(&bytes)
            .map_err(|e| format!("Failed to write '{entry_name}' bytes to ZIP archive: {e}"))?;
        included_files += 1;
    }

    let mut finished = writer
        .finish()
        .map_err(|e| format!("Failed to finalize ZIP archive '{out_str}': {e}"))?;
    finished
        .flush()
        .map_err(|e| format!("Failed to flush ZIP archive '{out_str}': {e}"))?;
    drop(finished);

    if included_files == 0 {
        let _ = std::fs::remove_file(out_path);
        return Err("No readable font files found in this collection to export.".to_string());
    }

    let total_bytes = std::fs::metadata(out_path).map(|m| m.len()).unwrap_or(0);
    Ok(ZipExportResult {
        ok: true,
        output_zip_path: out_str.to_string(),
        included_files,
        total_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::queries::compute_font_id;
    use crate::ipc_types::FontCategory;
    use crate::parser::ParsedFont;
    use std::io::Read;
    use tempfile::TempDir;
    use zip::ZipArchive;

    fn dummy_parsed_font(path: &Path, family: &str) -> ParsedFont {
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("font.ttf")
            .to_string();
        let file_size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        ParsedFont {
            file_path: path.to_string_lossy().into_owned(),
            face_index: 0,
            file_name,
            file_ext: "ttf".to_string(),
            file_size,
            file_mtime: 0,
            family_name: family.to_string(),
            subfamily_name: "Regular".to_string(),
            full_name: format!("{family} Regular"),
            postscript_name: format!("{family}-Regular"),
            weight: 400,
            width: 5,
            is_italic: false,
            is_variable: false,
            is_monospaced: false,
            glyph_count: 10,
            variable_axes: Vec::new(),
            opentype_features: Vec::new(),
            supports_ru: false,
            supports_ua: false,
            supports_heb: false,
            has_niqqud: false,
            supports_yid: false,
            supports_latin: true,
            category: FontCategory::SansSerif,
            classification_tier: 1,
            classification_confidence: 0.8,
        }
    }

    #[test]
    fn test_zip_export_bundles_collection_fonts() {
        let tmp = TempDir::new().expect("tempdir");
        let db = Database::open(&tmp.path().join("fontura.db")).expect("open db");

        let dir_a = tmp.path().join("fonts_a");
        let dir_b = tmp.path().join("fonts_b");
        std::fs::create_dir_all(&dir_a).expect("mkdir dir_a");
        std::fs::create_dir_all(&dir_b).expect("mkdir dir_b");

        let file_a = dir_a.join("Alpha.ttf");
        let file_b = dir_b.join("Alpha.ttf"); // deliberate filename collision
        let bytes_a = b"DUMMY_FONT_PAYLOAD_ALPHA_12345".to_vec();
        let bytes_b = b"DUMMY_FONT_PAYLOAD_BETA_67890".to_vec();
        std::fs::write(&file_a, &bytes_a).expect("write file_a");
        std::fs::write(&file_b, &bytes_b).expect("write file_b");

        let root_str = tmp.path().to_string_lossy().into_owned();
        let folder = db.upsert_watched_folder(&root_str).expect("upsert folder");
        let parsed = vec![
            dummy_parsed_font(&file_a, "Alpha"),
            dummy_parsed_font(&file_b, "Beta"),
        ];
        let live_paths = vec![
            file_a.to_string_lossy().into_owned(),
            file_b.to_string_lossy().into_owned(),
        ];
        db.upsert_parsed_fonts(&folder.id, &folder.path, &parsed, &live_paths, "local")
            .expect("upsert fonts");

        let id_a = compute_font_id(&live_paths[0], 0);
        let id_b = compute_font_id(&live_paths[1], 0);
        let collection = db
            .create_collection("Client Pack", "#EAEAEA")
            .expect("create collection");
        db.add_fonts_to_collection(&collection.id, &[id_a, id_b])
            .expect("add fonts");

        let zip_path = tmp.path().join("exports").join("client_pack.zip");
        let result = export_collection_zip(
            &db,
            ZipExportRequest {
                collection_id: collection.id,
                output_zip_path: zip_path.to_string_lossy().into_owned(),
            },
        )
        .expect("export zip");

        assert!(result.ok);
        assert_eq!(result.included_files, 2);
        assert!(result.total_bytes > 0);
        assert!(zip_path.is_file());

        let zip_file = File::open(&zip_path).expect("open zip");
        let mut archive = ZipArchive::new(zip_file).expect("read zip archive");
        assert_eq!(archive.len(), 2);

        let mut extracted = Vec::new();
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).expect("entry");
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).expect("read entry bytes");
            extracted.push((entry.name().to_string(), buf));
        }

        assert!(extracted.iter().any(|(n, _)| n == "Alpha.ttf"));
        assert!(extracted.iter().any(|(n, _)| n == "Alpha (2).ttf"));
        let payloads: Vec<Vec<u8>> = extracted.into_iter().map(|(_, b)| b).collect();
        assert!(payloads.contains(&bytes_a));
        assert!(payloads.contains(&bytes_b));
    }
}
