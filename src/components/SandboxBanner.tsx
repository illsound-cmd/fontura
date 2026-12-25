import { useEffect, useRef, useState } from "react";
import { Check, FlaskConical, Trash2, X } from "lucide-react";
import type { CollectionRecord, SandboxSession } from "../types/ipc";

interface SandboxBannerProps {
  session: SandboxSession;
  collections: CollectionRecord[];
  busy: boolean;
  onCommit: (
    sessionId: string,
    targetCollectionName: string,
    targetCollectionId: string | null
  ) => Promise<void>;
  onDiscard: (sessionId: string) => Promise<void>;
  onCloseView: () => void;
}

export function SandboxBanner({
  session,
  collections,
  busy,
  onCommit,
  onDiscard,
  onCloseView,
}: SandboxBannerProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [targetName, setTargetName] = useState(session.name);
  const [targetCollectionId, setTargetCollectionId] = useState<string | null>(
    null
  );
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTargetName(session.name);
    setTargetCollectionId(null);
    setPopoverOpen(false);
  }, [session.id, session.name]);

  useEffect(() => {
    if (!popoverOpen) return;
    inputRef.current?.focus();
    inputRef.current?.select();

    const handleOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        setPopoverOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopoverOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [popoverOpen]);

  const totalCount = session.fontIds.length;
  const keptCount = session.keptFontIds.length;
  const trimmedName = targetName.trim();

  const handleConfirmCommit = async () => {
    if (!trimmedName || busy) return;
    await onCommit(session.id, trimmedName, targetCollectionId);
    setPopoverOpen(false);
  };

  return (
    <div className="relative z-20 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-panel px-5 py-2.5">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex items-center gap-2 text-xs font-medium tracking-wide text-ink">
          <FlaskConical className="h-3.5 w-3.5 shrink-0 text-muted" />
          <span className="uppercase text-[10px] tracking-[0.16em] text-muted">
            Sandbox
          </span>
          <span className="truncate font-semibold">{session.name}</span>
        </div>
        <span className="h-3 w-px bg-border" />
        <div className="flex items-center gap-3 text-[11px] text-muted tabular-nums">
          <span>
            <strong className="font-medium text-ink">{totalCount}</strong>{" "}
            {totalCount === 1 ? "font" : "fonts"}
          </span>
          <span>
            <strong className="font-medium text-ink">{keptCount}</strong> kept
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative" ref={popoverRef}>
          <button
            type="button"
            disabled={busy || totalCount === 0}
            onClick={() => setPopoverOpen((prev) => !prev)}
            className="btn-inverted flex h-7 items-center gap-1.5 rounded-sm px-3 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Check className="h-3 w-3" />
            <span>Keep Selected &amp; Deactivate Rest</span>
          </button>

          {popoverOpen && (
            <div className="absolute right-0 top-9 z-40 w-72 rounded-sm border border-border bg-panel p-3 shadow-2xl">
              <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.14em] text-muted">
                Commit Kept Fonts ({keptCount})
              </div>
              <input
                ref={inputRef}
                type="text"
                value={targetName}
                onChange={(e) => {
                  setTargetName(e.target.value);
                  setTargetCollectionId(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void handleConfirmCommit();
                  }
                }}
                placeholder="Target collection name..."
                className="mb-2 h-8 w-full rounded-sm border border-border bg-surface px-2.5 text-xs text-ink placeholder:text-dim focus:border-ink focus:outline-none"
              />

              {collections.length > 0 && (
                <div className="mb-3">
                  <div className="mb-1 text-[10px] text-dim">
                    Or add to existing collection
                  </div>
                  <div className="max-h-28 overflow-y-auto rounded-sm border border-border bg-surface">
                    {collections.map((col) => {
                      const selected = targetCollectionId === col.id;
                      return (
                        <button
                          key={col.id}
                          type="button"
                          onClick={() => {
                            setTargetName(col.name);
                            setTargetCollectionId(col.id);
                          }}
                          className={`flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                            selected
                              ? "btn-inverted font-medium"
                              : "text-muted hover:bg-hover hover:text-ink"
                          }`}
                        >
                          <span className="truncate">{col.name}</span>
                          <span className="ml-2 shrink-0 tabular-nums opacity-70">
                            {col.fontCount}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPopoverOpen(false)}
                  className="h-7 rounded-sm border border-border px-2.5 text-[11px] text-muted transition-colors hover:bg-hover hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!trimmedName || busy}
                  onClick={() => void handleConfirmCommit()}
                  className="btn-inverted h-7 rounded-sm px-3 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  Commit
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void onDiscard(session.id)}
          className="flex h-7 items-center gap-1.5 rounded-sm border border-border bg-surface px-2.5 text-[11px] text-muted transition-colors hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Trash2 className="h-3 w-3" />
          <span>Discard Rest</span>
        </button>

        <button
          type="button"
          onClick={onCloseView}
          className="flex h-7 w-7 items-center justify-center rounded-sm border border-transparent text-dim transition-colors hover:border-border hover:bg-hover hover:text-ink"
          title="Exit sandbox view"
          aria-label="Exit sandbox view"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
