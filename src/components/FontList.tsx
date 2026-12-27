import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  Eye,
  FlaskConical,
  FolderOpen,
  FolderPlus,
  Loader2,
  Pin,
  Plus,
} from "lucide-react";
import { ensureFontLoaded, getFontFamilyName, isFontLoaded } from "../lib/fontLoader";
import { formatCategoryLabel } from "./Sidebar";
import type {
  CollectionRecord,
  FontRecord,
  SandboxSession,
} from "../types/ipc";

type MenuState = {
  fontId: string;
  kind: "sandbox" | "collection";
} | null;

interface FontListProps {
  fonts: FontRecord[];
  totalLibraryFonts: number;
  loading: boolean;
  isFiltered: boolean;
  previewText: string;
  previewSize: number;
  tracking: number;
  lineHeight: number;
  collections: CollectionRecord[];
  sandboxes: SandboxSession[];
  activeSandbox: SandboxSession | null;
  onAddFolder: () => void;
  onResetFilters: () => void;
  onToggleActive: (font: FontRecord) => void;
  onTogglePin: (font: FontRecord) => void;
  onToggleSandboxKeep: (fontId: string, kept: boolean) => void;
  onInspect: (font: FontRecord) => void;
  onRevealInExplorer: (filePath: string) => void;
  onAddToSandbox: (sessionId: string, fontId: string) => void;
  onCreateSandboxWithFont: (font: FontRecord) => void;
  onToggleCollectionMembership: (
    collectionId: string,
    fontId: string,
    member: boolean
  ) => void;
}

interface FontRowProps {
  font: FontRecord;
  previewText: string;
  previewSize: number;
  tracking: number;
  lineHeight: number;
  inSandboxMode: boolean;
  isKept: boolean;
  collections: CollectionRecord[];
  sandboxes: SandboxSession[];
  openMenuKind: "sandbox" | "collection" | null;
  onOpenMenu: (fontId: string, kind: "sandbox" | "collection") => void;
  onCloseMenu: () => void;
  onToggleActive: (font: FontRecord) => void;
  onTogglePin: (font: FontRecord) => void;
  onToggleSandboxKeep: (fontId: string, kept: boolean) => void;
  onInspect: (font: FontRecord) => void;
  onRevealInExplorer: (filePath: string) => void;
  onAddToSandbox: (sessionId: string, fontId: string) => void;
  onCreateSandboxWithFont: (font: FontRecord) => void;
  onToggleCollectionMembership: (
    collectionId: string,
    fontId: string,
    member: boolean
  ) => void;
}

