pub mod clean_slate;
pub mod sandbox;
pub mod system_fonts;
pub mod watcher;
pub mod win32_fonts;

use crate::db::Database;
use std::sync::{Arc, Mutex};
use watcher::FolderWatcher;
use win32_fonts::FontActivator;

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Database>,
    pub font_manager: Arc<dyn FontActivator>,
    pub watcher: Arc<Mutex<FolderWatcher>>,
}

#[cfg(test)]
mod tests;
