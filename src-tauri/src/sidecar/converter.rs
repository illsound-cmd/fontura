use crate::db::queries::normalize_path_key;
use crate::db::Database;
use crate::ipc_types::{ConvertRequest, ConvertResult, ConvertedFile};
use crate::sidecar::runner::run_sidecar;
use std::path::{Path, PathBuf};

fn normalize_format(raw: &str) -> Result<String, String> {
    let fmt = raw.trim().trim_start_matches('.').to_ascii_lowercase();
    match fmt.as_str() {
        "otf" | "ttf" | "woff" | "woff2" => Ok(fmt),
        _ => Err(format!(
            "Unsupported target format '{raw}'. Expected one of: otf, ttf, woff, woff2."
        )),
    }
}

fn build_output_path(output_dir: &Path, source_path: &str, format: &str) -> PathBuf {
    let src = Path::new(source_path);
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("converted");
    let candidate = output_dir.join(format!("{stem}.{format}"));
    if normalize_path_key(&candidate.to_string_lossy()) == normalize_path_key(source_path) {
        output_dir.join(format!("{stem}-converted.{format}"))
    } else {
        candidate
    }
}

pub fn convert_fonts(db: &Database, request: ConvertRequest) -> Result<ConvertResult, String> {
    let format = normalize_format(&request.target_format)?;
    let out_dir_str = request.output_dir.trim();
    if out_dir_str.is_empty() {
        return Err("Output directory cannot be empty.".to_string());
    }
    let output_dir = PathBuf::from(out_dir_str);
    std::fs::create_dir_all(&output_dir)
        .map_err(|e| format!("Failed to create output directory '{out_dir_str}': {e}"))?;

    let mut files = Vec::with_capacity(request.font_ids.len());
    let mut succeeded = 0usize;
    let mut failed = 0usize;

    for font_id in &request.font_ids {
        let font = match db.get_font_by_id(font_id) {
            Ok(Some(f)) => f,
            Ok(None) => {
                failed += 1;
                files.push(ConvertedFile {
                    font_id: font_id.clone(),
                    source_path: String::new(),
                    output_path: String::new(),
                    format: format.clone(),
                    ok: false,
                    error: Some("Font not found in library.".to_string()),
                });
                continue;
            }
            Err(err) => {
                failed += 1;
                files.push(ConvertedFile {
                    font_id: font_id.clone(),
                    source_path: String::new(),
                    output_path: String::new(),
                    format: format.clone(),
                    ok: false,
                    error: Some(err),
                });
                continue;
            }
        };

        let out_path = build_output_path(&output_dir, &font.file_path, &format);
        let out_str = out_path.to_string_lossy().into_owned();

        match run_sidecar(&[
            "convert",
            "--input",
            &font.file_path,
            "--format",
            &format,
            "--output",
            &out_str,
        ]) {
            Ok(val) => {
                let actual_out = val
                    .get("output")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&out_str)
                    .to_string();
                succeeded += 1;
                files.push(ConvertedFile {
                    font_id: font.id,
                    source_path: font.file_path,
                    output_path: actual_out,
                    format: format.clone(),
                    ok: true,
                    error: None,
                });
            }
            Err(err) => {
                failed += 1;
                files.push(ConvertedFile {
                    font_id: font.id,
                    source_path: font.file_path,
                    output_path: out_str,
                    format: format.clone(),
                    ok: false,
                    error: Some(err),
                });
            }
        }
    }

    Ok(ConvertResult {
        total: files.len(),
        succeeded,
        failed,
        files,
    })
}
