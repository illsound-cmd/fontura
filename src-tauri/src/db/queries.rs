use super::Database;
use crate::core::win32_fonts::is_windows_system_font;
use crate::ipc_types::{
    ActivationScope, AppSettings, CollectionRecord, FolderTreeNode, FontCategory, FontFilterQuery,
    FontRecord, LibraryStats, SandboxSession, VariableAxis, WatchedFolderNode,
};
use crate::parser::ParsedFont;
use chrono::Utc;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::path::Path;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct WatchedFolderRow {
    pub id: String,
    pub path: String,
    pub name: String,
    pub last_scanned_at: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SandboxFontEntry {
    pub font_id: String,
    pub file_path: String,
    pub is_kept: bool,
    pub was_previously_active: bool,
    pub is_pinned: bool,
    pub is_system: bool,
}

fn strip_verbatim_prefix(path: &str) -> &str {
    if let Some(rest) = path.strip_prefix("\\\\?\\") {
        rest
    } else if let Some(rest) = path.strip_prefix("//?/") {
        rest
    } else {
        path
    }
}

pub fn normalize_path_key(path: &str) -> String {
    let trimmed = strip_verbatim_prefix(path.trim()).replace('\\', "/");
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() && trimmed.starts_with('/') {
        "/".to_string()
    } else if stripped.len() == 2 && stripped.as_bytes()[1] == b':' {
        format!("{}/", stripped.to_ascii_lowercase())
    } else {
        stripped.to_ascii_lowercase()
    }
}

pub fn compute_font_id(file_path: &str, face_index: u32) -> String {
    let normalized = normalize_path_key(file_path);
    let input = format!("{normalized}#{face_index}");
    sha256_hex_32(input.as_bytes())
}

pub fn compute_folder_id(folder_path: &str) -> String {
    let normalized = normalize_path_key(folder_path);
    let input = format!("folder#{normalized}");
    sha256_hex_32(input.as_bytes())
}

fn sha256_hex_32(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(32);
    for b in &digest[..16] {
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

pub fn clean_folder_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed == "/" || trimmed == "\\" {
        return trimmed.to_string();
    }
    let bytes = trimmed.as_bytes();
    // Preserve Windows drive root such as "C:\" or "C:/".
    if bytes.len() == 3 && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/') {
        return trimmed.to_string();
    }
    trimmed.trim_end_matches(['/', '\\']).to_string()
}

pub fn compute_relative_dir(root: &str, file_path: &str) -> String {
    let norm_root = strip_verbatim_prefix(root.trim()).replace('\\', "/");
    let root_segs: Vec<&str> = norm_root.split('/').filter(|s| !s.is_empty()).collect();

    let norm_file = strip_verbatim_prefix(file_path.trim()).replace('\\', "/");
    let mut file_segs: Vec<&str> = norm_file.split('/').filter(|s| !s.is_empty()).collect();

    if file_segs.pop().is_none() {
        return String::new();
    }

    if file_segs.len() < root_segs.len() {
        return String::new();
    }

    let matches_prefix = root_segs
        .iter()
        .zip(file_segs.iter())
        .all(|(r, f)| r.eq_ignore_ascii_case(f));

    if matches_prefix {
        file_segs[root_segs.len()..].join("/")
    } else {
        let parent = Path::new(file_path)
            .parent()
            .unwrap_or_else(|| Path::new(""));
        parent
            .strip_prefix(Path::new(root))
            .ok()
            .map(|rel| {
                rel.to_string_lossy()
                    .replace('\\', "/")
                    .trim_matches('/')
                    .to_string()
            })
            .unwrap_or_default()
    }
}

fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn folder_display_name(path: &str) -> String {
    let cleaned = clean_folder_path(path);
    let norm = cleaned.replace('\\', "/");
    norm.split('/')
        .rev()
        .find(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or(cleaned)
}

#[derive(Default)]
struct TreeAccumulator {
    direct_count: usize,
    children: BTreeMap<String, (String, TreeAccumulator)>,
}

impl TreeAccumulator {
    fn insert(&mut self, segments: &[&str], count: usize) {
        if let Some((first, rest)) = segments.split_first() {
            let key = first.to_ascii_lowercase();
            let entry = self
                .children
                .entry(key)
                .or_insert_with(|| ((*first).to_string(), TreeAccumulator::default()));
            if rest.is_empty() {
                entry.1.direct_count += count;
            } else {
                entry.1.insert(rest, count);
            }
        }
    }

    fn into_nodes(self, prefix: &str) -> (usize, Vec<FolderTreeNode>) {
        let mut total = self.direct_count;
        let mut nodes = Vec::with_capacity(self.children.len());
        for (_key, (name, child_acc)) in self.children {
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            let (child_total, grandchildren) = child_acc.into_nodes(&rel);
            total += child_total;
            nodes.push(FolderTreeNode {
                relative_dir: rel,
                name,
                font_count: child_total,
                children: grandchildren,
            });
        }
        nodes.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        (total, nodes)
    }
}

fn build_folder_tree(dir_counts: &[(String, usize)]) -> (usize, Vec<FolderTreeNode>) {
    let mut root_acc = TreeAccumulator::default();
    for (rel_dir, count) in dir_counts {
        let trimmed = rel_dir.trim_matches(['/', '\\']);
        if trimmed.is_empty() {
            root_acc.direct_count += *count;
        } else {
            let segments: Vec<&str> = trimmed
                .split(['/', '\\'])
                .filter(|s| !s.is_empty())
                .collect();
            if segments.is_empty() {
                root_acc.direct_count += *count;
            } else {
                root_acc.insert(&segments, *count);
            }
        }
    }
    root_acc.into_nodes("")
}

fn map_font_row(
    row: &Row<'_>,
    collections_map: &HashMap<String, Vec<String>>,
    tags_map: &HashMap<String, Vec<String>>,
) -> rusqlite::Result<FontRecord> {
    let id: String = row.get(0)?;
    let axes_json: String = row.get(18)?;
    let features_json: String = row.get(19)?;
    let category_str: String = row.get(26)?;

    let variable_axes: Vec<VariableAxis> =
        serde_json::from_str(&axes_json).unwrap_or_default();
    let opentype_features: Vec<String> =
        serde_json::from_str(&features_json).unwrap_or_default();

    let weight_raw: i64 = row.get(12)?;
    let width_raw: i64 = row.get(13)?;
    let file_size_raw: i64 = row.get(7)?;
    let glyph_count_raw: i64 = row.get(17)?;
    let tier_raw: i64 = row.get(27)?;
    let confidence_raw: f64 = row.get(28)?;

    let collection_ids = collections_map.get(&id).cloned().unwrap_or_default();
    let tags = tags_map.get(&id).cloned().unwrap_or_default();

    Ok(FontRecord {
        id,
        file_path: row.get(1)?,
        face_index: row.get::<_, i64>(2)?.max(0) as u32,
        folder_id: row.get(3)?,
        relative_dir: row.get(4)?,
        file_name: row.get(5)?,
        file_ext: row.get(6)?,
        file_size: file_size_raw.max(0) as u64,
        family_name: row.get(8)?,
        subfamily_name: row.get(9)?,
        full_name: row.get(10)?,
        postscript_name: row.get(11)?,
        weight: weight_raw.clamp(0, u16::MAX as i64) as u16,
        width: width_raw.clamp(0, u16::MAX as i64) as u16,
        is_italic: row.get::<_, i64>(14)? != 0,
        is_variable: row.get::<_, i64>(15)? != 0,
        is_monospaced: row.get::<_, i64>(16)? != 0,
        glyph_count: glyph_count_raw.max(0) as u32,
        variable_axes,
        opentype_features,
        supports_ru: row.get::<_, i64>(20)? != 0,
        supports_ua: row.get::<_, i64>(21)? != 0,
        supports_heb: row.get::<_, i64>(22)? != 0,
        has_niqqud: row.get::<_, i64>(23)? != 0,
        supports_yid: row.get::<_, i64>(24)? != 0,
        supports_latin: row.get::<_, i64>(25)? != 0,
        category: FontCategory::from_db_str(&category_str),
        classification_tier: tier_raw.clamp(0, u8::MAX as i64) as u8,
        classification_confidence: confidence_raw as f32,
        is_active: row.get::<_, i64>(29)? != 0,
        is_pinned: row.get::<_, i64>(30)? != 0,
        is_system: row.get::<_, i64>(31)? != 0,
        source: row.get(32)?,
        collection_ids,
        tags,
    })
}

const FONT_SELECT_COLS: &str = "
    f.id, f.file_path, f.face_index, f.folder_id, f.relative_dir,
    f.file_name, f.file_ext, f.file_size, f.family_name, f.subfamily_name,
    f.full_name, f.postscript_name, f.weight, f.width, f.is_italic,
    f.is_variable, f.is_monospaced, f.glyph_count, f.variable_axes_json,
    f.opentype_features_json, f.supports_ru, f.supports_ua, f.supports_heb,
    f.has_niqqud, f.supports_yid, f.supports_latin, f.category,
    f.classification_tier, f.classification_confidence, f.is_active,
    f.is_pinned, f.is_system, f.source";

fn load_collection_ids_map(conn: &Connection) -> Result<HashMap<String, Vec<String>>, String> {
    let mut stmt = conn
        .prepare("SELECT font_id, collection_id FROM collection_fonts ORDER BY collection_id ASC")
        .map_err(|e| format!("Failed to prepare collection_fonts query: {e}"))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| format!("Failed to query collection_fonts: {e}"))?;
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for row in rows {
        let (font_id, col_id) = row.map_err(|e| format!("Failed to read collection_fonts row: {e}"))?;
        map.entry(font_id).or_default().push(col_id);
    }
    Ok(map)
}

fn load_tags_map(conn: &Connection) -> Result<HashMap<String, Vec<String>>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT ft.font_id, t.name
             FROM font_tags ft
             JOIN tags t ON t.id = ft.tag_id
             ORDER BY t.name COLLATE NOCASE ASC",
        )
        .map_err(|e| format!("Failed to prepare font_tags query: {e}"))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| format!("Failed to query font_tags: {e}"))?;
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for row in rows {
        let (font_id, tag) = row.map_err(|e| format!("Failed to read font_tags row: {e}"))?;
        map.entry(font_id).or_default().push(tag);
    }
    Ok(map)
}

