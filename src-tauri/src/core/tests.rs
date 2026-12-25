use crate::core::clean_slate::execute_clean_slate;
use crate::core::sandbox::{
    add_fonts_to_sandbox, commit_sandbox_session, discard_sandbox_session, start_sandbox_session,
    toggle_sandbox_keep,
};
use crate::core::win32_fonts::mock::MockFontManager;
use crate::db::queries::{compute_font_id, compute_relative_dir};
use crate::db::Database;
use crate::ipc_types::{ActivationScope, FontCategory, FontFilterQuery};
use crate::parser::ParsedFont;

fn make_parsed_font(file_path: &str, family: &str, file_name: &str) -> ParsedFont {
    ParsedFont {
        file_path: file_path.to_string(),
        face_index: 0,
        file_name: file_name.to_string(),
        file_ext: "ttf".to_string(),
        file_size: 4096,
        file_mtime: 1_700_000_000,
        family_name: family.to_string(),
        subfamily_name: "Regular".to_string(),
        full_name: format!("{family} Regular"),
        postscript_name: format!("{}-Regular", family.replace(' ', "")),
        weight: 400,
        width: 5,
        is_italic: false,
        is_variable: false,
        is_monospaced: false,
        glyph_count: 500,
        variable_axes: Vec::new(),
        opentype_features: vec!["liga".to_string(), "kern".to_string()],
        supports_ru: true,
        supports_ua: false,
        supports_heb: false,
        has_niqqud: false,
        supports_yid: false,
        supports_latin: true,
        category: FontCategory::SansSerif,
        classification_tier: 1,
        classification_confidence: 0.85,
    }
}

#[test]
fn test_sqlite_wal_mode_enabled() {
    let temp = tempfile::TempDir::new().expect("tempdir creation failed");
    let db_path = temp.path().join("fontura_wal_test.db");
    let db = Database::open(&db_path).expect("database open failed");
    let mode = db.journal_mode().expect("journal_mode query failed");
    assert_eq!(mode.to_ascii_lowercase(), "wal");
}

#[test]
fn test_clean_slate_preserves_pinned_and_system() {
    let db = Database::open_in_memory().expect("in-memory db open failed");
    let folder = db
        .upsert_watched_folder("D:\\FontArchive")
        .expect("upsert watched folder failed");

    let normal_path = "D:\\FontArchive\\2024\\Normal.ttf";
    let pinned_path = "D:\\FontArchive\\2024\\Pinned.ttf";
    let system_path = "C:\\Windows\\Fonts\\arial.ttf";

    let parsed = vec![
        make_parsed_font(normal_path, "Normal Sans", "Normal.ttf"),
        make_parsed_font(pinned_path, "Pinned Sans", "Pinned.ttf"),
        make_parsed_font(system_path, "Arial", "arial.ttf"),
    ];
    let live = vec![
        normal_path.to_string(),
        pinned_path.to_string(),
        system_path.to_string(),
    ];

    db.upsert_parsed_fonts(&folder.id, &folder.path, &parsed, &live, "local")
        .expect("upsert fonts failed");

    let normal_id = compute_font_id(normal_path, 0);
    let pinned_id = compute_font_id(pinned_path, 0);
    let system_id = compute_font_id(system_path, 0);

    db.set_font_active_flags(
        &[normal_id.clone(), pinned_id.clone(), system_id.clone()],
        true,
    )
    .expect("set active flags failed");
    db.set_font_pinned(&pinned_id, true)
        .expect("set pinned failed");

    let mock = MockFontManager::new();
    let res = execute_clean_slate(&db, &mock, ActivationScope::Session)
        .expect("clean slate failed");

    assert_eq!(res.deactivated_count, 1);
    assert_eq!(res.preserved_pinned_count, 1);
    assert_eq!(res.preserved_system_count, 1);
    assert!(res.broadcast_sent);
    assert_eq!(mock.broadcast_count(), 1);
    assert_eq!(mock.deactivated_paths(), vec![normal_path.to_string()]);

    let normal_after = db.get_font_by_id(&normal_id).unwrap().unwrap();
    let pinned_after = db.get_font_by_id(&pinned_id).unwrap().unwrap();
    let system_after = db.get_font_by_id(&system_id).unwrap().unwrap();
    assert!(!normal_after.is_active);
    assert!(pinned_after.is_active);
    assert!(pinned_after.is_pinned);
    assert!(system_after.is_active);
    assert!(system_after.is_system);
}

