export type FontCategory =
  | "SansSerif"
  | "Serif"
  | "SlabSerif"
  | "Display"
  | "Script"
  | "Handwriting"
  | "Monospace"
  | "Blackletter"
  | "Stencil"
  | "Ornament"
  | "Unknown";

export type ActivationScope = "session" | "private";

export type SmartCollectionKey =
  | "all"
  | "active"
  | "pinned"
  | "ru"
  | "ua"
  | "heb"
  | "heb_niqqud"
  | "yid"
  | "variable";

export interface VariableAxis {
  tag: string;
  name: string;
  minValue: number;
  defaultValue: number;
  maxValue: number;
}

export interface FontRecord {
  id: string;
  filePath: string;
  faceIndex: number;
  folderId: string;
  relativeDir: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  familyName: string;
  subfamilyName: string;
  fullName: string;
  postscriptName: string;
  weight: number;
  width: number;
  isItalic: boolean;
  isVariable: boolean;
  isMonospaced: boolean;
  glyphCount: number;
  variableAxes: VariableAxis[];
  opentypeFeatures: string[];
  supportsRu: boolean;
  supportsUa: boolean;
  supportsHeb: boolean;
  hasNiqqud: boolean;
  supportsYid: boolean;
  supportsLatin: boolean;
  category: FontCategory;
  classificationTier: number;
  classificationConfidence: number;
  isActive: boolean;
  isPinned: boolean;
  isSystem: boolean;
  source: string;
  collectionIds: string[];
  tags: string[];
}

export interface FolderTreeNode {
  relativeDir: string;
  name: string;
  fontCount: number;
  children: FolderTreeNode[];
}

export interface WatchedFolderNode {
  id: string;
  path: string;
  name: string;
  fontCount: number;
  lastScannedAt: string | null;
  subdirs: FolderTreeNode[];
}

export interface CollectionRecord {
  id: string;
  name: string;
  color: string;
  fontCount: number;
  createdAt: string;
}

export interface SandboxSession {
  id: string;
  name: string;
  isActive: boolean;
  fontIds: string[];
  keptFontIds: string[];
  createdAt: string;
}

export interface LibraryStats {
  totalFonts: number;
  activeFonts: number;
  pinnedFonts: number;
  ruCount: number;
  uaCount: number;
  hebCount: number;
  niqqudCount: number;
  yidCount: number;
  variableCount: number;
  categoryCounts: Record<string, number>;
}

export interface FontFilterQuery {
  search?: string | null;
  folderId?: string | null;
  relativeDir?: string | null;
  smartCollection?: string | null;
  collectionId?: string | null;
  sandboxSessionId?: string | null;
  category?: FontCategory | null;
  weightMin?: number | null;
  weightMax?: number | null;
  onlyActive?: boolean | null;
  sortBy?: string | null;
  sortDesc?: boolean | null;
}

export interface AppSettings {
  restoreActiveOnStartup: boolean;
  activationScope: ActivationScope;
  onnxModelPath: string | null;
  theme: string;
}

export interface ScanReport {
  scannedFiles: number;
  indexedFaces: number;
  skippedUnchanged: number;
  failedFiles: number;
  errors: string[];
  durationMs: number;
}

export interface FontActionError {
  fontId: string;
  filePath: string;
  message: string;
}

export interface ActivationBatchResult {
  succeededIds: string[];
  failed: FontActionError[];
  broadcastSent: boolean;
}

export interface CleanSlateResult {
  deactivatedCount: number;
  preservedPinnedCount: number;
  preservedSystemCount: number;
  broadcastSent: boolean;
}

export interface SandboxCommitResult {
  sessionId: string;
  targetCollectionId: string;
  targetCollectionName: string;
  committedCount: number;
  deactivatedCount: number;
  broadcastSent: boolean;
}

export interface GlyphEntry {
  codepoint: number;
  ch: string;
  hex: string;
  glyphId: number;
  name: string | null;
}

export interface GlyphPage {
  fontId: string;
  totalGlyphs: number;
  offset: number;
  limit: number;
  glyphs: GlyphEntry[];
}

export interface ConvertRequest {
  fontIds: string[];
  targetFormat: string;
  outputDir: string;
}

export interface ConvertedFile {
  fontId: string;
  sourcePath: string;
  outputPath: string;
  format: string;
  ok: boolean;
  error: string | null;
}

export interface ConvertResult {
  total: number;
  succeeded: number;
  failed: number;
  files: ConvertedFile[];
}

export interface SvgInjectRequest {
  fontId: string;
  unicodeHex: string;
  svgPath: string;
  outputPath?: string | null;
  glyphWidth?: number | null;
}

export interface SvgInjectResult {
  ok: boolean;
  outputPath: string;
  codepointHex: string;
  message: string;
}

export interface GoogleFontEntry {
  family: string;
  category: string;
  subsets: string[];
  variants: string[];
  isCached: boolean;
}

export interface ZipExportRequest {
  collectionId: string;
  outputZipPath: string;
}

export interface ZipExportResult {
  ok: boolean;
  outputZipPath: string;
  includedFiles: number;
  totalBytes: number;
}

export interface OnnxClassifyResult {
  fontId: string;
  status: string;
  category: FontCategory | null;
  confidence: number | null;
  message: string;
}

export type SystemFontScope = "system" | "user";

export interface SystemFontEntry {
  id: string;
  filePath: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  installedAt: number;
  faceIndex: number;
  familyName: string;
  subfamilyName: string;
  fullName: string;
  weight: number;
  width: number;
  isItalic: boolean;
  isVariable: boolean;
  variableAxes: VariableAxis[];
  glyphCount: number;
  scope: SystemFontScope;
  registryValueName: string | null;
  isProtectedOs: boolean;
  protectionReason: string | null;
}

export interface SystemFontsReport {
  entries: SystemFontEntry[];
  totalFiles: number;
  totalBytes: number;
  variableCount: number;
  userInstalledCount: number;
  protectedCount: number;
  durationMs: number;
}

export interface UninstallSystemFontsRequest {
  filePaths: string[];
  moveToDir?: string | null;
  scheduleRebootOnLock: boolean;
}

export interface UninstallFontOutcome {
  filePath: string;
  fileName: string;
  status: string;
  movedToPath: string | null;
  registryRemoved: boolean;
  error: string | null;
}

export interface UninstallSystemFontsResult {
  removedCount: number;
  scheduledRebootCount: number;
  failedCount: number;
  freedBytes: number;
  broadcastSent: boolean;
  usedElevation: boolean;
  outcomes: UninstallFontOutcome[];
}

