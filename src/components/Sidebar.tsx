import { useState, type FormEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Download,
  FlaskConical,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Layers,
  Pin,
  Plus,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Trash2,
  Type,
  Wrench,
  X,
} from "lucide-react";
import type {
  CollectionRecord,
  FolderTreeNode,
  FontCategory,
  LibraryStats,
  SandboxSession,
  SmartCollectionKey,
  WatchedFolderNode,
} from "../types/ipc";

export type NavTab = "library" | "system" | "pairing" | "tools" | "settings";

export type LibrarySelection =
  | { kind: "smart"; key: SmartCollectionKey }
  | { kind: "category"; category: FontCategory }
  | { kind: "collection"; collectionId: string }
  | { kind: "sandbox"; sessionId: string }
  | { kind: "folder"; folderId: string; relativeDir: string | null };

const ALL_CATEGORIES: { key: FontCategory; label: string }[] = [
  { key: "SansSerif", label: "Sans Serif" },
  { key: "Serif", label: "Serif" },
  { key: "SlabSerif", label: "Slab Serif" },
  { key: "Display", label: "Display" },
  { key: "Script", label: "Script" },
  { key: "Handwriting", label: "Handwriting" },
  { key: "Monospace", label: "Monospace" },
  { key: "Blackletter", label: "Blackletter" },
  { key: "Stencil", label: "Stencil" },
  { key: "Ornament", label: "Ornament" },
  { key: "Unknown", label: "Unknown" },
];

export function formatCategoryLabel(category: FontCategory): string {
  return (
    ALL_CATEGORIES.find((item) => item.key === category)?.label ?? category
  );
}

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  selection: LibrarySelection;
  onSelectLibrary: (next: LibrarySelection) => void;
  stats: LibraryStats;
  collections: CollectionRecord[];
  sandboxes: SandboxSession[];
  watchedFolders: WatchedFolderNode[];
  isScanning: boolean;
  onAddFolder: () => void;
  onRemoveFolder: (folderId: string) => void;
  onRescanFolders: (folderId?: string | null) => void;
  onCreateCollection: (name: string) => Promise<void>;
  onDeleteCollection: (collectionId: string) => Promise<void>;
  onExportCollectionZip: (collection: CollectionRecord) => void;
  onCreateSandbox: (name: string) => Promise<void>;
}

interface FolderSubtreeProps {
  folderId: string;
  node: FolderTreeNode;
  depth: number;
  selection: LibrarySelection;
  expandedDirs: Set<string>;
  onToggleDir: (key: string) => void;
  onSelect: (folderId: string, relativeDir: string) => void;
}

