import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { Columns2, Pin, Wrench, X } from "lucide-react";
import { api } from "./lib/ipc";
import { clearFontLoaderFailures } from "./lib/fontLoader";
import { FontList } from "./components/FontList";
import { SandboxBanner } from "./components/SandboxBanner";
import { SettingsView } from "./components/SettingsView";
import {
  formatCategoryLabel,
  Sidebar,
  type LibrarySelection,
  type NavTab,
} from "./components/Sidebar";
import { ToastStack, type ToastItem, type ToastTone } from "./components/Toast";
import { SCRIPT_PRESETS, TopControlBar } from "./components/TopControlBar";
import type {
  AppSettings,
  CollectionRecord,
  FontFilterQuery,
  FontRecord,
  LibraryStats,
  SandboxSession,
  WatchedFolderNode,
} from "./types/ipc";

const EMPTY_STATS: LibraryStats = {
  totalFonts: 0,
  activeFonts: 0,
  pinnedFonts: 0,
  ruCount: 0,
  uaCount: 0,
  hebCount: 0,
  niqqudCount: 0,
  yidCount: 0,
  variableCount: 0,
  categoryCounts: {},
};

const DEFAULT_SETTINGS: AppSettings = {
  restoreActiveOnStartup: true,
  activationScope: "session",
  onnxModelPath: null,
  theme: "dark",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "Unexpected error";
}

function buildFilterQuery(
  selection: LibrarySelection,
  searchQuery: string
): FontFilterQuery {
  const query: FontFilterQuery = {
    search: searchQuery.trim().length > 0 ? searchQuery.trim() : null,
  };

  switch (selection.kind) {
    case "smart":
      query.smartCollection = selection.key === "all" ? null : selection.key;
      break;
    case "category":
      query.category = selection.category;
      break;
    case "collection":
      query.collectionId = selection.collectionId;
      break;
    case "sandbox":
      query.sandboxSessionId = selection.sessionId;
      break;
    case "folder":
      query.folderId = selection.folderId;
      query.relativeDir = selection.relativeDir;
      break;
  }

  return query;
}

interface Phase2PlaceholderProps {
  title: string;
  description: string;
  icon: JSX.Element;
}

function Phase2Placeholder({
  title,
  description,
  icon,
}: Phase2PlaceholderProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-canvas px-6 text-center">
      <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-sm border border-border bg-panel text-muted">
        {icon}
      </div>
      <div className="mb-1.5 rounded-sm border border-border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.18em] text-dim">
        Phase 2
      </div>
      <h2 className="mb-2 text-lg font-light tracking-tight text-ink">
        {title}
      </h2>
      <p className="max-w-sm text-xs leading-relaxed text-muted">
        {description}
      </p>
    </div>
  );
}

interface InspectorStubDrawerProps {
  font: FontRecord;
  onClose: () => void;
  onToggleActive: (font: FontRecord) => void;
  onTogglePin: (font: FontRecord) => void;
}

