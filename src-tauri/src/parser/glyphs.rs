use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

use ttf_parser::{Face, GlyphId};

use crate::ipc_types::{GlyphEntry, GlyphPage};

fn matches_block(cp: u32, block_lower: &str) -> bool {
    match block_lower {
        "all" | "" => true,
        "latin" => matches!(
            cp,
            0x0041..=0x005A
                | 0x0061..=0x007A
                | 0x00C0..=0x00D6
                | 0x00D8..=0x00F6
                | 0x00F8..=0x024F
                | 0x1E00..=0x1EFF
                | 0x2C60..=0x2C7F
                | 0xA720..=0xA7FF
        ),
        "cyrillic" => matches!(
            cp,
            0x0400..=0x052F | 0x2DE0..=0x2DFF | 0xA640..=0xA69F
        ),
        "hebrew" => matches!(cp, 0x0590..=0x05FF | 0xFB1D..=0xFB4F),
        "numbers" => matches!(
            cp,
            0x0030..=0x0039
                | 0x00B2..=0x00B3
                | 0x00B9
                | 0x00BC..=0x00BE
                | 0x2070..=0x209F
                | 0x2150..=0x218F
        ),
        "symbols" => matches!(
            cp,
            0x0021..=0x002F
                | 0x003A..=0x0040
                | 0x005B..=0x0060
                | 0x007B..=0x007E
                | 0x00A1..=0x00BF
                | 0x00D7
                | 0x00F7
                | 0x2000..=0x206F
                | 0x20A0..=0x20CF
                | 0x2100..=0x214F
                | 0x2190..=0x21FF
                | 0x2200..=0x22FF
                | 0x2300..=0x23FF
                | 0x2500..=0x259F
                | 0x25A0..=0x25FF
                | 0x2600..=0x26FF
                | 0x2700..=0x27BF
                | 0x27C0..=0x2BFF
                | 0x2E00..=0x2E7F
        ),
        _ => true,
    }
}

pub fn extract_glyph_page(
    path: &Path,
    face_index: u32,
    font_id: &str,
    block: &str,
    offset: usize,
    limit: usize,
) -> Result<GlyphPage, String> {
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<GlyphPage, String> {
        let data = std::fs::read(path).map_err(|e| format!("Failed to read font file: {}", e))?;
        if data.is_empty() {
            return Err("Empty font file".to_string());
        }

        let face =
            Face::parse(&data, face_index).map_err(|e| format!("Failed to parse font: {}", e))?;

        let block_lower = block.to_ascii_lowercase();
        let mut unique_glyphs: BTreeMap<u32, GlyphId> = BTreeMap::new();

        if let Some(ref cmap) = face.tables().cmap {
            for subtable in cmap.subtables {
                if !subtable.is_unicode() {
                    continue;
                }
                subtable.codepoints(|cp| {
                    if cp < 0x20 {
                        return;
                    }
                    if char::from_u32(cp).is_none() {
                        return;
                    }
                    if !matches_block(cp, &block_lower) {
                        return;
                    }
                    if let Some(gid) = subtable.glyph_index(cp) {
                        if gid.0 != 0 {
                            unique_glyphs.entry(cp).or_insert(gid);
                        }
                    }
                });
            }
        }

        let entries: Vec<(u32, GlyphId)> = unique_glyphs.into_iter().collect();
        let total_glyphs = entries.len();
        let start = offset.min(total_glyphs);
        let end = offset.saturating_add(limit).min(total_glyphs);

        let glyphs = entries[start..end]
            .iter()
            .filter_map(|&(cp, gid)| {
                let ch = char::from_u32(cp)?;
                Some(GlyphEntry {
                    codepoint: cp,
                    ch: ch.to_string(),
                    hex: format!("U+{:04X}", cp),
                    glyph_id: gid.0,
                    name: face.glyph_name(gid).map(|s| s.to_string()),
                })
            })
            .collect();

        Ok(GlyphPage {
            font_id: font_id.to_string(),
            total_glyphs,
            offset,
            limit,
            glyphs,
        })
    }));

    result.map_err(|_| "Parser panicked while extracting glyphs".to_string())?
}
