use crate::core::win32_fonts::FontActivator;
use crate::db::Database;
use crate::ipc_types::{ActivationScope, CleanSlateResult};

pub fn execute_clean_slate(
    db: &Database,
    activator: &dyn FontActivator,
    scope: ActivationScope,
) -> Result<CleanSlateResult, String> {
    let active_rows = db.get_active_non_system_fonts()?;
    let mut to_deactivate = Vec::new();
    let mut preserved_pinned_count = 0usize;

    for (id, file_path, is_pinned) in active_rows {
        if is_pinned {
            preserved_pinned_count += 1;
        } else {
            to_deactivate.push((id, file_path));
        }
    }

    let (_, preserved_system_count) = db.count_active_preserved()?;

    if to_deactivate.is_empty() {
        return Ok(CleanSlateResult {
            deactivated_count: 0,
            preserved_pinned_count,
            preserved_system_count,
            broadcast_sent: false,
        });
    }

    let batch = activator.deactivate_batch(&to_deactivate, scope);
    db.set_font_active_flags(&batch.succeeded_ids, false)?;

    Ok(CleanSlateResult {
        deactivated_count: batch.succeeded_ids.len(),
        preserved_pinned_count,
        preserved_system_count,
        broadcast_sent: batch.broadcast_sent,
    })
}