#[test]
fn test_sandbox_commit_and_discard_lifecycle() {
    let db = Database::open_in_memory().expect("in-memory db open failed");
    let folder = db
        .upsert_watched_folder("D:\\Fonts")
        .expect("upsert watched folder failed");

    let p_prev = "D:\\Fonts\\PrevActive.ttf";
    let p_kept = "D:\\Fonts\\KeepMe.ttf";
    let p_drop = "D:\\Fonts\\DropMe.ttf";
    let p_pin = "D:\\Fonts\\PinnedTrial.ttf";
    let p_disc = "D:\\Fonts\\DiscardTrial.ttf";

    let parsed = vec![
        make_parsed_font(p_prev, "PrevActive", "PrevActive.ttf"),
        make_parsed_font(p_kept, "KeepMe", "KeepMe.ttf"),
        make_parsed_font(p_drop, "DropMe", "DropMe.ttf"),
        make_parsed_font(p_pin, "PinnedTrial", "PinnedTrial.ttf"),
        make_parsed_font(p_disc, "DiscardTrial", "DiscardTrial.ttf"),
    ];
    let live: Vec<String> = parsed.iter().map(|f| f.file_path.clone()).collect();
    db.upsert_parsed_fonts(&folder.id, &folder.path, &parsed, &live, "local")
        .expect("upsert fonts failed");

    let id_prev = compute_font_id(p_prev, 0);
    let id_kept = compute_font_id(p_kept, 0);
    let id_drop = compute_font_id(p_drop, 0);
    let id_pin = compute_font_id(p_pin, 0);
    let id_disc = compute_font_id(p_disc, 0);

    // Pre-existing active font and pinned font.
    db.set_font_active_flags(&[id_prev.clone()], true)
        .expect("activate prev font failed");
    db.set_font_pinned(&id_pin, true)
        .expect("pin font failed");

    let mock = MockFontManager::new();

    // Start commit session with PrevActive, KeepMe, DropMe.
    let session = start_sandbox_session(
        &db,
        &mock,
        ActivationScope::Session,
        "Client Pitch",
        &[id_prev.clone(), id_kept.clone(), id_drop.clone()],
    )
    .expect("start sandbox failed");
    assert!(session.is_active);
    assert_eq!(mock.activated_paths().len(), 2); // KeepMe + DropMe only

    // Add PinnedTrial and re-add KeepMe (must not overwrite was_previously_active).
    let session = add_fonts_to_sandbox(
        &db,
        &mock,
        ActivationScope::Session,
        &session.id,
        &[id_pin.clone(), id_kept.clone()],
    )
    .expect("add fonts to sandbox failed");
    assert_eq!(session.font_ids.len(), 4);

    // Mark only KeepMe as kept.
    let session = toggle_sandbox_keep(&db, &session.id, &id_kept, true)
        .expect("toggle sandbox keep failed");
    assert_eq!(session.kept_font_ids, vec![id_kept.clone()]);

    let commit_res = commit_sandbox_session(
        &db,
        &mock,
        ActivationScope::Session,
        &session.id,
        "Pitch Approved",
        None,
    )
    .expect("commit sandbox failed");
    assert_eq!(commit_res.target_collection_name, "Pitch Approved");
    assert_eq!(commit_res.committed_count, 1);
    assert_eq!(commit_res.deactivated_count, 1); // Only DropMe
    assert!(commit_res.broadcast_sent);

    assert!(db.get_font_by_id(&id_prev).unwrap().unwrap().is_active);
    assert!(db.get_font_by_id(&id_kept).unwrap().unwrap().is_active);
    assert!(!db.get_font_by_id(&id_drop).unwrap().unwrap().is_active);
    assert!(db.get_font_by_id(&id_pin).unwrap().unwrap().is_active);
    assert!(!db.get_sandbox_session(&session.id).unwrap().unwrap().is_active);

    let col_paths = db
        .get_collection_font_paths(&commit_res.target_collection_id)
        .expect("get collection paths failed");
    assert_eq!(col_paths, vec![p_kept.to_string()]);

    // Start discard session with PrevActive (already active) and DiscardTrial (inactive).
    let discard_session = start_sandbox_session(
        &db,
        &mock,
        ActivationScope::Session,
        "Scratch Test",
        &[id_prev.clone(), id_disc.clone()],
    )
    .expect("start discard sandbox failed");

    let discard_res =
        discard_sandbox_session(&db, &mock, ActivationScope::Session, &discard_session.id)
            .expect("discard sandbox failed");
    assert_eq!(discard_res.succeeded_ids, vec![id_disc.clone()]);
    assert!(discard_res.broadcast_sent);

    assert!(db.get_font_by_id(&id_prev).unwrap().unwrap().is_active);
    assert!(!db.get_font_by_id(&id_disc).unwrap().unwrap().is_active);
    assert!(
        !db.get_sandbox_session(&discard_session.id)
            .unwrap()
            .unwrap()
            .is_active
    );
}

