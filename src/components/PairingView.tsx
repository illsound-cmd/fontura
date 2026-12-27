import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Columns2,
  FolderOpen,
  Loader2,
  Power,
  RotateCcw,
  Rows3,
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
  formatAxisValue,
  getAxisStep,
  getErrorMessage,
  getOpenTypeLabel,
  isFeatureEnabledByDefault,
} from "../lib/typography";
import { FontPicker } from "./FontPicker";
import type { ToastTone } from "./Toast";
import type { FontRecord } from "../types/ipc";

type PairingLayout = "stacked" | "split";
type PairingScriptKey = "EN" | "RU" | "UA" | "HEB" | "YID";
type SlotKey = "h1" | "h2" | "body";
type TextAlignMode = "left" | "center" | "right";

interface PairingSlotState {
  fontId: string | null;
  text: string;
  size: number;
  weight: number;
  tracking: number;
  lineHeight: number;
  align: TextAlignMode;
  axisValues: Record<string, number>;
  featureOverrides: Record<string, boolean>;
}

const PAIRING_SCRIPTS: Record<
  PairingScriptKey,
  { h1: string; h2: string; body: string }
> = {
  EN: {
    h1: "Form Follows Contrast",
    h2: "Quiet structure, deliberate rhythm, and sharp optical balance.",
    body: "Good typography disappears into the reading experience. Pair a confident display face with a restrained subhead and an open, legible text font to test hierarchy across weights, tracking, and OpenType figures.",
  },
  RU: {
    h1: "Форма и контраст",
    h2: "Спокойная сетка, выверенный ритм и точный оптический баланс.",
    body: "Хорошая типографика растворяется в чтении. Сочетайте выразительный заголовочный шрифт сдержанным подзаголовком и открытым наборным текстом, чтобы проверить кириллицу в реальной иерархии.",
  },
  UA: {
    h1: "Форма і контраст",
    h2: "Спокійна структура, вивірений ритм і точний оптичний баланс.",
    body: "Жебракують філософи при ґанку церкви в Гадячі, ще й шатро їхнє п'яне знаємо. Поєднуйте акцидентний заголовок із чітким основним текстом для перевірки літер ґ, є, і, ї.",
  },
  HEB: {
    h1: "צורה, ניגודיות וקצב",
    h2: "מבנה שקט, היררכיה מדויקת ואיזון אופטי חד בכל משקל.",
    body: "דג סקרן שט בים מאוכזב ולפתע מצא חברה. שילוב נכון בין כותרת ראשית, כותרת משנה וגוף טקסט יוצר בהירות קריאה ומדגיש את אופי האות העברית על פני מסך ודפוס.",
  },
  YID: {
    h1: "פֿאָרעם און קאָנטראַסט",
    h2: "אַ רואיקע סטרוקטור מיט קלאָרע טיפּאָגראַפֿישע באַלאַנס.",
    body: "א גוטן טאג — װײַס, ױ, ײ. פּרוּװט צוזאַמען דריי פֿאַרשידענע שריפֿטן צו זען ווי ייִדישע ליגאַטורן, אַקצענטן און טעקסט־שורות אַרבעטן אינעם זעלבן אויסלייג.",
  },
};

const CURATED_PAIRING_FEATURES = new Set([
  "liga",
  "dlig",
  "clig",
  "calt",
  "kern",
  "smcp",
  "c2sc",
  "onum",
  "lnum",
  "tnum",
  "pnum",
  "zero",
  "frac",
  "swsh",
  "salt",
  "titl",
  "ss01",
  "ss02",
  "ss03",
  "ss04",
]);

function getDefaultAxisMap(font: FontRecord | null): Record<string, number> {
  if (!font) return {};
  const next: Record<string, number> = {};
  for (const axis of font.variableAxes) {
    next[axis.tag] = axis.defaultValue;
  }
  return next;
}

function getSlotFeatures(font: FontRecord | null): string[] {
  if (!font || font.opentypeFeatures.length === 0) return [];
  const preferred = font.opentypeFeatures.filter((t) =>
    CURATED_PAIRING_FEATURES.has(t.toLowerCase())
  );
  return preferred.length > 0 ? preferred : font.opentypeFeatures.slice(0, 12);
}

interface AutoTextareaProps {
  value: string;
  onChange: (value: string) => void;
  style: CSSProperties;
  placeholder: string;
  ariaLabel: string;
  layoutKey: PairingLayout;
}

