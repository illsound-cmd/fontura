use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FontCategory {
    SansSerif,
    Serif,
    SlabSerif,
    Display,
    Script,
    Handwriting,
    Monospace,
    Blackletter,
    Stencil,
    Ornament,
    Unknown,
}

impl FontCategory {
    pub fn as_str(&self) -> &'static str {
        match self {
            FontCategory::SansSerif => "SansSerif",
            FontCategory::Serif => "Serif",
            FontCategory::SlabSerif => "SlabSerif",
            FontCategory::Display => "Display",
            FontCategory::Script => "Script",
            FontCategory::Handwriting => "Handwriting",
            FontCategory::Monospace => "Monospace",
            FontCategory::Blackletter => "Blackletter",
            FontCategory::Stencil => "Stencil",
            FontCategory::Ornament => "Ornament",
            FontCategory::Unknown => "Unknown",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "SansSerif" => FontCategory::SansSerif,
            "Serif" => FontCategory::Serif,
            "SlabSerif" => FontCategory::SlabSerif,
            "Display" => FontCategory::Display,
            "Script" => FontCategory::Script,
            "Handwriting" => FontCategory::Handwriting,
            "Monospace" => FontCategory::Monospace,
            "Blackletter" => FontCategory::Blackletter,
            "Stencil" => FontCategory::Stencil,
            "Ornament" => FontCategory::Ornament,
            _ => FontCategory::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActivationScope {
    Session,
    Private,
}

impl ActivationScope {
    pub fn as_str(&self) -> &'static str {
        match self {
            ActivationScope::Session => "session",
            ActivationScope::Private => "private",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        if s.eq_ignore_ascii_case("private") {
            ActivationScope::Private
        } else {
            ActivationScope::Session
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariableAxis {
    pub tag: String,
    pub name: String,
    pub min_value: f32,
    pub default_value: f32,
    pub max_value: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontRecord {
    pub id: String,
    pub file_path: String,
    pub face_index: u32,
    pub folder_id: String,
    pub relative_dir: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: u64,
    pub family_name: String,
    pub subfamily_name: String,
    pub full_name: String,
    pub postscript_name: String,
    pub weight: u16,
    pub width: u16,
    pub is_italic: bool,
    pub is_variable: bool,
    pub is_monospaced: bool,
    pub glyph_count: u32,
    pub variable_axes: Vec<VariableAxis>,
    pub opentype_features: Vec<String>,
    pub supports_ru: bool,
    pub supports_ua: bool,
    pub supports_heb: bool,
    pub has_niqqud: bool,
    pub supports_yid: bool,
    pub supports_latin: bool,
    pub category: FontCategory,
    pub classification_tier: u8,
    pub classification_confidence: f32,
    pub is_active: bool,
    pub is_pinned: bool,
    pub is_system: bool,
    pub source: String,
    pub collection_ids: Vec<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderTreeNode {
    pub relative_dir: String,
    pub name: String,
    pub font_count: usize,
    pub children: Vec<FolderTreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedFolderNode {
    pub id: String,
    pub path: String,
    pub name: String,
    pub font_count: usize,
    pub last_scanned_at: Option<String>,
    pub subdirs: Vec<FolderTreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRecord {
    pub id: String,
    pub name: String,
    pub color: String,
    pub font_count: usize,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxSession {
    pub id: String,
    pub name: String,
    pub is_active: bool,
    pub font_ids: Vec<String>,
    pub kept_font_ids: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStats {
    pub total_fonts: usize,
    pub active_fonts: usize,
    pub pinned_fonts: usize,
    pub ru_count: usize,
    pub ua_count: usize,
    pub heb_count: usize,
    pub niqqud_count: usize,
    pub yid_count: usize,
    pub variable_count: usize,
    pub category_counts: HashMap<String, usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFilterQuery {
    pub search: Option<String>,
    pub folder_id: Option<String>,
    pub relative_dir: Option<String>,
    pub smart_collection: Option<String>,
    pub collection_id: Option<String>,
    pub sandbox_session_id: Option<String>,
    pub category: Option<FontCategory>,
    pub weight_min: Option<u16>,
    pub weight_max: Option<u16>,
    pub only_active: Option<bool>,
    pub sort_by: Option<String>,
    pub sort_desc: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub restore_active_on_startup: bool,
    pub activation_scope: ActivationScope,
    pub onnx_model_path: Option<String>,
    pub theme: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            restore_active_on_startup: true,
            activation_scope: ActivationScope::Session,
            onnx_model_path: None,
            theme: "dark".to_string(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub scanned_files: usize,
    pub indexed_faces: usize,
    pub skipped_unchanged: usize,
    pub failed_files: usize,
    pub errors: Vec<String>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontActionError {
    pub font_id: String,
    pub file_path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivationBatchResult {
    pub succeeded_ids: Vec<String>,
    pub failed: Vec<FontActionError>,
    pub broadcast_sent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanSlateResult {
    pub deactivated_count: usize,
    pub preserved_pinned_count: usize,
    pub preserved_system_count: usize,
    pub broadcast_sent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxCommitResult {
    pub session_id: String,
    pub target_collection_id: String,
    pub target_collection_name: String,
    pub committed_count: usize,
    pub deactivated_count: usize,
    pub broadcast_sent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphEntry {
    pub codepoint: u32,
    pub ch: String,
    pub hex: String,
    pub glyph_id: u16,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphPage {
    pub font_id: String,
    pub total_glyphs: usize,
    pub offset: usize,
    pub limit: usize,
    pub glyphs: Vec<GlyphEntry>,
}

// ============================================================================
// Phase 2 — Sidecar Tools & Power Utilities
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertRequest {
    pub font_ids: Vec<String>,
    pub target_format: String,
    pub output_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedFile {
    pub font_id: String,
    pub source_path: String,
    pub output_path: String,
    pub format: String,
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertResult {
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub files: Vec<ConvertedFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SvgInjectRequest {
    pub font_id: String,
    pub unicode_hex: String,
    pub svg_path: String,
    pub output_path: Option<String>,
    pub glyph_width: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SvgInjectResult {
    pub ok: bool,
    pub output_path: String,
    pub codepoint_hex: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleFontEntry {
    pub family: String,
    pub category: String,
    pub subsets: Vec<String>,
    pub variants: Vec<String>,
    pub is_cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipExportRequest {
    pub collection_id: String,
    pub output_zip_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipExportResult {
    pub ok: bool,
    pub output_zip_path: String,
    pub included_files: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnnxClassifyResult {
    pub font_id: String,
    pub status: String,
    pub category: Option<FontCategory>,
    pub confidence: Option<f32>,
    pub message: String,
}

// ============================================================================
// v1.1.0 — Windows Fonts Manager & Explorer Integration
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SystemFontScope {
    System,
    User,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontEntry {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: u64,
    pub installed_at: i64,
    pub face_index: u32,
    pub family_name: String,
    pub subfamily_name: String,
    pub full_name: String,
    pub weight: u16,
    pub width: u16,
    pub is_italic: bool,
    pub is_variable: bool,
    pub variable_axes: Vec<VariableAxis>,
    pub glyph_count: u32,
    pub scope: SystemFontScope,
    pub registry_value_name: Option<String>,
    pub is_protected_os: bool,
    pub protection_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontsReport {
    pub entries: Vec<SystemFontEntry>,
    pub total_files: usize,
    pub total_bytes: u64,
    pub variable_count: usize,
    pub user_installed_count: usize,
    pub protected_count: usize,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallSystemFontsRequest {
    pub file_paths: Vec<String>,
    pub move_to_dir: Option<String>,
    pub schedule_reboot_on_lock: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallFontOutcome {
    pub file_path: String,
    pub file_name: String,
    pub status: String,
    pub moved_to_path: Option<String>,
    pub registry_removed: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallSystemFontsResult {
    pub removed_count: usize,
    pub scheduled_reboot_count: usize,
    pub failed_count: usize,
    pub freed_bytes: u64,
    pub broadcast_sent: bool,
    pub used_elevation: bool,
    pub outcomes: Vec<UninstallFontOutcome>,
}