fn build_sandbox_session(conn: &Connection, session_id: &str) -> Result<Option<SandboxSession>, String> {
    let header = conn
        .query_row(
            "SELECT id, name, is_active, created_at FROM sandbox_sessions WHERE id = ?1",
            params![session_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)? != 0,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|e| format!("Failed to fetch sandbox session {session_id}: {e}"))?;

    let Some((id, name, is_active, created_at)) = header else {
        return Ok(None);
    };

    let mut stmt = conn
        .prepare(
            "SELECT font_id, is_kept
             FROM sandbox_fonts
             WHERE session_id = ?1
             ORDER BY added_at ASC, font_id ASC",
        )
        .map_err(|e| format!("Failed to prepare sandbox_fonts query: {e}"))?;

    let rows = stmt
        .query_map(params![session_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
        })
        .map_err(|e| format!("Failed to query sandbox_fonts: {e}"))?;

    let mut font_ids = Vec::new();
    let mut kept_font_ids = Vec::new();
    for row in rows {
        let (fid, kept) = row.map_err(|e| format!("Failed to read sandbox_fonts row: {e}"))?;
        if kept {
            kept_font_ids.push(fid.clone());
        }
        font_ids.push(fid);
    }

    Ok(Some(SandboxSession {
        id,
        name,
        is_active,
        font_ids,
        kept_font_ids,
        created_at,
    }))
}

impl Database {
    pub fn upsert_watched_folder(&self, path: &str) -> Result<WatchedFolderRow, String> {
        let cleaned = clean_folder_path(path);
        let target_key = normalize_path_key(&cleaned);
        let conn = self.lock()?;

        // Check existing folders case-insensitively to avoid duplicate Windows paths.
        let mut stmt = conn
            .prepare("SELECT id, path, name, last_scanned_at FROM watched_folders")
            .map_err(|e| format!("Failed to list watched_folders: {e}"))?;
        let existing_rows = stmt
            .query_map([], |row| {
                Ok(WatchedFolderRow {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    name: row.get(2)?,
                    last_scanned_at: row.get(3)?,
                })
            })
            .map_err(|e| format!("Failed to read watched_folders: {e}"))?;

        for row in existing_rows {
            let folder = row.map_err(|e| format!("Failed to decode watched folder: {e}"))?;
            if normalize_path_key(&folder.path) == target_key {
                return Ok(folder);
            }
        }
        drop(stmt);

        let id = compute_folder_id(&cleaned);
        let name = folder_display_name(&cleaned);
        let now = Utc::now().to_rfc3339();

        conn.execute(
            "INSERT INTO watched_folders (id, path, name, last_scanned_at, created_at)
             VALUES (?1, ?2, ?3, NULL, ?4)",
            params![id, cleaned, name, now],
        )
        .map_err(|e| format!("Failed to insert watched folder '{cleaned}': {e}"))?;

        Ok(WatchedFolderRow {
            id,
            path: cleaned,
            name,
            last_scanned_at: None,
        })
    }

