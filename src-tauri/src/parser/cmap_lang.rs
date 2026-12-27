use ttf_parser::Face;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LanguageSupport {
    pub supports_ru: bool,
    pub supports_ua: bool,
    pub supports_heb: bool,
    pub has_niqqud: bool,
    pub supports_yid: bool,
    pub supports_latin: bool,
}

#[inline]
fn has_glyph(face: &Face<'_>, ch: char) -> bool {
    matches!(face.glyph_index(ch), Some(gid) if gid.0 != 0)
}

#[inline]
fn has_cp(face: &Face<'_>, cp: u32) -> bool {
    char::from_u32(cp).map_or(false, |ch| has_glyph(face, ch))
}

pub fn detect_language_support(face: &Face<'_>) -> LanguageSupport {
    // Russian: full uppercase A-Ya (U+0410..=U+042F) + Yo (U+0401), OR lowercase equivalent.
    let ru_upper = (0x0410u32..=0x042F).all(|cp| has_cp(face, cp)) && has_glyph(face, 'Ё');
    let ru_lower = (0x0430u32..=0x044F).all(|cp| has_cp(face, cp)) && has_glyph(face, 'ё');
    let supports_ru = ru_upper || ru_lower;

    // Ukrainian: 33-letter alphabet (excludes Russian hard sign, yery, and e;
    // requires matching-case Ye U+0404/0454, I U+0406/0456, Yi U+0407/0457, and Ghe U+0490/0491).
    let ua_upper_base = (0x0410u32..=0x0429).all(|cp| has_cp(face, cp))
        && [0x042Cu32, 0x042E, 0x042F]
            .iter()
            .all(|&cp| has_cp(face, cp));
    let ua_upper_extra = [0x0404u32, 0x0406, 0x0407, 0x0490]
        .iter()
        .all(|&cp| has_cp(face, cp));

    let ua_lower_base = (0x0430u32..=0x0449).all(|cp| has_cp(face, cp))
        && [0x044Cu32, 0x044E, 0x044F]
            .iter()
            .all(|&cp| has_cp(face, cp));
    let ua_lower_extra = [0x0454u32, 0x0456, 0x0457, 0x0491]
        .iter()
        .all(|&cp| has_cp(face, cp));

    let supports_ua = (ua_upper_base && ua_upper_extra) || (ua_lower_base && ua_lower_extra);

    // Hebrew: all 27 letters Alef (U+05D0) through Tav (U+05EA), including final forms.
    let supports_heb = (0x05D0u32..=0x05EA).all(|cp| has_cp(face, cp));

    // Niqqud: full Hebrew plus at least 5 vowel/dagesh marks from U+05B0..=U+05BC.
    let niqqud_count = if supports_heb {
        (0x05B0u32..=0x05BC)
            .filter(|&cp| has_cp(face, cp))
            .count()
    } else {
        0
    };
    let has_niqqud = supports_heb && niqqud_count >= 5;

    // Yiddish: full Hebrew plus all 3 digraphs (double vav, vav yod, double yod).
    let supports_yid = supports_heb
        && [0x05F0u32, 0x05F1, 0x05F2]
            .iter()
            .all(|&cp| has_cp(face, cp));

    // Basic Latin: all A..=Z OR all a..=z.
    let supports_latin =
        ('A'..='Z').all(|ch| has_glyph(face, ch)) || ('a'..='z').all(|ch| has_glyph(face, ch));

    LanguageSupport {
        supports_ru,
        supports_ua,
        supports_heb,
        has_niqqud,
        supports_yid,
        supports_latin,
    }
}
