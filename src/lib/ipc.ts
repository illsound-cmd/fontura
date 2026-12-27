import { invoke } from "@tauri-apps/api/core";
import type {
  ActivationBatchResult,
  AppSettings,
  CleanSlateResult,
  CollectionRecord,
  ConvertRequest,
  ConvertResult,
  FontFilterQuery,
  FontRecord,
  GlyphPage,
  GoogleFontEntry,
  LibraryStats,
  OnnxClassifyResult,
  SandboxCommitResult,
  SandboxSession,
  ScanReport,
  SvgInjectRequest,
  SvgInjectResult,
  SystemFontsReport,
  UninstallSystemFontsRequest,
  UninstallSystemFontsResult,
  WatchedFolderNode,
  ZipExportRequest,
  ZipExportResult,
} from "../types/ipc";

export const api = {
  // Library & Scanning
  getLibraryStats: () => invoke<LibraryStats>("get_library_stats"),
  queryFonts: (query: FontFilterQuery) =>
    invoke<FontRecord[]>("query_fonts", { query }),
  getFontById: (fontId: string) =>
    invoke<FontRecord | null>("get_font_by_id", { fontId }),
  getWatchedFolders: () => invoke<WatchedFolderNode[]>("get_watched_folders"),
  addWatchedFolder: (path: string) =>
    invoke<ScanReport>("add_watched_folder", { path }),
  removeWatchedFolder: (folderId: string) =>
    invoke<void>("remove_watched_folder", { folderId }),
  rescanFolders: (folderId?: string | null) =>
    invoke<ScanReport>("rescan_folders", { folderId: folderId ?? null }),
  getFontBytes: (fontId: string) =>
    invoke<ArrayBuffer>("get_font_bytes", { fontId }),
  getFontGlyphs: (
    fontId: string,
    block: string,
    offset: number,
    limit: number
  ) =>
    invoke<GlyphPage>("get_font_glyphs", { fontId, block, offset, limit }),

  // Activation & Clean Slate
  setFontsActive: (fontIds: string[], active: boolean) =>
    invoke<ActivationBatchResult>("set_fonts_active", { fontIds, active }),
  setFontPinned: (fontId: string, pinned: boolean) =>
    invoke<boolean>("set_font_pinned", { fontId, pinned }),
  cleanSlate: () => invoke<CleanSlateResult>("clean_slate"),

  // Collections & Tags
  listCollections: () => invoke<CollectionRecord[]>("list_collections"),
  createCollection: (name: string, color?: string) =>
    invoke<CollectionRecord>("create_collection", {
      name,
      color: color ?? "#EAEAEA",
    }),
  deleteCollection: (collectionId: string) =>
    invoke<void>("delete_collection", { collectionId }),
  addFontsToCollection: (collectionId: string, fontIds: string[]) =>
    invoke<void>("add_fonts_to_collection", { collectionId, fontIds }),
  removeFontFromCollection: (collectionId: string, fontId: string) =>
    invoke<void>("remove_font_from_collection", { collectionId, fontId }),
  setFontTags: (fontId: string, tags: string[]) =>
    invoke<string[]>("set_font_tags", { fontId, tags }),

  // Sandbox Mode
  listSandboxSessions: () => invoke<SandboxSession[]>("list_sandbox_sessions"),
  startSandboxSession: (name: string, initialFontIds: string[]) =>
    invoke<SandboxSession>("start_sandbox_session", { name, initialFontIds }),
  addFontsToSandbox: (sessionId: string, fontIds: string[]) =>
    invoke<SandboxSession>("add_fonts_to_sandbox", { sessionId, fontIds }),
  toggleSandboxKeep: (sessionId: string, fontId: string, kept: boolean) =>
    invoke<SandboxSession>("toggle_sandbox_keep", { sessionId, fontId, kept }),
  commitSandboxSession: (
    sessionId: string,
    targetCollectionName: string,
    targetCollectionId?: string | null
  ) =>
    invoke<SandboxCommitResult>("commit_sandbox_session", {
      sessionId,
      targetCollectionName,
      targetCollectionId: targetCollectionId ?? null,
    }),
  discardSandboxSession: (sessionId: string) =>
    invoke<ActivationBatchResult>("discard_sandbox_session", { sessionId }),

  // Settings
  getSettings: () => invoke<AppSettings>("get_settings"),
  updateSettings: (settings: AppSettings) =>
    invoke<AppSettings>("update_settings", { settings }),

  // Phase 2 — Sidecar & Power Tools
  convertFonts: (request: ConvertRequest) =>
    invoke<ConvertResult>("convert_fonts", { request }),
  injectSvgGlyph: (request: SvgInjectRequest) =>
    invoke<SvgInjectResult>("inject_svg_glyph", { request }),
  fetchGoogleFontsCatalog: (
    search?: string,
    subset?: string,
    category?: string
  ) =>
    invoke<GoogleFontEntry[]>("fetch_google_fonts_catalog", {
      search: search ?? null,
      subset: subset ?? null,
      category: category ?? null,
    }),
  installGoogleFont: (family: string, activateNow: boolean) =>
    invoke<FontRecord[]>("install_google_font", { family, activateNow }),
  exportCollectionZip: (request: ZipExportRequest) =>
    invoke<ZipExportResult>("export_collection_zip", { request }),
  classifyFontVisual: (fontId: string) =>
    invoke<OnnxClassifyResult>("classify_font_visual", { fontId }),

  // v1.1.0 — Explorer & Windows Fonts Manager
  revealInExplorer: (filePath: string) =>
    invoke<void>("reveal_in_explorer", { filePath }),
  scanSystemFonts: () => invoke<SystemFontsReport>("scan_system_fonts"),
  uninstallSystemFonts: (request: UninstallSystemFontsRequest) =>
    invoke<UninstallSystemFontsResult>("uninstall_system_fonts", { request }),
  getSystemFontBytes: (filePath: string) =>
    invoke<ArrayBuffer>("get_system_font_bytes", { filePath }),
};
