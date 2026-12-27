import { useEffect, useState, type RefObject } from "react";
import { Moon, RotateCcw, Search, Sun, X } from "lucide-react";

export interface ScriptPreset {
  key: "EN" | "RU" | "UA" | "HEB" | "YID";
  text: string;
}

export const SCRIPT_PRESETS: ScriptPreset[] = [
  { key: "EN", text: "Sphinx of black quartz, judge my vow — 0123456789" },
  {
    key: "RU",
    text: "Съешь же ещё этих мягких французских булок, да выпей чаю",
  },
  { key: "UA", text: "Жебракують філософи при ґанку церкви в Гадячі" },
  { key: "HEB", text: "דג סקרן שט בים מאוכזב ולפתע מצא חברה" },
  { key: "YID", text: "א גוטן טאג — װײַס, ױ, ײ" },
];

interface TopControlBarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchInputRef: RefObject<HTMLInputElement>;
  previewText: string;
  onPreviewTextChange: (value: string) => void;
  previewSize: number;
  onPreviewSizeChange: (value: number) => void;
  tracking: number;
  onTrackingChange: (value: number) => void;
  lineHeight: number;
  onLineHeightChange: (value: number) => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  activeCount: number;
  cleanSlateBusy: boolean;
  onCleanSlate: () => void;
}

export function TopControlBar({
  searchQuery,
  onSearchChange,
  searchInputRef,
  previewText,
  onPreviewTextChange,
  previewSize,
  onPreviewSizeChange,
  tracking,
  onTrackingChange,
  lineHeight,
  onLineHeightChange,
  theme,
  onToggleTheme,
  activeCount,
  cleanSlateBusy,
  onCleanSlate,
}: TopControlBarProps) {
  const [localSearch, setLocalSearch] = useState(searchQuery);

  useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    if (localSearch === searchQuery) return;
    const timer = window.setTimeout(() => {
      onSearchChange(localSearch);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [localSearch, searchQuery, onSearchChange]);

  return (
    <header className="shrink-0 border-b border-border bg-panel px-5 py-3">
      {/* Row 1: Search, Clean Slate, Theme */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
          <input
            ref={searchInputRef}
            type="text"
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            placeholder="Search family, postscript, tags..."
            className="h-8 w-full rounded-sm border border-border bg-surface pl-8 pr-16 text-xs text-ink placeholder:text-dim focus:border-ink focus:outline-none"
          />
          {localSearch ? (
            <button
              type="button"
              onClick={() => {
                setLocalSearch("");
                onSearchChange("");
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-ink"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded-sm border border-border px-1.5 py-0.5 font-mono text-[9px] text-dim">
              Ctrl K
            </span>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            disabled={cleanSlateBusy}
            onClick={onCleanSlate}
            className="flex h-8 items-center gap-2 rounded-sm border border-border bg-surface px-3 text-[11px] font-medium text-ink transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            title="Deactivate all active non-pinned, non-system fonts"
          >
            <RotateCcw className="h-3.5 w-3.5 text-muted" />
            <span>Clean Slate</span>
            <span
              className={`rounded-sm px-1.5 py-0.5 text-[10px] tabular-nums ${
                activeCount > 0 ? "btn-inverted font-semibold" : "bg-hover text-dim"
              }`}
            >
              {activeCount}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="flex h-8 w-8 items-center justify-center rounded-sm border border-border bg-surface text-muted transition-colors hover:bg-hover hover:text-ink"
            title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={
              theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
            }
          >
            {theme === "dark" ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Moon className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Row 2: Custom Specimen Input + Script Presets + Typography Sliders */}
      <div className="mt-2.5 flex flex-wrap items-center gap-3">
        <input
          type="text"
          dir="auto"
          value={previewText}
          onChange={(e) => onPreviewTextChange(e.target.value)}
          placeholder="Type custom specimen preview text..."
          className="h-7 min-w-[220px] flex-1 rounded-sm border border-border bg-canvas px-2.5 text-xs text-ink placeholder:text-dim focus:border-ink focus:outline-none"
        />

        <div className="flex items-center gap-1">
          {SCRIPT_PRESETS.map((preset) => {
            const isActive = previewText === preset.text;
            return (
              <button
                key={preset.key}
                type="button"
                onClick={() => onPreviewTextChange(preset.text)}
                className={`h-7 rounded-sm border px-2 font-mono text-[10px] font-medium tracking-wider transition-colors ${
                  isActive
                    ? "btn-inverted border-transparent"
                    : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
                }`}
                title={preset.text}
              >
                {preset.key}
              </button>
            );
          })}
        </div>

        <div className="hidden h-4 w-px bg-border xl:block" />

        <div className="flex flex-wrap items-center gap-4 text-[10px] text-muted">
          <label className="flex items-center gap-2">
            <span className="uppercase tracking-[0.12em] text-dim">Size</span>
            <input
              type="range"
              min={14}
              max={120}
              step={1}
              value={previewSize}
              onChange={(e) => onPreviewSizeChange(Number(e.target.value))}
              className="fontura-slider w-24"
            />
            <span className="w-9 text-right font-mono tabular-nums text-ink">
              {previewSize}px
            </span>
          </label>

          <label className="flex items-center gap-2">
            <span className="uppercase tracking-[0.12em] text-dim">Track</span>
            <input
              type="range"
              min={-0.08}
              max={0.25}
              step={0.01}
              value={tracking}
              onChange={(e) => onTrackingChange(Number(e.target.value))}
              className="fontura-slider w-20"
            />
            <span className="w-11 text-right font-mono tabular-nums text-ink">
              {tracking >= 0 ? `+${tracking.toFixed(2)}` : tracking.toFixed(2)}
            </span>
          </label>

          <label className="flex items-center gap-2">
            <span className="uppercase tracking-[0.12em] text-dim">Lead</span>
            <input
              type="range"
              min={0.9}
              max={2.0}
              step={0.05}
              value={lineHeight}
              onChange={(e) => onLineHeightChange(Number(e.target.value))}
              className="fontura-slider w-20"
            />
            <span className="w-8 text-right font-mono tabular-nums text-ink">
              {lineHeight.toFixed(2)}
            </span>
          </label>
        </div>
      </div>
    </header>
  );
}
