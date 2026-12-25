pub mod classifier;
pub mod cmap_lang;
pub mod glyphs;
pub mod onnx_hook;
pub mod scanner;

#[cfg(test)]
mod tests;

use crate::ipc_types::{FontCategory, VariableAxis};

pub use glyphs::extract_glyph_page;
pub use scanner::{parse_font_file, scan_directory};

#[derive(Debug, Clone)]
pub struct ParsedFont {
    pub file_path: String,
    pub face_index: u32,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: u64,
    pub file_mtime: i64,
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
}