function AutoTextarea({
  value,
  onChange,
  style,
  placeholder,
  ariaLabel,
  layoutKey,
}: AutoTextareaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 36)}px`;
  }, [
    value,
    layoutKey,
    style.fontSize,
    style.lineHeight,
    style.fontFamily,
    style.letterSpacing,
    style.fontWeight,
  ]);

  return (
    <textarea
      ref={ref}
      dir="auto"
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={ariaLabel}
      spellCheck={false}
      style={style}
      className="w-full resize-none overflow-hidden bg-transparent text-ink placeholder:text-dim focus:outline-none"
    />
  );
}

interface PairingViewProps {
  fonts: FontRecord[];
  onLibraryMutated: () => Promise<void>;
  onRevealInExplorer: (filePath: string) => void;
  onNotify: (message: string, tone?: ToastTone) => void;
}

export function PairingView({
  fonts,
  onLibraryMutated,
  onRevealInExplorer,
  onNotify,
}: PairingViewProps) {
  const [layout, setLayout] = useState<PairingLayout>("stacked");
  const [activeScript, setActiveScript] = useState<PairingScriptKey>("EN");
  const [activatingAll, setActivatingAll] = useState(false);
  const [loadedFamilies, setLoadedFamilies] = useState<Record<string, string>>(
    {}
  );
  const initializedRef = useRef(false);

  const [slots, setSlots] = useState<Record<SlotKey, PairingSlotState>>({
    h1: {
      fontId: null,
      text: PAIRING_SCRIPTS.EN.h1,
      size: 64,
      weight: 600,
      tracking: -0.02,
      lineHeight: 1.08,
      align: "left",
      axisValues: {},
      featureOverrides: {},
    },
    h2: {
      fontId: null,
      text: PAIRING_SCRIPTS.EN.h2,
      size: 26,
      weight: 400,
      tracking: -0.01,
      lineHeight: 1.32,
      align: "left",
      axisValues: {},
      featureOverrides: {},
    },
    body: {
      fontId: null,
      text: PAIRING_SCRIPTS.EN.body,
      size: 16,
      weight: 400,
      tracking: 0,
      lineHeight: 1.65,
      align: "left",
      axisValues: {},
      featureOverrides: {},
    },
  });

  // Seed default 3 fonts once when the SQLite library arrives
  useEffect(() => {
    if (initializedRef.current || fonts.length === 0) return;
    initializedRef.current = true;

    const distinct: FontRecord[] = [];
    const seenFamilies = new Set<string>();
    for (const f of fonts) {
      if (!seenFamilies.has(f.familyName)) {
        seenFamilies.add(f.familyName);
        distinct.push(f);
        if (distinct.length === 3) break;
      }
    }
    const f1 = distinct[0] ?? fonts[0];
    const f2 = distinct[1] ?? fonts[1] ?? f1;
    const f3 = distinct[2] ?? fonts[2] ?? f2;

    setSlots((prev) => ({
      h1: {
        ...prev.h1,
        fontId: f1.id,
        weight: f1.weight,
        axisValues: getDefaultAxisMap(f1),
      },
      h2: {
        ...prev.h2,
        fontId: f2.id,
        weight: f2.weight,
        axisValues: getDefaultAxisMap(f2),
      },
      body: {
        ...prev.body,
        fontId: f3.id,
        weight: f3.weight,
        axisValues: getDefaultAxisMap(f3),
      },
    }));
  }, [fonts]);

  const fontMap = useMemo(() => {
    const map = new Map<string, FontRecord>();
    for (const f of fonts) map.set(f.id, f);
    return map;
  }, [fonts]);

  const selectedFonts = useMemo(
    () => ({
      h1: slots.h1.fontId ? (fontMap.get(slots.h1.fontId) ?? null) : null,
      h2: slots.h2.fontId ? (fontMap.get(slots.h2.fontId) ?? null) : null,
      body: slots.body.fontId ? (fontMap.get(slots.body.fontId) ?? null) : null,
    }),
    [slots.h1.fontId, slots.h2.fontId, slots.body.fontId, fontMap]
  );

  // Load selected fonts via ensureFontLoaded
  useEffect(() => {
    const toLoad = [selectedFonts.h1, selectedFonts.h2, selectedFonts.body].filter(
      (f): f is FontRecord => f !== null
    );
    let cancelled = false;
    for (const font of toLoad) {
      if (isFontLoaded(font.id)) {
        const fam = getFontFamilyName(font);
        setLoadedFamilies((prev) =>
          prev[font.id] === fam ? prev : { ...prev, [font.id]: fam }
        );
        continue;
      }
      ensureFontLoaded(font)
        .then((fam) => {
          if (!cancelled) {
            setLoadedFamilies((prev) => ({ ...prev, [font.id]: fam }));
          }
        })
        .catch(() => {
          // Leave fallback font gracefully
        });
    }
    return () => {
      cancelled = true;
    };
  }, [selectedFonts.h1, selectedFonts.h2, selectedFonts.body]);

  const applyScriptPreset = (script: PairingScriptKey) => {
    setActiveScript(script);
    const copy = PAIRING_SCRIPTS[script];
    const rtl = script === "HEB" || script === "YID";
    setSlots((prev) => ({
      h1: { ...prev.h1, text: copy.h1, align: rtl ? "right" : "left" },
      h2: { ...prev.h2, text: copy.h2, align: rtl ? "right" : "left" },
      body: { ...prev.body, text: copy.body, align: rtl ? "right" : "left" },
    }));
  };

  const handleSelectSlotFont = (slotKey: SlotKey, font: FontRecord) => {
    setSlots((prev) => ({
      ...prev,
      [slotKey]: {
        ...prev[slotKey],
        fontId: font.id,
        weight: font.weight,
        axisValues: getDefaultAxisMap(font),
        featureOverrides: {},
      },
    }));
  };

  const updateSlot = <K extends keyof PairingSlotState>(
    slotKey: SlotKey,
    key: K,
    value: PairingSlotState[K]
  ) => {
    setSlots((prev) => ({
      ...prev,
      [slotKey]: {
        ...prev[slotKey],
        [key]: value,
      },
    }));
  };

  const toggleSlotFeature = (slotKey: SlotKey, tag: string) => {
    setSlots((prev) => {
      const slot = prev[slotKey];
      const hasOverride = Object.prototype.hasOwnProperty.call(
        slot.featureOverrides,
        tag
      );
      const current = hasOverride
        ? slot.featureOverrides[tag]
        : isFeatureEnabledByDefault(tag);
      const next = !current;
      const defaultState = isFeatureEnabledByDefault(tag);
      const nextOverrides = { ...slot.featureOverrides };
      if (next === defaultState) delete nextOverrides[tag];
      else nextOverrides[tag] = next;
      return {
        ...prev,
        [slotKey]: {
          ...slot,
          featureOverrides: nextOverrides,
        },
      };
    });
  };

  const handleActivateAll = async () => {
    const ids = Array.from(
      new Set(
        [slots.h1.fontId, slots.h2.fontId, slots.body.fontId].filter(
          (id): id is string => Boolean(id)
        )
      )
    );
    if (ids.length === 0) return;

    setActivatingAll(true);
    try {
      const res = await api.setFontsActive(ids, true);
      await onLibraryMutated();
      if (res.failed.length > 0) {
        onNotify(
          `Activated ${res.succeededIds.length}, failed ${res.failed.length}: ${res.failed[0].message}`,
          "error"
        );
      } else {
        onNotify(
          `Activated ${res.succeededIds.length} paired ${
            res.succeededIds.length === 1 ? "font" : "fonts"
          } for system apps`,
          "success"
        );
      }
    } catch (err) {
      onNotify(`Activation failed: ${getErrorMessage(err)}`, "error");
    } finally {
      setActivatingAll(false);
    }
  };

  const uniqueSelectedIds = Array.from(
    new Set(
      [slots.h1.fontId, slots.h2.fontId, slots.body.fontId].filter(
        (id): id is string => Boolean(id)
      )
    )
  );
  const allAlreadyActive =
    uniqueSelectedIds.length > 0 &&
    uniqueSelectedIds.every((id) => fontMap.get(id)?.isActive);

  const getSlotStyle = (slotKey: SlotKey): CSSProperties => {
    const slot = slots[slotKey];
    const font = selectedFonts[slotKey];
    const loaded = font ? loadedFamilies[font.id] : undefined;
    const hasWghtAxis =
      font?.isVariable && font.variableAxes.some((a) => a.tag === "wght");
    const effectiveWeight = hasWghtAxis
      ? (slot.axisValues.wght ?? slot.weight)
      : slot.weight;

    return {
      fontFamily: loaded ? `"${loaded}", sans-serif` : undefined,
      fontSize: `${slot.size}px`,
      fontWeight: effectiveWeight,
      fontStyle: font?.isItalic ? "italic" : "normal",
      letterSpacing: `${slot.tracking}em`,
      lineHeight: slot.lineHeight,
      textAlign: slot.align,
      fontVariationSettings: font
        ? buildVariationSettingsCss(font.variableAxes, slot.axisValues)
        : undefined,
      fontFeatureSettings: buildFeatureSettingsCss(slot.featureOverrides),
    };
  };

  const slotConfigs: {
    key: SlotKey;
    label: string;
    minSize: number;
    maxSize: number;
  }[] = [
    { key: "h1", label: "H1", minSize: 24, maxSize: 140 },
    { key: "h2", label: "H2", minSize: 16, maxSize: 84 },
    { key: "body", label: "Body", minSize: 12, maxSize: 40 },
  ];

  const renderSlotSpecimen = (key: SlotKey, label: string) => {
    const font = selectedFonts[key];
    return (
      <div key={key} className="group">
        <div className="mb-2 flex items-center justify-between text-[10px] text-dim">
          <div className="flex items-center gap-2">
            <span className="rounded-[2px] border border-border bg-surface px-1.5 py-px font-mono text-[9px] uppercase tracking-[0.14em] text-muted">
              {label}
            </span>
            <span className="truncate font-mono text-[10px] text-muted">
              {font ? `${font.familyName} — ${font.subfamilyName}` : "Unassigned"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {font && (
              <button
                type="button"
                onClick={() => onRevealInExplorer(font.filePath)}
                className="flex h-5 w-5 items-center justify-center rounded-sm text-dim transition-colors hover:bg-hover hover:text-ink"
                title="Open in Explorer"
                aria-label={`Open ${font.fileName} in Explorer`}
              >
                <FolderOpen className="h-3 w-3" />
              </button>
            )}
            <span className="font-mono text-[9px] tabular-nums opacity-70">
              {slots[key].size}px / {slots[key].lineHeight.toFixed(2)}
            </span>
          </div>
        </div>
        <AutoTextarea
          value={slots[key].text}
          onChange={(val) => updateSlot(key, "text", val)}
          style={getSlotStyle(key)}
          placeholder={`Type ${label} specimen text...`}
          ariaLabel={`${label} specimen text`}
          layoutKey={layout}
        />
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      {/* Toolbar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-panel px-5 py-3">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-medium uppercase tracking-[0.2em] text-dim">
              Pairing Studio
            </span>
          </div>

          <div className="h-4 w-px bg-border" />

          {/* Layout Toggle */}
          <div className="flex items-center rounded-sm border border-border bg-surface p-0.5">
            <button
              type="button"
              onClick={() => setLayout("stacked")}
              className={`flex h-6 items-center gap-1.5 rounded-[2px] px-2.5 text-[10px] font-medium transition-colors ${
                layout === "stacked"
                  ? "btn-inverted"
                  : "text-muted hover:text-ink"
              }`}
            >
              <Rows3 className="h-3 w-3" />
              <span>Stacked</span>
            </button>
            <button
              type="button"
              onClick={() => setLayout("split")}
              className={`flex h-6 items-center gap-1.5 rounded-[2px] px-2.5 text-[10px] font-medium transition-colors ${
                layout === "split"
                  ? "btn-inverted"
                  : "text-muted hover:text-ink"
              }`}
            >
              <Columns2 className="h-3 w-3" />
              <span>Split-Screen</span>
            </button>
          </div>

          {/* Script Presets */}
          <div className="flex items-center gap-1">
            {(["EN", "RU", "UA", "HEB", "YID"] as PairingScriptKey[]).map(
              (script) => (
                <button
                  key={script}
                  type="button"
                  onClick={() => applyScriptPreset(script)}
                  className={`h-7 rounded-sm border px-2 font-mono text-[10px] font-medium tracking-wider transition-colors ${
                    activeScript === script
                      ? "btn-inverted border-transparent"
                      : "border-border bg-surface text-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  {script}
                </button>
              )
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={uniqueSelectedIds.length === 0 || activatingAll}
          onClick={() => void handleActivateAll()}
          className={`flex h-8 items-center gap-2 rounded-sm border px-3.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            allAlreadyActive
              ? "border-border bg-surface text-ink hover:bg-hover"
              : "btn-inverted border-transparent hover:opacity-90"
          }`}
          title="Activate all paired fonts so they appear immediately in Photoshop / Illustrator"
        >
          {activatingAll ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Power className="h-3.5 w-3.5" />
          )}
          <span>
            {allAlreadyActive ? "All 3 Fonts Active" : "Activate All 3 Fonts"}
          </span>
        </button>
      </header>

      {/* Main Content */}
      {fonts.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="text-sm font-medium text-ink">
            No Fonts Indexed Yet
          </div>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted">
            Add a local font folder in the Library sidebar to pair live fonts
            from your SQLite collection.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Specimen Canvas */}
          <div className="min-w-0 flex-1 overflow-y-auto px-8 py-10">
            {layout === "stacked" ? (
              <div className="mx-auto max-w-3xl space-y-10">
                {renderSlotSpecimen("h1", "H1")}
                <div className="h-px bg-border" />
                {renderSlotSpecimen("h2", "H2")}
                <div className="h-px bg-border" />
                {renderSlotSpecimen("body", "Body")}
              </div>
            ) : (
              <div className="grid min-h-full grid-cols-1 gap-8 xl:grid-cols-2">
                <div className="flex flex-col justify-center space-y-8 rounded-sm border border-border bg-panel/40 p-8">
                  {renderSlotSpecimen("h1", "H1")}
                  <div className="h-px bg-border" />
                  {renderSlotSpecimen("h2", "H2")}
                </div>
                <div className="flex flex-col justify-center rounded-sm border border-border bg-panel/40 p-8">
                  {renderSlotSpecimen("body", "Body")}
                </div>
              </div>
            )}
          </div>

          {/* Right Controls Column */}
          <aside className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-l border-border bg-panel">
            <div className="divide-y divide-border">
              {slotConfigs.map(({ key, label, minSize, maxSize }) => {
                const slot = slots[key];
                const font = selectedFonts[key];
                const supportedFeatures = getSlotFeatures(font);
                const overrideCount = Object.keys(slot.featureOverrides).length;

                return (
                  <section key={key} className="space-y-3 p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-medium uppercase tracking-[0.18em] text-ink">
                        {label} Slot
                      </span>
                      <div className="flex items-center gap-1">
                        {font?.isActive && (
                          <span className="rounded-[2px] border border-border px-1.5 py-px font-mono text-[9px] uppercase text-muted">
                            Active
                          </span>
                        )}
                        {(overrideCount > 0 ||
                          Object.keys(slot.axisValues).length > 0) &&
                          font && (
                            <button
                              type="button"
                              onClick={() =>
                                setSlots((prev) => ({
                                  ...prev,
                                  [key]: {
                                    ...prev[key],
                                    weight: font.weight,
                                    axisValues: getDefaultAxisMap(font),
                                    featureOverrides: {},
                                  },
                                }))
                              }
                              className="flex h-5 w-5 items-center justify-center rounded-sm text-dim hover:bg-hover hover:text-ink"
                              title="Reset axes & features"
                              aria-label={`Reset ${label} font settings`}
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                            </button>
                          )}
                      </div>
                    </div>

                    <FontPicker
                      fonts={fonts}
                      selectedFontId={slot.fontId}
                      onSelect={(f) => handleSelectSlotFont(key, f)}
                      placeholder={`Pick ${label} font...`}
                      compact
                    />

                    {/* Size / Track / Lead Sliders */}
                    <div className="space-y-2 pt-0.5 text-[10px]">
                      <label className="grid grid-cols-[44px_1fr_38px] items-center gap-2">
                        <span className="uppercase tracking-[0.1em] text-dim">
                          Size
                        </span>
                        <input
                          type="range"
                          min={minSize}
                          max={maxSize}
                          step={1}
                          value={slot.size}
                          onChange={(e) =>
                            updateSlot(key, "size", Number(e.target.value))
                          }
                          className="fontura-slider w-full"
                        />
                        <span className="text-right font-mono tabular-nums text-ink">
                          {slot.size}px
                        </span>
                      </label>

                      {font?.isVariable && font.variableAxes.length > 0 ? (
                        font.variableAxes.map((axis) => {
                          const val =
                            slot.axisValues[axis.tag] ?? axis.defaultValue;
                          return (
                            <label
                              key={axis.tag}
                              className="grid grid-cols-[44px_1fr_38px] items-center gap-2"
                              title={axis.name}
                            >
                              <span className="font-mono uppercase text-dim">
                                {axis.tag}
                              </span>
                              <input
                                type="range"
                                min={axis.minValue}
                                max={axis.maxValue}
                                step={getAxisStep(axis)}
                                value={val}
                                onChange={(e) => {
                                  const nextVal = Number(e.target.value);
                                  setSlots((prev) => ({
                                    ...prev,
                                    [key]: {
                                      ...prev[key],
                                      axisValues: {
                                        ...prev[key].axisValues,
                                        [axis.tag]: nextVal,
                                      },
                                    },
                                  }));
                                }}
                                className="fontura-slider w-full"
                              />
                              <span className="text-right font-mono tabular-nums text-ink">
                                {formatAxisValue(axis, val)}
                              </span>
                            </label>
                          );
                        })
                      ) : (
                        <label className="grid grid-cols-[44px_1fr_38px] items-center gap-2">
                          <span className="uppercase tracking-[0.1em] text-dim">
                            Weight
                          </span>
                          <input
                            type="range"
                            min={100}
                            max={900}
                            step={100}
                            value={slot.weight}
                            onChange={(e) =>
                              updateSlot(key, "weight", Number(e.target.value))
                            }
                            className="fontura-slider w-full"
                          />
                          <span className="text-right font-mono tabular-nums text-ink">
                            {slot.weight}
                          </span>
                        </label>
                      )}

                      <label className="grid grid-cols-[44px_1fr_38px] items-center gap-2">
                        <span className="uppercase tracking-[0.1em] text-dim">
                          Track
                        </span>
                        <input
                          type="range"
                          min={-0.08}
                          max={0.25}
                          step={0.01}
                          value={slot.tracking}
                          onChange={(e) =>
                            updateSlot(key, "tracking", Number(e.target.value))
                          }
                          className="fontura-slider w-full"
                        />
                        <span className="text-right font-mono tabular-nums text-ink">
                          {slot.tracking >= 0
                            ? `+${slot.tracking.toFixed(2)}`
                            : slot.tracking.toFixed(2)}
                        </span>
                      </label>

                      <label className="grid grid-cols-[44px_1fr_38px] items-center gap-2">
                        <span className="uppercase tracking-[0.1em] text-dim">
                          Lead
                        </span>
                        <input
                          type="range"
                          min={0.85}
                          max={2.2}
                          step={0.05}
                          value={slot.lineHeight}
                          onChange={(e) =>
                            updateSlot(
                              key,
                              "lineHeight",
                              Number(e.target.value)
                            )
                          }
                          className="fontura-slider w-full"
                        />
                        <span className="text-right font-mono tabular-nums text-ink">
                          {slot.lineHeight.toFixed(2)}
                        </span>
                      </label>
                    </div>

                    {/* Alignment */}
                    <div className="flex items-center justify-between pt-0.5">
                      <span className="text-[10px] uppercase tracking-[0.1em] text-dim">
                        Align
                      </span>
                      <div className="flex items-center rounded-sm border border-border bg-surface p-0.5">
                        {(
                          [
                            { mode: "left", icon: <AlignLeft className="h-3 w-3" /> },
                            {
                              mode: "center",
                              icon: <AlignCenter className="h-3 w-3" />,
                            },
                            { mode: "right", icon: <AlignRight className="h-3 w-3" /> },
                          ] as { mode: TextAlignMode; icon: JSX.Element }[]
                        ).map(({ mode, icon }) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => updateSlot(key, "align", mode)}
                            aria-label={`Align ${label} ${mode}`}
                            className={`flex h-6 w-7 items-center justify-center rounded-[2px] transition-colors ${
                              slot.align === mode
                                ? "btn-inverted"
                                : "text-muted hover:text-ink"
                            }`}
                          >
                            {icon}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* OpenType feature toggles supported by selected font */}
                    {supportedFeatures.length > 0 && (
                      <div className="space-y-1.5 pt-0.5">
                        <div className="text-[9px] uppercase tracking-[0.14em] text-dim">
                          OpenType
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {supportedFeatures.map((tag) => {
                            const active = Object.prototype.hasOwnProperty.call(
                              slot.featureOverrides,
                              tag
                            )
                              ? slot.featureOverrides[tag]
                              : isFeatureEnabledByDefault(tag);
                            return (
                              <button
                                key={tag}
                                type="button"
                                aria-pressed={active}
                                onClick={() => toggleSlotFeature(key, tag)}
                                title={getOpenTypeLabel(tag)}
                                className={`h-6 rounded-[2px] border px-1.5 font-mono text-[10px] transition-colors ${
                                  active
                                    ? "btn-inverted border-transparent"
                                    : "border-border bg-canvas text-muted hover:bg-hover hover:text-ink"
                                }`}
                              >
                                {tag}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
