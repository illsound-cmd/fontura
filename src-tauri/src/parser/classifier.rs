use ttf_parser::{Face, Tag};

use crate::ipc_types::FontCategory;
use crate::parser::cmap_lang::LanguageSupport;

pub fn classify_font(
    face: &Face<'_>,
    file_name: &str,
    family_name: &str,
    lang: LanguageSupport,
    glyph_count: u32,
) -> (FontCategory, u8, f32) {
    if let Some(result) = classify_from_os2(face) {
        return result;
    }

    classify_tier2(face, file_name, family_name, lang, glyph_count)
}

fn classify_from_os2(face: &Face<'_>) -> Option<(FontCategory, u8, f32)> {
    let table = face.raw_face().table(Tag::from_bytes(b"OS/2"))?;
    if table.len() < 42 {
        return None;
    }

    let s_family_class = i16::from_be_bytes([table[30], table[31]]) >> 8;
    let panose = &table[32..42];

    let panose_match = match panose[0] {
        3 => Some((FontCategory::Script, 0.90)),
        4 => Some((FontCategory::Display, 0.80)),
        5 => Some((FontCategory::Ornament, 0.92)),
        2 => {
            if panose[3] == 9 {
                Some((FontCategory::Monospace, 0.95))
            } else if (11..=15).contains(&panose[1]) {
                Some((FontCategory::SansSerif, 0.90))
            } else if panose[1] == 8 {
                Some((FontCategory::SlabSerif, 0.85))
            } else if (2..=10).contains(&panose[1]) {
                Some((FontCategory::Serif, 0.85))
            } else {
                None
            }
        }
        _ => None,
    };

    if let Some((category, confidence)) = panose_match {
        return Some((category, 1, confidence));
    }

    let family_class_match = match s_family_class {
        1..=5 => Some((FontCategory::Serif, 0.80)),
        7 => Some((FontCategory::SlabSerif, 0.78)),
        8 => Some((FontCategory::SansSerif, 0.80)),
        9 => Some((FontCategory::Ornament, 0.82)),
        10 => Some((FontCategory::Script, 0.80)),
        12 => Some((FontCategory::Ornament, 0.82)),
        _ => None,
    };

    family_class_match.map(|(category, confidence)| (category, 1, confidence))
}

fn has_uniform_hor_advance(face: &Face<'_>) -> bool {
    const SAMPLE: &[char] = &['i', 'l', 'm', 'W', 'A', 'H', '0', '8'];
    let mut advances = Vec::with_capacity(SAMPLE.len());

    for &ch in SAMPLE {
        if let Some(gid) = face.glyph_index(ch) {
            if gid.0 != 0 {
                if let Some(adv) = face.glyph_hor_advance(gid) {
                    if adv > 0 {
                        advances.push(adv);
                    }
                }
            }
        }
    }

    if advances.len() < 5 {
        return false;
    }

    let first = advances[0];
    advances.iter().all(|&adv| adv == first)
}

fn classify_tier2(
    face: &Face<'_>,
    file_name: &str,
    family_name: &str,
    lang: LanguageSupport,
    glyph_count: u32,
) -> (FontCategory, u8, f32) {
    if face.is_monospaced() || has_uniform_hor_advance(face) {
        return (FontCategory::Monospace, 2, 0.90);
    }

    if !lang.supports_latin
        && !lang.supports_ru
        && !lang.supports_ua
        && !lang.supports_heb
        && glyph_count > 5
    {
        return (FontCategory::Ornament, 2, 0.85);
    }

    let haystack = format!("{} {}", file_name, family_name).to_lowercase();
    let haystack_no_unicode = haystack.replace("unicode", "");

    if haystack.contains("stencil") {
        (FontCategory::Stencil, 2, 0.72)
    } else if haystack.contains("slab") {
        (FontCategory::SlabSerif, 2, 0.72)
    } else if haystack.contains("mono")
        || haystack_no_unicode.contains("code")
        || haystack.contains("console")
    {
        (FontCategory::Monospace, 2, 0.75)
    } else if haystack.contains("blackletter")
        || haystack.contains("fraktur")
        || haystack.contains("gothic")
    {
        (FontCategory::Blackletter, 2, 0.72)
    } else if haystack.contains("script")
        || haystack.contains("brush")
        || haystack.contains("italic-hand")
        || haystack.contains("callig")
    {
        (FontCategory::Script, 2, 0.72)
    } else if haystack.contains("hand")
        || haystack.contains("marker")
        || haystack.contains("sketch")
    {
        (FontCategory::Handwriting, 2, 0.68)
    } else if haystack.contains("dingbat")
        || haystack.contains("ornament")
        || haystack.contains("symbol")
        || haystack.contains("emoji")
        || haystack.contains("icon")
    {
        (FontCategory::Ornament, 2, 0.75)
    } else if haystack.contains("display")
        || haystack.contains("poster")
        || haystack.contains("headline")
        || haystack.contains("condensed")
        || haystack.contains("titling")
    {
        (FontCategory::Display, 2, 0.65)
    } else if haystack.contains("sans")
        || haystack.contains("grotesk")
        || haystack.contains("grotesque")
    {
        // Check sans-serif before serif so "SansSerif" doesn't match "serif".
        (FontCategory::SansSerif, 2, 0.70)
    } else if haystack.contains("serif") {
        (FontCategory::Serif, 2, 0.70)
    } else {
        (FontCategory::Unknown, 2, 0.0)
    }
}
