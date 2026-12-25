use crate::core::win32_fonts::FontActivator;
use crate::db::Database;
use crate::ipc_types::{
    ActivationBatchResult, ActivationScope, SandboxCommitResult, SandboxSession,
};
use std::collections::HashSet;

pub fn start_sandbox_session(
    db: &Database,
    activator: &dyn FontActivator,
    scope: ActivationScope,
    name: &str,
    initial_font_ids: &[String],
) -> Result<SandboxSession, String> {
    let fonts = db.get_fonts_by_ids(initial_font_ids)?;

    let initial_entries: Vec<(String, bool)> = fonts
        .iter()
        .map(|f| (f.id.clone(), f.is_active))
        .collect();

    let to_activate: Vec<(String, String)> = fonts
        .iter()
        .filter(|f| !f.is_active && !f.is_system)
        .map(|f| (f.id.clone(), f.file_path.clone()))
        .collect();

    let session = db.create_sandbox_session(name, &initial_entries)?;

    if !to_activate.is_empty() {
        let batch = activator.activate_batch(&to_activate, scope);
        db.set_font_active_flags(&batch.succeeded_ids, true)?;
    }

    Ok(session)
}

pub fn add_fonts_to_sandbox(
    db: &Database,
    activator: &dyn FontActivator,
    scope: ActivationScope,
    session_id: &str,
    font_ids: &[String],
) -> Result<SandboxSession, String> {
    let existing = db
        .get_sandbox_session(session_id)?
        .ok_or_else(|| format!("Sandbox session not found: {session_id}"))?;
    if !existing.is_active {
        return Err(format!("Sandbox session is already closed: {session_id}"));
    }

    let existing_ids: HashSet<String> = existing.font_ids.into_iter().collect();
    let fonts = db.get_fonts_by_ids(font_ids)?;

    let mut new_entries = Vec::new();
    let mut to_activate = Vec::new();
    for font in &fonts {
        if existing_ids.contains(&font.id) {
            continue;
        }
        new_entries.push((font.id.clone(), font.is_active));
        if !font.is_active && !font.is_system {
            to_activate.push((font.id.clone(), font.file_path.clone()));
        }
    }

    let updated = db.add_sandbox_fonts(session_id, &new_entries)?;

    if !to_activate.is_empty() {
        let batch = activator.activate_batch(&to_activate, scope);
        db.set_font_active_flags(&batch.succeeded_ids, true)?;
    }

    Ok(updated)
}

pub fn toggle_sandbox_keep(
    db: &Database,
    session_id: &str,
    font_id: &str,
    kept: bool,
) -> Result<SandboxSession, String> {
    let existing = db
        .get_sandbox_session(session_id)?
        .ok_or_else(|| format!("Sandbox session not found: {session_id}"))?;
    if !existing.is_active {
        return Err(format!("Sandbox session is already closed: {session_id}"));
    }
    db.set_sandbox_keep(session_id, font_id, kept)
}

pub fn commit_sandbox_session(
    db: &Database,
    activator: &dyn FontActivator,
    scope: ActivationScope,
    session_id: &str,
    target_collection_name: &str,
    target_collection_id: Option<&str>,
) -> Result<SandboxCommitResult, String> {
    let session = db
        .get_sandbox_session(session_id)?
        .ok_or_else(|| format!("Sandbox session not found: {session_id}"))?;
    if !session.is_active {
        return Err(format!("Sandbox session is already closed: {session_id}"));
    }

    let entries = db.get_sandbox_font_entries(session_id)?;

    let target_collection = if let Some(col_id) = target_collection_id.filter(|s| !s.trim().is_empty()) {
        db.get_collection_by_id(col_id)?
            .ok_or_else(|| format!("Target collection not found: {col_id}"))?
    } else {
        let fallback_name = if target_collection_name.trim().is_empty() {
            session.name.as_str()
        } else {
            target_collection_name.trim()
        };
        db.get_or_create_collection(fallback_name, "#EAEAEA")?
    };

    let kept_ids: Vec<String> = entries
        .iter()
        .filter(|e| e.is_kept)
        .map(|e| e.font_id.clone())
        .collect();

    if !kept_ids.is_empty() {
        db.add_fonts_to_collection(&target_collection.id, &kept_ids)?;
    }

    let to_deactivate: Vec<(String, String)> = entries
        .iter()
        .filter(|e| !e.is_kept && !e.is_pinned && !e.is_system && !e.was_previously_active)
        .map(|e| (e.font_id.clone(), e.file_path.clone()))
        .collect();

    let (deactivated_count, broadcast_sent) = if to_deactivate.is_empty() {
        (0, false)
    } else {
        let batch = activator.deactivate_batch(&to_deactivate, scope);
        db.set_font_active_flags(&batch.succeeded_ids, false)?;
        (batch.succeeded_ids.len(), batch.broadcast_sent)
    };

    db.close_sandbox_session(session_id)?;

    Ok(SandboxCommitResult {
        session_id: session_id.to_string(),
        target_collection_id: target_collection.id,
        target_collection_name: target_collection.name,
        committed_count: kept_ids.len(),
        deactivated_count,
        broadcast_sent,
    })
}

pub fn discard_sandbox_session(
    db: &Database,
    activator: &dyn FontActivator,
    scope: ActivationScope,
    session_id: &str,
) -> Result<ActivationBatchResult, String> {
    let session = db
        .get_sandbox_session(session_id)?
        .ok_or_else(|| format!("Sandbox session not found: {session_id}"))?;
    if !session.is_active {
        return Err(format!("Sandbox session is already closed: {session_id}"));
    }

    let entries = db.get_sandbox_font_entries(session_id)?;

    let to_deactivate: Vec<(String, String)> = entries
        .iter()
        .filter(|e| !e.is_pinned && !e.is_system && !e.was_previously_active)
        .map(|e| (e.font_id.clone(), e.file_path.clone()))
        .collect();

    let batch = if to_deactivate.is_empty() {
        ActivationBatchResult {
            succeeded_ids: Vec::new(),
            failed: Vec::new(),
            broadcast_sent: false,
        }
    } else {
        let res = activator.deactivate_batch(&to_deactivate, scope);
        db.set_font_active_flags(&res.succeeded_ids, false)?;
        res
    };

    db.close_sandbox_session(session_id)?;

    Ok(batch)
}
