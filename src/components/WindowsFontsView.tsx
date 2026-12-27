import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FolderInput,
  FolderOpen,
  HardDrive,
  Layers,
  List,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/ipc";
import { formatBytes, getErrorMessage } from "../lib/typography";
import type { ToastTone } from "./Toast";
import type {
  SystemFontEntry,
  SystemFontScope,
  SystemFontsReport,
  UninstallSystemFontsResult,
} from "../types/ipc";

type ViewMode = "families" | "files";
type ScopeFilter = "all" | SystemFontScope;
type SortMode =
  | "variable_first"
  | "size_desc"
  | "styles_desc"
  | "date_desc"
  | "weight_desc"
  | "weight_asc"
  | "name_asc";

interface FamilyGroup {
  key: string;
  familyName: string;
  entries: SystemFontEntry[];
  uniqueFiles: SystemFontEntry[];
  removableFiles: SystemFontEntry[];
  totalBytes: number;
  styleCount: number;
  hasVariable: boolean;
  latestInstalledAt: number;
  hasSystem: boolean;
  hasUser: boolean;
  allProtected: boolean;
  minWeight: number;
  maxWeight: number;
}

interface PendingAction {
  filePaths: string[];
  moveToDir: string | null;
}

interface WindowsFontsViewProps {
  onNotify: (message: string, tone?: ToastTone) => void;
  onLibraryMutated: () => Promise<void>;
}

const PREVIEW_CACHE_MAX = 60;
const sysFontFamilyCache = new Map<string, { family: string; face: FontFace }>();
const sysFontInflight = new Map<string, Promise<string>>();

async function ensureSystemFontLoaded(entry: SystemFontEntry): Promise<string> {
  const cached = sysFontFamilyCache.get(entry.id);
  if (cached) {
    sysFontFamilyCache.delete(entry.id);
    sysFontFamilyCache.set(entry.id, cached);
    return cached.family;
  }

  const inflight = sysFontInflight.get(entry.id);
  if (inflight) return inflight;

  const family = `fontura_sys_${entry.id.slice(0, 16)}`;
  const promise = (async () => {
    const buffer = await api.getSystemFontBytes(entry.filePath);
    const descriptors: FontFaceDescriptors = entry.isVariable
      ? { weight: "100 900", style: entry.isItalic ? "italic" : "normal" }
      : { weight: String(entry.weight || 400), style: entry.isItalic ? "italic" : "normal" };
    const face = new FontFace(family, buffer, descriptors);
    await face.load();
    document.fonts.add(face);
    sysFontFamilyCache.set(entry.id, { family, face });

    while (sysFontFamilyCache.size > PREVIEW_CACHE_MAX) {
      const oldestKey = sysFontFamilyCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = sysFontFamilyCache.get(oldestKey);
      if (oldest) {
        try {
          document.fonts.delete(oldest.face);
        } catch {
          // Ignore eviction cleanup errors
        }
      }
      sysFontFamilyCache.delete(oldestKey);
    }
    return family;
  })();

  sysFontInflight.set(entry.id, promise);
  try {
    return await promise;
  } finally {
    sysFontInflight.delete(entry.id);
  }
}

