use rusqlite::Connection;

pub fn initialize(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS watched_folders (
            id TEXT PRIMARY KEY,
            path TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            last_scanned_at TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS fonts (
            id TEXT PRIMARY KEY,
            file_path TEXT NOT NULL,
            face_index INTEGER NOT NULL DEFAULT 0,
            folder_id TEXT NOT NULL REFERENCES watched_folders(id) ON DELETE CASCADE,
            relative_dir TEXT NOT NULL DEFAULT '',
            file_name TEXT NOT NULL,
            file_ext TEXT NOT NULL,
            file_size INTEGER NOT NULL DEFAULT 0,
            file_mtime INTEGER NOT NULL DEFAULT 0,
            family_name TEXT NOT NULL,
            subfamily_name TEXT NOT NULL,
            full_name TEXT NOT NULL,
            postscript_name TEXT NOT NULL,
            weight INTEGER NOT NULL DEFAULT 400,
            width INTEGER NOT NULL DEFAULT 5,
            is_italic INTEGER NOT NULL DEFAULT 0,
            is_variable INTEGER NOT NULL DEFAULT 0,
            is_monospaced INTEGER NOT NULL DEFAULT 0,
            glyph_count INTEGER NOT NULL DEFAULT 0,
            variable_axes_json TEXT NOT NULL DEFAULT '[]',
            opentype_features_json TEXT NOT NULL DEFAULT '[]',
            supports_ru INTEGER NOT NULL DEFAULT 0,
            supports_ua INTEGER NOT NULL DEFAULT 0,
            supports_heb INTEGER NOT NULL DEFAULT 0,
            has_niqqud INTEGER NOT NULL DEFAULT 0,
            supports_yid INTEGER NOT NULL DEFAULT 0,
            supports_latin INTEGER NOT NULL DEFAULT 0,
            category TEXT NOT NULL DEFAULT 'Unknown',
            classification_tier INTEGER NOT NULL DEFAULT 1,
            classification_confidence REAL NOT NULL DEFAULT 0.0,
            is_active INTEGER NOT NULL DEFAULT 0,
            is_pinned INTEGER NOT NULL DEFAULT 0,
            is_system INTEGER NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'local',
            UNIQUE(file_path, face_index)
        );

        CREATE INDEX IF NOT EXISTS idx_fonts_family_name ON fonts(family_name COLLATE NOCASE);
        CREATE INDEX IF NOT EXISTS idx_fonts_folder_id ON fonts(folder_id);
        CREATE INDEX IF NOT EXISTS idx_fonts_relative_dir ON fonts(relative_dir);
        CREATE INDEX IF NOT EXISTS idx_fonts_is_active ON fonts(is_active);
        CREATE INDEX IF NOT EXISTS idx_fonts_is_pinned ON fonts(is_pinned);
        CREATE INDEX IF NOT EXISTS idx_fonts_category ON fonts(category);
        CREATE INDEX IF NOT EXISTS idx_fonts_supports_ru ON fonts(supports_ru);
        CREATE INDEX IF NOT EXISTS idx_fonts_supports_ua ON fonts(supports_ua);
        CREATE INDEX IF NOT EXISTS idx_fonts_supports_heb ON fonts(supports_heb);
        CREATE INDEX IF NOT EXISTS idx_fonts_supports_yid ON fonts(supports_yid);
        CREATE INDEX IF NOT EXISTS idx_fonts_file_path ON fonts(file_path);

        CREATE TABLE IF NOT EXISTS collections (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE COLLATE NOCASE,
            color TEXT NOT NULL DEFAULT '#EAEAEA',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS collection_fonts (
            collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
            font_id TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
            added_at TEXT NOT NULL,
            PRIMARY KEY (collection_id, font_id)
        );

        CREATE TABLE IF NOT EXISTS sandbox_sessions (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            closed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS sandbox_fonts (
            session_id TEXT NOT NULL REFERENCES sandbox_sessions(id) ON DELETE CASCADE,
            font_id TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
            is_kept INTEGER NOT NULL DEFAULT 0,
            was_previously_active INTEGER NOT NULL DEFAULT 0,
            added_at TEXT NOT NULL,
            PRIMARY KEY (session_id, font_id)
        );

        CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE COLLATE NOCASE
        );

        CREATE TABLE IF NOT EXISTS font_tags (
            font_id TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
            tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (font_id, tag_id)
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );",
    )
    .map_err(|e| format!("Failed to initialize database schema: {e}"))
}