function InspectorStubDrawer({
  font,
  onClose,
  onToggleActive,
  onTogglePin,
}: InspectorStubDrawerProps) {
  const scripts: string[] = [];
  if (font.supportsLatin) scripts.push("LAT");
  if (font.supportsRu) scripts.push("RU");
  if (font.supportsUa) scripts.push("UA");
  if (font.supportsHeb) scripts.push("HEB");
  if (font.hasNiqqud) scripts.push("NIQ");
  if (font.supportsYid) scripts.push("YID");

  const metaRows: { label: string; value: string }[] = [
    { label: "Full Name", value: font.fullName },
    { label: "PostScript", value: font.postscriptName },
    { label: "Category", value: formatCategoryLabel(font.category) },
    {
      label: "Classification",
      value: `Tier ${font.classificationTier} (${Math.round(font.classificationConfidence * 100)}%)`,
    },
    { label: "Weight / Width", value: `${font.weight} / ${font.width}` },
    { label: "Glyph Count", value: font.glyphCount.toLocaleString() },
    { label: "Face Index", value: String(font.faceIndex) },
    { label: "File Size", value: formatBytes(font.fileSize) },
    { label: "Source", value: font.source },
  ];

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-border bg-panel">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
        <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-muted">
          Inspector
        </span>
        <button
          type="button"
          onClick={onClose}
          className="flex h-6 w-6 items-center justify-center rounded-sm text-dim transition-colors hover:bg-hover hover:text-ink"
          aria-label="Close inspector"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        <div>
          <h3 className="text-base font-medium leading-tight text-ink">
            {font.familyName}
          </h3>
          <div className="mt-0.5 text-xs text-muted">{font.subfamilyName}</div>

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => onToggleActive(font)}
              className={`h-7 flex-1 rounded-sm border text-[11px] font-medium transition-colors ${
                font.isActive
                  ? "btn-inverted border-transparent"
                  : "border-border bg-surface text-ink hover:bg-hover"
              }`}
            >
              {font.isActive ? "Active" : "Activate"}
            </button>
            <button
              type="button"
              onClick={() => onTogglePin(font)}
              className={`flex h-7 items-center gap-1.5 rounded-sm border px-3 text-[11px] transition-colors ${
                font.isPinned
                  ? "btn-inverted border-transparent font-medium"
                  : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
              }`}
            >
              <Pin className="h-3 w-3" />
              <span>{font.isPinned ? "Pinned" : "Pin"}</span>
            </button>
          </div>
        </div>

        <section className="space-y-2 border-t border-border pt-4">
          {metaRows.map((row) => (
            <div
              key={row.label}
              className="flex items-start justify-between gap-3 text-[11px]"
            >
              <span className="shrink-0 text-dim">{row.label}</span>
              <span className="break-all text-right font-mono text-ink">
                {row.value}
              </span>
            </div>
          ))}
        </section>

        {scripts.length > 0 && (
          <section className="border-t border-border pt-4">
            <div className="mb-2 text-[9px] font-medium uppercase tracking-[0.16em] text-dim">
              Scripts (cmap-verified)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {scripts.map((code) => (
                <span
                  key={code}
                  className="rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink"
                >
                  {code}
                </span>
              ))}
            </div>
          </section>
        )}

        {font.variableAxes.length > 0 && (
          <section className="border-t border-border pt-4">
            <div className="mb-2 text-[9px] font-medium uppercase tracking-[0.16em] text-dim">
              Variable Axes
            </div>
            <div className="space-y-1.5">
              {font.variableAxes.map((axis) => (
                <div
                  key={axis.tag}
                  className="flex items-center justify-between text-[11px]"
                >
                  <span className="text-muted">
                    <code className="mr-1.5 font-mono text-ink">{axis.tag}</code>
                    {axis.name}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-dim">
                    {axis.minValue}–{axis.maxValue}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {font.opentypeFeatures.length > 0 && (
          <section className="border-t border-border pt-4">
            <div className="mb-2 text-[9px] font-medium uppercase tracking-[0.16em] text-dim">
              OpenType Features
            </div>
            <div className="flex flex-wrap gap-1">
              {font.opentypeFeatures.map((tag) => (
                <span
                  key={tag}
                  className="rounded-[2px] border border-border px-1.5 py-px font-mono text-[10px] text-muted"
                >
                  {tag}
                </span>
              ))}
            </div>
          </section>
        )}

        <section className="border-t border-border pt-4">
          <div className="mb-1.5 text-[9px] font-medium uppercase tracking-[0.16em] text-dim">
            File Path
          </div>
          <div className="break-all rounded-sm border border-border bg-surface p-2 font-mono text-[10px] leading-relaxed text-muted">
            {font.filePath}
          </div>
        </section>

        <div className="rounded-sm border border-dashed border-border px-3 py-2 text-[10px] leading-relaxed text-dim">
          Phase 1 Inspector stub — full glyph map, variable axis playground, and
          ONNX visual classification arrive in Phase 2.
        </div>
      </div>
    </aside>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("library");
  const [selection, setSelection] = useState<LibrarySelection>({
    kind: "smart",
    key: "all",
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [previewText, setPreviewText] = useState(SCRIPT_PRESETS[0].text);
  const [previewSize, setPreviewSize] = useState(42);
  const [tracking, setTracking] = useState(0);
  const [lineHeight, setLineHeight] = useState(1.25);

  const [fonts, setFonts] = useState<FontRecord[]>([]);
  const [stats, setStats] = useState<LibraryStats>(EMPTY_STATS);
  const [watchedFolders, setWatchedFolders] = useState<WatchedFolderNode[]>([]);
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [sandboxes, setSandboxes] = useState<SandboxSession[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);

  const [loadingFonts, setLoadingFonts] = useState(true);
  const [isScanning, setIsScanning] = useState(false);
  const [cleanSlateBusy, setCleanSlateBusy] = useState(false);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [inspectedFontId, setInspectedFontId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toastSeqRef = useRef(0);
  const querySeqRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const theme: "dark" | "light" =
    settings.theme === "light" ? "light" : "dark";

  const pushToast = useCallback((message: string, tone: ToastTone = "info") => {
    const id = ++toastSeqRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "light") {
      root.classList.add("light");
      root.classList.remove("dark");
    } else {
      root.classList.add("dark");
      root.classList.remove("light");
    }
  }, [theme]);

  const refreshMeta = useCallback(async () => {
    try {
      const [nextStats, nextFolders, nextCollections, nextSandboxes] =
        await Promise.all([
          api.getLibraryStats(),
          api.getWatchedFolders(),
          api.listCollections(),
          api.listSandboxSessions(),
        ]);
      setStats(nextStats);
      setWatchedFolders(nextFolders);
      setCollections(nextCollections);
      setSandboxes(nextSandboxes);
    } catch (err) {
      pushToast(`Failed to sync library state: ${getErrorMessage(err)}`, "error");
    }
  }, [pushToast]);

  const refreshFonts = useCallback(
    async (sel: LibrarySelection, search: string) => {
      const seq = ++querySeqRef.current;
      setLoadingFonts(true);
      try {
        const result = await api.queryFonts(buildFilterQuery(sel, search));
        if (seq === querySeqRef.current) {
          setFonts(result);
        }
      } catch (err) {
        if (seq === querySeqRef.current) {
          setFonts([]);
          pushToast(`Font query failed: ${getErrorMessage(err)}`, "error");
        }
      } finally {
        if (seq === querySeqRef.current) {
          setLoadingFonts(false);
        }
      }
    },
    [pushToast]
  );

  // Initial load from SQLite
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const loadedSettings = await api.getSettings();
        if (active) setSettings(loadedSettings);
      } catch {
        // Keep dark default if backend unavailable during shell startup
      }
      if (active) {
        await refreshMeta();
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshMeta]);

  // Query fonts whenever selection or search changes
  useEffect(() => {
    void refreshFonts(selection, searchQuery);
  }, [selection, searchQuery, refreshFonts]);

  // Listen for background notify watcher updates
  useEffect(() => {
    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    listen("fontura://library-updated", () => {
      clearFontLoaderFailures();
      void refreshMeta();
      void refreshFonts(selection, searchQuery);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenFn = fn;
      })
      .catch(() => {
        // Ignore when running outside Tauri runtime
      });

    return () => {
      disposed = true;
      if (unlistenFn) unlistenFn();
    };
  }, [refreshMeta, refreshFonts, selection, searchQuery]);

  // Global Ctrl/Cmd+K search shortcut & Escape to close inspector
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setActiveTab("library");
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
      } else if (e.key === "Escape" && inspectedFontId) {
        setInspectedFontId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [inspectedFontId]);

  const activeSandbox = useMemo(() => {
    if (selection.kind !== "sandbox") return null;
    return sandboxes.find((s) => s.id === selection.sessionId) ?? null;
  }, [selection, sandboxes]);

  const inspectedFont = useMemo(() => {
    if (!inspectedFontId) return null;
    return fonts.find((f) => f.id === inspectedFontId) ?? null;
  }, [fonts, inspectedFontId]);

  const isFiltered = useMemo(() => {
    if (searchQuery.trim().length > 0) return true;
    return !(selection.kind === "smart" && selection.key === "all");
  }, [selection, searchQuery]);

  const handleSelectLibrary = useCallback((next: LibrarySelection) => {
    setSelection(next);
    setActiveTab("library");
  }, []);

  const handleResetFilters = useCallback(() => {
    setSearchQuery("");
    setSelection({ kind: "smart", key: "all" });
  }, []);

  const handleToggleTheme = useCallback(() => {
    const nextTheme = theme === "dark" ? "light" : "dark";
    const updated: AppSettings = { ...settings, theme: nextTheme };
    setSettings(updated);
    api.updateSettings(updated).catch((err) => {
      pushToast(`Failed to persist theme: ${getErrorMessage(err)}`, "error");
    });
  }, [settings, theme, pushToast]);

  const handleUpdateSettings = useCallback(
    async (next: AppSettings) => {
      setSavingSettings(true);
      try {
        const saved = await api.updateSettings(next);
        setSettings(saved);
        pushToast("Settings saved", "success");
      } catch (err) {
        pushToast(`Failed to save settings: ${getErrorMessage(err)}`, "error");
      } finally {
        setSavingSettings(false);
      }
    },
    [pushToast]
  );

  const handleAddFolder = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Add Local Font Folder",
      });
      if (typeof selected !== "string" || selected.length === 0) return;

      setIsScanning(true);
      const report = await api.addWatchedFolder(selected);
      clearFontLoaderFailures();
      const baseMsg = `Indexed ${report.indexedFaces} faces from ${report.scannedFiles} files (${report.durationMs}ms)`;
      pushToast(
        report.failedFiles > 0
          ? `${baseMsg} · ${report.failedFiles} failed`
          : baseMsg,
        report.failedFiles > 0 ? "info" : "success"
      );
      await Promise.all([refreshMeta(), refreshFonts(selection, searchQuery)]);
    } catch (err) {
      pushToast(`Failed to add folder: ${getErrorMessage(err)}`, "error");
    } finally {
      setIsScanning(false);
    }
  }, [pushToast, refreshMeta, refreshFonts, selection, searchQuery]);

  const handleRemoveFolder = useCallback(
    async (folderId: string) => {
      try {
        await api.removeWatchedFolder(folderId);
        if (selection.kind === "folder" && selection.folderId === folderId) {
          setSelection({ kind: "smart", key: "all" });
        }
        pushToast("Removed watched folder", "info");
        await Promise.all([
          refreshMeta(),
          refreshFonts(
            selection.kind === "folder" && selection.folderId === folderId
              ? { kind: "smart", key: "all" }
              : selection,
            searchQuery
          ),
        ]);
      } catch (err) {
        pushToast(`Failed to remove folder: ${getErrorMessage(err)}`, "error");
      }
    },
    [selection, searchQuery, pushToast, refreshMeta, refreshFonts]
  );

  const handleRescanFolders = useCallback(
    async (folderId?: string | null) => {
      setIsScanning(true);
      try {
        const report = await api.rescanFolders(folderId ?? null);
        clearFontLoaderFailures();
        pushToast(
          `Rescanned ${report.scannedFiles} files · ${report.indexedFaces} indexed · ${report.skippedUnchanged} unchanged`,
          "success"
        );
        await Promise.all([refreshMeta(), refreshFonts(selection, searchQuery)]);
      } catch (err) {
        pushToast(`Rescan failed: ${getErrorMessage(err)}`, "error");
      } finally {
        setIsScanning(false);
      }
    },
    [pushToast, refreshMeta, refreshFonts, selection, searchQuery]
  );

  const handleCleanSlate = useCallback(async () => {
    setCleanSlateBusy(true);
    try {
      const res = await api.cleanSlate();
      pushToast(
        `Clean Slate: deactivated ${res.deactivatedCount}, kept ${res.preservedPinnedCount} pinned & ${res.preservedSystemCount} system`,
        "success"
      );
      await Promise.all([refreshMeta(), refreshFonts(selection, searchQuery)]);
    } catch (err) {
      pushToast(`Clean Slate failed: ${getErrorMessage(err)}`, "error");
    } finally {
      setCleanSlateBusy(false);
    }
  }, [pushToast, refreshMeta, refreshFonts, selection, searchQuery]);

  const handleToggleActive = useCallback(
    async (font: FontRecord) => {
      const target = !font.isActive;
      try {
        const res = await api.setFontsActive([font.id], target);
        if (res.failed.length > 0) {
          pushToast(
            `Activation error: ${res.failed[0].message}`,
            "error"
          );
        }
        await Promise.all([refreshMeta(), refreshFonts(selection, searchQuery)]);
      } catch (err) {
        pushToast(`Activation failed: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast, refreshMeta, refreshFonts, selection, searchQuery]
  );

  const handleTogglePin = useCallback(
    async (font: FontRecord) => {
      try {
        await api.setFontPinned(font.id, !font.isPinned);
        await Promise.all([refreshMeta(), refreshFonts(selection, searchQuery)]);
      } catch (err) {
        pushToast(`Pin update failed: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast, refreshMeta, refreshFonts, selection, searchQuery]
  );

  const handleCreateCollection = useCallback(
    async (name: string) => {
      try {
        const created = await api.createCollection(name);
        pushToast(`Created collection "${created.name}"`, "success");
        await refreshMeta();
      } catch (err) {
        pushToast(
          `Failed to create collection: ${getErrorMessage(err)}`,
          "error"
        );
      }
    },
    [pushToast, refreshMeta]
  );

  const handleDeleteCollection = useCallback(
    async (collectionId: string) => {
      try {
        await api.deleteCollection(collectionId);
        const resetToAll =
          selection.kind === "collection" &&
          selection.collectionId === collectionId;
        if (resetToAll) setSelection({ kind: "smart", key: "all" });
        pushToast("Collection deleted", "info");
        await Promise.all([
          refreshMeta(),
          refreshFonts(
            resetToAll ? { kind: "smart", key: "all" } : selection,
            searchQuery
          ),
        ]);
      } catch (err) {
        pushToast(
          `Failed to delete collection: ${getErrorMessage(err)}`,
          "error"
        );
      }
    },
    [selection, searchQuery, pushToast, refreshMeta, refreshFonts]
  );

  const handleToggleCollectionMembership = useCallback(
    async (collectionId: string, fontId: string, member: boolean) => {
      try {
        if (member) {
          await api.removeFontFromCollection(collectionId, fontId);
        } else {
          await api.addFontsToCollection(collectionId, [fontId]);
        }
        await Promise.all([refreshMeta(), refreshFonts(selection, searchQuery)]);
      } catch (err) {
        pushToast(
          `Collection update failed: ${getErrorMessage(err)}`,
          "error"
        );
      }
    },
    [pushToast, refreshMeta, refreshFonts, selection, searchQuery]
  );

  const handleCreateSandbox = useCallback(
    async (name: string) => {
      try {
        const session = await api.startSandboxSession(name, []);
        pushToast(`Started sandbox "${session.name}"`, "success");
        await refreshMeta();
        setSelection({ kind: "sandbox", sessionId: session.id });
        setActiveTab("library");
      } catch (err) {
        pushToast(`Failed to create sandbox: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast, refreshMeta]
  );

  const handleCreateSandboxWithFont = useCallback(
    async (font: FontRecord) => {
      try {
        const session = await api.startSandboxSession(
          `Sandbox — ${font.familyName}`,
          [font.id]
        );
        pushToast(`Added ${font.familyName} to "${session.name}"`, "success");
        await refreshMeta();
      } catch (err) {
        pushToast(`Failed to create sandbox: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast, refreshMeta]
  );

  const handleAddToSandbox = useCallback(
    async (sessionId: string, fontId: string) => {
      try {
        const updated = await api.addFontsToSandbox(sessionId, [fontId]);
        pushToast(`Added font to "${updated.name}"`, "success");
        await Promise.all([refreshMeta(), refreshFonts(selection, searchQuery)]);
      } catch (err) {
        pushToast(`Failed to add to sandbox: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast, refreshMeta, refreshFonts, selection, searchQuery]
  );

  const handleToggleSandboxKeep = useCallback(
    async (fontId: string, kept: boolean) => {
      if (!activeSandbox) return;
      try {
        const updated = await api.toggleSandboxKeep(
          activeSandbox.id,
          fontId,
          kept
        );
        setSandboxes((prev) =>
          prev.map((s) => (s.id === updated.id ? updated : s))
        );
      } catch (err) {
        pushToast(`Failed to update keep state: ${getErrorMessage(err)}`, "error");
      }
    },
    [activeSandbox, pushToast]
  );

  const handleCommitSandbox = useCallback(
    async (
      sessionId: string,
      targetCollectionName: string,
      targetCollectionId: string | null
    ) => {
      setSandboxBusy(true);
      try {
        const res = await api.commitSandboxSession(
          sessionId,
          targetCollectionName,
          targetCollectionId
        );
        pushToast(
          `Kept ${res.committedCount} in "${res.targetCollectionName}", deactivated ${res.deactivatedCount}`,
          "success"
        );
        const nextSelection: LibrarySelection = {
          kind: "collection",
          collectionId: res.targetCollectionId,
        };
        setSelection(nextSelection);
        await Promise.all([
          refreshMeta(),
          refreshFonts(nextSelection, searchQuery),
        ]);
      } catch (err) {
        pushToast(`Sandbox commit failed: ${getErrorMessage(err)}`, "error");
      } finally {
        setSandboxBusy(false);
      }
    },
    [pushToast, refreshMeta, refreshFonts, searchQuery]
  );

  const handleDiscardSandbox = useCallback(
    async (sessionId: string) => {
      setSandboxBusy(true);
      try {
        const res = await api.discardSandboxSession(sessionId);
        pushToast(
          `Sandbox discarded — deactivated ${res.succeededIds.length} fonts`,
          "info"
        );
        const fallbackSelection: LibrarySelection = {
          kind: "smart",
          key: "all",
        };
        setSelection(fallbackSelection);
        await Promise.all([
          refreshMeta(),
          refreshFonts(fallbackSelection, searchQuery),
        ]);
      } catch (err) {
        pushToast(`Discard failed: ${getErrorMessage(err)}`, "error");
      } finally {
        setSandboxBusy(false);
      }
    },
    [pushToast, refreshMeta, refreshFonts, searchQuery]
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-canvas text-ink">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        selection={selection}
        onSelectLibrary={handleSelectLibrary}
        stats={stats}
        collections={collections}
        sandboxes={sandboxes}
        watchedFolders={watchedFolders}
        isScanning={isScanning}
        onAddFolder={() => void handleAddFolder()}
        onRemoveFolder={(id) => void handleRemoveFolder(id)}
        onRescanFolders={(id) => void handleRescanFolders(id)}
        onCreateCollection={handleCreateCollection}
        onDeleteCollection={handleDeleteCollection}
        onCreateSandbox={handleCreateSandbox}
      />

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {activeTab === "library" && (
          <>
            <TopControlBar
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              searchInputRef={searchInputRef}
              previewText={previewText}
              onPreviewTextChange={setPreviewText}
              previewSize={previewSize}
              onPreviewSizeChange={setPreviewSize}
              tracking={tracking}
              onTrackingChange={setTracking}
              lineHeight={lineHeight}
              onLineHeightChange={setLineHeight}
              theme={theme}
              onToggleTheme={handleToggleTheme}
              activeCount={stats.activeFonts}
              cleanSlateBusy={cleanSlateBusy}
              onCleanSlate={() => void handleCleanSlate()}
            />

            {activeSandbox && (
              <SandboxBanner
                session={activeSandbox}
                collections={collections}
                busy={sandboxBusy}
                onCommit={handleCommitSandbox}
                onDiscard={handleDiscardSandbox}
                onCloseView={() =>
                  setSelection({ kind: "smart", key: "all" })
                }
              />
            )}

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <FontList
                fonts={fonts}
                totalLibraryFonts={stats.totalFonts}
                loading={loadingFonts}
                isFiltered={isFiltered}
                previewText={previewText}
                previewSize={previewSize}
                tracking={tracking}
                lineHeight={lineHeight}
                collections={collections}
                sandboxes={sandboxes}
                activeSandbox={activeSandbox}
                onAddFolder={() => void handleAddFolder()}
                onResetFilters={handleResetFilters}
                onToggleActive={(font) => void handleToggleActive(font)}
                onTogglePin={(font) => void handleTogglePin(font)}
                onToggleSandboxKeep={(fontId, kept) =>
                  void handleToggleSandboxKeep(fontId, kept)
                }
                onInspect={(font) => setInspectedFontId(font.id)}
                onAddToSandbox={(sessionId, fontId) =>
                  void handleAddToSandbox(sessionId, fontId)
                }
                onCreateSandboxWithFont={(font) =>
                  void handleCreateSandboxWithFont(font)
                }
                onToggleCollectionMembership={(colId, fontId, member) =>
                  void handleToggleCollectionMembership(colId, fontId, member)
                }
              />

              {inspectedFont && (
                <InspectorStubDrawer
                  font={inspectedFont}
                  onClose={() => setInspectedFontId(null)}
                  onToggleActive={(font) => void handleToggleActive(font)}
                  onTogglePin={(font) => void handleTogglePin(font)}
                />
              )}
            </div>
          </>
        )}

        {activeTab === "pairing" && (
          <Phase2Placeholder
            title="Font Pairing Studio"
            description="Side-by-side headline and body pairing canvas with live script switching arrives in Phase 2."
            icon={<Columns2 className="h-5 w-5" />}
          />
        )}

        {activeTab === "tools" && (
          <Phase2Placeholder
            title="Typography Power Tools"
            description="Format conversion (OTF/TTF/WOFF2), SVG glyph injection, Google Fonts browser, and collection ZIP exports arrive in Phase 2."
            icon={<Wrench className="h-5 w-5" />}
          />
        )}

        {activeTab === "settings" && (
          <SettingsView
            settings={settings}
            stats={stats}
            saving={savingSettings}
            onUpdateSettings={handleUpdateSettings}
          />
        )}
      </main>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
