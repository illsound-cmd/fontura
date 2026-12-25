import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  Check,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Globe,
  Loader2,
  RefreshCw,
  Repeat2,
  Search,
  X,
} from "lucide-react";
import { api } from "../lib/ipc";
import { formatBytes, getErrorMessage, slugifyName, copyTextToClipboard } from "../lib/typography";
import { FontPicker } from "./FontPicker";
import type { ToastTone } from "./Toast";
import type {
  CollectionRecord,
  ConvertResult,
  FontRecord,
  GoogleFontEntry,
  SvgInjectResult,
  ZipExportResult,
} from "../types/ipc";

type ToolTab = "converter" | "svg" | "google" | "zip";
type TargetFormat = "otf" | "ttf" | "woff" | "woff2";

const TARGET_FORMATS: { key: TargetFormat; label: string }[] = [
  { key: "otf", label: "OTF" },
  { key: "ttf", label: "TTF" },
  { key: "woff", label: "WOFF" },
  { key: "woff2", label: "WOFF2" },
];

const GOOGLE_SUBSETS = [
  "all",
  "cyrillic",
  "cyrillic-ext",
  "hebrew",
  "latin",
] as const;

const GOOGLE_CATEGORIES = [
  "all",
  "sans-serif",
  "serif",
  "display",
  "handwriting",
  "monospace",
] as const;

const MAX_CONVERTER_VISIBLE = 160;

interface ToolsViewProps {
  fonts: FontRecord[];
  collections: CollectionRecord[];
  onLibraryMutated: () => Promise<void>;
  onNotify: (message: string, tone?: ToastTone) => void;
}