function FolderSubtree({
  folderId,
  node,
  depth,
  selection,
  expandedDirs,
  onToggleDir,
  onSelect,
}: FolderSubtreeProps) {
  const key = `${folderId}::${node.relativeDir}`;
  const hasChildren = node.children.length > 0;
  const isExpanded = expandedDirs.has(key);
  const isSelected =
    selection.kind === "folder" &&
    selection.folderId === folderId &&
    selection.relativeDir === node.relativeDir;

  return (
    <div>
      <div
        className={`group flex items-center rounded-sm pr-2 transition-colors ${
          isSelected
            ? "btn-inverted font-medium"
            : "text-muted hover:bg-hover hover:text-ink"
        }`}
        style={{ paddingLeft: `${8 + depth * 12}px` }}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (hasChildren) onToggleDir(key);
          }}
          className={`flex h-6 w-4 shrink-0 items-center justify-center opacity-70 ${
            hasChildren ? "hover:opacity-100" : "cursor-default opacity-0"
          }`}
          aria-label={isExpanded ? "Collapse folder" : "Expand folder"}
          tabIndex={hasChildren ? 0 : -1}
        >
          {hasChildren &&
            (isExpanded ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            ))}
        </button>
        <button
          type="button"
          onClick={() => onSelect(folderId, node.relativeDir)}
          className="flex h-6 min-w-0 flex-1 items-center gap-1.5 text-left text-[11px]"
          title={node.relativeDir}
        >
          {isExpanded ? (
            <FolderOpen className="h-3 w-3 shrink-0 opacity-75" />
          ) : (
            <Folder className="h-3 w-3 shrink-0 opacity-75" />
          )}
          <span className="truncate">{node.name}</span>
          <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums opacity-60">
            {node.fontCount}
          </span>
        </button>
      </div>

      {hasChildren && isExpanded && (
        <div>
          {node.children.map((child) => (
            <FolderSubtree
              key={`${folderId}::${child.relativeDir}`}
              folderId={folderId}
              node={child}
              depth={depth + 1}
              selection={selection}
              expandedDirs={expandedDirs}
              onToggleDir={onToggleDir}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar({
  activeTab,
  onSelectTab,
  selection,
  onSelectLibrary,
  stats,
  collections,
  sandboxes,
  watchedFolders,
  isScanning,
  onAddFolder,
  onRemoveFolder,
  onRescanFolders,
  onCreateCollection,
  onDeleteCollection,
  onExportCollectionZip,
  onCreateSandbox,
}: SidebarProps) {
  const [categoriesOpen, setCategoriesOpen] = useState(true);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [collapsedRoots, setCollapsedRoots] = useState<Set<string>>(new Set());

  const [creatingCollection, setCreatingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [creatingSandbox, setCreatingSandbox] = useState(false);
  const [newSandboxName, setNewSandboxName] = useState("");

  const isSmartSelected = (key: SmartCollectionKey) =>
    activeTab === "library" &&
    selection.kind === "smart" &&
    selection.key === key;

  const toggleDir = (key: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleRoot = (folderId: string) => {
    setCollapsedRoots((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const handleCollectionSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newCollectionName.trim();
    if (!trimmed) return;
    await onCreateCollection(trimmed);
    setNewCollectionName("");
    setCreatingCollection(false);
  };

  const handleSandboxSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newSandboxName.trim();
    if (!trimmed) return;
    await onCreateSandbox(trimmed);
    setNewSandboxName("");
    setCreatingSandbox(false);
  };

  const visibleCategories = ALL_CATEGORIES.filter((item) => {
    const count = stats.categoryCounts[item.key] ?? 0;
    const selected =
      selection.kind === "category" && selection.category === item.key;
    return count > 0 || selected;
  });

  const libraryItems: {
    key: SmartCollectionKey;
    label: string;
    count: number;
    icon: JSX.Element;
  }[] = [
    {
      key: "all",
      label: "All",
      count: stats.totalFonts,
      icon: <Layers className="h-3.5 w-3.5 shrink-0 opacity-75" />,
    },
    {
      key: "active",
      label: "Active",
      count: stats.activeFonts,
      icon: (
        <span
          className={`h-2 w-2 shrink-0 rounded-full mx-[3px] ${
            stats.activeFonts > 0
              ? isSmartSelected("active")
                ? "bg-current"
                : "bg-ink"
              : "bg-dim"
          }`}
        />
      ),
    },
    {
      key: "pinned",
      label: "Pinned",
      count: stats.pinnedFonts,
      icon: <Pin className="h-3.5 w-3.5 shrink-0 opacity-75" />,
    },
    {
      key: "variable",
      label: "Variable",
      count: stats.variableCount,
      icon: <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 opacity-75" />,
    },
  ];

  const smartScriptItems: {
    key: SmartCollectionKey;
    label: string;
    count: number;
  }[] = [
    { key: "ru", label: "RU", count: stats.ruCount },
    { key: "ua", label: "UA", count: stats.uaCount },
    { key: "heb", label: "HEB", count: stats.hebCount },
    { key: "heb_niqqud", label: "HEB + Niqqud", count: stats.niqqudCount },
    { key: "yid", label: "YID", count: stats.yidCount },
  ];

  const navTabs: { id: NavTab; label: string; icon: JSX.Element }[] = [
    { id: "library", label: "Library", icon: <Type className="h-3.5 w-3.5" /> },
    {
      id: "system",
      label: "System",
      icon: <HardDrive className="h-3.5 w-3.5" />,
    },
    {
      id: "pairing",
      label: "Pairing",
      icon: <Columns2 className="h-3.5 w-3.5" />,
    },
    { id: "tools", label: "Tools", icon: <Wrench className="h-3.5 w-3.5" /> },
    {
      id: "settings",
      label: "Settings",
      icon: <Settings className="h-3.5 w-3.5" />,
    },
  ];

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-border bg-panel select-none">
      {/* Header */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
        <span className="text-xs font-semibold tracking-[0.26em] text-ink">
          FONTURA
        </span>
        <span className="font-mono text-[10px] text-muted tabular-nums">
          {stats.totalFonts.toLocaleString()}
        </span>
      </div>

      {/* Scrollable Navigation Sections */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
        {/* Library Views */}
        <section>
          <div className="mb-1.5 px-2 text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
            Library
          </div>
          <div className="space-y-0.5">
            {libraryItems.map((item) => {
              const selected = isSmartSelected(item.key);
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() =>
                    onSelectLibrary({ kind: "smart", key: item.key })
                  }
                  className={`flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-xs transition-colors ${
                    selected
                      ? "btn-inverted font-medium"
                      : "text-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                  <span className="ml-auto font-mono text-[10px] tabular-nums opacity-65">
                    {item.count}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => onSelectTab("system")}
              className={`mt-1 flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-xs transition-colors ${
                activeTab === "system"
                  ? "btn-inverted font-medium"
                  : "text-muted hover:bg-hover hover:text-ink"
              }`}
            >
              <HardDrive className="h-3.5 w-3.5 shrink-0 opacity-75" />
              <span className="truncate">Windows Fonts</span>
              <span className="ml-auto font-mono text-[9px] uppercase tracking-wider opacity-60">
                OS
              </span>
            </button>
          </div>
        </section>

        {/* Smart Collections (cmap-verified) */}
        <section>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
              Smart Scripts
            </span>
            <span className="font-mono text-[9px] text-dim">cmap</span>
          </div>
          <div className="space-y-0.5">
            {smartScriptItems.map((item) => {
              const selected = isSmartSelected(item.key);
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() =>
                    onSelectLibrary({ kind: "smart", key: item.key })
                  }
                  className={`flex h-7 w-full items-center justify-between rounded-sm px-2 text-left text-xs transition-colors ${
                    selected
                      ? "btn-inverted font-medium"
                      : "text-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  <span className="truncate">{item.label}</span>
                  <span className="font-mono text-[10px] tabular-nums opacity-65">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Categories (collapsible) */}
        <section>
          <button
            type="button"
            onClick={() => setCategoriesOpen((prev) => !prev)}
            className="mb-1.5 flex w-full items-center justify-between px-2 text-[9px] font-medium uppercase tracking-[0.18em] text-dim hover:text-muted"
          >
            <span>Categories</span>
            {categoriesOpen ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
          </button>

          {categoriesOpen && (
            <div className="space-y-0.5">
              {visibleCategories.length === 0 ? (
                <div className="px-2 py-1 text-[11px] text-dim">
                  No indexed categories yet
                </div>
              ) : (
                visibleCategories.map((cat) => {
                  const count = stats.categoryCounts[cat.key] ?? 0;
                  const selected =
                    activeTab === "library" &&
                    selection.kind === "category" &&
                    selection.category === cat.key;
                  return (
                    <button
                      key={cat.key}
                      type="button"
                      onClick={() =>
                        onSelectLibrary({ kind: "category", category: cat.key })
                      }
                      className={`flex h-6 w-full items-center justify-between rounded-sm px-2 text-left text-[11px] transition-colors ${
                        selected
                          ? "btn-inverted font-medium"
                          : "text-muted hover:bg-hover hover:text-ink"
                      }`}
                    >
                      <span className="truncate">{cat.label}</span>
                      <span className="font-mono text-[10px] tabular-nums opacity-65">
                        {count}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </section>

        {/* Sandbox Playlists */}
        <section>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
              Sandbox
            </span>
          </div>

          <div className="space-y-0.5">
            {sandboxes.map((session) => {
              const selected =
                activeTab === "library" &&
                selection.kind === "sandbox" &&
                selection.sessionId === session.id;
              return (
                <button
                  key={session.id}
                  type="button"
                  onClick={() =>
                    onSelectLibrary({ kind: "sandbox", sessionId: session.id })
                  }
                  className={`flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-xs transition-colors ${
                    selected
                      ? "btn-inverted font-medium"
                      : "text-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  <FlaskConical className="h-3 w-3 shrink-0 opacity-75" />
                  <span className="truncate">{session.name}</span>
                  {session.isActive && (
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        selected ? "bg-current" : "bg-ink"
                      }`}
                      title="Active sandbox session"
                    />
                  )}
                  <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums opacity-65">
                    {session.keptFontIds.length}/{session.fontIds.length}
                  </span>
                </button>
              );
            })}

            {creatingSandbox ? (
              <form
                onSubmit={(e) => void handleSandboxSubmit(e)}
                className="flex items-center gap-1 px-1 pt-1"
              >
                <input
                  type="text"
                  autoFocus
                  value={newSandboxName}
                  onChange={(e) => setNewSandboxName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setCreatingSandbox(false);
                      setNewSandboxName("");
                    }
                  }}
                  placeholder="Sandbox name..."
                  className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-surface px-2 text-[11px] text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                />
                <button
                  type="submit"
                  className="btn-inverted h-7 rounded-sm px-2 text-[10px] font-medium"
                >
                  Add
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingSandbox(false);
                    setNewSandboxName("");
                  }}
                  className="flex h-7 w-6 items-center justify-center rounded-sm text-dim hover:text-ink"
                  aria-label="Cancel new sandbox"
                >
                  <X className="h-3 w-3" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setCreatingSandbox(true)}
                className="flex h-7 w-full items-center gap-1.5 rounded-sm px-2 text-[11px] text-dim transition-colors hover:bg-hover hover:text-ink"
              >
                <Plus className="h-3 w-3" />
                <span>New Sandbox</span>
              </button>
            )}
          </div>
        </section>

        {/* User Collections */}
        <section>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
              Collections
            </span>
          </div>

          <div className="space-y-0.5">
            {collections.map((col) => {
              const selected =
                activeTab === "library" &&
                selection.kind === "collection" &&
                selection.collectionId === col.id;
              return (
                <div
                  key={col.id}
                  className={`group flex h-7 items-center rounded-sm pr-1 transition-colors ${
                    selected
                      ? "btn-inverted font-medium"
                      : "text-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      onSelectLibrary({
                        kind: "collection",
                        collectionId: col.id,
                      })
                    }
                    className="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full border border-current opacity-70" />
                    <span className="truncate">{col.name}</span>
                    <span className="ml-auto font-mono text-[10px] tabular-nums opacity-65">
                      {col.fontCount}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onExportCollectionZip(col);
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm opacity-0 transition-opacity hover:opacity-100 group-hover:opacity-60"
                    title={`Export "${col.name}" as ZIP`}
                    aria-label={`Export collection ${col.name} as ZIP`}
                  >
                    <Download className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void onDeleteCollection(col.id);
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm opacity-0 transition-opacity hover:opacity-100 group-hover:opacity-60"
                    title={`Delete collection "${col.name}"`}
                    aria-label={`Delete collection ${col.name}`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}

            {creatingCollection ? (
              <form
                onSubmit={(e) => void handleCollectionSubmit(e)}
                className="flex items-center gap-1 px-1 pt-1"
              >
                <input
                  type="text"
                  autoFocus
                  value={newCollectionName}
                  onChange={(e) => setNewCollectionName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setCreatingCollection(false);
                      setNewCollectionName("");
                    }
                  }}
                  placeholder="Collection name..."
                  className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-surface px-2 text-[11px] text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                />
                <button
                  type="submit"
                  className="btn-inverted h-7 rounded-sm px-2 text-[10px] font-medium"
                >
                  Add
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingCollection(false);
                    setNewCollectionName("");
                  }}
                  className="flex h-7 w-6 items-center justify-center rounded-sm text-dim hover:text-ink"
                  aria-label="Cancel new collection"
                >
                  <X className="h-3 w-3" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setCreatingCollection(true)}
                className="flex h-7 w-full items-center gap-1.5 rounded-sm px-2 text-[11px] text-dim transition-colors hover:bg-hover hover:text-ink"
              >
                <Plus className="h-3 w-3" />
                <span>New Collection</span>
              </button>
            )}
          </div>
        </section>

        {/* Watched Folders Tree */}
        <section>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
              Watched Folders
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={isScanning}
                onClick={() => onRescanFolders(null)}
                className="flex h-5 w-5 items-center justify-center rounded-sm text-dim transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
                title="Rescan all watched folders"
                aria-label="Rescan all watched folders"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isScanning ? "animate-spin" : ""}`}
                />
              </button>
              <button
                type="button"
                onClick={onAddFolder}
                className="flex h-5 w-5 items-center justify-center rounded-sm text-dim transition-colors hover:bg-hover hover:text-ink"
                title="Add watched folder"
                aria-label="Add watched folder"
              >
                <FolderPlus className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="space-y-0.5">
            {watchedFolders.length === 0 ? (
              <button
                type="button"
                onClick={onAddFolder}
                className="flex h-8 w-full items-center gap-2 rounded-sm border border-dashed border-border px-2.5 text-[11px] text-muted transition-colors hover:border-ink hover:text-ink"
              >
                <Plus className="h-3 w-3 shrink-0" />
                <span>Add Folder</span>
              </button>
            ) : (
              watchedFolders.map((folder) => {
                const hasSubdirs = folder.subdirs.length > 0;
                const isRootExpanded = !collapsedRoots.has(folder.id);
                const isRootSelected =
                  activeTab === "library" &&
                  selection.kind === "folder" &&
                  selection.folderId === folder.id &&
                  selection.relativeDir === null;

                return (
                  <div key={folder.id}>
                    <div
                      className={`group flex h-7 items-center rounded-sm pr-1 transition-colors ${
                        isRootSelected
                          ? "btn-inverted font-medium"
                          : "text-muted hover:bg-hover hover:text-ink"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => hasSubdirs && toggleRoot(folder.id)}
                        className={`flex h-6 w-4 shrink-0 items-center justify-center pl-1 opacity-70 ${
                          hasSubdirs
                            ? "hover:opacity-100"
                            : "cursor-default opacity-0"
                        }`}
                        aria-label={
                          isRootExpanded ? "Collapse folder" : "Expand folder"
                        }
                        tabIndex={hasSubdirs ? 0 : -1}
                      >
                        {hasSubdirs &&
                          (isRootExpanded ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          ))}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onSelectLibrary({
                            kind: "folder",
                            folderId: folder.id,
                            relativeDir: null,
                          })
                        }
                        className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-1 text-left text-xs"
                        title={folder.path}
                      >
                        {isRootExpanded ? (
                          <FolderOpen className="h-3.5 w-3.5 shrink-0 opacity-75" />
                        ) : (
                          <Folder className="h-3.5 w-3.5 shrink-0 opacity-75" />
                        )}
                        <span className="truncate">{folder.name}</span>
                        <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums opacity-65">
                          {folder.fontCount}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRescanFolders(folder.id);
                        }}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm opacity-0 transition-opacity hover:opacity-100 group-hover:opacity-60"
                        title={`Rescan "${folder.name}"`}
                        aria-label={`Rescan ${folder.name}`}
                      >
                        <RefreshCw
                          className={`h-2.5 w-2.5 ${
                            isScanning ? "animate-spin" : ""
                          }`}
                        />
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveFolder(folder.id);
                        }}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm opacity-0 transition-opacity hover:opacity-100 group-hover:opacity-60"
                        title={`Remove "${folder.name}"`}
                        aria-label={`Remove ${folder.name}`}
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>

                    {hasSubdirs && isRootExpanded && (
                      <div className="mt-0.5">
                        {folder.subdirs.map((subdir) => (
                          <FolderSubtree
                            key={`${folder.id}::${subdir.relativeDir}`}
                            folderId={folder.id}
                            node={subdir}
                            depth={1}
                            selection={selection}
                            expandedDirs={expandedDirs}
                            onToggleDir={toggleDir}
                            onSelect={(fId, relDir) =>
                              onSelectLibrary({
                                kind: "folder",
                                folderId: fId,
                                relativeDir: relDir,
                              })
                            }
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {watchedFolders.length > 0 && (
              <button
                type="button"
                onClick={onAddFolder}
                className="flex h-7 w-full items-center gap-1.5 rounded-sm px-2 text-[11px] text-dim transition-colors hover:bg-hover hover:text-ink"
              >
                <Plus className="h-3 w-3" />
                <span>Add Folder</span>
              </button>
            )}
          </div>
        </section>
      </div>

      {/* Bottom Navigation Bar */}
      <nav className="grid shrink-0 grid-cols-5 border-t border-border bg-surface">
        {navTabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[9px] font-medium uppercase tracking-[0.08em] transition-colors ${
                active
                  ? "bg-panel text-ink shadow-[inset_0_1px_0_0_var(--text-primary)]"
                  : "text-dim hover:bg-hover hover:text-muted"
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </aside>
  );
}