    pub fn list_watched_folders(&self) -> Result<Vec<WatchedFolderRow>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, path, name, last_scanned_at
                 FROM watched_folders
                 ORDER BY name COLLATE NOCASE ASC, path COLLATE NOCASE ASC",
            )
            .map_err(|e| format!("Failed to prepare watched_folders query: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WatchedFolderRow {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    name: row.get(2)?,
                    last_scanned_at: row.get(3)?,
                })
            })
            .map_err(|e| format!("Failed to query watched_folders: {e}"))?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("Failed to read watched_folders row: {e}"))?);
        }
        Ok(out)
    }

    /// Removes a watched folder and cascades removal of its fonts.
    /// Returns `(folder_path, active_non_system_font_items)` so the caller can unwatch and deactivate in Win32.
    pub fn remove_watched_folder(
        &self,
        folder_id: &str,
    ) -> Result<Option<(String, Vec<(String, String)>)>, String> {
        let mut conn = self.lock()?;
        let folder_path: Option<String> = conn
            .query_row(
                "SELECT path FROM watched_folders WHERE id = ?1",
                params![folder_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to query watched folder {folder_id}: {e}"))?;

        let Some(path) = folder_path else {
            return Ok(None);
        };

        let mut active_items = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, file_path
                     FROM fonts
                     WHERE folder_id = ?1 AND is_active = 1 AND is_system = 0",
                )
                .map_err(|e| format!("Failed to query active fonts for folder removal: {e}"))?;
            let rows = stmt
                .query_map(params![folder_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|e| format!("Failed to read active fonts for folder removal: {e}"))?;
            for row in rows {
                active_items.push(
                    row.map_err(|e| format!("Failed to decode active font row: {e}"))?,
                );
            }
        }

        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start transaction: {e}"))?;
        tx.execute(
            "DELETE FROM watched_folders WHERE id = ?1",
            params![folder_id],
        )
        .map_err(|e| format!("Failed to delete watched folder {folder_id}: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Failed to commit folder deletion: {e}"))?;

        Ok(Some((path, active_items)))
    }

    pub fn get_watched_folder_tree(&self) -> Result<Vec<WatchedFolderNode>, String> {
        let conn = self.lock()?;

        let mut folder_stmt = conn
            .prepare(
                "SELECT id, path, name, last_scanned_at
                 FROM watched_folders
                 ORDER BY name COLLATE NOCASE ASC, path COLLATE NOCASE ASC",
            )
            .map_err(|e| format!("Failed to prepare watched_folders query: {e}"))?;
        let folders: Vec<WatchedFolderRow> = folder_stmt
            .query_map([], |row| {
                Ok(WatchedFolderRow {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    name: row.get(2)?,
                    last_scanned_at: row.get(3)?,
                })
            })
            .map_err(|e| format!("Failed to execute watched_folders query: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to collect watched_folders rows: {e}"))?;
        drop(folder_stmt);

        let mut count_stmt = conn
            .prepare(
                "SELECT folder_id, relative_dir, COUNT(*)
                 FROM fonts
                 GROUP BY folder_id, relative_dir",
            )
            .map_err(|e| format!("Failed to prepare folder counts query: {e}"))?;
        let mut counts_by_folder: HashMap<String, Vec<(String, usize)>> = HashMap::new();
        let count_rows = count_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?.max(0) as usize,
                ))
            })
            .map_err(|e| format!("Failed to execute folder counts query: {e}"))?;
        for row in count_rows {
            let (folder_id, rel_dir, cnt) =
                row.map_err(|e| format!("Failed to read folder count row: {e}"))?;
            counts_by_folder
                .entry(folder_id)
                .or_default()
                .push((rel_dir, cnt));
        }
        drop(count_stmt);

        let mut result = Vec::with_capacity(folders.len());
        for f in folders {
            let dir_counts = counts_by_folder.remove(&f.id).unwrap_or_default();
            let (font_count, subdirs) = build_folder_tree(&dir_counts);
            result.push(WatchedFolderNode {
                id: f.id,
                path: f.path,
                name: f.name,
                font_count,
                last_scanned_at: f.last_scanned_at,
                subdirs,
            });
        }
        Ok(result)
    }

    pub fn existing_file_meta_for_folder(
        &self,
        folder_id: &str,
    ) -> Result<HashMap<(String, u32), (u64, i64)>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT file_path, face_index, file_size, file_mtime
                 FROM fonts
                 WHERE folder_id = ?1",
            )
            .map_err(|e| format!("Failed to prepare file meta query: {e}"))?;
        let rows = stmt
            .query_map(params![folder_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?.max(0) as u32,
                    row.get::<_, i64>(2)?.max(0) as u64,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| format!("Failed to query file meta: {e}"))?;

        let mut map = HashMap::new();
        for row in rows {
            let (file_path, face_index, file_size, file_mtime) =
                row.map_err(|e| format!("Failed to read file meta row: {e}"))?;
            map.insert((file_path, face_index), (file_size, file_mtime));
        }
        Ok(map)
    }

    /// Upserts parsed fonts for a watched folder while preserving `is_active`, `is_pinned`,
    /// collection memberships, and tags. Deletes DB rows whose file path is no longer in
    /// `live_paths`, returning the removed file paths that were active and non-system so the
    /// caller can deactivate them in Win32.
    pub fn upsert_parsed_fonts(
        &self,
        folder_id: &str,
        root_path: &str,
        parsed: &[ParsedFont],
        live_paths: &[String],
        source: &str,
    ) -> Result<Vec<String>, String> {
        let live_keys: HashSet<String> = live_paths.iter().map(|p| normalize_path_key(p)).collect();

        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start upsert transaction: {e}"))?;

        // Find vanished rows in this folder.
        let mut vanished_ids: Vec<String> = Vec::new();
        let mut vanished_active_paths: Vec<String> = Vec::new();
        let mut seen_active_keys: HashSet<String> = HashSet::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT id, file_path, is_active, is_system
                     FROM fonts
                     WHERE folder_id = ?1",
                )
                .map_err(|e| format!("Failed to prepare existing folder fonts query: {e}"))?;
            let rows = stmt
                .query_map(params![folder_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)? != 0,
                        row.get::<_, i64>(3)? != 0,
                    ))
                })
                .map_err(|e| format!("Failed to query existing folder fonts: {e}"))?;
            for row in rows {
                let (id, file_path, is_active, is_system) =
                    row.map_err(|e| format!("Failed to read existing folder font row: {e}"))?;
                let key = normalize_path_key(&file_path);
                if !live_keys.contains(&key) {
                    vanished_ids.push(id);
                    if is_active && !is_system && seen_active_keys.insert(key) {
                        vanished_active_paths.push(file_path);
                    }
                }
            }
        }

        if !vanished_ids.is_empty() {
            let mut del_stmt = tx
                .prepare("DELETE FROM fonts WHERE id = ?1")
                .map_err(|e| format!("Failed to prepare font delete statement: {e}"))?;
            for id in &vanished_ids {
                del_stmt
                    .execute(params![id])
                    .map_err(|e| format!("Failed to delete vanished font {id}: {e}"))?;
            }
        }

        if !parsed.is_empty() {
            let mut upsert_stmt = tx
                .prepare(
                    "INSERT INTO fonts (
                        id, file_path, face_index, folder_id, relative_dir,
                        file_name, file_ext, file_size, file_mtime,
                        family_name, subfamily_name, full_name, postscript_name,
                        weight, width, is_italic, is_variable, is_monospaced,
                        glyph_count, variable_axes_json, opentype_features_json,
                        supports_ru, supports_ua, supports_heb, has_niqqud,
                        supports_yid, supports_latin, category,
                        classification_tier, classification_confidence,
                        is_active, is_pinned, is_system, source
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5,
                        ?6, ?7, ?8, ?9,
                        ?10, ?11, ?12, ?13,
                        ?14, ?15, ?16, ?17, ?18,
                        ?19, ?20, ?21,
                        ?22, ?23, ?24, ?25,
                        ?26, ?27, ?28,
                        ?29, ?30,
                        0, 0, ?31, ?32
                    )
                    ON CONFLICT(id) DO UPDATE SET
                        file_path = excluded.file_path,
                        face_index = excluded.face_index,
                        folder_id = excluded.folder_id,
                        relative_dir = excluded.relative_dir,
                        file_name = excluded.file_name,
                        file_ext = excluded.file_ext,
                        file_size = excluded.file_size,
                        file_mtime = excluded.file_mtime,
                        family_name = excluded.family_name,
                        subfamily_name = excluded.subfamily_name,
                        full_name = excluded.full_name,
                        postscript_name = excluded.postscript_name,
                        weight = excluded.weight,
                        width = excluded.width,
                        is_italic = excluded.is_italic,
                        is_variable = excluded.is_variable,
                        is_monospaced = excluded.is_monospaced,
                        glyph_count = excluded.glyph_count,
                        variable_axes_json = excluded.variable_axes_json,
                        opentype_features_json = excluded.opentype_features_json,
                        supports_ru = excluded.supports_ru,
                        supports_ua = excluded.supports_ua,
                        supports_heb = excluded.supports_heb,
                        has_niqqud = excluded.has_niqqud,
                        supports_yid = excluded.supports_yid,
                        supports_latin = excluded.supports_latin,
                        category = CASE
                            WHEN fonts.classification_tier >= 3 THEN fonts.category
                            ELSE excluded.category
                        END,
                        classification_tier = CASE
                            WHEN fonts.classification_tier >= 3 THEN fonts.classification_tier
                            ELSE excluded.classification_tier
                        END,
                        classification_confidence = CASE
                            WHEN fonts.classification_tier >= 3 THEN fonts.classification_confidence
                            ELSE excluded.classification_confidence
                        END,
                        is_system = excluded.is_system,
                        source = CASE
                            WHEN fonts.source = 'google' THEN 'google'
                            ELSE excluded.source
                        END",
                )
                .map_err(|e| format!("Failed to prepare font upsert statement: {e}"))?;

            for p in parsed {
                let id = compute_font_id(&p.file_path, p.face_index);
                let relative_dir = compute_relative_dir(root_path, &p.file_path);
                let is_system = is_windows_system_font(Path::new(&p.file_path));
                let axes_json =
                    serde_json::to_string(&p.variable_axes).unwrap_or_else(|_| "[]".to_string());
                let features_json = serde_json::to_string(&p.opentype_features)
                    .unwrap_or_else(|_| "[]".to_string());
                let file_size_i64 = p.file_size.min(i64::MAX as u64) as i64;

                upsert_stmt
                    .execute(params![
                        id,
                        p.file_path,
                        p.face_index as i64,
                        folder_id,
                        relative_dir,
                        p.file_name,
                        p.file_ext,
                        file_size_i64,
                        p.file_mtime,
                        p.family_name,
                        p.subfamily_name,
                        p.full_name,
                        p.postscript_name,
                        p.weight as i64,
                        p.width as i64,
                        if p.is_italic { 1_i64 } else { 0_i64 },
                        if p.is_variable { 1_i64 } else { 0_i64 },
                        if p.is_monospaced { 1_i64 } else { 0_i64 },
                        p.glyph_count as i64,
                        axes_json,
                        features_json,
                        if p.supports_ru { 1_i64 } else { 0_i64 },
                        if p.supports_ua { 1_i64 } else { 0_i64 },
                        if p.supports_heb { 1_i64 } else { 0_i64 },
                        if p.has_niqqud { 1_i64 } else { 0_i64 },
                        if p.supports_yid { 1_i64 } else { 0_i64 },
                        if p.supports_latin { 1_i64 } else { 0_i64 },
                        p.category.as_str(),
                        p.classification_tier as i64,
                        p.classification_confidence as f64,
                        if is_system { 1_i64 } else { 0_i64 },
                        source,
                    ])
                    .map_err(|e| format!("Failed to upsert font '{}': {e}", p.file_path))?;
            }
        }

        let now = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE watched_folders SET last_scanned_at = ?1 WHERE id = ?2",
            params![now, folder_id],
        )
        .map_err(|e| format!("Failed to update last_scanned_at for folder {folder_id}: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Failed to commit font upsert transaction: {e}"))?;

        Ok(vanished_active_paths)
    }

    pub fn query_fonts(&self, query: &FontFilterQuery) -> Result<Vec<FontRecord>, String> {
        let conn = self.lock()?;
        let mut sql = format!("SELECT {FONT_SELECT_COLS} FROM fonts f WHERE 1=1");
        let mut values: Vec<Value> = Vec::new();

        if let Some(ref raw_search) = query.search {
            let trimmed = raw_search.trim();
            if !trimmed.is_empty() {
                let pattern = format!("%{}%", escape_like(trimmed));
                sql.push_str(
                    " AND (
                        f.family_name LIKE ? ESCAPE '\\' COLLATE NOCASE
                        OR f.subfamily_name LIKE ? ESCAPE '\\' COLLATE NOCASE
                        OR f.full_name LIKE ? ESCAPE '\\' COLLATE NOCASE
                        OR f.postscript_name LIKE ? ESCAPE '\\' COLLATE NOCASE
                        OR f.file_name LIKE ? ESCAPE '\\' COLLATE NOCASE
                        OR EXISTS (
                            SELECT 1 FROM font_tags ft
                            JOIN tags t ON t.id = ft.tag_id
                            WHERE ft.font_id = f.id
                            AND t.name LIKE ? ESCAPE '\\' COLLATE NOCASE
                        )
                    )",
                );
                for _ in 0..6 {
                    values.push(Value::Text(pattern.clone()));
                }
            }
        }

        if let Some(ref folder_id) = query.folder_id {
            if !folder_id.trim().is_empty() {
                sql.push_str(" AND f.folder_id = ?");
                values.push(Value::Text(folder_id.clone()));
            }
        }

        if let Some(ref rel_dir) = query.relative_dir {
            let norm = rel_dir.replace('\\', "/");
            let trimmed = norm.trim_matches('/');
            if !trimmed.is_empty() {
                sql.push_str(" AND (f.relative_dir = ? OR f.relative_dir LIKE ? ESCAPE '\\')");
                values.push(Value::Text(trimmed.to_string()));
                values.push(Value::Text(format!("{}/%", escape_like(trimmed))));
            }
        }

        if let Some(ref smart) = query.smart_collection {
            match smart.trim().to_ascii_lowercase().as_str() {
                "" | "all" => {}
                "active" => sql.push_str(" AND f.is_active = 1"),
                "pinned" => sql.push_str(" AND f.is_pinned = 1"),
                "ru" => sql.push_str(" AND f.supports_ru = 1"),
                "ua" => sql.push_str(" AND f.supports_ua = 1"),
                "heb" => sql.push_str(" AND f.supports_heb = 1"),
                "heb_niqqud" => sql.push_str(" AND f.supports_heb = 1 AND f.has_niqqud = 1"),
                "yid" => sql.push_str(" AND f.supports_yid = 1"),
                "variable" => sql.push_str(" AND f.is_variable = 1"),
                _ => {}
            }
        }

        if let Some(ref col_id) = query.collection_id {
            if !col_id.trim().is_empty() {
                sql.push_str(
                    " AND EXISTS (SELECT 1 FROM collection_fonts cf WHERE cf.font_id = f.id AND cf.collection_id = ?)",
                );
                values.push(Value::Text(col_id.clone()));
            }
        }

        if let Some(ref session_id) = query.sandbox_session_id {
            if !session_id.trim().is_empty() {
                sql.push_str(
                    " AND EXISTS (SELECT 1 FROM sandbox_fonts sf WHERE sf.font_id = f.id AND sf.session_id = ?)",
                );
                values.push(Value::Text(session_id.clone()));
            }
        }

        if let Some(category) = query.category {
            sql.push_str(" AND f.category = ?");
            values.push(Value::Text(category.as_str().to_string()));
        }

        if let Some(w_min) = query.weight_min {
            sql.push_str(" AND f.weight >= ?");
            values.push(Value::Integer(w_min as i64));
        }

        if let Some(w_max) = query.weight_max {
            sql.push_str(" AND f.weight <= ?");
            values.push(Value::Integer(w_max as i64));
        }

        if query.only_active == Some(true) {
            sql.push_str(" AND f.is_active = 1");
        }

        let dir = if query.sort_desc == Some(true) {
            "DESC"
        } else {
            "ASC"
        };
        let order_clause = match query
            .sort_by
            .as_deref()
            .unwrap_or("family")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "weight" => format!("f.weight {dir}, f.family_name COLLATE NOCASE ASC, f.is_italic ASC"),
            "glyph_count" | "glyphcount" => {
                format!("f.glyph_count {dir}, f.family_name COLLATE NOCASE ASC")
            }
            "file_size" | "filesize" => {
                format!("f.file_size {dir}, f.family_name COLLATE NOCASE ASC")
            }
            "file_name" | "filename" => format!("f.file_name COLLATE NOCASE {dir}"),
            "category" => format!("f.category COLLATE NOCASE {dir}, f.family_name COLLATE NOCASE ASC"),
            "active" | "is_active" | "isactive" => {
                format!("f.is_active {dir}, f.family_name COLLATE NOCASE ASC")
            }
            "pinned" | "is_pinned" | "ispinned" => {
                format!("f.is_pinned {dir}, f.family_name COLLATE NOCASE ASC")
            }
            _ => format!(
                "f.family_name COLLATE NOCASE {dir}, f.weight ASC, f.is_italic ASC, f.subfamily_name COLLATE NOCASE ASC"
            ),
        };
        sql.push_str(" ORDER BY ");
        sql.push_str(&order_clause);

        let collections_map = load_collection_ids_map(&conn)?;
        let tags_map = load_tags_map(&conn)?;

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("Failed to prepare font query: {e}"))?;
        let rows = stmt
            .query_map(params_from_iter(values.iter()), |row| {
                map_font_row(row, &collections_map, &tags_map)
            })
            .map_err(|e| format!("Failed to execute font query: {e}"))?;

        let mut fonts = Vec::new();
        for row in rows {
            fonts.push(row.map_err(|e| format!("Failed to read font row: {e}"))?);
        }
        Ok(fonts)
    }

    pub fn get_font_by_id(&self, font_id: &str) -> Result<Option<FontRecord>, String> {
        let conn = self.lock()?;
        let collections_map = load_collection_ids_map(&conn)?;
        let tags_map = load_tags_map(&conn)?;
        let sql = format!("SELECT {FONT_SELECT_COLS} FROM fonts f WHERE f.id = ?1");
        conn.query_row(&sql, params![font_id], |row| {
            map_font_row(row, &collections_map, &tags_map)
        })
        .optional()
        .map_err(|e| format!("Failed to query font {font_id}: {e}"))
    }

    pub fn get_fonts_by_ids(&self, ids: &[String]) -> Result<Vec<FontRecord>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.lock()?;
        let collections_map = load_collection_ids_map(&conn)?;
        let tags_map = load_tags_map(&conn)?;

        let placeholders = vec!["?"; ids.len()].join(", ");
        let sql = format!(
            "SELECT {FONT_SELECT_COLS} FROM fonts f WHERE f.id IN ({placeholders})"
        );
        let params: Vec<Value> = ids.iter().cloned().map(Value::Text).collect();

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("Failed to prepare get_fonts_by_ids query: {e}"))?;
        let rows = stmt
            .query_map(params_from_iter(params.iter()), |row| {
                map_font_row(row, &collections_map, &tags_map)
            })
            .map_err(|e| format!("Failed to execute get_fonts_by_ids query: {e}"))?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("Failed to read font row: {e}"))?);
        }
        Ok(out)
    }

    pub fn get_active_non_system_fonts(&self) -> Result<Vec<(String, String, bool)>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, file_path, is_pinned
                 FROM fonts
                 WHERE is_active = 1 AND is_system = 0",
            )
            .map_err(|e| format!("Failed to prepare active fonts query: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)? != 0,
                ))
            })
            .map_err(|e| format!("Failed to query active fonts: {e}"))?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("Failed to read active font row: {e}"))?);
        }
        Ok(out)
    }

    pub fn get_pinned_non_system_fonts(&self) -> Result<Vec<(String, String)>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, file_path
                 FROM fonts
                 WHERE is_pinned = 1 AND is_system = 0",
            )
            .map_err(|e| format!("Failed to prepare pinned fonts query: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("Failed to query pinned fonts: {e}"))?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("Failed to read pinned font row: {e}"))?);
        }
        Ok(out)
    }

    pub fn reset_non_pinned_active_flags(&self) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE fonts SET is_active = 0 WHERE is_pinned = 0 AND is_system = 0",
            [],
        )
        .map_err(|e| format!("Failed to reset non-pinned active flags: {e}"))?;
        Ok(())
    }

    pub fn count_active_preserved(&self) -> Result<(usize, usize), String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN is_active = 1 AND is_pinned = 1 AND is_system = 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN is_system = 1 THEN 1 ELSE 0 END), 0)
             FROM fonts",
            [],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?.max(0) as usize,
                    row.get::<_, i64>(1)?.max(0) as usize,
                ))
            },
        )
        .map_err(|e| format!("Failed to count preserved fonts: {e}"))
    }

    pub fn get_library_stats(&self) -> Result<LibraryStats, String> {
        let conn = self.lock()?;
        let (
            total_fonts,
            active_fonts,
            pinned_fonts,
            ru_count,
            ua_count,
            heb_count,
            niqqud_count,
            yid_count,
            variable_count,
        ) = conn
            .query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN is_pinned = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN supports_ru = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN supports_ua = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN supports_heb = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN supports_heb = 1 AND has_niqqud = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN supports_yid = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN is_variable = 1 THEN 1 ELSE 0 END), 0)
                 FROM fonts",
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?.max(0) as usize,
                        row.get::<_, i64>(1)?.max(0) as usize,
                        row.get::<_, i64>(2)?.max(0) as usize,
                        row.get::<_, i64>(3)?.max(0) as usize,
                        row.get::<_, i64>(4)?.max(0) as usize,
                        row.get::<_, i64>(5)?.max(0) as usize,
                        row.get::<_, i64>(6)?.max(0) as usize,
                        row.get::<_, i64>(7)?.max(0) as usize,
                        row.get::<_, i64>(8)?.max(0) as usize,
                    ))
                },
            )
            .map_err(|e| format!("Failed to query library stats: {e}"))?;

        let mut category_counts = HashMap::new();
        let mut stmt = conn
            .prepare("SELECT category, COUNT(*) FROM fonts GROUP BY category")
            .map_err(|e| format!("Failed to prepare category counts query: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?.max(0) as usize,
                ))
            })
            .map_err(|e| format!("Failed to query category counts: {e}"))?;
        for row in rows {
            let (cat, count) = row.map_err(|e| format!("Failed to read category count: {e}"))?;
            category_counts.insert(cat, count);
        }

        Ok(LibraryStats {
            total_fonts,
            active_fonts,
            pinned_fonts,
            ru_count,
            ua_count,
            heb_count,
            niqqud_count,
            yid_count,
            variable_count,
            category_counts,
        })
    }

    pub fn set_font_active_flags(&self, ids: &[String], active: bool) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start active flag transaction: {e}"))?;
        let flag = if active { 1_i64 } else { 0_i64 };
        {
            let mut stmt = tx
                .prepare("UPDATE fonts SET is_active = ?1 WHERE id = ?2")
                .map_err(|e| format!("Failed to prepare active flag update: {e}"))?;
            for id in ids {
                stmt.execute(params![flag, id])
                    .map_err(|e| format!("Failed to update is_active for {id}: {e}"))?;
            }
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit active flag update: {e}"))
    }

    pub fn set_font_pinned(&self, font_id: &str, pinned: bool) -> Result<bool, String> {
        let conn = self.lock()?;
        let flag = if pinned { 1_i64 } else { 0_i64 };
        let updated = conn
            .execute(
                "UPDATE fonts SET is_pinned = ?1 WHERE id = ?2",
                params![flag, font_id],
            )
            .map_err(|e| format!("Failed to update is_pinned for {font_id}: {e}"))?;
        if updated == 0 {
            return Err(format!("Font not found: {font_id}"));
        }
        Ok(pinned)
    }

    pub fn list_collections(&self) -> Result<Vec<CollectionRecord>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.name, c.color, c.created_at, COUNT(cf.font_id)
                 FROM collections c
                 LEFT JOIN collection_fonts cf ON cf.collection_id = c.id
                 GROUP BY c.id
                 ORDER BY c.name COLLATE NOCASE ASC",
            )
            .map_err(|e| format!("Failed to prepare list_collections query: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(CollectionRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    color: row.get(2)?,
                    created_at: row.get(3)?,
                    font_count: row.get::<_, i64>(4)?.max(0) as usize,
                })
            })
            .map_err(|e| format!("Failed to query collections: {e}"))?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("Failed to read collection row: {e}"))?);
        }
        Ok(out)
    }

    pub fn get_collection_by_id(
        &self,
        collection_id: &str,
    ) -> Result<Option<CollectionRecord>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT c.id, c.name, c.color, c.created_at, COUNT(cf.font_id)
             FROM collections c
             LEFT JOIN collection_fonts cf ON cf.collection_id = c.id
             WHERE c.id = ?1
             GROUP BY c.id",
            params![collection_id],
            |row| {
                Ok(CollectionRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    color: row.get(2)?,
                    created_at: row.get(3)?,
                    font_count: row.get::<_, i64>(4)?.max(0) as usize,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Failed to fetch collection {collection_id}: {e}"))
    }

    pub fn create_collection(&self, name: &str, color: &str) -> Result<CollectionRecord, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Collection name cannot be empty".to_string());
        }
        let col_color = if color.trim().is_empty() {
            "#EAEAEA"
        } else {
            color.trim()
        };
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO collections (id, name, color, created_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![id, trimmed, col_color, now],
        )
        .map_err(|e| format!("Failed to create collection '{trimmed}': {e}"))?;

        Ok(CollectionRecord {
            id,
            name: trimmed.to_string(),
            color: col_color.to_string(),
            font_count: 0,
            created_at: now,
        })
    }

    pub fn get_or_create_collection(
        &self,
        name: &str,
        color: &str,
    ) -> Result<CollectionRecord, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Collection name cannot be empty".to_string());
        }
        {
            let conn = self.lock()?;
            let existing = conn
                .query_row(
                    "SELECT c.id, c.name, c.color, c.created_at, COUNT(cf.font_id)
                     FROM collections c
                     LEFT JOIN collection_fonts cf ON cf.collection_id = c.id
                     WHERE c.name = ?1 COLLATE NOCASE
                     GROUP BY c.id",
                    params![trimmed],
                    |row| {
                        Ok(CollectionRecord {
                            id: row.get(0)?,
                            name: row.get(1)?,
                            color: row.get(2)?,
                            created_at: row.get(3)?,
                            font_count: row.get::<_, i64>(4)?.max(0) as usize,
                        })
                    },
                )
                .optional()
                .map_err(|e| format!("Failed to look up collection '{trimmed}': {e}"))?;
            if let Some(col) = existing {
                return Ok(col);
            }
        }
        self.create_collection(trimmed, color)
    }

    pub fn delete_collection(&self, collection_id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "DELETE FROM collections WHERE id = ?1",
            params![collection_id],
        )
        .map_err(|e| format!("Failed to delete collection {collection_id}: {e}"))?;
        Ok(())
    }

    pub fn add_fonts_to_collection(
        &self,
        collection_id: &str,
        font_ids: &[String],
    ) -> Result<(), String> {
        if font_ids.is_empty() {
            return Ok(());
        }
        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start add_fonts_to_collection transaction: {e}"))?;
        let now = Utc::now().to_rfc3339();
        {
            let mut stmt = tx
                .prepare(
                    "INSERT OR IGNORE INTO collection_fonts (collection_id, font_id, added_at)
                     VALUES (?1, ?2, ?3)",
                )
                .map_err(|e| format!("Failed to prepare collection_fonts insert: {e}"))?;
            for fid in font_ids {
                stmt.execute(params![collection_id, fid, now])
                    .map_err(|e| format!("Failed to add font {fid} to collection {collection_id}: {e}"))?;
            }
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit add_fonts_to_collection: {e}"))
    }

    pub fn remove_font_from_collection(
        &self,
        collection_id: &str,
        font_id: &str,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "DELETE FROM collection_fonts WHERE collection_id = ?1 AND font_id = ?2",
            params![collection_id, font_id],
        )
        .map_err(|e| format!("Failed to remove font {font_id} from collection {collection_id}: {e}"))?;
        Ok(())
    }

    pub fn get_collection_font_paths(&self, collection_id: &str) -> Result<Vec<String>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT f.file_path
                 FROM collection_fonts cf
                 JOIN fonts f ON f.id = cf.font_id
                 WHERE cf.collection_id = ?1
                 ORDER BY f.file_path ASC",
            )
            .map_err(|e| format!("Failed to prepare collection paths query: {e}"))?;
        let rows = stmt
            .query_map(params![collection_id], |row| row.get::<_, String>(0))
            .map_err(|e| format!("Failed to query collection paths: {e}"))?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("Failed to read collection path row: {e}"))?);
        }
        Ok(out)
    }

    pub fn set_font_tags(&self, font_id: &str, tags: &[String]) -> Result<Vec<String>, String> {
        let mut seen = HashSet::new();
        let mut cleaned = Vec::new();
        for raw in tags {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = trimmed.to_lowercase();
            if seen.insert(key) {
                cleaned.push(trimmed.to_string());
            }
        }

        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start set_font_tags transaction: {e}"))?;

        tx.execute("DELETE FROM font_tags WHERE font_id = ?1", params![font_id])
            .map_err(|e| format!("Failed to clear existing tags for {font_id}: {e}"))?;

        for tag in &cleaned {
            tx.execute(
                "INSERT OR IGNORE INTO tags (name) VALUES (?1)",
                params![tag],
            )
            .map_err(|e| format!("Failed to insert tag '{tag}': {e}"))?;

            let tag_id: i64 = tx
                .query_row(
                    "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE",
                    params![tag],
                    |row| row.get(0),
                )
                .map_err(|e| format!("Failed to retrieve tag id for '{tag}': {e}"))?;

            tx.execute(
                "INSERT OR IGNORE INTO font_tags (font_id, tag_id) VALUES (?1, ?2)",
                params![font_id, tag_id],
            )
            .map_err(|e| format!("Failed to link tag '{tag}' to font {font_id}: {e}"))?;
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit set_font_tags: {e}"))?;

        cleaned.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
        Ok(cleaned)
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare("SELECT key, value FROM settings")
            .map_err(|e| format!("Failed to prepare settings query: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("Failed to query settings: {e}"))?;

        let mut settings = AppSettings::default();
        for row in rows {
            let (key, val) = row.map_err(|e| format!("Failed to read setting row: {e}"))?;
            match key.as_str() {
                "restore_active_on_startup" => {
                    settings.restore_active_on_startup =
                        val.eq_ignore_ascii_case("true") || val == "1";
                }
                "activation_scope" => {
                    settings.activation_scope = ActivationScope::from_db_str(&val);
                }
                "onnx_model_path" => {
                    let trimmed = val.trim();
                    settings.onnx_model_path = if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed.to_string())
                    };
                }
                "theme" => {
                    if !val.trim().is_empty() {
                        settings.theme = val;
                    }
                }
                _ => {}
            }
        }
        Ok(settings)
    }

    pub fn update_settings(&self, settings: &AppSettings) -> Result<AppSettings, String> {
        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start settings transaction: {e}"))?;

        let pairs = [
            (
                "restore_active_on_startup",
                if settings.restore_active_on_startup {
                    "true"
                } else {
                    "false"
                }
                .to_string(),
            ),
            (
                "activation_scope",
                settings.activation_scope.as_str().to_string(),
            ),
            (
                "onnx_model_path",
                settings.onnx_model_path.clone().unwrap_or_default(),
            ),
            ("theme", settings.theme.clone()),
        ];

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO settings (key, value) VALUES (?1, ?2)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                )
                .map_err(|e| format!("Failed to prepare settings upsert: {e}"))?;
            for (k, v) in &pairs {
                stmt.execute(params![k, v])
                    .map_err(|e| format!("Failed to persist setting '{k}': {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit settings update: {e}"))?;
        Ok(settings.clone())
    }

    pub fn create_sandbox_session(
        &self,
        name: &str,
        initial_fonts: &[(String, bool)],
    ) -> Result<SandboxSession, String> {
        let session_name = {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                "Sandbox Session".to_string()
            } else {
                trimmed.to_string()
            }
        };
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();

        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start sandbox creation transaction: {e}"))?;

        tx.execute(
            "INSERT INTO sandbox_sessions (id, name, is_active, created_at, closed_at)
             VALUES (?1, ?2, 1, ?3, NULL)",
            params![id, session_name, now],
        )
        .map_err(|e| format!("Failed to insert sandbox session: {e}"))?;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT OR IGNORE INTO sandbox_fonts
                     (session_id, font_id, is_kept, was_previously_active, added_at)
                     VALUES (?1, ?2, 0, ?3, ?4)",
                )
                .map_err(|e| format!("Failed to prepare sandbox_fonts insert: {e}"))?;
            for (font_id, was_active) in initial_fonts {
                stmt.execute(params![
                    id,
                    font_id,
                    if *was_active { 1_i64 } else { 0_i64 },
                    now
                ])
                .map_err(|e| format!("Failed to add font {font_id} to sandbox: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit sandbox creation: {e}"))?;

        build_sandbox_session(&conn, &id)?
            .ok_or_else(|| format!("Created sandbox session missing: {id}"))
    }

    pub fn add_sandbox_fonts(
        &self,
        session_id: &str,
        entries: &[(String, bool)],
    ) -> Result<SandboxSession, String> {
        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start add_sandbox_fonts transaction: {e}"))?;

        let now = Utc::now().to_rfc3339();
        {
            let mut stmt = tx
                .prepare(
                    "INSERT OR IGNORE INTO sandbox_fonts
                     (session_id, font_id, is_kept, was_previously_active, added_at)
                     VALUES (?1, ?2, 0, ?3, ?4)",
                )
                .map_err(|e| format!("Failed to prepare sandbox_fonts insert: {e}"))?;
            for (font_id, was_active) in entries {
                stmt.execute(params![
                    session_id,
                    font_id,
                    if *was_active { 1_i64 } else { 0_i64 },
                    now
                ])
                .map_err(|e| format!("Failed to add font {font_id} to sandbox {session_id}: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit add_sandbox_fonts: {e}"))?;

        build_sandbox_session(&conn, session_id)?
            .ok_or_else(|| format!("Sandbox session not found: {session_id}"))
    }

    pub fn set_sandbox_keep(
        &self,
        session_id: &str,
        font_id: &str,
        kept: bool,
    ) -> Result<SandboxSession, String> {
        let conn = self.lock()?;
        let updated = conn
            .execute(
                "UPDATE sandbox_fonts
                 SET is_kept = ?1
                 WHERE session_id = ?2 AND font_id = ?3",
                params![if kept { 1_i64 } else { 0_i64 }, session_id, font_id],
            )
            .map_err(|e| format!("Failed to update sandbox keep flag: {e}"))?;
        if updated == 0 {
            return Err(format!(
                "Font {font_id} is not in sandbox session {session_id}"
            ));
        }

        build_sandbox_session(&conn, session_id)?
            .ok_or_else(|| format!("Sandbox session not found: {session_id}"))
    }

    pub fn get_sandbox_session(&self, session_id: &str) -> Result<Option<SandboxSession>, String> {
        let conn = self.lock()?;
        build_sandbox_session(&conn, session_id)
    }

    pub fn list_sandbox_sessions(&self) -> Result<Vec<SandboxSession>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id FROM sandbox_sessions
                 ORDER BY is_active DESC, created_at DESC",
            )
            .map_err(|e| format!("Failed to prepare list_sandbox_sessions query: {e}"))?;
        let ids: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| format!("Failed to query sandbox_sessions: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read sandbox_sessions ids: {e}"))?;
        drop(stmt);

        let mut sessions = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(session) = build_sandbox_session(&conn, &id)? {
                sessions.push(session);
            }
        }
        Ok(sessions)
    }

    pub fn get_sandbox_font_entries(
        &self,
        session_id: &str,
    ) -> Result<Vec<SandboxFontEntry>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT sf.font_id, f.file_path, sf.is_kept, sf.was_previously_active, f.is_pinned, f.is_system
                 FROM sandbox_fonts sf
                 JOIN fonts f ON f.id = sf.font_id
                 WHERE sf.session_id = ?1
                 ORDER BY sf.added_at ASC, sf.font_id ASC",
            )
            .map_err(|e| format!("Failed to prepare sandbox entries query: {e}"))?;
        let rows = stmt
            .query_map(params![session_id], |row| {
                Ok(SandboxFontEntry {
                    font_id: row.get(0)?,
                    file_path: row.get(1)?,
                    is_kept: row.get::<_, i64>(2)? != 0,
                    was_previously_active: row.get::<_, i64>(3)? != 0,
                    is_pinned: row.get::<_, i64>(4)? != 0,
                    is_system: row.get::<_, i64>(5)? != 0,
                })
            })
            .map_err(|e| format!("Failed to execute sandbox entries query: {e}"))?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("Failed to read sandbox entry row: {e}"))?);
        }
        Ok(out)
    }

    pub fn close_sandbox_session(&self, session_id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE sandbox_sessions
             SET is_active = 0, closed_at = ?1
             WHERE id = ?2",
            params![now, session_id],
        )
        .map_err(|e| format!("Failed to close sandbox session {session_id}: {e}"))?;
        Ok(())
    }

    pub fn update_font_classification(
        &self,
        font_id: &str,
        category: FontCategory,
        tier: u8,
        confidence: f32,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE fonts
             SET category = ?1,
                 classification_tier = ?2,
                 classification_confidence = ?3
             WHERE id = ?4",
            params![category.as_str(), tier as i64, confidence as f64, font_id],
        )
        .map_err(|e| format!("Failed to update classification for {font_id}: {e}"))?;
        Ok(())
    }
}