export function ToolsView({
  fonts,
  collections,
  onLibraryMutated,
  onNotify,
}: ToolsViewProps) {
  const [activeTool, setActiveTool] = useState<ToolTab>("converter");

  // ── Converter state ──
  const [converterSearch, setConverterSearch] = useState("");
  const [selectedConvertIds, setSelectedConvertIds] = useState<Set<string>>(
    () => new Set()
  );
  const [targetFormat, setTargetFormat] = useState<TargetFormat>("woff2");
  const [outputDir, setOutputDir] = useState("");
  const [converting, setConverting] = useState(false);
  const [convertResult, setConvertResult] = useState<ConvertResult | null>(null);

  // ── SVG Glyph Injector state ──
  const [svgFontId, setSvgFontId] = useState<string | null>(null);
  const [unicodeHex, setUnicodeHex] = useState("U+E001");
  const [svgPath, setSvgPath] = useState("");
  const [svgOutputPath, setSvgOutputPath] = useState("");
  const [glyphWidthInput, setGlyphWidthInput] = useState("");
  const [injecting, setInjecting] = useState(false);
  const [injectResult, setInjectResult] = useState<SvgInjectResult | null>(null);

  // ── Google Fonts state ──
  const [gfSearch, setGfSearch] = useState("");
  const [gfSubset, setGfSubset] = useState<string>("all");
  const [gfCategory, setGfCategory] = useState<string>("all");
  const [gfCatalog, setGfCatalog] = useState<GoogleFontEntry[]>([]);
  const [gfLoading, setGfLoading] = useState(false);
  const [gfLoadedOnce, setGfLoadedOnce] = useState(false);
  const [gfError, setGfError] = useState<string | null>(null);
  const [installingFamily, setInstallingFamily] = useState<string | null>(null);
  const gfFetchSeqRef = useRef(0);

  // ── ZIP Export state ──
  const [selectedZipCollectionId, setSelectedZipCollectionId] = useState<
    string | null
  >(null);
  const [zipDestPath, setZipDestPath] = useState("");
  const [exportingZip, setExportingZip] = useState(false);
  const [zipResult, setZipResult] = useState<ZipExportResult | null>(null);

  useEffect(() => {
    if (!selectedZipCollectionId && collections.length > 0) {
      setSelectedZipCollectionId(collections[0].id);
    } else if (
      selectedZipCollectionId &&
      !collections.some((c) => c.id === selectedZipCollectionId)
    ) {
      setSelectedZipCollectionId(collections[0]?.id ?? null);
    }
  }, [collections, selectedZipCollectionId]);

  const filteredConverterFonts = useMemo(() => {
    const q = converterSearch.trim().toLowerCase();
    if (!q) return fonts;
    return fonts.filter(
      (f) =>
        f.familyName.toLowerCase().includes(q) ||
        f.subfamilyName.toLowerCase().includes(q) ||
        f.fileName.toLowerCase().includes(q) ||
        f.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [fonts, converterSearch]);

  const visibleConverterFonts = useMemo(
    () => filteredConverterFonts.slice(0, MAX_CONVERTER_VISIBLE),
    [filteredConverterFonts]
  );

  const svgSelectedFont = useMemo(
    () => fonts.find((f) => f.id === svgFontId) ?? null,
    [fonts, svgFontId]
  );

  const selectedZipCollection = useMemo(
    () => collections.find((c) => c.id === selectedZipCollectionId) ?? null,
    [collections, selectedZipCollectionId]
  );

  const loadGoogleCatalog = useCallback(
    async (search: string, subset: string, category: string) => {
      const seq = ++gfFetchSeqRef.current;
      setGfLoading(true);
      setGfError(null);
      try {
        const result = await api.fetchGoogleFontsCatalog(
          search.trim() || undefined,
          subset === "all" ? undefined : subset,
          category === "all" ? undefined : category
        );
        if (seq === gfFetchSeqRef.current) {
          setGfCatalog(result);
          setGfLoadedOnce(true);
        }
      } catch (err) {
        if (seq === gfFetchSeqRef.current) {
          setGfError(getErrorMessage(err));
          setGfLoadedOnce(true);
        }
      } finally {
        if (seq === gfFetchSeqRef.current) {
          setGfLoading(false);
        }
      }
    },
    []
  );

  // Auto-fetch Google Fonts catalog when entering the Google Fonts tab
  useEffect(() => {
    if (activeTool === "google" && !gfLoadedOnce && !gfLoading) {
      void loadGoogleCatalog(gfSearch, gfSubset, gfCategory);
    }
  }, [
    activeTool,
    gfLoadedOnce,
    gfLoading,
    gfSearch,
    gfSubset,
    gfCategory,
    loadGoogleCatalog,
  ]);

  // Refetch Google Fonts when filters change after initial load
  useEffect(() => {
    if (activeTool !== "google" || !gfLoadedOnce) return;
    const timer = window.setTimeout(() => {
      void loadGoogleCatalog(gfSearch, gfSubset, gfCategory);
    }, 220);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gfSearch, gfSubset, gfCategory]);

  // ── Converter handlers ──
  const toggleConvertSelection = (fontId: string) => {
    setSelectedConvertIds((prev) => {
      const next = new Set(prev);
      if (next.has(fontId)) next.delete(fontId);
      else next.add(fontId);
      return next;
    });
  };

  const selectVisibleConvert = () => {
    setSelectedConvertIds((prev) => {
      const next = new Set(prev);
      for (const f of visibleConverterFonts) next.add(f.id);
      return next;
    });
  };

  const handlePickOutputDir = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Select Conversion Output Directory",
      });
      if (typeof selected === "string" && selected.length > 0) {
        setOutputDir(selected);
      }
    } catch {
      // Cancelled
    }
  };

  const handleConvertBatch = async () => {
    if (selectedConvertIds.size === 0 || !outputDir.trim()) return;
    setConverting(true);
    setConvertResult(null);
    try {
      const res = await api.convertFonts({
        fontIds: Array.from(selectedConvertIds),
        targetFormat,
        outputDir: outputDir.trim(),
      });
      setConvertResult(res);
      onNotify(
        `Converted ${res.succeeded}/${res.total} to ${targetFormat.toUpperCase()}${
          res.failed > 0 ? ` (${res.failed} failed)` : ""
        }`,
        res.failed > 0 ? "info" : "success"
      );
    } catch (err) {
      onNotify(`Batch conversion failed: ${getErrorMessage(err)}`, "error");
    } finally {
      setConverting(false);
    }
  };

  // ── SVG Injector handlers ──
  const handlePickSvgFile = async () => {
    try {
      const selected = await open({
        directory: false,
        multiple: false,
        title: "Select SVG Glyph File",
        filters: [{ name: "SVG", extensions: ["svg"] }],
      });
      if (typeof selected === "string" && selected.length > 0) {
        setSvgPath(selected);
      }
    } catch {
      // Cancelled
    }
  };

  const handlePickSvgOutput = async () => {
    const baseName = svgSelectedFont
      ? `${svgSelectedFont.postscriptName || svgSelectedFont.familyName}`
          .replace(/\s+/g, "-")
      : "FontName";
    try {
      const selected = await save({
        title: "Save Modified Font As",
        defaultPath: `${baseName}-Custom.otf`,
        filters: [{ name: "OpenType Font", extensions: ["otf", "ttf"] }],
      });
      if (typeof selected === "string" && selected.length > 0) {
        setSvgOutputPath(selected);
      }
    } catch {
      // Cancelled
    }
  };

  const handleInjectSvg = async () => {
    if (!svgFontId || !svgPath.trim() || !unicodeHex.trim()) return;
    const widthTrimmed = glyphWidthInput.trim();
    const parsedWidth =
      widthTrimmed.length > 0 ? Number(widthTrimmed) : undefined;
    if (
      parsedWidth !== undefined &&
      (!Number.isFinite(parsedWidth) || parsedWidth <= 0)
    ) {
      onNotify("Glyph width must be a positive number", "error");
      return;
    }

    setInjecting(true);
    setInjectResult(null);
    try {
      const res = await api.injectSvgGlyph({
        fontId: svgFontId,
        unicodeHex: unicodeHex.trim(),
        svgPath: svgPath.trim(),
        outputPath: svgOutputPath.trim() || null,
        glyphWidth: parsedWidth ?? null,
      });
      setInjectResult(res);
      onNotify(
        res.ok
          ? `Injected ${res.codepointHex} -> ${res.outputPath}`
          : res.message,
        res.ok ? "success" : "error"
      );
    } catch (err) {
      onNotify(`SVG injection failed: ${getErrorMessage(err)}`, "error");
    } finally {
      setInjecting(false);
    }
  };

  // ── Google Fonts handlers ──
  const handleInstallGoogleFont = async (family: string) => {
    setInstallingFamily(family);
    try {
      const installed = await api.installGoogleFont(family, true);
      setGfCatalog((prev) =>
        prev.map((item) =>
          item.family === family ? { ...item, isCached: true } : item
        )
      );
      await onLibraryMutated();
      onNotify(
        `Installed & activated ${family} (${installed.length} ${
          installed.length === 1 ? "face" : "faces"
        })`,
        "success"
      );
    } catch (err) {
      onNotify(`Failed to install ${family}: ${getErrorMessage(err)}`, "error");
    } finally {
      setInstallingFamily(null);
    }
  };

  // ── ZIP Export handlers ──
  const handlePickZipDest = async () => {
    const slug = selectedZipCollection
      ? slugifyName(selectedZipCollection.name)
      : "collection";
    try {
      const selected = await save({
        title: "Export Collection ZIP",
        defaultPath: `${slug}.zip`,
        filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
      });
      if (typeof selected === "string" && selected.length > 0) {
        setZipDestPath(selected);
      }
    } catch {
      // Cancelled
    }
  };

  const handleExportZip = async () => {
    if (!selectedZipCollectionId || !zipDestPath.trim()) return;
    setExportingZip(true);
    setZipResult(null);
    try {
      const res = await api.exportCollectionZip({
        collectionId: selectedZipCollectionId,
        outputZipPath: zipDestPath.trim(),
      });
      setZipResult(res);
      onNotify(
        `Exported ${res.includedFiles} files (${formatBytes(res.totalBytes)})`,
        "success"
      );
    } catch (err) {
      onNotify(`ZIP export failed: ${getErrorMessage(err)}`, "error");
    } finally {
      setExportingZip(false);
    }
  };

  const handleCopyValue = async (value: string, label: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) onNotify(`${label} copied`, "success");
  };

  const toolTabs: { id: ToolTab; label: string; icon: JSX.Element }[] = [
    {
      id: "converter",
      label: "Converter",
      icon: <Repeat2 className="h-3.5 w-3.5" />,
    },
    {
      id: "svg",
      label: "SVG Glyph Injector",
      icon: <FileCode2 className="h-3.5 w-3.5" />,
    },
    {
      id: "google",
      label: "Google Fonts",
      icon: <Globe className="h-3.5 w-3.5" />,
    },
    {
      id: "zip",
      label: "ZIP Export",
      icon: <Archive className="h-3.5 w-3.5" />,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      {/* Header + Tabs */}
      <header className="shrink-0 border-b border-border bg-panel px-6 pt-4">
        <div className="mb-3 flex items-baseline justify-between">
          <div>
            <div className="text-[9px] font-medium uppercase tracking-[0.2em] text-dim">
              Power Tools
            </div>
            <h1 className="mt-0.5 text-lg font-light tracking-tight text-ink">
              Typography Utilities
            </h1>
          </div>
          <span className="font-mono text-[10px] text-dim">
            {fonts.length.toLocaleString()} library faces
          </span>
        </div>

        <nav className="flex items-center gap-1" aria-label="Tools tabs">
          {toolTabs.map((tab) => {
            const active = activeTool === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTool(tab.id)}
                className={`flex h-9 items-center gap-2 border-b-2 px-3.5 text-xs font-medium transition-colors ${
                  active
                    ? "border-ink text-ink"
                    : "border-transparent text-muted hover:text-ink"
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </header>

      {/* Active Tool Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-4xl">
          {/* ─────────────────── TAB 1: CONVERTER ─────────────────── */}
          {activeTool === "converter" && (
            <div className="space-y-5">
              <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
                {/* Font multi-select */}
                <section className="flex flex-col rounded-sm border border-border bg-panel">
                  <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
                    <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-dim">
                      Source Fonts
                    </span>
                    <div className="flex items-center gap-2 text-[10px]">
                      <span className="font-mono tabular-nums text-ink">
                        {selectedConvertIds.size} selected
                      </span>
                      <button
                        type="button"
                        onClick={selectVisibleConvert}
                        className="text-muted hover:text-ink"
                      >
                        Select visible
                      </button>
                      {selectedConvertIds.size > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedConvertIds(new Set())}
                          className="text-muted hover:text-ink"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="border-b border-border p-2.5">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
                      <input
                        type="text"
                        value={converterSearch}
                        onChange={(e) => setConverterSearch(e.target.value)}
                        placeholder="Search family, filename, tag..."
                        className="h-8 w-full rounded-sm border border-border bg-canvas pl-8 pr-7 text-xs text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                      />
                      {converterSearch && (
                        <button
                          type="button"
                          onClick={() => setConverterSearch("")}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-ink"
                          aria-label="Clear font filter"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-border/60">
                    {visibleConverterFonts.length === 0 ? (
                      <div className="px-4 py-10 text-center text-xs text-dim">
                        No matching fonts in library.
                      </div>
                    ) : (
                      visibleConverterFonts.map((font) => {
                        const checked = selectedConvertIds.has(font.id);
                        return (
                          <button
                            key={font.id}
                            type="button"
                            onClick={() => toggleConvertSelection(font.id)}
                            className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs transition-colors ${
                              checked
                                ? "bg-hover text-ink"
                                : "text-muted hover:bg-hover/60 hover:text-ink"
                            }`}
                          >
                            <span
                              className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] border ${
                                checked
                                  ? "btn-inverted border-transparent"
                                  : "border-dim"
                              }`}
                            >
                              {checked && <Check className="h-2.5 w-2.5" />}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-ink">
                                {font.familyName}{" "}
                                <span className="font-normal text-dim">
                                  {font.subfamilyName}
                                </span>
                              </div>
                              <div className="truncate font-mono text-[10px] text-dim">
                                {font.fileName}
                              </div>
                            </div>
                            <span className="shrink-0 rounded-[2px] border border-border px-1.5 py-px font-mono text-[9px] uppercase text-dim">
                              {font.fileExt.replace(/^\./, "")}
                            </span>
                          </button>
                        );
                      })
                    )}
                    {filteredConverterFonts.length > MAX_CONVERTER_VISIBLE && (
                      <div className="px-3 py-2 text-center font-mono text-[10px] text-dim">
                        Showing {MAX_CONVERTER_VISIBLE} of{" "}
                        {filteredConverterFonts.length} — narrow search to see
                        more
                      </div>
                    )}
                  </div>
                </section>

                {/* Format & Output */}
                <section className="space-y-4 rounded-sm border border-border bg-panel p-4">
                  <div>
                    <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.16em] text-dim">
                      Target Format
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {TARGET_FORMATS.map((fmt) => (
                        <button
                          key={fmt.key}
                          type="button"
                          onClick={() => setTargetFormat(fmt.key)}
                          className={`h-8 rounded-sm border font-mono text-[11px] font-medium transition-colors ${
                            targetFormat === fmt.key
                              ? "btn-inverted border-transparent"
                              : "border-border bg-canvas text-muted hover:bg-hover hover:text-ink"
                          }`}
                        >
                          {fmt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.16em] text-dim">
                      Output Directory
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={outputDir}
                        onChange={(e) => setOutputDir(e.target.value)}
                        placeholder="Choose destination folder..."
                        className="h-8 min-w-0 flex-1 rounded-sm border border-border bg-canvas px-2.5 font-mono text-[11px] text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handlePickOutputDir()}
                        className="flex h-8 shrink-0 items-center gap-1.5 rounded-sm border border-border bg-surface px-2.5 text-[11px] text-ink transition-colors hover:bg-hover"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>Browse</span>
                      </button>
                    </div>
                  </div>

                  <div className="pt-2">
                    <button
                      type="button"
                      disabled={
                        converting ||
                        selectedConvertIds.size === 0 ||
                        outputDir.trim().length === 0
                      }
                      onClick={() => void handleConvertBatch()}
                      className="btn-inverted flex h-9 w-full items-center justify-center gap-2 rounded-sm text-xs font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      {converting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Repeat2 className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {converting
                          ? "Converting..."
                          : `Convert Batch (${selectedConvertIds.size})`}
                      </span>
                    </button>
                  </div>
                </section>
              </div>

              {/* Results Table */}
              {convertResult && (
                <section className="overflow-hidden rounded-sm border border-border bg-panel">
                  <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                    <span className="text-[10px] font-medium uppercase tracking-[0.16em] text-dim">
                      Conversion Results
                    </span>
                    <div className="flex items-center gap-3 font-mono text-[10px] tabular-nums">
                      <span className="text-ink">
                        {convertResult.succeeded} OK
                      </span>
                      <span className="text-muted">
                        {convertResult.failed} failed
                      </span>
                      <span className="text-dim">
                        {convertResult.total} total
                      </span>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="border-b border-border bg-surface text-[9px] uppercase tracking-[0.14em] text-dim">
                        <tr>
                          <th className="px-4 py-2 font-medium">Status</th>
                          <th className="px-4 py-2 font-medium">Source</th>
                          <th className="px-4 py-2 font-medium">
                            Output / Error
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/70">
                        {convertResult.files.map((file) => (
                          <tr key={`${file.fontId}-${file.format}`}>
                            <td className="px-4 py-2 font-mono text-[10px]">
                              <span
                                className={`inline-block rounded-[2px] border px-1.5 py-px ${
                                  file.ok
                                    ? "btn-inverted border-transparent"
                                    : "border-ink text-ink"
                                }`}
                              >
                                {file.ok ? "OK" : "ERR"}
                              </span>
                            </td>
                            <td
                              className="max-w-[240px] truncate px-4 py-2 font-mono text-muted"
                              title={file.sourcePath}
                            >
                              {file.sourcePath}
                            </td>
                            <td className="px-4 py-2 font-mono">
                              {file.ok ? (
                                <div className="flex items-center gap-2">
                                  <span
                                    className="truncate text-ink"
                                    title={file.outputPath}
                                  >
                                    {file.outputPath}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleCopyValue(
                                        file.outputPath,
                                        "Output path"
                                      )
                                    }
                                    className="shrink-0 text-dim hover:text-ink"
                                    aria-label="Copy output path"
                                  >
                                    <Copy className="h-3 w-3" />
                                  </button>
                                </div>
                              ) : (
                                <span className="text-muted">
                                  {file.error || "Unknown error"}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          )}

          {/* ─────────────────── TAB 2: SVG GLYPH INJECTOR ─────────────────── */}
          {activeTool === "svg" && (
            <div className="space-y-5">
              <section className="space-y-4 rounded-sm border border-border bg-panel p-5">
                <div className="border-b border-border pb-3">
                  <h2 className="text-xs font-medium uppercase tracking-[0.16em] text-ink">
                    Inject Vector SVG as Unicode Glyph
                  </h2>
                  <p className="mt-1 text-xs text-muted">
                    Imports a monochrome SVG outline into a target Unicode slot
                    and writes a new font file without modifying the original.
                  </p>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="md:col-span-2">
                    <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.14em] text-dim">
                      Target Font
                    </label>
                    <FontPicker
                      fonts={fonts}
                      selectedFontId={svgFontId}
                      onSelect={(f) => setSvgFontId(f.id)}
                      placeholder="Select a font from library..."
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.14em] text-dim">
                      Unicode Codepoint
                    </label>
                    <input
                      type="text"
                      value={unicodeHex}
                      onChange={(e) => setUnicodeHex(e.target.value)}
                      placeholder="U+E001"
                      className="h-9 w-full rounded-sm border border-border bg-canvas px-3 font-mono text-xs text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.14em] text-dim">
                      Glyph Width{" "}
                      <span className="normal-case text-dim">(optional)</span>
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={10}
                      value={glyphWidthInput}
                      onChange={(e) => setGlyphWidthInput(e.target.value)}
                      placeholder="Auto (e.g. 1000)"
                      className="h-9 w-full rounded-sm border border-border bg-canvas px-3 font-mono text-xs text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.14em] text-dim">
                      SVG Outline File
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={svgPath}
                        onChange={(e) => setSvgPath(e.target.value)}
                        placeholder="Select .svg file..."
                        className="h-9 min-w-0 flex-1 rounded-sm border border-border bg-canvas px-3 font-mono text-[11px] text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handlePickSvgFile()}
                        className="flex h-9 shrink-0 items-center gap-1.5 rounded-sm border border-border bg-surface px-3 text-xs text-ink transition-colors hover:bg-hover"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>Browse .svg</span>
                      </button>
                    </div>
                  </div>

                  <div className="md:col-span-2">
                    <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.14em] text-dim">
                      Output Font Path{" "}
                      <span className="normal-case text-dim">
                        (optional — defaults to FontName-Custom.otf)
                      </span>
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={svgOutputPath}
                        onChange={(e) => setSvgOutputPath(e.target.value)}
                        placeholder="Auto next to source font..."
                        className="h-9 min-w-0 flex-1 rounded-sm border border-border bg-canvas px-3 font-mono text-[11px] text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                      />
                      {svgOutputPath && (
                        <button
                          type="button"
                          onClick={() => setSvgOutputPath("")}
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm border border-border bg-surface text-muted hover:bg-hover hover:text-ink"
                          aria-label="Clear output path"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handlePickSvgOutput()}
                        className="flex h-9 shrink-0 items-center gap-1.5 rounded-sm border border-border bg-surface px-3 text-xs text-ink transition-colors hover:bg-hover"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>Save As...</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    disabled={
                      injecting ||
                      !svgFontId ||
                      !svgPath.trim() ||
                      !unicodeHex.trim()
                    }
                    onClick={() => void handleInjectSvg()}
                    className="btn-inverted flex h-9 items-center gap-2 rounded-sm px-5 text-xs font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    {injecting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileCode2 className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {injecting ? "Injecting..." : "Inject Glyph & Export"}
                    </span>
                  </button>
                </div>
              </section>

              {injectResult && (
                <section className="rounded-sm border border-border bg-panel p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-[2px] border px-1.5 py-px font-mono text-[10px] ${
                          injectResult.ok
                            ? "btn-inverted border-transparent"
                            : "border-ink text-ink"
                        }`}
                      >
                        {injectResult.ok ? "OK" : "ERR"}
                      </span>
                      <span className="font-mono text-xs text-ink">
                        {injectResult.codepointHex}
                      </span>
                    </div>
                    {injectResult.outputPath && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyValue(
                            injectResult.outputPath,
                            "Export path"
                          )
                        }
                        className="flex h-6 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-[10px] text-muted hover:bg-hover hover:text-ink"
                      >
                        <Copy className="h-3 w-3" />
                        <span>Copy Path</span>
                      </button>
                    )}
                  </div>
                  {injectResult.outputPath && (
                    <div className="mt-2 break-all rounded-sm border border-border bg-canvas px-2.5 py-2 font-mono text-[11px] text-ink">
                      {injectResult.outputPath}
                    </div>
                  )}
                  {injectResult.message && (
                    <p className="mt-2 text-xs text-muted">
                      {injectResult.message}
                    </p>
                  )}
                </section>
              )}
            </div>
          )}

          {/* ─────────────────── TAB 3: GOOGLE FONTS ─────────────────── */}
          {activeTool === "google" && (
            <div className="space-y-4">
              {/* Filter Bar */}
              <div className="flex flex-wrap items-center gap-2.5 rounded-sm border border-border bg-panel p-3">
                <div className="relative min-w-[200px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim" />
                  <input
                    type="text"
                    value={gfSearch}
                    onChange={(e) => setGfSearch(e.target.value)}
                    placeholder="Search Google Fonts family..."
                    className="h-8 w-full rounded-sm border border-border bg-canvas pl-8 pr-7 text-xs text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                  />
                  {gfSearch && (
                    <button
                      type="button"
                      onClick={() => setGfSearch("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-ink"
                      aria-label="Clear search"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <select
                  value={gfSubset}
                  onChange={(e) => setGfSubset(e.target.value)}
                  aria-label="Filter by subset"
                  className="h-8 rounded-sm border border-border bg-canvas px-2.5 text-xs text-ink focus:border-ink focus:outline-none"
                >
                  {GOOGLE_SUBSETS.map((s) => (
                    <option key={s} value={s}>
                      {s === "all" ? "Subset: All" : s}
                    </option>
                  ))}
                </select>

                <select
                  value={gfCategory}
                  onChange={(e) => setGfCategory(e.target.value)}
                  aria-label="Filter by category"
                  className="h-8 rounded-sm border border-border bg-canvas px-2.5 text-xs text-ink focus:border-ink focus:outline-none"
                >
                  {GOOGLE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c === "all" ? "Category: All" : c}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  disabled={gfLoading}
                  onClick={() =>
                    void loadGoogleCatalog(gfSearch, gfSubset, gfCategory)
                  }
                  className="flex h-8 items-center gap-1.5 rounded-sm border border-border bg-surface px-3 text-[11px] font-medium text-ink transition-colors hover:bg-hover disabled:opacity-45"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${gfLoading ? "animate-spin" : ""}`}
                  />
                  <span>Load Catalog</span>
                </button>
              </div>

              {/* Catalog List */}
              <div className="overflow-hidden rounded-sm border border-border bg-panel">
                {gfLoading && gfCatalog.length === 0 ? (
                  <div className="flex items-center justify-center py-16 text-xs text-muted">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    <span>Fetching Google Fonts catalog...</span>
                  </div>
                ) : gfError ? (
                  <div className="px-6 py-12 text-center">
                    <div className="text-xs font-medium text-ink">
                      Could not load catalog
                    </div>
                    <p className="mt-1 text-[11px] text-muted">{gfError}</p>
                    <button
                      type="button"
                      onClick={() =>
                        void loadGoogleCatalog(gfSearch, gfSubset, gfCategory)
                      }
                      className="mt-3 h-7 rounded-sm border border-border bg-surface px-3 text-[11px] text-ink hover:bg-hover"
                    >
                      Retry
                    </button>
                  </div>
                ) : gfCatalog.length === 0 ? (
                  <div className="px-6 py-12 text-center text-xs text-dim">
                    No Google Fonts matched your filters.
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {gfCatalog.map((entry) => {
                      const busy = installingFamily === entry.family;
                      return (
                        <div
                          key={entry.family}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-hover/40"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium text-ink">
                                {entry.family}
                              </span>
                              <span className="rounded-[2px] border border-border px-1.5 py-px text-[9px] uppercase tracking-wider text-muted">
                                {entry.category}
                              </span>
                              {entry.isCached && (
                                <span className="rounded-[2px] border border-ink px-1.5 py-px font-mono text-[9px] uppercase text-ink">
                                  Cached
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-dim">
                              <span className="font-mono">
                                {entry.variants.length}{" "}
                                {entry.variants.length === 1
                                  ? "variant"
                                  : "variants"}
                              </span>
                              <span>·</span>
                              {entry.subsets.slice(0, 6).map((sub) => (
                                <span
                                  key={sub}
                                  className="rounded-[2px] bg-canvas px-1 py-px font-mono text-[9px] text-muted"
                                >
                                  {sub}
                                </span>
                              ))}
                              {entry.subsets.length > 6 && (
                                <span className="font-mono text-[9px] text-dim">
                                  +{entry.subsets.length - 6}
                                </span>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleInstallGoogleFont(entry.family)
                            }
                            className={`flex h-8 shrink-0 items-center gap-1.5 rounded-sm border px-3 text-[11px] font-medium transition-colors disabled:opacity-45 ${
                              entry.isCached
                                ? "border-border bg-surface text-ink hover:bg-hover"
                                : "btn-inverted border-transparent hover:opacity-90"
                            }`}
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {busy
                                ? "Installing..."
                                : entry.isCached
                                  ? "Re-activate"
                                  : "Download & Activate"}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ─────────────────── TAB 4: ZIP EXPORT ─────────────────── */}
          {activeTool === "zip" && (
            <div className="space-y-5">
              <section className="space-y-4 rounded-sm border border-border bg-panel p-5">
                <div className="border-b border-border pb-3">
                  <h2 className="text-xs font-medium uppercase tracking-[0.16em] text-ink">
                    Export Collection as ZIP
                  </h2>
                  <p className="mt-1 text-xs text-muted">
                    Packages every font file belonging to a user collection into
                    a single portable archive for handoff or backup.
                  </p>
                </div>

                {collections.length === 0 ? (
                  <div className="rounded-sm border border-dashed border-border px-6 py-10 text-center text-xs text-dim">
                    No user collections yet. Create a collection in the sidebar
                    first.
                  </div>
                ) : (
                  <>
                    <div>
                      <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.14em] text-dim">
                        Select Collection
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {collections.map((col) => {
                          const selected = col.id === selectedZipCollectionId;
                          return (
                            <button
                              key={col.id}
                              type="button"
                              onClick={() => setSelectedZipCollectionId(col.id)}
                              className={`flex items-center justify-between rounded-sm border px-3.5 py-2.5 text-left transition-colors ${
                                selected
                                  ? "border-ink bg-surface text-ink"
                                  : "border-border bg-canvas text-muted hover:bg-hover hover:text-ink"
                              }`}
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className={`h-2 w-2 shrink-0 rounded-full ${
                                    selected ? "bg-ink" : "border border-dim"
                                  }`}
                                />
                                <span className="truncate text-xs font-medium">
                                  {col.name}
                                </span>
                              </div>
                              <span className="ml-2 shrink-0 font-mono text-[10px] tabular-nums text-dim">
                                {col.fontCount} fonts
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-[10px] font-medium uppercase tracking-[0.14em] text-dim">
                        Destination ZIP File
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={zipDestPath}
                          onChange={(e) => setZipDestPath(e.target.value)}
                          placeholder="Choose output .zip path..."
                          className="h-9 min-w-0 flex-1 rounded-sm border border-border bg-canvas px-3 font-mono text-[11px] text-ink placeholder:text-dim focus:border-ink focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void handlePickZipDest()}
                          className="flex h-9 shrink-0 items-center gap-1.5 rounded-sm border border-border bg-surface px-3 text-xs text-ink transition-colors hover:bg-hover"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          <span>Save As...</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex justify-end pt-2">
                      <button
                        type="button"
                        disabled={
                          exportingZip ||
                          !selectedZipCollectionId ||
                          !zipDestPath.trim()
                        }
                        onClick={() => void handleExportZip()}
                        className="btn-inverted flex h-9 items-center gap-2 rounded-sm px-5 text-xs font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        {exportingZip ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {exportingZip
                            ? "Exporting..."
                            : "Export Collection ZIP"}
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </section>

              {zipResult && (
                <section className="rounded-sm border border-border bg-panel p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <span
                        className={`rounded-[2px] border px-1.5 py-px font-mono text-[10px] ${
                          zipResult.ok
                            ? "btn-inverted border-transparent"
                            : "border-ink text-ink"
                        }`}
                      >
                        {zipResult.ok ? "OK" : "ERR"}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-ink">
                        {zipResult.includedFiles} files ·{" "}
                        {formatBytes(zipResult.totalBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyValue(zipResult.outputZipPath, "ZIP path")
                      }
                      className="flex h-6 items-center gap-1 rounded-sm border border-border bg-surface px-2 text-[10px] text-muted hover:bg-hover hover:text-ink"
                    >
                      <Copy className="h-3 w-3" />
                      <span>Copy Path</span>
                    </button>
                  </div>
                  <div className="mt-2 break-all rounded-sm border border-border bg-canvas px-2.5 py-2 font-mono text-[11px] text-muted">
                    {zipResult.outputZipPath}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
