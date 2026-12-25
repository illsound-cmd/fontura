use crate::ipc_types::{ActivationBatchResult, ActivationScope, FontActionError};
use std::path::Path;

pub trait FontActivator: Send + Sync {
    fn activate_batch(
        &self,
        items: &[(String, String)],
        scope: ActivationScope,
    ) -> ActivationBatchResult;

    fn deactivate_batch(
        &self,
        items: &[(String, String)],
        scope: ActivationScope,
    ) -> ActivationBatchResult;

    fn broadcast_font_change(&self) -> bool;
}

pub fn is_windows_system_font(path: &Path) -> bool {
    let normalized = path
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    normalized.starts_with("c:\\windows\\fonts\\")
        || normalized == "c:\\windows\\fonts"
        || normalized.starts_with("\\\\?\\c:\\windows\\fonts\\")
        || normalized.contains("\\windows\\fonts\\")
}

#[derive(Debug, Default, Clone)]
pub struct Win32FontManager;

impl Win32FontManager {
    pub fn new() -> Self {
        Self
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        AddFontResourceExW, AddFontResourceW, RemoveFontResourceExW, RemoveFontResourceW,
        FR_PRIVATE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_FONTCHANGE,
    };

    fn to_wide_null(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    pub fn broadcast_font_change_impl() -> bool {
        let mut result: usize = 0;
        let lres = unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_FONTCHANGE,
                WPARAM(0),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                5000,
                Some(&mut result),
            )
        };
        lres.0 != 0
    }

    pub fn activate_batch_impl(
        items: &[(String, String)],
        scope: ActivationScope,
    ) -> ActivationBatchResult {
        if items.is_empty() {
            return ActivationBatchResult {
                succeeded_ids: Vec::new(),
                failed: Vec::new(),
                broadcast_sent: false,
            };
        }

        let mut succeeded_ids = Vec::with_capacity(items.len());
        let mut failed = Vec::new();

        for (font_id, file_path) in items {
            let path = Path::new(file_path);
            if !path.exists() {
                failed.push(FontActionError {
                    font_id: font_id.clone(),
                    file_path: file_path.clone(),
                    message: "Font file does not exist on disk".to_string(),
                });
                continue;
            }

            let wide = to_wide_null(path);
            let added = match scope {
                ActivationScope::Session => unsafe {
                    AddFontResourceW(PCWSTR::from_raw(wide.as_ptr()))
                },
                ActivationScope::Private => unsafe {
                    AddFontResourceExW(PCWSTR::from_raw(wide.as_ptr()), FR_PRIVATE, None)
                },
            };

            if added > 0 {
                succeeded_ids.push(font_id.clone());
            } else {
                let api_name = match scope {
                    ActivationScope::Session => "AddFontResourceW",
                    ActivationScope::Private => "AddFontResourceExW(FR_PRIVATE)",
                };
                failed.push(FontActionError {
                    font_id: font_id.clone(),
                    file_path: file_path.clone(),
                    message: format!("{api_name} returned 0 (invalid, unsupported, or locked font file)"),
                });
            }
        }

        let broadcast_sent =
            matches!(scope, ActivationScope::Session) && !succeeded_ids.is_empty() && broadcast_font_change_impl();

        ActivationBatchResult {
            succeeded_ids,
            failed,
            broadcast_sent,
        }
    }

    pub fn deactivate_batch_impl(
        items: &[(String, String)],
        scope: ActivationScope,
    ) -> ActivationBatchResult {
        if items.is_empty() {
            return ActivationBatchResult {
                succeeded_ids: Vec::new(),
                failed: Vec::new(),
                broadcast_sent: false,
            };
        }

        let mut succeeded_ids = Vec::with_capacity(items.len());
        let mut failed = Vec::new();

        for (font_id, file_path) in items {
            let path = Path::new(file_path);
            let wide = to_wide_null(path);
            let removed = match scope {
                ActivationScope::Session => unsafe {
                    RemoveFontResourceW(PCWSTR::from_raw(wide.as_ptr())).as_bool()
                },
                ActivationScope::Private => unsafe {
                    RemoveFontResourceExW(PCWSTR::from_raw(wide.as_ptr()), FR_PRIVATE.0, None)
                        .as_bool()
                },
            };

            if removed {
                succeeded_ids.push(font_id.clone());
            } else {
                let api_name = match scope {
                    ActivationScope::Session => "RemoveFontResourceW",
                    ActivationScope::Private => "RemoveFontResourceExW(FR_PRIVATE)",
                };
                failed.push(FontActionError {
                    font_id: font_id.clone(),
                    file_path: file_path.clone(),
                    message: format!("{api_name} returned FALSE (font not active or still in use)"),
                });
            }
        }

        let broadcast_sent =
            matches!(scope, ActivationScope::Session) && !succeeded_ids.is_empty() && broadcast_font_change_impl();

        ActivationBatchResult {
            succeeded_ids,
            failed,
            broadcast_sent,
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn broadcast_font_change_impl() -> bool {
        false
    }

    pub fn activate_batch_impl(
        items: &[(String, String)],
        _scope: ActivationScope,
    ) -> ActivationBatchResult {
        let failed = items
            .iter()
            .map(|(font_id, file_path)| FontActionError {
                font_id: font_id.clone(),
                file_path: file_path.clone(),
                message: "Win32 font activation is only available on Windows".to_string(),
            })
            .collect();
        ActivationBatchResult {
            succeeded_ids: Vec::new(),
            failed,
            broadcast_sent: false,
        }
    }

    pub fn deactivate_batch_impl(
        items: &[(String, String)],
        _scope: ActivationScope,
    ) -> ActivationBatchResult {
        let failed = items
            .iter()
            .map(|(font_id, file_path)| FontActionError {
                font_id: font_id.clone(),
                file_path: file_path.clone(),
                message: "Win32 font deactivation is only available on Windows".to_string(),
            })
            .collect();
        ActivationBatchResult {
            succeeded_ids: Vec::new(),
            failed,
            broadcast_sent: false,
        }
    }
}

impl FontActivator for Win32FontManager {
    fn activate_batch(
        &self,
        items: &[(String, String)],
        scope: ActivationScope,
    ) -> ActivationBatchResult {
        platform::activate_batch_impl(items, scope)
    }

    fn deactivate_batch(
        &self,
        items: &[(String, String)],
        scope: ActivationScope,
    ) -> ActivationBatchResult {
        platform::deactivate_batch_impl(items, scope)
    }

    fn broadcast_font_change(&self) -> bool {
        platform::broadcast_font_change_impl()
    }
}

#[cfg(test)]
pub mod mock {
    use super::*;
    use std::collections::HashSet;
    use std::sync::{Arc, Mutex};

    #[derive(Debug, Default)]
    struct MockInner {
        activated: Vec<(String, ActivationScope)>,
        deactivated: Vec<(String, ActivationScope)>,
        broadcast_count: usize,
        fail_ids: HashSet<String>,
    }

    #[derive(Clone, Default)]
    pub struct MockFontManager {
        inner: Arc<Mutex<MockInner>>,
    }

    impl MockFontManager {
        pub fn new() -> Self {
            Self::default()
        }

        pub fn activated_paths(&self) -> Vec<String> {
            self.inner
                .lock()
                .map(|g| g.activated.iter().map(|(p, _)| p.clone()).collect())
                .unwrap_or_default()
        }

        pub fn deactivated_paths(&self) -> Vec<String> {
            self.inner
                .lock()
                .map(|g| g.deactivated.iter().map(|(p, _)| p.clone()).collect())
                .unwrap_or_default()
        }

        pub fn broadcast_count(&self) -> usize {
            self.inner.lock().map(|g| g.broadcast_count).unwrap_or(0)
        }

        #[allow(dead_code)]
        pub fn fail_font_id(&self, font_id: &str) {
            if let Ok(mut g) = self.inner.lock() {
                g.fail_ids.insert(font_id.to_string());
            }
        }
    }

    impl FontActivator for MockFontManager {
        fn activate_batch(
            &self,
            items: &[(String, String)],
            scope: ActivationScope,
        ) -> ActivationBatchResult {
            let mut succeeded_ids = Vec::new();
            let mut failed = Vec::new();
            if let Ok(mut g) = self.inner.lock() {
                for (id, path) in items {
                    if g.fail_ids.contains(id) {
                        failed.push(FontActionError {
                            font_id: id.clone(),
                            file_path: path.clone(),
                            message: "Mock activation failure".to_string(),
                        });
                    } else {
                        g.activated.push((path.clone(), scope));
                        succeeded_ids.push(id.clone());
                    }
                }
                let broadcast_sent =
                    matches!(scope, ActivationScope::Session) && !succeeded_ids.is_empty();
                if broadcast_sent {
                    g.broadcast_count += 1;
                }
                return ActivationBatchResult {
                    succeeded_ids,
                    failed,
                    broadcast_sent,
                };
            }
            ActivationBatchResult {
                succeeded_ids,
                failed,
                broadcast_sent: false,
            }
        }

        fn deactivate_batch(
            &self,
            items: &[(String, String)],
            scope: ActivationScope,
        ) -> ActivationBatchResult {
            let mut succeeded_ids = Vec::new();
            let mut failed = Vec::new();
            if let Ok(mut g) = self.inner.lock() {
                for (id, path) in items {
                    if g.fail_ids.contains(id) {
                        failed.push(FontActionError {
                            font_id: id.clone(),
                            file_path: path.clone(),
                            message: "Mock deactivation failure".to_string(),
                        });
                    } else {
                        g.deactivated.push((path.clone(), scope));
                        succeeded_ids.push(id.clone());
                    }
                }
                let broadcast_sent =
                    matches!(scope, ActivationScope::Session) && !succeeded_ids.is_empty();
                if broadcast_sent {
                    g.broadcast_count += 1;
                }
                return ActivationBatchResult {
                    succeeded_ids,
                    failed,
                    broadcast_sent,
                };
            }
            ActivationBatchResult {
                succeeded_ids,
                failed,
                broadcast_sent: false,
            }
        }

        fn broadcast_font_change(&self) -> bool {
            if let Ok(mut g) = self.inner.lock() {
                g.broadcast_count += 1;
                true
            } else {
                false
            }
        }
    }
}
