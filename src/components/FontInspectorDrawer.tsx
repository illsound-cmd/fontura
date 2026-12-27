import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderOpen,
  Loader2,
  Pin,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../lib/ipc";
import {
  ensureFontLoaded,
  getFontFamilyName,
  isFontLoaded,
} from "../lib/fontLoader";
import {
  buildFeatureSettingsCss,
  buildVariationSettingsCss,
  copyTextToClipboard,
  formatAxisValue,
  formatBytes,
  getAxisStep,
  getErrorMessage,
  getOpenTypeLabel,
  isFeatureEnabledByDefault,
} from "../lib/typography";
import { formatCategoryLabel } from "./Sidebar";
import type { ToastTone } from "./Toast";
import type {
  CollectionRecord,
  FontRecord,
  GlyphEntry,
  GlyphPage,
  OnnxClassifyResult,
} from "../types/ipc";

type InspectorTab = "overview" | "variable" | "opentype" | "glyphs";

type GlyphBlock =
  | "all"
  | "latin"
  | "cyrillic"
  | "hebrew"
  | "symbols"
  | "numbers";

const GLYPH_BLOCKS: { key: GlyphBlock; label: string }[] = [
  { key: "all", label: "All" },
  { key: "latin", label: "Latin" },
  { key: "cyrillic", label: "Cyrillic" },
  { key: "hebrew", label: "Hebrew" },
  { key: "symbols", label: "Symbols" },
  { key: "numbers", label: "Numbers" },
];

const GLYPHS_PER_PAGE = 120;

const COVERAGE_BADGES: {
  key: keyof Pick<
    FontRecord,
    | "supportsLatin"
    | "supportsRu"
    | "supportsUa"
    | "supportsHeb"
    | "hasNiqqud"
    | "supportsYid"
  >;
  label: string;
  title: string;
}[] = [
  { key: "supportsLatin", label: "LAT", title: "Latin coverage (cmap-verified)" },
  { key: "supportsRu", label: "RU", title: "Russian Cyrillic (cmap-verified)" },
  { key: "supportsUa", label: "UA", title: "Ukrainian Cyrillic (cmap-verified)" },
  { key: "supportsHeb", label: "HEB", title: "Hebrew (cmap-verified)" },
  {
    key: "hasNiqqud",
    label: "NIQ",
    title: "Hebrew Niqqud vowel points (cmap-verified)",
  },
  { key: "supportsYid", label: "YID", title: "Yiddish ligatures & letters (cmap-verified)" },
];

function getDefaultSpecimenText(font: FontRecord): string {
  if (font.supportsLatin) return "Sphinx of black quartz — 0123456789";
  if (font.supportsHeb) return "דג סקרן שט בים מאוכזב";
  if (font.supportsRu) return "Съешь же ещё этих мягких булок";
  if (font.supportsUa) return "Жебракують філософи при ґанку";
  if (font.supportsYid) return "א גוטן טאג — װײַס";
  return `${font.familyName} 0123456789`;
}

function getDefaultAxisValues(font: FontRecord): Record<string, number> {
  const map: Record<string, number> = {};
  for (const axis of font.variableAxes) {
    map[axis.tag] = axis.defaultValue;
  }
  return map;
}

function formatGlyphPreview(glyph: GlyphEntry): string {
  if (glyph.codepoint === 0x0020) return "SP";
  if (glyph.codepoint === 0x00a0) return "NBSP";
  return glyph.ch;
}

interface FontInspectorDrawerProps {
  font: FontRecord;
  collections: CollectionRecord[];
  onClose: () => void;
  onToggleActive: (font: FontRecord) => void;
  onTogglePin: (font: FontRecord) => void;
  onToggleCollectionMembership: (
    collectionId: string,
    fontId: string,
    member: boolean
  ) => void;
  onFontUpdated: (updated: FontRecord) => void;
  onRevealInExplorer: (filePath: string) => void;
  onNotify: (message: string, tone?: ToastTone) => void;
}

