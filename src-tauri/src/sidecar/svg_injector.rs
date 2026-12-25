use crate::db::Database;
use crate::ipc_types::{SvgInjectRequest, SvgInjectResult};
use crate::sidecar::runner::run_sidecar;
use std::path::{Path, PathBuf};

fn sanitize_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    cleaned.trim().trim_matches('.').to_string()
}

fn default_output_path(font_path: &Path, family_name: &str) -> PathBuf {
    let parent = font_path.parent().unwrap_or_else(|| Path::new("."));
    let sanitized_family = sanitize_stem(family_name);
    let stem = if !sanitized_family.is_empty() {
        sanitized_family
    } else {
        font_path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(sanitize_stem)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Font".to_string())
    };
    parent.join(format!("{stem}-Custom.otf"))
}

pub fn inject_svg_glyph(db: &Database, request: SvgInjectRequest) -> Result<SvgInjectResult, String> {
    let font = db
        .get_font_by_id(&request.font_id)?
        .ok_or_else(|| format!("Font not found: {}", request.font_id))?;

    let svg_path = Path::new(request.svg_path.trim());
    if !svg_path.is_file() {
        return Err(format!("SVG file does not exist: {}", request.svg_path));
    }

    let unicode_hex = request.unicode_hex.trim();
    if unicode_hex.is_empty() {
        return Err("Unicode hex codepoint cannot be empty.".to_string());
    }

    let output_path = request
        .output_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_output_path(Path::new(&font.file_path), &font.family_name));

    let output_str = output_path.to_string_lossy().into_owned();
    let svg_str = svg_path.to_string_lossy().into_owned();
    let width_str = request.glyph_width.map(|w| w.to_string());

    let mut args = vec![
        "inject-svg",
        "--font",
        font.file_path.as_str(),
        "--codepoint",
        unicode_hex,
        "--svg",
        svg_str.as_str(),
        "--output",
        output_str.as_str(),
    ];
    if let Some(ref w) = width_str {
        args.push("--width");
        args.push(w.as_str());
    }

    let val = run_sidecar(&args)?;
    let out = val
        .get("output")
        .and_then(|v| v.as_str())
        .unwrap_or(&output_str)
        .to_string();
    let cp_hex = val
        .get("codepointHex")
        .and_then(|v| v.as_str())
        .unwrap_or(unicode_hex)
        .to_string();
    let message = val
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("SVG glyph injected successfully.")
        .to_string();

    Ok(SvgInjectResult {
        ok: true,
        output_path: out,
        codepoint_hex: cp_hex,
        message,
    })
}
