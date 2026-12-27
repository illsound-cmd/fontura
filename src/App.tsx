import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { api } from "./lib/ipc";
import { clearFontLoaderFailures } from "./lib/fontLoader";
import { formatBytes, getErrorMessage, slugifyName } from "./lib/typography";
import { FontInspectorDrawer } from "./components/FontInspectorDrawer";
import { FontList } from "./components/FontList";
import { PairingView } from "./components/PairingView";
import { SandboxBanner } from "./components/SandboxBanner";
import { SettingsView } from "./components/SettingsView";
import {
  Sidebar,
  type LibrarySelection,
  type NavTab,
} from "./components/Sidebar";
import { ToastStack, type ToastItem, type ToastTone } from "./components/Toast";
import { ToolsView } from "./components/ToolsView";
import { SCRIPT_PRESETS, TopControlBar } from "./components/TopControlBar";
import { WindowsFontsView } from "./components/WindowsFontsView";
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
  const [allFonts, setAllFonts] = useState<FontRecord[]>([]);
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
  const [inspectedFontCache, setInspectedFontCache] =
    useState<FontRecord | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toastSeqRef = useRef(0);
  const querySeqRef = useRef(0);
  const allFontsSeqRef = useRef(0);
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

  const refreshAllFonts = useCallback(async () => {
    const seq = ++allFontsSeqRef.current;
    try {
      const result = await api.queryFonts({});
      if (seq === allFontsSeqRef.current) {
        setAllFonts(result);
      }
    } catch {
      // Non-fatal fallback; library query errors are surfaced via refreshFonts
    }
  }, []);

  const refreshFonts = useCallback(
    async (sel: LibrarySelection, search: string) => {
      const seq = ++querySeqRef.current;
      const isUnfiltered =
        sel.kind === "smart" &&
        sel.key === "all" &&
        search.trim().length === 0;
      setLoadingFonts(true);
      try {
        const result = await api.queryFonts(buildFilterQuery(sel, search));
        if (seq === querySeqRef.current) {
          setFonts(result);
          if (isUnfiltered) {
            setAllFonts(result);
          }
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

  // Ensure Pairing and Tools views always see the full live SQLite library
  useEffect(() => {
    if (activeTab === "pairing" || activeTab === "tools") {
      void refreshAllFonts();
    }
  }, [activeTab, refreshAllFonts]);

  // Listen for background notify watcher updates
  useEffect(() => {
    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    listen("fontura://library-updated", () => {
      clearFontLoaderFailures();
      void refreshMeta();
      void refreshFonts(selection, searchQuery);
      void refreshAllFonts();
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
  }, [refreshMeta, refreshFonts, refreshAllFonts, selection, searchQuery]);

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
    return (
      fonts.find((f) => f.id === inspectedFontId) ??
      allFonts.find((f) => f.id === inspectedFontId) ??
      (inspectedFontCache?.id === inspectedFontId ? inspectedFontCache : null)
    );
  }, [fonts, allFonts, inspectedFontId, inspectedFontCache]);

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
        } else {
          setInspectedFontCache((prev) =>
            prev?.id === font.id ? { ...prev, isActive: target } : prev
          );
        }
        await Promise.all([
          refreshMeta(),
          refreshFonts(selection, searchQuery),
          refreshAllFonts(),
        ]);
      } catch (err) {
        pushToast(`Activation failed: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast, refreshMeta, refreshFonts, refreshAllFonts, selection, searchQuery]
  );

  const handleTogglePin = useCallback(
    async (font: FontRecord) => {
      const target = !font.isPinned;
      try {
        await api.setFontPinned(font.id, target);
        setInspectedFontCache((prev) =>
          prev?.id === font.id ? { ...prev, isPinned: target } : prev
        );
        await Promise.all([
          refreshMeta(),
          refreshFonts(selection, searchQuery),
          refreshAllFonts(),
        ]);
      } catch (err) {
        pushToast(`Pin update failed: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast, refreshMeta, refreshFonts, refreshAllFonts, selection, searchQuery]
  );

  const handleFontUpdated = useCallback(
    (updated: FontRecord) => {
      setFonts((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      setAllFonts((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      setInspectedFontCache((prev) =>
        prev?.id === updated.id ? updated : prev
      );
      void refreshMeta();
    },
    [refreshMeta]
  );

  const handleLibraryMutated = useCallback(async () => {
    clearFontLoaderFailures();
    await Promise.all([
      refreshMeta(),
      refreshFonts(selection, searchQuery),
      refreshAllFonts(),
    ]);
  }, [refreshMeta, refreshFonts, refreshAllFonts, selection, searchQuery]);

  const handleRevealInExplorer = useCallback(
    async (filePath: string) => {
      try {
        await api.revealInExplorer(filePath);
      } catch (err) {
        pushToast(`Failed to open Explorer: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast]
  );

  const handleExportCollectionZip = useCallback(
    async (collection: CollectionRecord) => {
      try {
        const selected = await save({
          title: `Export "${collection.name}" as ZIP`,
          defaultPath: `${slugifyName(collection.name)}.zip`,
          filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
        });
        if (typeof selected !== "string" || selected.length === 0) return;

        const res = await api.exportCollectionZip({
          collectionId: collection.id,
          outputZipPath: selected,
        });
        pushToast(
          `Exported "${collection.name}" (${res.includedFiles} files · ${formatBytes(res.totalBytes)})`,
          "success"
        );
      } catch (err) {
        pushToast(`ZIP export failed: ${getErrorMessage(err)}`, "error");
      }
    },
    [pushToast]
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
          refreshAllFonts(),
        ]);
      } catch (err) {
        pushToast(
          `Failed to delete collection: ${getErrorMessage(err)}`,
          "error"
        );
      }
    },
    [selection, searchQuery, pushToast, refreshMeta, refreshFonts, refreshAllFonts]
  );

  const handleToggleCollectionMembership = useCallback(
    async (collectionId: string, fontId: string, member: boolean) => {
      try {
        if (member) {
          await api.removeFontFromCollection(collectionId, fontId);
        } else {
          await api.addFontsToCollection(collectionId, [fontId]);
        }
        setInspectedFontCache((prev) => {
          if (!prev || prev.id !== fontId) return prev;
          const nextIds = member
            ? prev.collectionIds.filter((id) => id !== collectionId)
            : prev.collectionIds.includes(collectionId)
              ? prev.collectionIds
              : [...prev.collectionIds, collectionId];
          return { ...prev, collectionIds: nextIds };
        });
        await Promise.all([
          refreshMeta(),
          refreshFonts(selection, searchQuery),
          refreshAllFonts(),
        ]);
      } catch (err) {
        pushToast(
          `Collection update failed: ${getErrorMessage(err)}`,
          "error"
        );
      }
    },
    [pushToast, refreshMeta, refreshFonts, refreshAllFonts, selection, searchQuery]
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
        onExportCollectionZip={(col) => void handleExportCollectionZip(col)}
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
                onInspect={(font) => {
                  setInspectedFontId(font.id);
                  setInspectedFontCache(font);
                }}
                onRevealInExplorer={(filePath) =>
                  void handleRevealInExplorer(filePath)
                }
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
                <FontInspectorDrawer
                  font={inspectedFont}
                  collections={collections}
                  onClose={() => setInspectedFontId(null)}
                  onToggleActive={(font) => void handleToggleActive(font)}
                  onTogglePin={(font) => void handleTogglePin(font)}
                  onToggleCollectionMembership={(colId, fontId, member) =>
                    void handleToggleCollectionMembership(colId, fontId, member)
                  }
                  onFontUpdated={handleFontUpdated}
                  onRevealInExplorer={(filePath) =>
                    void handleRevealInExplorer(filePath)
                  }
                  onNotify={pushToast}
                />
              )}
            </div>
          </>
        )}

        {activeTab === "system" && (
          <WindowsFontsView
            onNotify={pushToast}
            onLibraryMutated={handleLibraryMutated}
          />
        )}

        {activeTab === "pairing" && (
          <PairingView
            fonts={allFonts.length > 0 ? allFonts : fonts}
            onLibraryMutated={handleLibraryMutated}
            onRevealInExplorer={(filePath) =>
              void handleRevealInExplorer(filePath)
            }
            onNotify={pushToast}
          />
        )}

        {activeTab === "tools" && (
          <ToolsView
            fonts={allFonts.length > 0 ? allFonts : fonts}
            collections={collections}
            onLibraryMutated={handleLibraryMutated}
            onNotify={pushToast}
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