export function FontInspectorDrawer({
  font,
  collections,
  onClose,
  onToggleActive,
  onTogglePin,
  onToggleCollectionMembership,
  onFontUpdated,
  onRevealInExplorer,
  onNotify,
}: FontInspectorDrawerProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>("overview");
  const [loadedFamily, setLoadedFamily] = useState<string | null>(() =>
    isFontLoaded(font.id) ? getFontFamilyName(font) : null
  );
  const [specimenLoadError, setSpecimenLoadError] = useState(false);

  const [specimenText, setSpecimenText] = useState(() =>
    getDefaultSpecimenText(font)
  );
  const [specimenEdited, setSpecimenEdited] = useState(false);
  const [specimenSize, setSpecimenSize] = useState(28);

  // Variable axes & OpenType interactive overrides
  const [axisValues, setAxisValues] = useState<Record<string, number>>(() =>
    getDefaultAxisValues(font)
  );
  const [featureOverrides, setFeatureOverrides] = useState<
    Record<string, boolean>
  >({});

  // Overview states
  const [pathCopied, setPathCopied] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [classifyResult, setClassifyResult] =
    useState<OnnxClassifyResult | null>(null);
  const [tagDraft, setTagDraft] = useState("");
  const [savingTags, setSavingTags] = useState(false);

  // Glyphs states
  const [glyphBlock, setGlyphBlock] = useState<GlyphBlock>("all");
  const [glyphOffset, setGlyphOffset] = useState(0);
  const [glyphPage, setGlyphPage] = useState<GlyphPage | null>(null);
  const [loadingGlyphs, setLoadingGlyphs] = useState(false);
  const [glyphError, setGlyphError] = useState<string | null>(null);
  const [copiedHex, setCopiedHex] = useState<string | null>(null);

  // Reset per-font interactive state when switching inspected font
  useEffect(() => {
    setAxisValues(getDefaultAxisValues(font));
    setFeatureOverrides({});
    setClassifyResult(null);
    setTagDraft("");
    setPathCopied(false);
    setGlyphBlock("all");
    setGlyphOffset(0);
    setGlyphPage(null);
    setGlyphError(null);
    if (!specimenEdited) {
      setSpecimenText(getDefaultSpecimenText(font));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [font.id]);

  // Load font face for specimen and glyph rendering
  useEffect(() => {
    let cancelled = false;
    if (isFontLoaded(font.id)) {
      setLoadedFamily(getFontFamilyName(font));
      setSpecimenLoadError(false);
      return;
    }
    setLoadedFamily(null);
    setSpecimenLoadError(false);
    ensureFontLoaded(font)
      .then((family) => {
        if (!cancelled) {
          setLoadedFamily(family);
          setSpecimenLoadError(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSpecimenLoadError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [font]);

  // Fetch glyphs when Glyphs tab is open
  useEffect(() => {
    if (activeTab !== "glyphs") return;
    let cancelled = false;
    setLoadingGlyphs(true);
    setGlyphError(null);
    api
      .getFontGlyphs(font.id, glyphBlock, glyphOffset, GLYPHS_PER_PAGE)
      .then((page) => {
        if (!cancelled) {
          setGlyphPage(page);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setGlyphPage(null);
          setGlyphError(getErrorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingGlyphs(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, font.id, glyphBlock, glyphOffset]);

  const variationCss = useMemo(
    () => buildVariationSettingsCss(font.variableAxes, axisValues),
    [font.variableAxes, axisValues]
  );

  const featureCss = useMemo(
    () => buildFeatureSettingsCss(featureOverrides),
    [featureOverrides]
  );

  const wghtAxisValue = useMemo(() => {
    if (!font.isVariable) return undefined;
    const hasWght = font.variableAxes.some((a) => a.tag === "wght");
    return hasWght ? axisValues.wght : undefined;
  }, [font.isVariable, font.variableAxes, axisValues.wght]);

  const hasAxisModifications = useMemo(
    () =>
      font.variableAxes.some(
        (axis) =>
          Math.abs((axisValues[axis.tag] ?? axis.defaultValue) - axis.defaultValue) >
          0.0001
      ),
    [font.variableAxes, axisValues]
  );

  const featureOverrideCount = Object.keys(featureOverrides).length;

  const isFeatureActive = useCallback(
    (tag: string): boolean => {
      if (Object.prototype.hasOwnProperty.call(featureOverrides, tag)) {
        return featureOverrides[tag];
      }
      return isFeatureEnabledByDefault(tag);
    },
    [featureOverrides]
  );

  const toggleFeature = (tag: string) => {
    const currentlyActive = isFeatureActive(tag);
    const nextActive = !currentlyActive;
    const defaultActive = isFeatureEnabledByDefault(tag);
    setFeatureOverrides((prev) => {
      const next = { ...prev };
      if (nextActive === defaultActive) {
        delete next[tag];
      } else {
        next[tag] = nextActive;
      }
      return next;
    });
  };

  const handleCopyPath = async () => {
    const ok = await copyTextToClipboard(font.filePath);
    if (ok) {
      setPathCopied(true);
      onNotify("File path copied to clipboard", "success");
      window.setTimeout(() => setPathCopied(false), 1600);
    } else {
      onNotify("Could not copy path to clipboard", "error");
    }
  };

  const handleCopyGlyph = async (glyph: GlyphEntry) => {
    const ok = await copyTextToClipboard(glyph.ch);
    const displayHex = glyph.hex.toUpperCase().replace(/^U\+/, "");
    if (ok) {
      setCopiedHex(glyph.hex);
      onNotify(`Copied ${glyph.ch} (U+${displayHex})`, "success");
      window.setTimeout(() => setCopiedHex(null), 900);
    } else {
      onNotify(`Failed to copy U+${displayHex}`, "error");
    }
  };

  const handleClassifyVisual = async () => {
    setClassifying(true);
    setClassifyResult(null);
    try {
      const res = await api.classifyFontVisual(font.id);
      setClassifyResult(res);
      if (res.category) {
        const refreshed = await api.getFontById(font.id).catch(() => null);
        if (refreshed) {
          onFontUpdated(refreshed);
        } else {
          onFontUpdated({
            ...font,
            category: res.category,
            classificationTier: 3,
            classificationConfidence:
              res.confidence ?? font.classificationConfidence,
          });
        }
        onNotify(
          `Tier 3 classified as ${formatCategoryLabel(res.category)}${
            res.confidence !== null
              ? ` (${Math.round(res.confidence * 100)}%)`
              : ""
          }`,
          "success"
        );
      } else {
        onNotify(res.message || `ONNX status: ${res.status}`, "info");
      }
    } catch (err) {
      onNotify(`Visual classification failed: ${getErrorMessage(err)}`, "error");
    } finally {
      setClassifying(false);
    }
  };

  const handleAddTag = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = tagDraft.trim();
    if (!cleaned) return;
    if (font.tags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      setTagDraft("");
      return;
    }
    const nextTags = [...font.tags, cleaned];
    setSavingTags(true);
    try {
      const saved = await api.setFontTags(font.id, nextTags);
      onFontUpdated({ ...font, tags: saved });
      setTagDraft("");
    } catch (err) {
      onNotify(`Failed to update tags: ${getErrorMessage(err)}`, "error");
    } finally {
      setSavingTags(false);
    }
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    const nextTags = font.tags.filter((t) => t !== tagToRemove);
    setSavingTags(true);
    try {
      const saved = await api.setFontTags(font.id, nextTags);
      onFontUpdated({ ...font, tags: saved });
    } catch (err) {
      onNotify(`Failed to remove tag: ${getErrorMessage(err)}`, "error");
    } finally {
      setSavingTags(false);
    }
  };

  const extLabel = font.fileExt.replace(/^\./, "").toUpperCase() || "—";

  const metadataItems: { label: string; value: string }[] = [
    { label: "PostScript", value: font.postscriptName || "—" },
    { label: "Weight", value: String(font.weight) },
    { label: "Width", value: String(font.width) },
    { label: "Italic", value: font.isItalic ? "Yes" : "No" },
    { label: "Glyphs", value: font.glyphCount.toLocaleString() },
    { label: "Format", value: extLabel },
    { label: "File Size", value: formatBytes(font.fileSize) },
    { label: "Category", value: formatCategoryLabel(font.category) },
    {
      label: "Classification",
      value: `Tier ${font.classificationTier} · ${Math.round(
        font.classificationConfidence * 100
      )}%`,
    },
    { label: "Source", value: font.source || "local" },
  ];

  const tabs: { id: InspectorTab; label: string; badge?: number }[] = [
    { id: "overview", label: "Overview" },
    {
      id: "variable",
      label: "Variable",
      badge: font.variableAxes.length > 0 ? font.variableAxes.length : undefined,
    },
    {
      id: "opentype",
      label: "OpenType",
      badge:
        font.opentypeFeatures.length > 0
          ? font.opentypeFeatures.length
          : undefined,
    },
    { id: "glyphs", label: "Glyphs" },
  ];

  const totalGlyphs = glyphPage?.totalGlyphs ?? 0;
  const pageStart = totalGlyphs === 0 ? 0 : glyphOffset + 1;
  const pageEnd = Math.min(glyphOffset + (glyphPage?.glyphs.length ?? 0), totalGlyphs);
  const canPrev = glyphOffset > 0;
  const canNext = glyphOffset + GLYPHS_PER_PAGE < totalGlyphs;

  return (
    <aside
      className="flex h-full w-[420px] shrink-0 flex-col border-l border-border bg-panel"
      aria-label="Font Inspector"
    >
      {/* Header */}
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-medium leading-snug text-ink">
            {font.familyName}
          </h2>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted">
            <span className="truncate">{font.subfamilyName}</span>
            {font.isVariable && (
              <span className="rounded-[2px] border border-border px-1 py-px font-mono text-[9px] uppercase text-ink">
                VAR
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Active Switch */}
          <button
            type="button"
            role="switch"
            aria-checked={font.isActive}
            aria-label={font.isActive ? "Deactivate font" : "Activate font"}
            onClick={() => onToggleActive(font)}
            className={`relative flex h-6 w-10 items-center rounded-full border transition-colors ${
              font.isActive
                ? "border-transparent btn-inverted"
                : "border-border bg-surface hover:border-dim"
            }`}
            title={font.isActive ? "Active in OS (click to deactivate)" : "Inactive (click to activate)"}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-current transition-transform ${
                font.isActive ? "translate-x-[21px]" : "translate-x-[3px] opacity-55"
              }`}
            />
          </button>

          {/* Pin Toggle */}
          <button
            type="button"
            onClick={() => onTogglePin(font)}
            className={`flex h-6 w-6 items-center justify-center rounded-sm border transition-colors ${
              font.isPinned
                ? "btn-inverted border-transparent"
                : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
            }`}
            title={font.isPinned ? "Pinned (protected from Clean Slate)" : "Pin font"}
            aria-label={font.isPinned ? "Unpin font" : "Pin font"}
            aria-pressed={font.isPinned}
          >
            <Pin className="h-3 w-3" />
          </button>

          {/* Open in Explorer */}
          <button
            type="button"
            onClick={() => onRevealInExplorer(font.filePath)}
            className="flex h-6 w-6 items-center justify-center rounded-sm border border-border bg-surface text-muted transition-colors hover:bg-hover hover:text-ink"
            title="Open in Explorer"
            aria-label={`Open ${font.fileName} in Explorer`}
          >
            <FolderOpen className="h-3 w-3" />
          </button>

          {/* Close */}
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-sm text-dim transition-colors hover:bg-hover hover:text-ink"
            title="Close inspector (Esc)"
            aria-label="Close inspector"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Live Specimen Preview */}
      <section className="shrink-0 border-b border-border bg-canvas px-4 py-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
            Live Specimen
          </span>
          <div className="flex items-center gap-2">
            {(hasAxisModifications || featureOverrideCount > 0) && (
              <span className="font-mono text-[9px] text-muted">
                {hasAxisModifications ? "VAR" : ""}
                {hasAxisModifications && featureOverrideCount > 0 ? " · " : ""}
                {featureOverrideCount > 0 ? `OT:${featureOverrideCount}` : ""}
              </span>
            )}
            <input
              type="range"
              min={16}
              max={64}
              step={1}
              value={specimenSize}
              onChange={(e) => setSpecimenSize(Number(e.target.value))}
              className="fontura-slider w-16"
              aria-label="Inspector specimen size"
            />
            <span className="w-7 text-right font-mono text-[9px] tabular-nums text-dim">
              {specimenSize}
            </span>
          </div>
        </div>

        <textarea
          dir="auto"
          rows={2}
          value={specimenText}
          onChange={(e) => {
            setSpecimenEdited(true);
            setSpecimenText(e.target.value);
          }}
          placeholder="Type to preview..."
          spellCheck={false}
          className="w-full resize-none bg-transparent text-ink placeholder:text-dim focus:outline-none leading-tight"
          style={{
            fontFamily: loadedFamily ? `"${loadedFamily}", sans-serif` : undefined,
            fontSize: `${specimenSize}px`,
            fontWeight: wghtAxisValue ?? font.weight,
            fontStyle: font.isItalic ? "italic" : "normal",
            fontVariationSettings: variationCss,
            fontFeatureSettings: featureCss,
            opacity: loadedFamily || specimenLoadError ? 1 : 0.45,
          }}
        />
        {specimenLoadError && (
          <div className="mt-1 font-mono text-[9px] text-dim">
            Fallback preview — FontFace failed to load
          </div>
        )}
      </section>

      {/* Tabs */}
      <nav
        className="grid shrink-0 grid-cols-4 border-b border-border bg-surface"
        aria-label="Inspector sections"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex h-9 items-center justify-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.12em] transition-colors ${
                active
                  ? "bg-panel text-ink shadow-[inset_0_-1px_0_0_var(--text-primary)]"
                  : "text-dim hover:bg-hover hover:text-muted"
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span className="font-mono text-[9px] opacity-60">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Tab Content */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {activeTab === "overview" && (
          <div className="divide-y divide-border">
            {/* Metadata Grid */}
            <section className="p-4">
              <div className="mb-2.5 text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
                Metadata
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5">
                {metadataItems.map((item) => (
                  <div key={item.label} className="min-w-0">
                    <dt className="text-[9px] uppercase tracking-[0.1em] text-dim">
                      {item.label}
                    </dt>
                    <dd
                      className="mt-0.5 truncate font-mono text-[11px] text-ink"
                      title={item.value}
                    >
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>

              {/* Tier 3 ONNX Classify */}
              <div className="mt-4 space-y-2">
                <button
                  type="button"
                  disabled={classifying}
                  onClick={() => void handleClassifyVisual()}
                  className="flex h-8 w-full items-center justify-center gap-2 rounded-sm border border-border bg-surface text-[11px] font-medium text-ink transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {classifying ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-muted" />
                  )}
                  <span>
                    {classifying
                      ? "Classifying via ONNX..."
                      : "Tier 3 ONNX Classify"}
                  </span>
                </button>
                {classifyResult && (
                  <div className="rounded-sm border border-border bg-canvas px-2.5 py-2 text-[10px] leading-relaxed text-muted">
                    <span className="font-mono uppercase text-ink">
                      {classifyResult.status}
                    </span>
                    {classifyResult.category && (
                      <>
                        {" · "}
                        <span className="text-ink">
                          {formatCategoryLabel(classifyResult.category)}
                        </span>
                        {classifyResult.confidence !== null && (
                          <span className="font-mono">
                            {" "}
                            ({Math.round(classifyResult.confidence * 100)}%)
                          </span>
                        )}
                      </>
                    )}
                    {classifyResult.message && (
                      <div className="mt-0.5 text-dim">
                        {classifyResult.message}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* Strict cmap Coverage Badges */}
            <section className="p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
                  Script Coverage
                </span>
                <span className="font-mono text-[9px] text-dim">cmap</span>
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {COVERAGE_BADGES.map((badge) => {
                  const supported = font[badge.key];
                  return (
                    <div
                      key={badge.key}
                      title={badge.title}
                      className={`flex h-7 items-center justify-center rounded-sm border font-mono text-[10px] font-medium ${
                        supported
                          ? "border-ink bg-surface text-ink"
                          : "border-dashed border-border text-dim opacity-45"
                      }`}
                    >
                      {badge.label}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Tags */}
            <section className="p-4">
              <div className="mb-2.5 text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
                Tags
              </div>
              <div className="flex flex-wrap gap-1.5">
                {font.tags.length === 0 && (
                  <span className="text-[11px] text-dim">No tags yet</span>
                )}
                {font.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-sm border border-border bg-surface px-2 py-0.5 text-[11px] text-ink"
                  >
                    <span>{tag}</span>
                    <button
                      type="button"
                      disabled={savingTags}
                      onClick={() => void handleRemoveTag(tag)}
                      className="text-dim transition-colors hover:text-ink disabled:opacity-40"
                      aria-label={`Remove tag ${tag}`}
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
              <form
                onSubmit={(e) => void handleAddTag(e)}
                className="mt-2.5 flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && tagDraft.length > 0) {
                      e.stopPropagation();
                      setTagDraft("");
                    }
                  }}
                  placeholder="Add tag..."
                  className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-canvas px-2.5 text-[11px] text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingTags || tagDraft.trim().length === 0}
                  className="flex h-7 items-center gap-1 rounded-sm border border-border bg-surface px-2.5 text-[10px] font-medium text-ink transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                  <span>Add</span>
                </button>
              </form>
            </section>

            {/* Collections */}
            <section className="p-4">
              <div className="mb-2.5 text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
                Collections
              </div>
              {collections.length === 0 ? (
                <div className="text-[11px] text-dim">
                  No user collections created yet.
                </div>
              ) : (
                <div className="space-y-1">
                  {collections.map((col) => {
                    const isMember = font.collectionIds.includes(col.id);
                    return (
                      <button
                        key={col.id}
                        type="button"
                        onClick={() =>
                          onToggleCollectionMembership(
                            col.id,
                            font.id,
                            isMember
                          )
                        }
                        className={`flex h-7 w-full items-center justify-between rounded-sm border px-2.5 text-left text-[11px] transition-colors ${
                          isMember
                            ? "border-ink bg-surface text-ink"
                            : "border-border bg-canvas text-muted hover:bg-hover hover:text-ink"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] border ${
                              isMember
                                ? "btn-inverted border-transparent"
                                : "border-dim"
                            }`}
                          >
                            {isMember && <Check className="h-2.5 w-2.5" />}
                          </span>
                          <span className="truncate">{col.name}</span>
                        </div>
                        <span className="ml-2 font-mono text-[10px] tabular-nums text-dim">
                          {col.fontCount}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* File Path */}
            <section className="p-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[9px] font-medium uppercase tracking-[0.18em] text-dim">
                  File Path
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onRevealInExplorer(font.filePath)}
                    className="flex h-6 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-[10px] text-muted transition-colors hover:bg-hover hover:text-ink"
                    title="Open in Explorer"
                  >
                    <FolderOpen className="h-3 w-3" />
                    <span>Explorer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyPath()}
                    className="flex h-6 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-[10px] text-muted transition-colors hover:bg-hover hover:text-ink"
                  >
                    {pathCopied ? (
                      <Check className="h-3 w-3 text-ink" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{pathCopied ? "Copied" : "Copy Path"}</span>
                  </button>
                </div>
              </div>
              <div className="break-all rounded-sm border border-border bg-canvas p-2.5 font-mono text-[10px] leading-relaxed text-muted">
                {font.filePath}
              </div>
            </section>
          </div>
        )}

        {activeTab === "variable" && (
          <div className="p-4">
            {!font.isVariable || font.variableAxes.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-sm border border-dashed border-border px-6 py-12 text-center">
                <div className="text-xs font-medium text-ink">
                  Static Font
                </div>
                <p className="mt-1.5 max-w-[260px] text-[11px] leading-relaxed text-dim">
                  No OpenType variable axes (fvar) were detected in this font
                  file.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-dim">
                    {font.variableAxes.length}{" "}
                    {font.variableAxes.length === 1 ? "Axis" : "Axes"}
                  </span>
                  <button
                    type="button"
                    disabled={!hasAxisModifications}
                    onClick={() => setAxisValues(getDefaultAxisValues(font))}
                    className="flex h-6 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-[10px] text-muted transition-colors hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset All</span>
                  </button>
                </div>

                <div className="space-y-3">
                  {font.variableAxes.map((axis) => {
                    const value = axisValues[axis.tag] ?? axis.defaultValue;
                    const step = getAxisStep(axis);
                    const isDirty = Math.abs(value - axis.defaultValue) > 0.0001;
                    return (
                      <div
                        key={axis.tag}
                        className="rounded-sm border border-border bg-canvas p-3"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <code className="rounded-[2px] border border-border bg-surface px-1.5 py-px font-mono text-[10px] text-ink">
                              {axis.tag}
                            </code>
                            <span className="truncate text-xs text-muted">
                              {axis.name}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="font-mono text-xs tabular-nums text-ink">
                              {formatAxisValue(axis, value)}
                            </span>
                            <button
                              type="button"
                              disabled={!isDirty}
                              onClick={() =>
                                setAxisValues((prev) => ({
                                  ...prev,
                                  [axis.tag]: axis.defaultValue,
                                }))
                              }
                              className="flex h-5 w-5 items-center justify-center rounded-sm text-dim transition-colors hover:bg-hover hover:text-ink disabled:opacity-30"
                              title={`Reset ${axis.tag} to ${axis.defaultValue}`}
                              aria-label={`Reset ${axis.name}`}
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        <input
                          type="range"
                          min={axis.minValue}
                          max={axis.maxValue}
                          step={step}
                          value={value}
                          onChange={(e) =>
                            setAxisValues((prev) => ({
                              ...prev,
                              [axis.tag]: Number(e.target.value),
                            }))
                          }
                          className="fontura-slider w-full"
                        />

                        <div className="mt-1.5 flex items-center justify-between font-mono text-[9px] tabular-nums text-dim">
                          <span>{formatAxisValue(axis, axis.minValue)}</span>
                          <span>
                            def {formatAxisValue(axis, axis.defaultValue)}
                          </span>
                          <span>{formatAxisValue(axis, axis.maxValue)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {variationCss && (
                  <div className="rounded-sm border border-border bg-surface px-2.5 py-2">
                    <div className="mb-1 text-[9px] uppercase tracking-[0.16em] text-dim">
                      font-variation-settings
                    </div>
                    <code className="block break-all font-mono text-[10px] text-muted">
                      {variationCss}
                    </code>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === "opentype" && (
          <div className="p-4">
            {font.opentypeFeatures.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-sm border border-dashed border-border px-6 py-12 text-center">
                <div className="text-xs font-medium text-ink">
                  No OpenType Features
                </div>
                <p className="mt-1.5 max-w-[260px] text-[11px] leading-relaxed text-dim">
                  No GSUB/GPOS layout feature tags were found in this font.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-dim">
                    {font.opentypeFeatures.length} Features
                    {featureOverrideCount > 0
                      ? ` · ${featureOverrideCount} Modified`
                      : ""}
                  </span>
                  <button
                    type="button"
                    disabled={featureOverrideCount === 0}
                    onClick={() => setFeatureOverrides({})}
                    className="flex h-6 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-[10px] text-muted transition-colors hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset All</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-1.5">
                  {font.opentypeFeatures.map((tag) => {
                    const active = isFeatureActive(tag);
                    const isOverridden = Object.prototype.hasOwnProperty.call(
                      featureOverrides,
                      tag
                    );
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleFeature(tag)}
                        className={`flex h-8 items-center justify-between gap-2 rounded-sm border px-2.5 text-left transition-colors ${
                          active
                            ? "btn-inverted border-transparent"
                            : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <code className="shrink-0 font-mono text-[10px] font-medium">
                            {tag}
                          </code>
                          <span className="truncate text-[11px] opacity-85">
                            {getOpenTypeLabel(tag)}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[9px] uppercase tracking-wider opacity-70">
                          {active ? "ON" : "OFF"}
                          {isOverridden ? "*" : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {featureCss && (
                  <div className="rounded-sm border border-border bg-surface px-2.5 py-2">
                    <div className="mb-1 text-[9px] uppercase tracking-[0.16em] text-dim">
                      font-feature-settings
                    </div>
                    <code className="block break-all font-mono text-[10px] text-muted">
                      {featureCss}
                    </code>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === "glyphs" && (
          <div className="flex flex-col p-4">
            {/* Unicode Block Tabs */}
            <div className="mb-3 flex flex-wrap gap-1">
              {GLYPH_BLOCKS.map((blk) => {
                const active = glyphBlock === blk.key;
                return (
                  <button
                    key={blk.key}
                    type="button"
                    onClick={() => {
                      if (glyphBlock !== blk.key) {
                        setGlyphBlock(blk.key);
                        setGlyphOffset(0);
                      }
                    }}
                    className={`h-6 rounded-sm border px-2 text-[10px] font-medium transition-colors ${
                      active
                        ? "btn-inverted border-transparent"
                        : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
                    }`}
                  >
                    {blk.label}
                  </button>
                );
              })}
            </div>

            {loadingGlyphs ? (
              <div className="flex items-center justify-center py-16 text-xs text-muted">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                <span>Reading glyph map...</span>
              </div>
            ) : glyphError ? (
              <div className="rounded-sm border border-dashed border-border px-4 py-8 text-center text-[11px] text-muted">
                {glyphError}
              </div>
            ) : !glyphPage || glyphPage.glyphs.length === 0 ? (
              <div className="rounded-sm border border-dashed border-border px-4 py-12 text-center text-[11px] text-dim">
                No glyphs found in this Unicode block.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-6 gap-1">
                  {glyphPage.glyphs.map((glyph) => {
                    const hexClean = glyph.hex.toUpperCase().replace(/^U\+/, "");
                    const isCopied = copiedHex === glyph.hex;
                    const display = formatGlyphPreview(glyph);
                    const isSpecialSpace =
                      glyph.codepoint === 0x0020 || glyph.codepoint === 0x00a0;
                    return (
                      <button
                        key={`${glyph.codepoint}-${glyph.glyphId}`}
                        type="button"
                        onClick={() => void handleCopyGlyph(glyph)}
                        title={`${glyph.ch} · U+${hexClean}${
                          glyph.name ? ` · ${glyph.name}` : ""
                        }`}
                        className={`flex aspect-square flex-col items-center justify-center rounded-sm border transition-colors ${
                          isCopied
                            ? "btn-inverted border-transparent"
                            : "border-border bg-canvas text-ink hover:border-ink hover:bg-hover"
                        }`}
                      >
                        <span
                          dir="auto"
                          className={`leading-none ${
                            isSpecialSpace ? "font-mono text-[9px] text-dim" : "text-lg"
                          }`}
                          style={
                            !isSpecialSpace && loadedFamily
                              ? {
                                  fontFamily: `"${loadedFamily}", sans-serif`,
                                  fontVariationSettings: variationCss,
                                  fontFeatureSettings: featureCss,
                                }
                              : undefined
                          }
                        >
                          {display}
                        </span>
                        <span
                          className={`mt-1 font-mono text-[8px] tabular-nums ${
                            isCopied ? "opacity-80" : "text-dim"
                          }`}
                        >
                          {hexClean}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Pagination */}
                <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-[10px]">
                  <span className="font-mono tabular-nums text-dim">
                    {pageStart}–{pageEnd} of {totalGlyphs.toLocaleString()}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!canPrev}
                      onClick={() =>
                        setGlyphOffset((prev) =>
                          Math.max(0, prev - GLYPHS_PER_PAGE)
                        )
                      }
                      className="flex h-7 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-ink transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <ChevronLeft className="h-3 w-3" />
                      <span>Prev</span>
                    </button>
                    <button
                      type="button"
                      disabled={!canNext}
                      onClick={() =>
                        setGlyphOffset((prev) => prev + GLYPHS_PER_PAGE)
                      }
                      className="flex h-7 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-ink transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <span>Next</span>
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
