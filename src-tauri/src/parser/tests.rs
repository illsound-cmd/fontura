use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use tempfile::TempDir;

use crate::ipc_types::FontCategory;
use crate::parser::onnx_hook::{needs_visual_classification, RENDER_SPECIMEN_TEXT};
use crate::parser::{extract_glyph_page, parse_font_file, scan_directory};

#[test]
fn test_corrupted_and_empty_fonts_never_panic() {
    let dir = TempDir::new().expect("tempdir");

    let empty_path = dir.path().join("empty.ttf");
    fs::write(&empty_path, b"").expect("write empty");

    let garbage_path = dir.path().join("garbage.otf");
    fs::write(&garbage_path, b"not a valid font file \x00\xff\xfe\x80").expect("write garbage");

    let truncated_path = dir.path().join("truncated.ttf");
    fs::write(&truncated_path, [0x00u8, 0x01, 0x00, 0x00, 0x00, 0x0A]).expect("write truncated");

    let bad_ttc_path = dir.path().join("bad.ttc");
    fs::write(&bad_ttc_path, b"ttcf\x00\x01\x00\x00\xff\xff\xff\xff").expect("write bad ttc");

    let missing_path = dir.path().join("does_not_exist.ttf");

    assert!(parse_font_file(&empty_path).is_err());
    assert!(parse_font_file(&garbage_path).is_err());
    assert!(parse_font_file(&truncated_path).is_err());
    assert!(parse_font_file(&bad_ttc_path).is_err());
    assert!(parse_font_file(&missing_path).is_err());

    assert!(extract_glyph_page(&empty_path, 0, "id", "all", 0, 50).is_err());
    assert!(extract_glyph_page(&garbage_path, 0, "id", "all", 0, 50).is_err());
    assert!(extract_glyph_page(&truncated_path, 0, "id", "all", 0, 50).is_err());
    assert!(extract_glyph_page(&missing_path, 0, "id", "all", 0, 50).is_err());

    let (parsed, live_paths, report) = scan_directory(dir.path(), &HashMap::new());
    assert!(parsed.is_empty());
    assert_eq!(live_paths.len(), 4);
    assert_eq!(report.scanned_files, 4);
    assert_eq!(report.indexed_faces, 0);
    assert_eq!(report.skipped_unchanged, 0);
    assert_eq!(report.failed_files, 4);
    assert_eq!(report.errors.len(), 4);

    // Verify metadata caching skips unchanged files while keeping them in live_paths.
    let meta = fs::metadata(&garbage_path).expect("metadata");
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let mut existing = HashMap::new();
    existing.insert(
        (garbage_path.to_string_lossy().into_owned(), 0u32),
        (meta.len(), mtime),
    );
    let (_, live_paths_cached, report_cached) = scan_directory(dir.path(), &existing);
    assert_eq!(live_paths_cached.len(), 4);
    assert_eq!(report_cached.skipped_unchanged, 1);
    assert_eq!(report_cached.failed_files, 3);

    assert_eq!(RENDER_SPECIMEN_TEXT, "HgA");
    assert!(needs_visual_classification(FontCategory::Unknown, 0.0));
    assert!(needs_visual_classification(FontCategory::Serif, 0.50));
    assert!(!needs_visual_classification(FontCategory::Serif, 0.90));
}

#[cfg(windows)]
#[test]
fn test_parse_windows_system_fonts() {
    let fonts_dir = Path::new(r"C:\Windows\Fonts");

    let arial = fonts_dir.join("arial.ttf");
    if arial.exists() {
        let faces = parse_font_file(&arial).expect("arial.ttf should parse");
        assert!(!faces.is_empty());
        assert!(!faces[0].family_name.is_empty());
        assert!(faces[0].glyph_count > 0);
        assert!(faces[0].supports_latin);

        let page = extract_glyph_page(&arial, 0, "arial-id", "latin", 0, 50)
            .expect("glyph extraction should succeed for arial.ttf");
        assert!(page.total_glyphs >= 26);
        assert!(!page.glyphs.is_empty());
    }

    let cour = fonts_dir.join("cour.ttf");
    if cour.exists() {
        let faces = parse_font_file(&cour).expect("cour.ttf should parse");
        assert!(!faces.is_empty());
        assert_eq!(faces[0].category, FontCategory::Monospace);
    }

    let times = fonts_dir.join("times.ttf");
    if times.exists() {
        let faces = parse_font_file(&times).expect("times.ttf should parse");
        assert!(!faces.is_empty());
        assert!(faces[0].supports_latin);
        assert!(faces[0].glyph_count > 0);
    }
}