function formatInstallDate(epochSeconds: number): string {
  if (!epochSeconds || epochSeconds <= 0) return "—";
  const d = new Date(epochSeconds * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function weightLabel(weight: number): string {
  switch (weight) {
    case 100:
      return "100 Thin";
    case 200:
      return "200 ExtraLight";
    case 300:
      return "300 Light";
    case 400:
      return "400 Regular";
    case 500:
      return "500 Medium";
    case 600:
      return "600 SemiBold";
    case 700:
      return "700 Bold";
    case 800:
      return "800 ExtraBold";
    case 900:
      return "900 Black";
    default:
      return String(weight);
  }
}

function SpecimenPreview({
  entry,
  enabled,
  allowVariable,
}: {
  entry: SystemFontEntry;
  enabled: boolean;
  allowVariable: boolean;
}) {
  const shouldLoad = enabled && (!entry.isVariable || allowVariable);
  const [family, setFamily] = useState<string | null>(() => {
    const cached = sysFontFamilyCache.get(entry.id);
    return shouldLoad && cached ? cached.family : null;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!shouldLoad) {
      setFamily(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setFailed(false);
    ensureSystemFontLoaded(entry)
      .then((fam) => {
        if (!cancelled) setFamily(fam);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [entry, shouldLoad]);

  if (!enabled) return null;
  if (entry.isVariable && !allowVariable) {
    return (
      <div className="mt-1 font-mono text-[10px] text-dim">
        VF preview paused to keep UI snappy — enable &ldquo;Preview VF&rdquo; to render
      </div>
    );
  }
  if (failed) {
    return (
      <div className="mt-1 font-mono text-[10px] text-dim">
        Preview unavailable for this font format
      </div>
    );
  }
  return (
    <div
      className={`mt-1.5 truncate text-lg text-ink transition-opacity ${
        family ? "opacity-100" : "opacity-35"
      }`}
      style={{
        fontFamily: family ? `"${family}", sans-serif` : undefined,
        fontWeight: family ? (entry.isVariable ? 400 : entry.weight || 400) : undefined,
        fontStyle: family && entry.isItalic ? "italic" : "normal",
      }}
    >
      Sphinx of black quartz — Съешь булок — 0123456789
    </div>
  );
}

export function WindowsFontsView({
  onNotify,
  onLibraryMutated,
}: WindowsFontsViewProps) {
  const [report, setReport] = useState<SystemFontsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("families");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [hideProtected, setHideProtected] = useState(true);
  const [variableOnly, setVariableOnly] = useState(false);
  const [sortMode, setSortMode] = useState<SortMode>("variable_first");
  const [previewEnabled, setPreviewEnabled] = useState(false);
  const [previewVariable, setPreviewVariable] = useState(false);

  const [expandedFamilies, setExpandedFamilies] = useState<Set<string>>(
    () => new Set()
  );
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
    () => new Set()
  );
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(
    null
  );
  const [scheduleReboot, setScheduleReboot] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [lastResult, setLastResult] =
    useState<UninstallSystemFontsResult | null>(null);

  const scanSeqRef = useRef(0);

  const runScan = useCallback(async () => {
    const seq = ++scanSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const next = await api.scanSystemFonts();
      if (seq === scanSeqRef.current) {
        setReport(next);
        const stillExisting = new Set(next.entries.map((e) => e.filePath));
        setSelectedPaths((prev) => {
          const filtered = new Set<string>();
          for (const p of prev) {
            if (stillExisting.has(p)) filtered.add(p);
          }
          return filtered;
        });
      }
    } catch (err) {
      if (seq === scanSeqRef.current) {
        const msg = getErrorMessage(err);
        setError(msg);
        onNotify(`Failed to scan Windows Fonts: ${msg}`, "error");
      }
    } finally {
      if (seq === scanSeqRef.current) setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  const entriesByPath = useMemo(() => {
    const map = new Map<string, SystemFontEntry>();
    if (!report) return map;
    for (const entry of report.entries) {
      if (!map.has(entry.filePath)) {
        map.set(entry.filePath, entry);
      }
    }
    return map;
  }, [report]);

  const filteredEntries = useMemo(() => {
    if (!report) return [];
    const needle = search.trim().toLowerCase();
    return report.entries.filter((entry) => {
      if (hideProtected && entry.isProtectedOs) return false;
      if (variableOnly && !entry.isVariable) return false;
      if (scopeFilter !== "all" && entry.scope !== scopeFilter) return false;
      if (needle.length > 0) {
        const hay = `${entry.familyName} ${entry.subfamilyName} ${entry.fullName} ${entry.fileName}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [report, search, hideProtected, variableOnly, scopeFilter]);

  const familyGroups = useMemo<FamilyGroup[]>(() => {
    const grouped = new Map<string, SystemFontEntry[]>();
    for (const entry of filteredEntries) {
      const key = entry.familyName.trim().toLowerCase() || entry.fileName.toLowerCase();
      const list = grouped.get(key);
      if (list) list.push(entry);
      else grouped.set(key, [entry]);
    }

    const groups: FamilyGroup[] = [];
    for (const [key, list] of grouped.entries()) {
      const uniqueFileMap = new Map<string, SystemFontEntry>();
      let hasVariable = false;
      let latestInstalledAt = 0;
      let hasSystem = false;
      let hasUser = false;
      let minWeight = 999;
      let maxWeight = 0;

      for (const e of list) {
        if (!uniqueFileMap.has(e.filePath)) uniqueFileMap.set(e.filePath, e);
        if (e.isVariable) hasVariable = true;
        if (e.installedAt > latestInstalledAt) latestInstalledAt = e.installedAt;
        if (e.scope === "system") hasSystem = true;
        if (e.scope === "user") hasUser = true;
        if (e.weight < minWeight) minWeight = e.weight;
        if (e.weight > maxWeight) maxWeight = e.weight;
      }

      const uniqueFiles = Array.from(uniqueFileMap.values());
      const removableFiles = uniqueFiles.filter((f) => !f.isProtectedOs);
      const totalBytes = uniqueFiles.reduce((acc, f) => acc + f.fileSize, 0);
      list.sort((a, b) => a.weight - b.weight || a.subfamilyName.localeCompare(b.subfamilyName));

      groups.push({
        key,
        familyName: list[0].familyName,
        entries: list,
        uniqueFiles,
        removableFiles,
        totalBytes,
        styleCount: list.length,
        hasVariable,
        latestInstalledAt,
        hasSystem,
        hasUser,
        allProtected: removableFiles.length === 0,
        minWeight: minWeight === 999 ? 400 : minWeight,
        maxWeight: maxWeight === 0 ? 400 : maxWeight,
      });
    }

    groups.sort((a, b) => {
      switch (sortMode) {
        case "variable_first":
          if (a.hasVariable !== b.hasVariable) return a.hasVariable ? -1 : 1;
          return b.totalBytes - a.totalBytes || a.familyName.localeCompare(b.familyName);
        case "size_desc":
          return b.totalBytes - a.totalBytes || a.familyName.localeCompare(b.familyName);
        case "styles_desc":
          return b.styleCount - a.styleCount || b.totalBytes - a.totalBytes;
        case "date_desc":
          return b.latestInstalledAt - a.latestInstalledAt || a.familyName.localeCompare(b.familyName);
        case "weight_desc":
          return b.maxWeight - a.maxWeight || a.familyName.localeCompare(b.familyName);
        case "weight_asc":
          return a.minWeight - b.minWeight || a.familyName.localeCompare(b.familyName);
        case "name_asc":
          return a.familyName.localeCompare(b.familyName);
      }
    });

    return groups;
  }, [filteredEntries, sortMode]);

  const flatFiles = useMemo(() => {
    const sorted = [...filteredEntries];
    sorted.sort((a, b) => {
      switch (sortMode) {
        case "variable_first":
          if (a.isVariable !== b.isVariable) return a.isVariable ? -1 : 1;
          return b.fileSize - a.fileSize || a.fullName.localeCompare(b.fullName);
        case "size_desc":
          return b.fileSize - a.fileSize || a.fullName.localeCompare(b.fullName);
        case "styles_desc":
          return b.glyphCount - a.glyphCount || b.fileSize - a.fileSize;
        case "date_desc":
          return b.installedAt - a.installedAt || a.fullName.localeCompare(b.fullName);
        case "weight_desc":
          return b.weight - a.weight || a.fullName.localeCompare(b.fullName);
        case "weight_asc":
          return a.weight - b.weight || a.fullName.localeCompare(b.fullName);
        case "name_asc":
          return a.familyName.localeCompare(b.familyName) || a.weight - b.weight;
      }
    });
    return sorted;
  }, [filteredEntries, sortMode]);

  const selectedSummary = useMemo(() => {
    let bytes = 0;
    let systemCount = 0;
    let userCount = 0;
    for (const p of selectedPaths) {
      const entry = entriesByPath.get(p);
      if (!entry) continue;
      bytes += entry.fileSize;
      if (entry.scope === "system") systemCount += 1;
      else userCount += 1;
    }
    return {
      count: selectedPaths.size,
      bytes,
      systemCount,
      userCount,
    };
  }, [selectedPaths, entriesByPath]);

  const pendingSummary = useMemo(() => {
    if (!pendingAction) return { bytes: 0, systemCount: 0, userCount: 0 };
    let bytes = 0;
    let systemCount = 0;
    let userCount = 0;
    for (const p of pendingAction.filePaths) {
      const entry = entriesByPath.get(p);
      if (!entry) continue;
      bytes += entry.fileSize;
      if (entry.scope === "system") systemCount += 1;
      else userCount += 1;
    }
    return { bytes, systemCount, userCount };
  }, [pendingAction, entriesByPath]);

  const toggleFamilyExpand = (key: string) => {
    setExpandedFamilies((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleFileSelected = (entry: SystemFontEntry) => {
    if (entry.isProtectedOs) return;
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(entry.filePath)) next.delete(entry.filePath);
      else next.add(entry.filePath);
      return next;
    });
  };

  const toggleFamilySelected = (group: FamilyGroup) => {
    if (group.allProtected) return;
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      const allSelected = group.removableFiles.every((f) => next.has(f.filePath));
      if (allSelected) {
        for (const f of group.removableFiles) next.delete(f.filePath);
      } else {
        for (const f of group.removableFiles) next.add(f.filePath);
      }
      return next;
    });
  };

  const handleReveal = async (filePath: string) => {
    try {
      await api.revealInExplorer(filePath);
    } catch (err) {
      onNotify(`Failed to open Explorer: ${getErrorMessage(err)}`, "error");
    }
  };

  const handleOpenMoveDialog = async () => {
    if (selectedPaths.size === 0) return;
    try {
      const dir = await open({
        directory: true,
        multiple: false,
        title: "Choose library folder to move selected fonts into before removing from Windows",
      });
      if (typeof dir !== "string" || dir.length === 0) return;
      setPendingAction({
        filePaths: Array.from(selectedPaths),
        moveToDir: dir,
      });
    } catch (err) {
      onNotify(`Failed to choose folder: ${getErrorMessage(err)}`, "error");
    }
  };

  const handleConfirmPendingAction = async () => {
    if (!pendingAction) return;
    setExecuting(true);
    try {
      const result = await api.uninstallSystemFonts({
        filePaths: pendingAction.filePaths,
        moveToDir: pendingAction.moveToDir,
        scheduleRebootOnLock: scheduleReboot,
      });
      setLastResult(result);
      setPendingAction(null);
      setSelectedPaths(new Set());

      if (result.removedCount > 0 || result.scheduledRebootCount > 0) {
        onNotify(
          `Removed ${result.removedCount}${
            result.scheduledRebootCount > 0
              ? `, scheduled ${result.scheduledRebootCount} on reboot`
              : ""
          }${result.failedCount > 0 ? `, ${result.failedCount} failed` : ""} (${formatBytes(
            result.freedBytes
          )} freed)`,
          result.failedCount > 0 ? "info" : "success"
        );
      } else {
        onNotify(
          `No fonts were removed (${result.failedCount} failed or locked)`,
          "error"
        );
      }

      if (pendingAction.moveToDir && result.outcomes.some((o) => o.movedToPath)) {
        await onLibraryMutated();
      }
      await runScan();
    } catch (err) {
      onNotify(`Uninstall failed: ${getErrorMessage(err)}`, "error");
    } finally {
      setExecuting(false);
    }
  };

  const scopePillLabel = (scope: SystemFontScope) =>
    scope === "system" ? "HKLM" : "HKCU";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-canvas text-ink">
      {/* Header & Telemetry */}
      <header className="shrink-0 border-b border-border bg-panel px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <HardDrive className="h-4 w-4 text-muted" />
            <div>
              <h1 className="text-xs font-semibold uppercase tracking-[0.18em] text-ink">
                Windows Fonts
              </h1>
              <p className="text-[10px] text-dim">
                C:\Windows\Fonts (HKLM) &amp; %LOCALAPPDATA%\Microsoft\Windows\Fonts (HKCU)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {report && (
              <div className="flex items-center gap-3 rounded-sm border border-border bg-surface px-3 py-1.5 font-mono text-[10px] text-muted tabular-nums">
                <span>
                  <strong className="text-ink">{report.totalFiles}</strong> files
                </span>
                <span className="text-border">|</span>
                <span>
                  <strong className="text-ink">{formatBytes(report.totalBytes)}</strong>
                </span>
                <span className="text-border">|</span>
                <span>
                  <strong className="text-ink">{report.variableCount}</strong> VF
                </span>
                <span className="text-border">|</span>
                <span>
                  <strong className="text-ink">{report.userInstalledCount}</strong> HKCU
                </span>
                <span className="text-border">|</span>
                <span>
                  <strong className="text-ink">{report.protectedCount}</strong> OS
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setPreviewEnabled((v) => !v);
                if (previewEnabled) setPreviewVariable(false);
              }}
              className={`flex h-7 items-center gap-1.5 rounded-sm border px-2.5 text-[10px] font-medium transition-colors ${
                previewEnabled
                  ? "btn-inverted border-transparent"
                  : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
              }`}
              title="Keep previews OFF when cleaning heavy or laggy Variable fonts"
            >
              {previewEnabled ? (
                <Eye className="h-3 w-3" />
              ) : (
                <EyeOff className="h-3 w-3" />
              )}
              <span>Preview</span>
            </button>

            {previewEnabled && (
              <button
                type="button"
                onClick={() => setPreviewVariable((v) => !v)}
                className={`flex h-7 items-center gap-1 rounded-sm border px-2 font-mono text-[10px] font-medium transition-colors ${
                  previewVariable
                    ? "btn-inverted border-transparent"
                    : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
                }`}
                title="Render live WebView2 FontFace previews for Variable (VF) fonts"
              >
                <span>Preview VF</span>
              </button>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={() => void runScan()}
              className="flex h-7 items-center gap-1.5 rounded-sm border border-border bg-surface px-2.5 text-[10px] font-medium text-ink transition-colors hover:bg-hover disabled:opacity-45"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
              <span>Rescan</span>
            </button>
          </div>
        </div>

        {/* Filter & Sort Controls */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[210px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter family, style, or filename..."
              className="h-8 w-full rounded-sm border border-border bg-canvas pl-8 pr-7 text-xs text-ink placeholder:text-dim focus:border-ink focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-ink"
                aria-label="Clear filter"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {/* Families / Files Toggle */}
          <div className="flex h-8 items-center rounded-sm border border-border bg-surface p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("families")}
              className={`flex h-full items-center gap-1.5 rounded-[2px] px-2.5 text-[10px] font-medium transition-colors ${
                viewMode === "families"
                  ? "btn-inverted"
                  : "text-muted hover:text-ink"
              }`}
            >
              <Layers className="h-3 w-3" />
              <span>Families</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("files")}
              className={`flex h-full items-center gap-1.5 rounded-[2px] px-2.5 text-[10px] font-medium transition-colors ${
                viewMode === "files"
                  ? "btn-inverted"
                  : "text-muted hover:text-ink"
              }`}
            >
              <List className="h-3 w-3" />
              <span>Files</span>
            </button>
          </div>

          {/* Filter Chips */}
          <button
            type="button"
            onClick={() => setHideProtected((v) => !v)}
            className={`flex h-8 items-center gap-1.5 rounded-sm border px-2.5 text-[10px] font-medium transition-colors ${
              hideProtected
                ? "btn-inverted border-transparent"
                : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
            }`}
          >
            <Lock className="h-3 w-3" />
            <span>Hide Protected OS</span>
          </button>

          <button
            type="button"
            onClick={() => setVariableOnly((v) => !v)}
            className={`flex h-8 items-center gap-1.5 rounded-sm border px-2.5 font-mono text-[10px] font-medium transition-colors ${
              variableOnly
                ? "btn-inverted border-transparent"
                : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
            }`}
          >
            <span>Variable Only (VF)</span>
          </button>

          {/* Scope Segmented */}
          <div className="flex h-8 items-center rounded-sm border border-border bg-surface p-0.5 text-[10px]">
            {(
              [
                { id: "all", label: "All" },
                { id: "system", label: "C:\\Windows\\Fonts" },
                { id: "user", label: "User (HKCU)" },
              ] as { id: ScopeFilter; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setScopeFilter(opt.id)}
                className={`h-full rounded-[2px] px-2 font-medium transition-colors ${
                  scopeFilter === opt.id
                    ? "btn-inverted"
                    : "text-muted hover:text-ink"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Sort Select */}
          <select
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
            aria-label="Sort installed Windows fonts"
            className="h-8 rounded-sm border border-border bg-surface px-2.5 text-[11px] text-ink focus:border-ink focus:outline-none"
          >
            <option value="variable_first">Sort: Variable First (VF → Heaviest)</option>
            <option value="size_desc">Sort: Size (MB/KB, Largest)</option>
            <option value="styles_desc">Sort: Styles Count (Most)</option>
            <option value="date_desc">Sort: Install Date (Newest)</option>
            <option value="weight_desc">Sort: Weight (900 → 100)</option>
            <option value="weight_asc">Sort: Weight (100 → 900)</option>
            <option value="name_asc">Sort: Name (A–Z)</option>
          </select>
        </div>
      </header>

      {/* Last Action Outcomes Banner */}
      {lastResult &&
        (lastResult.failedCount > 0 || lastResult.scheduledRebootCount > 0) && (
          <div className="shrink-0 border-b border-border bg-surface px-5 py-2.5 text-[11px]">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-medium text-ink">
                  <AlertTriangle className="h-3.5 w-3.5 text-muted" />
                  <span>
                    Removed: {lastResult.removedCount} · Scheduled on reboot:{" "}
                    {lastResult.scheduledRebootCount} · Failed/Locked:{" "}
                    {lastResult.failedCount}
                    {lastResult.usedElevation ? " · UAC elevated" : ""}
                  </span>
                </div>
                <div className="max-h-24 overflow-y-auto space-y-0.5 font-mono text-[10px] text-muted">
                  {lastResult.outcomes
                    .filter((o) => o.status !== "removed")
                    .map((o) => (
                      <div key={o.filePath}>
                        [{o.status}] {o.fileName} — {o.error ?? "unknown error"}
                      </div>
                    ))}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLastResult(null)}
                className="text-dim hover:text-ink"
                aria-label="Dismiss result summary"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* Main Content */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-20">
        {loading && !report ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Scanning Windows Fonts &amp; registry...</span>
          </div>
        ) : error && !report ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <p className="text-sm text-ink">Failed to inspect Windows Fonts</p>
            <p className="mt-1 max-w-md font-mono text-[11px] text-dim">{error}</p>
            <button
              type="button"
              onClick={() => void runScan()}
              className="mt-4 h-8 rounded-sm border border-border bg-surface px-4 text-xs text-ink hover:bg-hover"
            >
              Retry
            </button>
          </div>
        ) : viewMode === "families" ? (
          familyGroups.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center px-6 text-center">
              <p className="text-sm font-light text-ink">No matching Windows fonts</p>
              <p className="mt-1 text-xs text-muted">
                {hideProtected
                  ? "All manually installed fonts are clean, or adjust your active filters."
                  : "Try clearing the search query or Variable filter."}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {familyGroups.map((group) => {
                const expanded = expandedFamilies.has(group.key);
                const selectedCount = group.removableFiles.filter((f) =>
                  selectedPaths.has(f.filePath)
                ).length;
                const allSelected =
                  !group.allProtected &&
                  selectedCount === group.removableFiles.length;
                const someSelected = selectedCount > 0 && !allSelected;
                const representative = group.entries[0];

                return (
                  <div key={group.key} className="bg-canvas">
                    <div className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-panel">
                      {/* Family Checkbox / Lock */}
                      {group.allProtected ? (
                        <span
                          className="flex h-4 w-4 shrink-0 items-center justify-center text-dim"
                          title={
                            representative.protectionReason ??
                            "Protected Windows system font"
                          }
                        >
                          <Lock className="h-3.5 w-3.5" />
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => toggleFamilySelected(group)}
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                            allSelected || someSelected
                              ? "btn-inverted border-transparent"
                              : "border-border bg-canvas text-transparent hover:border-ink"
                          }`}
                          aria-label={`Select all removable styles in ${group.familyName}`}
                        >
                          {allSelected ? (
                            <Check className="h-2.5 w-2.5 stroke-[3]" />
                          ) : someSelected ? (
                            <span className="h-0.5 w-2 bg-current" />
                          ) : null}
                        </button>
                      )}

                      {/* Expand Toggle */}
                      <button
                        type="button"
                        onClick={() => toggleFamilyExpand(group.key)}
                        className="flex h-5 w-5 shrink-0 items-center justify-center text-dim hover:text-ink"
                        aria-label={expanded ? "Collapse family" : "Expand family"}
                      >
                        {expanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </button>

                      {/* Family Info */}
                      <button
                        type="button"
                        onClick={() => toggleFamilyExpand(group.key)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">
                            {group.familyName}
                          </span>
                          <span className="font-mono text-[10px] text-muted tabular-nums">
                            {group.styleCount}{" "}
                            {group.styleCount === 1 ? "style" : "styles"}
                          </span>
                          {group.hasVariable && (
                            <span className="rounded-[2px] border border-ink px-1 py-px font-mono text-[9px] font-semibold tracking-wider text-ink">
                              VF
                            </span>
                          )}
                          {group.hasSystem && (
                            <span className="rounded-[2px] border border-border bg-surface px-1 py-px font-mono text-[9px] text-dim">
                              HKLM
                            </span>
                          )}
                          {group.hasUser && (
                            <span className="rounded-[2px] border border-border bg-surface px-1 py-px font-mono text-[9px] text-muted">
                              HKCU
                            </span>
                          )}
                          {group.allProtected && (
                            <span className="rounded-[2px] border border-border px-1 py-px font-mono text-[9px] text-dim">
                              OS PROTECTED
                            </span>
                          )}
                        </div>
                        <SpecimenPreview
                          entry={representative}
                          enabled={previewEnabled}
                          allowVariable={previewVariable}
                        />
                      </button>

                      {/* Metrics */}
                      <div className="hidden shrink-0 items-center gap-4 font-mono text-[10px] text-muted tabular-nums sm:flex">
                        <span className="w-20 text-right">
                          {formatBytes(group.totalBytes)}
                        </span>
                        <span className="w-20 text-right text-dim">
                          {formatInstallDate(group.latestInstalledAt)}
                        </span>
                      </div>

                      {/* Quick Actions */}
                      <div className="flex shrink-0 items-center gap-1 opacity-55 transition-opacity group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => void handleReveal(representative.filePath)}
                          className="flex h-7 w-7 items-center justify-center rounded-sm border border-transparent text-muted hover:border-border hover:bg-hover hover:text-ink"
                          title="Open in Explorer"
                          aria-label={`Open ${group.familyName} in Explorer`}
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={group.allProtected}
                          onClick={() =>
                            setPendingAction({
                              filePaths: group.removableFiles.map((f) => f.filePath),
                              moveToDir: null,
                            })
                          }
                          className="flex h-7 w-7 items-center justify-center rounded-sm border border-transparent text-muted hover:border-border hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-25"
                          title={
                            group.allProtected
                              ? "Protected Windows system font"
                              : `Uninstall ${group.removableFiles.length} file(s)`
                          }
                          aria-label={`Uninstall ${group.familyName}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="divide-y divide-border/60 border-t border-border bg-surface/60">
                        {group.entries.map((entry) => {
                          const checked = selectedPaths.has(entry.filePath);
                          const axesTitle =
                            entry.variableAxes.length > 0
                              ? entry.variableAxes
                                  .map((a) => `${a.tag} (${a.minValue}–${a.maxValue})`)
                                  .join(", ")
                              : undefined;
                          return (
                            <div
                              key={entry.id}
                              className="flex items-center gap-3 py-2 pl-12 pr-5 text-[11px] hover:bg-hover/60"
                            >
                              {entry.isProtectedOs ? (
                                <span
                                  className="flex h-4 w-4 shrink-0 items-center justify-center text-dim"
                                  title={entry.protectionReason ?? "Protected OS font"}
                                >
                                  <Lock className="h-3 w-3" />
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => toggleFileSelected(entry)}
                                  className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                                    checked
                                      ? "btn-inverted border-transparent"
                                      : "border-border bg-canvas text-transparent hover:border-ink"
                                  }`}
                                  aria-label={`Select ${entry.fileName}`}
                                >
                                  <Check className="h-2.5 w-2.5 stroke-[3]" />
                                </button>
                              )}

                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-ink">
                                    {entry.subfamilyName}
                                  </span>
                                  <span className="font-mono text-[10px] text-dim">
                                    {weightLabel(entry.weight)}
                                  </span>
                                  {entry.isVariable && (
                                    <span
                                      title={axesTitle}
                                      className="rounded-[2px] border border-muted px-1 py-px font-mono text-[9px] text-ink"
                                    >
                                      VF
                                    </span>
                                  )}
                                  <span className="rounded-[2px] border border-border px-1 py-px font-mono text-[9px] text-dim">
                                    {entry.fileExt.replace(/^\./, "").toUpperCase()}
                                  </span>
                                  <span className="rounded-[2px] border border-border px-1 py-px font-mono text-[9px] text-dim">
                                    {scopePillLabel(entry.scope)}
                                  </span>
                                </div>
                                <div className="mt-0.5 truncate font-mono text-[10px] text-dim">
                                  {entry.filePath}
                                </div>
                              </div>

                              <span className="w-20 shrink-0 text-right font-mono text-[10px] text-muted tabular-nums">
                                {formatBytes(entry.fileSize)}
                              </span>
                              <span className="hidden w-20 shrink-0 text-right font-mono text-[10px] text-dim tabular-nums sm:inline">
                                {formatInstallDate(entry.installedAt)}
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleReveal(entry.filePath)}
                                  className="flex h-6 w-6 items-center justify-center rounded-sm text-muted hover:bg-panel hover:text-ink"
                                  title="Open in Explorer"
                                  aria-label={`Open ${entry.fileName} in Explorer`}
                                >
                                  <FolderOpen className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={entry.isProtectedOs}
                                  onClick={() =>
                                    setPendingAction({
                                      filePaths: [entry.filePath],
                                      moveToDir: null,
                                    })
                                  }
                                  className="flex h-6 w-6 items-center justify-center rounded-sm text-muted hover:bg-panel hover:text-ink disabled:cursor-not-allowed disabled:opacity-25"
                                  title={
                                    entry.isProtectedOs
                                      ? entry.protectionReason ?? "Protected OS font"
                                      : `Uninstall ${entry.fileName}`
                                  }
                                  aria-label={`Uninstall ${entry.fileName}`}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : flatFiles.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-light text-ink">No matching Windows font files</p>
            <p className="mt-1 text-xs text-muted">
              Adjust your filters or toggle &ldquo;Hide Protected OS&rdquo;.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {flatFiles.map((entry) => {
              const checked = selectedPaths.has(entry.filePath);
              const axesTitle =
                entry.variableAxes.length > 0
                  ? entry.variableAxes
                      .map((a) => `${a.tag} (${a.minValue}–${a.maxValue})`)
                      .join(", ")
                  : undefined;

              return (
                <div
                  key={entry.id}
                  className="group flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-panel"
                >
                  {entry.isProtectedOs ? (
                    <span
                      className="flex h-4 w-4 shrink-0 items-center justify-center text-dim"
                      title={entry.protectionReason ?? "Protected Windows system font"}
                    >
                      <Lock className="h-3.5 w-3.5" />
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => toggleFileSelected(entry)}
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                        checked
                          ? "btn-inverted border-transparent"
                          : "border-border bg-canvas text-transparent hover:border-ink"
                      }`}
                      aria-label={`Select ${entry.fileName}`}
                    >
                      <Check className="h-2.5 w-2.5 stroke-[3]" />
                    </button>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="font-medium text-ink">
                        {entry.familyName}
                      </span>
                      <span className="text-muted">{entry.subfamilyName}</span>
                      <span className="font-mono text-[10px] text-dim">
                        {weightLabel(entry.weight)}
                      </span>
                      {entry.isVariable && (
                        <span
                          title={axesTitle}
                          className="rounded-[2px] border border-ink px-1 py-px font-mono text-[9px] font-semibold text-ink"
                        >
                          VF
                        </span>
                      )}
                      <span className="rounded-[2px] border border-border px-1 py-px font-mono text-[9px] text-dim">
                        {entry.fileExt.replace(/^\./, "").toUpperCase()}
                      </span>
                      <span className="rounded-[2px] border border-border px-1 py-px font-mono text-[9px] text-muted">
                        {scopePillLabel(entry.scope)}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-dim">
                      {entry.fileName} · {entry.filePath}
                    </div>
                    <SpecimenPreview
                      entry={entry}
                      enabled={previewEnabled}
                      allowVariable={previewVariable}
                    />
                  </div>

                  <span className="w-20 shrink-0 text-right font-mono text-[10px] text-muted tabular-nums">
                    {formatBytes(entry.fileSize)}
                  </span>
                  <span className="hidden w-20 shrink-0 text-right font-mono text-[10px] text-dim tabular-nums sm:inline">
                    {formatInstallDate(entry.installedAt)}
                  </span>

                  <div className="flex shrink-0 items-center gap-1 opacity-55 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => void handleReveal(entry.filePath)}
                      className="flex h-7 w-7 items-center justify-center rounded-sm border border-transparent text-muted hover:border-border hover:bg-hover hover:text-ink"
                      title="Open in Explorer"
                      aria-label={`Open ${entry.fileName} in Explorer`}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={entry.isProtectedOs}
                      onClick={() =>
                        setPendingAction({
                          filePaths: [entry.filePath],
                          moveToDir: null,
                        })
                      }
                      className="flex h-7 w-7 items-center justify-center rounded-sm border border-transparent text-muted hover:border-border hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-25"
                      title={
                        entry.isProtectedOs
                          ? entry.protectionReason ?? "Protected OS font"
                          : `Uninstall ${entry.fileName}`
                      }
                      aria-label={`Uninstall ${entry.fileName}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Sticky Batch Selection Action Bar */}
      {selectedSummary.count > 0 && (
        <div className="absolute bottom-0 left-0 right-0 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-panel px-5 py-3 shadow-lg">
          <div className="flex items-center gap-3 text-xs">
            <span className="font-medium text-ink">
              {selectedSummary.count}{" "}
              {selectedSummary.count === 1 ? "file" : "files"} selected
            </span>
            <span className="font-mono text-[11px] text-muted tabular-nums">
              {formatBytes(selectedSummary.bytes)}
            </span>
            {selectedSummary.systemCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-[2px] border border-border bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted">
                <ShieldAlert className="h-3 w-3" />
                UAC ({selectedSummary.systemCount} HKLM)
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedPaths(new Set())}
              className="h-8 rounded-sm border border-border bg-surface px-3 text-[11px] text-muted hover:bg-hover hover:text-ink"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => void handleOpenMoveDialog()}
              className="flex h-8 items-center gap-1.5 rounded-sm border border-border bg-surface px-3 text-[11px] font-medium text-ink hover:bg-hover"
            >
              <FolderInput className="h-3.5 w-3.5" />
              <span>Move to Library &amp; Remove</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setPendingAction({
                  filePaths: Array.from(selectedPaths),
                  moveToDir: null,
                })
              }
              className="btn-inverted flex h-8 items-center gap-1.5 rounded-sm px-3.5 text-[11px] font-medium hover:opacity-90"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Uninstall Selected</span>
            </button>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {pendingAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-sm border border-border bg-panel shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
              <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-ink">
                {pendingAction.moveToDir
                  ? "Move to Library & Uninstall from Windows"
                  : "Uninstall Fonts from Windows"}
              </h2>
              <button
                type="button"
                disabled={executing}
                onClick={() => setPendingAction(null)}
                className="text-dim hover:text-ink disabled:opacity-40"
                aria-label="Cancel"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-5 text-xs">
              <p className="text-muted">
                Fontura will unregister and remove{" "}
                <strong className="text-ink">
                  {pendingAction.filePaths.length}
                </strong>{" "}
                file(s) ({formatBytes(pendingSummary.bytes)}) and broadcast{" "}
                <code className="font-mono text-[11px] text-ink">WM_FONTCHANGE</code>.
              </p>

              {pendingAction.moveToDir && (
                <div className="rounded-sm border border-border bg-surface px-3 py-2 text-[11px]">
                  <div className="text-[9px] uppercase tracking-[0.14em] text-dim">
                    Copy first to library folder
                  </div>
                  <div className="mt-0.5 break-all font-mono text-ink">
                    {pendingAction.moveToDir}
                  </div>
                </div>
              )}

              {pendingSummary.systemCount > 0 && (
                <div className="flex items-start gap-2 rounded-sm border border-border bg-surface px-3 py-2 text-[11px] text-muted">
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink" />
                  <span>
                    {pendingSummary.systemCount} file(s) live in{" "}
                    <code className="font-mono text-ink">C:\Windows\Fonts</code>{" "}
                    (HKLM). Windows will display{" "}
                    <strong className="text-ink">one UAC prompt</strong> for the
                    whole batch.
                  </span>
                </div>
              )}

              <div className="max-h-40 overflow-y-auto rounded-sm border border-border bg-canvas p-2.5 font-mono text-[10px] text-muted space-y-1">
                {pendingAction.filePaths.slice(0, 60).map((p) => (
                  <div key={p} className="truncate">
                    {p}
                  </div>
                ))}
                {pendingAction.filePaths.length > 60 && (
                  <div className="text-dim">
                    ...and {pendingAction.filePaths.length - 60} more file(s)
                  </div>
                )}
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-muted">
                <input
                  type="checkbox"
                  checked={scheduleReboot}
                  onChange={(e) => setScheduleReboot(e.target.checked)}
                  className="h-3.5 w-3.5 accent-white"
                />
                <span>
                  Schedule locked files (open in Photoshop/Illustrator) for removal
                  on next Windows reboot
                </span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-border bg-surface px-5 py-3">
              <button
                type="button"
                disabled={executing}
                onClick={() => setPendingAction(null)}
                className="h-8 rounded-sm border border-border bg-canvas px-4 text-[11px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={executing}
                onClick={() => void handleConfirmPendingAction()}
                className="btn-inverted flex h-8 items-center gap-1.5 rounded-sm px-4 text-[11px] font-medium hover:opacity-90 disabled:opacity-50"
              >
                {executing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {executing
                    ? "Removing..."
                    : pendingAction.moveToDir
                      ? "Move & Uninstall"
                      : "Confirm Uninstall"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