#[test]
fn test_folder_tree_preserves_year_subdirs() {
    assert_eq!(
        compute_relative_dir("D:\\MyFonts", "D:\\MyFonts\\2023\\Grotesque\\Inter.ttf"),
        "2023/Grotesque"
    );
    assert_eq!(
        compute_relative_dir("D:\\MyFonts\\", "D:\\MyFonts\\Root.ttf"),
        ""
    );

    let db = Database::open_in_memory().expect("in-memory db open failed");
    let folder = db
        .upsert_watched_folder("D:\\MyFonts")
        .expect("upsert watched folder failed");

    let parsed = vec![
        make_parsed_font("D:\\MyFonts\\Root.ttf", "RootFont", "Root.ttf"),
        make_parsed_font(
            "D:\\MyFonts\\2021\\Serif\\Baskerville.ttf",
            "Baskerville",
            "Baskerville.ttf",
        ),
        make_parsed_font(
            "D:\\MyFonts\\2022\\Grotesque\\Neue.ttf",
            "Neue",
            "Neue.ttf",
        ),
        make_parsed_font(
            "D:\\MyFonts\\2022\\Display\\Poster.ttf",
            "Poster",
            "Poster.ttf",
        ),
        make_parsed_font(
            "D:\\MyFonts\\2024_clients\\Brand\\Acme.ttf",
            "Acme",
            "Acme.ttf",
        ),
    ];
    let live: Vec<String> = parsed.iter().map(|f| f.file_path.clone()).collect();
    db.upsert_parsed_fonts(&folder.id, &folder.path, &parsed, &live, "local")
        .expect("upsert fonts failed");

    let tree = db.get_watched_folder_tree().expect("folder tree failed");
    assert_eq!(tree.len(), 1);
    let root_node = &tree[0];
    assert_eq!(root_node.font_count, 5);
    assert_eq!(root_node.subdirs.len(), 3);

    assert_eq!(root_node.subdirs[0].name, "2021");
    assert_eq!(root_node.subdirs[0].relative_dir, "2021");
    assert_eq!(root_node.subdirs[0].font_count, 1);
    assert_eq!(root_node.subdirs[0].children[0].name, "Serif");
    assert_eq!(root_node.subdirs[0].children[0].relative_dir, "2021/Serif");

    assert_eq!(root_node.subdirs[1].name, "2022");
    assert_eq!(root_node.subdirs[1].font_count, 2);
    assert_eq!(root_node.subdirs[1].children.len(), 2);
    assert_eq!(root_node.subdirs[1].children[0].name, "Display");
    assert_eq!(root_node.subdirs[1].children[1].name, "Grotesque");

    assert_eq!(root_node.subdirs[2].name, "2024_clients");
    assert_eq!(root_node.subdirs[2].font_count, 1);

    // Recursive prefix match on "2022" returns both Display and Grotesque fonts.
    let q_2022 = FontFilterQuery {
        folder_id: Some(folder.id.clone()),
        relative_dir: Some("2022".to_string()),
        ..Default::default()
    };
    let rows_2022 = db.query_fonts(&q_2022).expect("query 2022 failed");
    assert_eq!(rows_2022.len(), 2);

    // Underscore in folder name must match literally (not as SQL LIKE wildcard).
    let q_underscore = FontFilterQuery {
        folder_id: Some(folder.id.clone()),
        relative_dir: Some("2024Xclients".to_string()),
        ..Default::default()
    };
    let rows_none = db.query_fonts(&q_underscore).expect("query underscore failed");
    assert!(rows_none.is_empty());
}

#[cfg(windows)]
#[test]
fn test_live_win32_activation_and_wm_fontchange() {
    use crate::core::win32_fonts::{FontActivator, Win32FontManager};
    use std::path::PathBuf;

    let fonts_dir = PathBuf::from("C:\\Windows\\Fonts");
    let arial = fonts_dir.join("arial.ttf");
    let source = if arial.exists() {
        arial
    } else {
        std::fs::read_dir(&fonts_dir)
            .expect("failed to read C:\\Windows\\Fonts")
            .filter_map(|e| e.ok().map(|entry| entry.path()))
            .find(|p| {
                p.extension()
                    .and_then(|ext| ext.to_str())
                    .map(|ext| ext.eq_ignore_ascii_case("ttf"))
                    .unwrap_or(false)
            })
            .expect("no .ttf file found in C:\\Windows\\Fonts")
    };

    let temp = tempfile::TempDir::new().expect("tempdir failed");
    let copy_path = temp.path().join("fontura_live_test.ttf");
    std::fs::copy(&source, &copy_path).expect("failed to copy test font");
    let copy_str = copy_path.to_string_lossy().to_string();
    let items = vec![("live-test-id".to_string(), copy_str)];

    let manager = Win32FontManager::new();

    // Session scope: AddFontResourceW + WM_FONTCHANGE broadcast
    let act_session = manager.activate_batch(&items, ActivationScope::Session);
    assert_eq!(act_session.succeeded_ids.len(), 1);
    assert!(act_session.failed.is_empty());
    assert!(act_session.broadcast_sent);

    let deact_session = manager.deactivate_batch(&items, ActivationScope::Session);
    assert_eq!(deact_session.succeeded_ids.len(), 1);
    assert!(deact_session.failed.is_empty());
    assert!(deact_session.broadcast_sent);

    // Private scope: AddFontResourceExW(FR_PRIVATE) / RemoveFontResourceExW(FR_PRIVATE)
    let act_private = manager.activate_batch(&items, ActivationScope::Private);
    assert_eq!(act_private.succeeded_ids.len(), 1);
    assert!(act_private.failed.is_empty());
    assert!(!act_private.broadcast_sent);

    let deact_private = manager.deactivate_batch(&items, ActivationScope::Private);
    assert_eq!(deact_private.succeeded_ids.len(), 1);
    assert!(deact_private.failed.is_empty());
    assert!(!deact_private.broadcast_sent);
}