#[test]
fn test_cmap_fixture_dir_when_provided() {
    let Ok(fixture_dir) = std::env::var("FONTURA_FIXTURE_DIR") else {
        return;
    };
    if fixture_dir.trim().is_empty() {
        return;
    }
    let dir = Path::new(&fixture_dir);

    let ru_only = parse_font_file(&dir.join("test_ru_only.ttf"))
        .expect("test_ru_only.ttf should parse");
    assert!(!ru_only.is_empty());
    let f = &ru_only[0];
    assert!(f.supports_ru, "expected supports_ru on test_ru_only.ttf");
    assert!(!f.supports_ua, "expected !supports_ua on test_ru_only.ttf");
    assert!(!f.supports_heb, "expected !supports_heb on test_ru_only.ttf");
    assert!(!f.has_niqqud, "expected !has_niqqud on test_ru_only.ttf");
    assert!(!f.supports_yid, "expected !supports_yid on test_ru_only.ttf");

    let ua = parse_font_file(&dir.join("test_ua.ttf")).expect("test_ua.ttf should parse");
    assert!(!ua.is_empty());
    let f = &ua[0];
    assert!(f.supports_ua, "expected supports_ua on test_ua.ttf");
    assert!(!f.supports_heb, "expected !supports_heb on test_ua.ttf");
    assert!(!f.has_niqqud, "expected !has_niqqud on test_ua.ttf");
    assert!(!f.supports_yid, "expected !supports_yid on test_ua.ttf");

    let heb_plain = parse_font_file(&dir.join("test_heb_plain.ttf"))
        .expect("test_heb_plain.ttf should parse");
    assert!(!heb_plain.is_empty());
    let f = &heb_plain[0];
    assert!(f.supports_heb, "expected supports_heb on test_heb_plain.ttf");
    assert!(!f.has_niqqud, "expected !has_niqqud on test_heb_plain.ttf");
    assert!(!f.supports_yid, "expected !supports_yid on test_heb_plain.ttf");
    assert!(!f.supports_ru, "expected !supports_ru on test_heb_plain.ttf");
    assert!(!f.supports_ua, "expected !supports_ua on test_heb_plain.ttf");

    let heb_full_path = dir.join("test_heb_niqqud_yid.ttf");
    let heb_full = parse_font_file(&heb_full_path)
        .expect("test_heb_niqqud_yid.ttf should parse");
    assert!(!heb_full.is_empty());
    let f = &heb_full[0];
    assert!(
        f.supports_heb,
        "expected supports_heb on test_heb_niqqud_yid.ttf"
    );
    assert!(
        f.has_niqqud,
        "expected has_niqqud on test_heb_niqqud_yid.ttf"
    );
    assert!(
        f.supports_yid,
        "expected supports_yid on test_heb_niqqud_yid.ttf"
    );
    assert!(
        !f.supports_ru,
        "expected !supports_ru on test_heb_niqqud_yid.ttf"
    );
    assert!(
        !f.supports_ua,
        "expected !supports_ua on test_heb_niqqud_yid.ttf"
    );

    let page = extract_glyph_page(&heb_full_path, 0, "heb-yid", "hebrew", 0, 100)
        .expect("hebrew glyph page should succeed");
    assert!(page.total_glyphs >= 35);
    assert!(!page.glyphs.is_empty());
}
