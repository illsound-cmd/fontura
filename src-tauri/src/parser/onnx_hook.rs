use crate::ipc_types::FontCategory;

pub const RENDER_SPECIMEN_TEXT: &str = "HgA";

pub const VISUAL_CONFIDENCE_THRESHOLD: f32 = 0.70;

pub fn needs_visual_classification(category: FontCategory, confidence: f32) -> bool {
    category == FontCategory::Unknown || confidence < VISUAL_CONFIDENCE_THRESHOLD
}

/// Extension hook for an optional visual ONNX font classifier.
/// Implementations render `RENDER_SPECIMEN_TEXT` and return `(category, confidence)`.
pub trait VisualClassifierHook: Send + Sync {
    fn classify_rendered(&self, font_path: &str, face_index: u32) -> Option<(FontCategory, f32)>;
}
