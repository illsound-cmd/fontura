import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { formatCategoryLabel } from "./Sidebar";
import type { FontRecord } from "../types/ipc";

const MAX_VISIBLE_RESULTS = 80;

interface FontPickerProps {
  fonts: FontRecord[];
  selectedFontId: string | null;
  onSelect: (font: FontRecord) => void;
  placeholder?: string;
  compact?: boolean;
  disabled?: boolean;
}

export function FontPicker({
  fonts,
  selectedFontId,
  onSelect,
  placeholder = "Select font...",
  compact = false,
  disabled = false,
}: FontPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedFont = useMemo(
    () => fonts.find((f) => f.id === selectedFontId) ?? null,
    [fonts, selectedFontId]
  );

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return fonts;
    return fonts.filter((font) => {
      if (font.familyName.toLowerCase().includes(trimmed)) return true;
      if (font.subfamilyName.toLowerCase().includes(trimmed)) return true;
      if (font.postscriptName.toLowerCase().includes(trimmed)) return true;
      if (font.fullName.toLowerCase().includes(trimmed)) return true;
      return font.tags.some((t) => t.toLowerCase().includes(trimmed));
    });
  }, [fonts, query]);

  const visible = useMemo(
    () => filtered.slice(0, MAX_VISIBLE_RESULTS),
    [filtered]
  );

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled || fonts.length === 0}
        onClick={() => {
          setOpen((prev) => !prev);
          setQuery("");
        }}
        className={`flex w-full items-center justify-between gap-2 rounded-sm border border-border bg-surface text-left transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45 ${
          compact ? "h-8 px-2.5 text-xs" : "h-9 px-3 text-xs"
        } ${open ? "border-ink" : ""}`}
      >
        {selectedFont ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                selectedFont.isActive ? "bg-ink" : "border border-dim"
              }`}
              title={selectedFont.isActive ? "Active" : "Inactive"}
            />
            <span className="truncate font-medium text-ink">
              {selectedFont.familyName}
            </span>
            <span className="shrink-0 truncate text-[11px] text-dim">
              {selectedFont.subfamilyName}
            </span>
            {selectedFont.isVariable && (
              <span className="ml-auto shrink-0 rounded-[2px] border border-border px-1 py-px font-mono text-[9px] uppercase text-muted">
                VAR
              </span>
            )}
          </div>
        ) : (
          <span className="truncate text-dim">
            {fonts.length === 0 ? "No fonts in library" : placeholder}
          </span>
        )}
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-dim transition-transform ${
            open ? "rotate-180 text-ink" : ""
          }`}
        />
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-40 mt-1 overflow-hidden rounded-sm border border-border bg-panel shadow-2xl">
          <div className="relative border-b border-border p-1.5">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter family, style, tag..."
              className="h-7 w-full rounded-sm border border-border bg-canvas pl-8 pr-7 text-[11px] text-ink placeholder:text-dim focus:border-ink focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-dim hover:text-ink"
                aria-label="Clear filter"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="max-h-64 overflow-y-auto py-1">
            {visible.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11px] text-dim">
                No matching fonts
              </div>
            ) : (
              visible.map((font) => {
                const isSelected = font.id === selectedFontId;
                return (
                  <button
                    key={font.id}
                    type="button"
                    onClick={() => {
                      onSelect(font);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors ${
                      isSelected
                        ? "btn-inverted font-medium"
                        : "text-ink hover:bg-hover"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        font.isActive
                          ? isSelected
                            ? "bg-current"
                            : "bg-ink"
                          : "border border-current opacity-35"
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate">{font.familyName}</span>
                        <span
                          className={`shrink-0 text-[10px] ${
                            isSelected ? "opacity-75" : "text-dim"
                          }`}
                        >
                          {font.subfamilyName}
                        </span>
                      </div>
                      <div
                        className={`flex items-center gap-1.5 text-[9px] uppercase tracking-wider ${
                          isSelected ? "opacity-65" : "text-dim"
                        }`}
                      >
                        <span>{formatCategoryLabel(font.category)}</span>
                        <span>·</span>
                        <span className="font-mono">{font.weight}</span>
                        {font.isVariable && (
                          <>
                            <span>·</span>
                            <span className="font-mono">VAR</span>
                          </>
                        )}
                      </div>
                    </div>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                );
              })
            )}
            {filtered.length > MAX_VISIBLE_RESULTS && (
              <div className="border-t border-border px-3 py-1.5 text-center font-mono text-[10px] text-dim">
                Showing {MAX_VISIBLE_RESULTS} of {filtered.length} — refine search
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