const FontRow = memo(function FontRow({
  font,
  previewText,
  previewSize,
  tracking,
  lineHeight,
  inSandboxMode,
  isKept,
  collections,
  sandboxes,
  openMenuKind,
  onOpenMenu,
  onCloseMenu,
  onToggleActive,
  onTogglePin,
  onToggleSandboxKeep,
  onInspect,
  onRevealInExplorer,
  onAddToSandbox,
  onCreateSandboxWithFont,
  onToggleCollectionMembership,
}: FontRowProps) {
  const [loadedFamily, setLoadedFamily] = useState<string | null>(() =>
    isFontLoaded(font.id) ? getFontFamilyName(font) : null
  );
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;

    if (isFontLoaded(font.id)) {
      setLoadedFamily(getFontFamilyName(font));
      setLoadFailed(false);
      return;
    }

    setLoadedFamily(null);
    setLoadFailed(false);

    ensureFontLoaded(font)
      .then((family) => {
        if (!cancelled) {
          setLoadedFamily(family);
          setLoadFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [font]);

  const ext = font.fileExt.replace(/^\./, "").toUpperCase();
  const displaySpecimen = previewText.trim().length > 0
    ? previewText
    : font.fullName || font.familyName;

  const scriptBadges: string[] = [];
  if (font.supportsRu) scriptBadges.push("RU");
  if (font.supportsUa) scriptBadges.push("UA");
  if (font.supportsHeb) scriptBadges.push("HEB");
  if (font.hasNiqqud) scriptBadges.push("NIQ");
  if (font.supportsYid) scriptBadges.push("YID");

  const collectionSet = useMemo(
    () => new Set(font.collectionIds),
    [font.collectionIds]
  );

  return (
    <div
      className={`group relative border-b border-border bg-canvas px-5 py-4 transition-colors hover:bg-surface ${
        openMenuKind ? "z-30" : "z-0"
      }`}
    >
      {/* Top Metadata & Controls Bar */}
      <div className="mb-2.5 flex items-center gap-2.5">
        {/* Sandbox Keep Checkbox */}
        {inSandboxMode && (
          <button
            type="button"
            onClick={() => onToggleSandboxKeep(font.id, !isKept)}
            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
              isKept
                ? "btn-inverted border-transparent"
                : "border-border bg-canvas text-transparent hover:border-ink"
            }`}
            title={isKept ? "Marked to keep" : "Mark font to keep"}
            aria-label={
              isKept
                ? `Unmark ${font.fullName} from keep`
                : `Mark ${font.fullName} to keep`
            }
          >
            <Check className="h-2.5 w-2.5 stroke-[3]" />
          </button>
        )}

        {/* Active Toggle Switch */}
        <button
          type="button"
          role="switch"
          aria-checked={font.isActive}
          onClick={() => onToggleActive(font)}
          className={`relative flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors ${
            font.isActive
              ? "border-transparent bg-ink"
              : "border-border bg-panel hover:border-muted"
          }`}
          title={
            font.isActive
              ? font.isSystem
                ? "System font (active)"
                : "Deactivate font"
              : "Activate font"
          }
          aria-label={
            font.isActive
              ? `Deactivate ${font.fullName}`
              : `Activate ${font.fullName}`
          }
        >
          <span
            className={`h-2.5 w-2.5 rounded-full transition-transform ${
              font.isActive
                ? "translate-x-[13px] bg-canvas"
                : "translate-x-[2px] bg-dim"
            }`}
          />
        </button>

        {/* Pin Toggle */}
        <button
          type="button"
          onClick={() => onTogglePin(font)}
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-sm border transition-colors ${
            font.isPinned
              ? "btn-inverted border-transparent"
              : "border-transparent text-dim hover:border-border hover:bg-hover hover:text-ink"
          }`}
          title={
            font.isPinned
              ? "Pinned (survives Clean Slate)"
              : "Pin font to preserve during Clean Slate"
          }
          aria-label={
            font.isPinned ? `Unpin ${font.fullName}` : `Pin ${font.fullName}`
          }
        >
          <Pin className="h-3 w-3" />
        </button>

        {/* Metadata */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
          <span className="truncate font-semibold text-ink">
            {font.familyName}
          </span>
          <span className="truncate text-muted">{font.subfamilyName}</span>
          <span className="font-mono text-[10px] text-dim tabular-nums">
            {font.weight}
          </span>

          <span className="rounded-[2px] border border-border px-1 py-px font-mono text-[9px] tracking-wider text-muted">
            {ext}
          </span>

          {font.isVariable && (
            <span className="rounded-[2px] border border-muted px-1 py-px font-mono text-[9px] font-medium tracking-wider text-ink">
              VF
            </span>
          )}

          {font.isSystem && (
            <span className="rounded-[2px] border border-border px-1 py-px font-mono text-[9px] tracking-wider text-dim">
              SYS
            </span>
          )}

          <span className="text-[10px] text-dim">
            {formatCategoryLabel(font.category)}
          </span>

          {scriptBadges.map((code) => (
            <span
              key={code}
              className="rounded-[2px] border border-border bg-panel px-1 py-px font-mono text-[9px] tracking-wider text-muted"
            >
              {code}
            </span>
          ))}

          {loadFailed && (
            <span className="font-mono text-[9px] text-dim">
              PREVIEW FALLBACK
            </span>
          )}
        </div>

        {/* Quick Actions */}
        <div
          data-fontura-menu="true"
          className={`flex shrink-0 items-center gap-1 transition-opacity ${
            openMenuKind
              ? "opacity-100"
              : "opacity-40 group-hover:opacity-100 group-focus-within:opacity-100"
          }`}
        >
          <button
            type="button"
            onClick={() => onInspect(font)}
            className="flex h-6 items-center gap-1 rounded-sm border border-transparent px-1.5 text-[10px] text-muted transition-colors hover:border-border hover:bg-hover hover:text-ink"
            title="Inspect font metadata"
            aria-label={`Inspect ${font.fullName}`}
          >
            <Eye className="h-3 w-3" />
          </button>

          <button
            type="button"
            onClick={() => onRevealInExplorer(font.filePath)}
            className="flex h-6 w-6 items-center justify-center rounded-sm border border-transparent text-muted transition-colors hover:border-border hover:bg-hover hover:text-ink"
            title="Open in Explorer"
            aria-label={`Open ${font.fileName} in Explorer`}
          >
            <FolderOpen className="h-3 w-3" />
          </button>

          {/* Add to Sandbox Popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() =>
                openMenuKind === "sandbox"
                  ? onCloseMenu()
                  : onOpenMenu(font.id, "sandbox")
              }
              className={`flex h-6 w-6 items-center justify-center rounded-sm border transition-colors ${
                openMenuKind === "sandbox"
                  ? "border-ink bg-hover text-ink"
                  : "border-transparent text-muted hover:border-border hover:bg-hover hover:text-ink"
              }`}
              title="Add to Sandbox"
              aria-label={`Add ${font.fullName} to sandbox`}
            >
              <FlaskConical className="h-3 w-3" />
            </button>

            {openMenuKind === "sandbox" && (
              <div
                className="absolute right-0 top-7 z-40 w-52 rounded-sm border border-border bg-panel py-1 shadow-2xl"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="border-b border-border px-2.5 py-1 text-[9px] font-medium uppercase tracking-[0.14em] text-dim">
                  Add to Sandbox
                </div>
                {sandboxes.map((session) => {
                  const alreadyIn = session.fontIds.includes(font.id);
                  return (
                    <button
                      key={session.id}
                      type="button"
                      disabled={alreadyIn}
                      onClick={() => {
                        onAddToSandbox(session.id, font.id);
                        onCloseMenu();
                      }}
                      className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] text-muted transition-colors hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-50"
                    >
                      <span className="truncate">{session.name}</span>
                      {alreadyIn && <Check className="h-3 w-3 shrink-0" />}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    onCreateSandboxWithFont(font);
                    onCloseMenu();
                  }}
                  className="flex w-full items-center gap-1.5 border-t border-border px-2.5 py-1.5 text-left text-[11px] text-ink transition-colors hover:bg-hover"
                >
                  <Plus className="h-3 w-3" />
                  <span>New Sandbox with Font</span>
                </button>
              </div>
            )}
          </div>

          {/* Add to Collection Popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() =>
                openMenuKind === "collection"
                  ? onCloseMenu()
                  : onOpenMenu(font.id, "collection")
              }
              className={`flex h-6 w-6 items-center justify-center rounded-sm border transition-colors ${
                openMenuKind === "collection"
                  ? "border-ink bg-hover text-ink"
                  : "border-transparent text-muted hover:border-border hover:bg-hover hover:text-ink"
              }`}
              title="Add to Collection"
              aria-label={`Manage collections for ${font.fullName}`}
            >
              <FolderPlus className="h-3 w-3" />
            </button>

            {openMenuKind === "collection" && (
              <div
                className="absolute right-0 top-7 z-40 w-52 rounded-sm border border-border bg-panel py-1 shadow-2xl"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="border-b border-border px-2.5 py-1 text-[9px] font-medium uppercase tracking-[0.14em] text-dim">
                  Collections
                </div>
                {collections.length === 0 ? (
                  <div className="px-2.5 py-2 text-[11px] text-dim">
                    Create a collection in the sidebar first.
                  </div>
                ) : (
                  collections.map((col) => {
                    const member = collectionSet.has(col.id);
                    return (
                      <button
                        key={col.id}
                        type="button"
                        onClick={() =>
                          onToggleCollectionMembership(col.id, font.id, member)
                        }
                        className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] text-muted transition-colors hover:bg-hover hover:text-ink"
                      >
                        <span className="truncate">{col.name}</span>
                        {member && (
                          <Check className="h-3 w-3 shrink-0 text-ink" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Live Specimen Preview */}
      <div
        dir="auto"
        className={`break-words whitespace-pre-wrap text-ink transition-opacity duration-150 ${
          loadedFamily || loadFailed ? "opacity-100" : "opacity-35"
        }`}
        style={{
          fontFamily: loadedFamily ? `"${loadedFamily}", sans-serif` : undefined,
          fontSize: `${previewSize}px`,
          letterSpacing: `${tracking}em`,
          lineHeight,
          fontWeight: loadedFamily ? 400 : undefined,
          fontStyle: loadedFamily ? "normal" : undefined,
        }}
      >
        {displaySpecimen}
      </div>
    </div>
  );
});

export function FontList({
  fonts,
  totalLibraryFonts,
  loading,
  isFiltered,
  previewText,
  previewSize,
  tracking,
  lineHeight,
  collections,
  sandboxes,
  activeSandbox,
  onAddFolder,
  onResetFilters,
  onToggleActive,
  onTogglePin,
  onToggleSandboxKeep,
  onInspect,
  onRevealInExplorer,
  onAddToSandbox,
  onCreateSandboxWithFont,
  onToggleCollectionMembership,
}: FontListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [openMenu, setOpenMenu] = useState<MenuState>(null);

  const keptSet = useMemo(
    () => new Set(activeSandbox ? activeSandbox.keptFontIds : []),
    [activeSandbox]
  );

  const estimateRowHeight = useMemo(
    () => Math.max(92, Math.round(previewSize * lineHeight + 62)),
    [previewSize, lineHeight]
  );

  const virtualizer = useVirtualizer({
    count: fonts.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimateRowHeight,
    overscan: 8,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [previewSize, lineHeight, tracking, previewText, fonts.length, virtualizer]);

  useEffect(() => {
    if (!openMenu) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-fontura-menu="true"]')) return;
      setOpenMenu(null);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [openMenu]);

  const handleOpenMenu = useCallback(
    (fontId: string, kind: "sandbox" | "collection") => {
      setOpenMenu({ fontId, kind });
    },
    []
  );

  const handleCloseMenu = useCallback(() => {
    setOpenMenu(null);
  }, []);

  if (loading && fonts.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center bg-canvas text-xs text-muted">
        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
        <span>Loading library...</span>
      </div>
    );
  }

  if (fonts.length === 0) {
    if (!isFiltered && totalLibraryFonts === 0) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center bg-canvas px-6 text-center">
          <div className="mb-3 text-[11px] font-semibold tracking-[0.3em] text-dim">
            FONTURA
          </div>
          <h2 className="mb-2 text-lg font-light tracking-tight text-ink">
            No local font folders indexed
          </h2>
          <p className="mb-6 max-w-sm text-xs leading-relaxed text-muted">
            Point Fontura at any local directory of OTF, TTF, or TTC fonts.
            Files stay untouched in place and are never copied to{" "}
            <code className="font-mono text-[11px] text-ink">
              C:\Windows\Fonts
            </code>
            .
          </p>
          <button
            type="button"
            onClick={onAddFolder}
            className="btn-inverted flex h-9 items-center gap-2 rounded-sm px-5 text-xs font-medium transition-opacity hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Local Font Folder</span>
          </button>
        </div>
      );
    }

    return (
      <div className="flex flex-1 flex-col items-center justify-center bg-canvas px-6 text-center">
        <p className="mb-1 text-sm font-light text-ink">
          No fonts match the current view
        </p>
        <p className="mb-5 text-xs text-muted">
          Adjust your search query or switch collections in the sidebar.
        </p>
        <button
          type="button"
          onClick={onResetFilters}
          className="h-8 rounded-sm border border-border bg-panel px-4 text-xs text-ink transition-colors hover:bg-hover"
        >
          Reset Filters
        </button>
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      onScroll={() => {
        if (openMenu) setOpenMenu(null);
      }}
      className="relative flex-1 overflow-y-auto bg-canvas"
    >
      <div
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const font = fonts[virtualRow.index];
          return (
            <div
              key={font.id}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute left-0 top-0 w-full"
              style={{
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              <FontRow
                font={font}
                previewText={previewText}
                previewSize={previewSize}
                tracking={tracking}
                lineHeight={lineHeight}
                inSandboxMode={activeSandbox !== null}
                isKept={keptSet.has(font.id)}
                collections={collections}
                sandboxes={sandboxes}
                openMenuKind={
                  openMenu?.fontId === font.id ? openMenu.kind : null
                }
                onOpenMenu={handleOpenMenu}
                onCloseMenu={handleCloseMenu}
                onToggleActive={onToggleActive}
                onTogglePin={onTogglePin}
                onToggleSandboxKeep={onToggleSandboxKeep}
                onInspect={onInspect}
                onRevealInExplorer={onRevealInExplorer}
                onAddToSandbox={onAddToSandbox}
                onCreateSandboxWithFont={onCreateSandboxWithFont}
                onToggleCollectionMembership={onToggleCollectionMembership}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
