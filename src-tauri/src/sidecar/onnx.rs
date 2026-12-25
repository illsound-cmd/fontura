use crate::db::Database;
use crate::ipc_types::{FontCategory, OnnxClassifyResult};
use crate::sidecar::runner::run_sidecar;

pub fn classify_font_visual(db: &Database, font_id: &str) -> Result<OnnxClassifyResult, String> {
    let font = db
        .get_font_by_id(font_id)?
        .ok_or_else(|| format!("Font not found: {font_id}"))?;

    let settings = db.get_settings()?;
    let model_path = settings.onnx_model_path.unwrap_or_default();

    let val = run_sidecar(&[
        "classify-visual",
        "--font",
        &font.file_path,
        "--model",
        &model_path,
    ])?;

    let status = val
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();
    let category = val
        .get("category")
        .and_then(|v| v.as_str())
        .map(FontCategory::from_db_str);
    let confidence = val
        .get("confidence")
        .and_then(|v| v.as_f64())
        .map(|c| c as f32);
    let message = val
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if status == "classified" {
        if let Some(cat) = category {
            db.update_font_classification(font_id, cat, 3, confidence.unwrap_or(0.0))?;
        }
    }

    Ok(OnnxClassifyResult {
        font_id: font_id.to_string(),
        status,
        category,
        confidence,
        message,
    })
}
