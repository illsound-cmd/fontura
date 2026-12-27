import type { VariableAxis } from "../types/ipc";

export const OPENTYPE_FEATURE_LABELS: Record<string, string> = {
  liga: "Standard Ligatures",
  dlig: "Discretionary Ligatures",
  clig: "Contextual Ligatures",
  calt: "Contextual Alternates",
  hlig: "Historical Ligatures",
  rlig: "Required Ligatures",
  kern: "Kerning",
  smcp: "Small Caps",
  c2sc: "Caps to Small Caps",
  pcap: "Petite Caps",
  onum: "Oldstyle Figures",
  lnum: "Lining Figures",
  tnum: "Tabular Figures",
  pnum: "Proportional Figures",
  zero: "Slashed Zero",
  frac: "Fractions",
  numr: "Numerators",
  dnom: "Denominators",
  ordn: "Ordinals",
  sups: "Superscript",
  subs: "Subscript",
  sinf: "Scientific Inferiors",
  swsh: "Swashes",
  salt: "Stylistic Alternates",
  aalt: "Access All Alternates",
  titl: "Titling Alternates",
  hist: "Historical Forms",
  case: "Case-Sensitive Forms",
  cpsp: "Capital Spacing",
  locl: "Localized Forms",
  ccmp: "Glyph Composition",
  mark: "Mark Positioning",
  mkmk: "Mark-to-Mark",
  curs: "Cursive Positioning",
  unic: "Unicase",
  nalt: "Alternate Annotation",
  ornm: "Ornaments",
  ss01: "Stylistic Set 1",
  ss02: "Stylistic Set 2",
  ss03: "Stylistic Set 3",
  ss04: "Stylistic Set 4",
  ss05: "Stylistic Set 5",
  ss06: "Stylistic Set 6",
  ss07: "Stylistic Set 7",
  ss08: "Stylistic Set 8",
  ss09: "Stylistic Set 9",
  ss10: "Stylistic Set 10",
  ss11: "Stylistic Set 11",
  ss12: "Stylistic Set 12",
  ss13: "Stylistic Set 13",
  ss14: "Stylistic Set 14",
  ss15: "Stylistic Set 15",
  ss16: "Stylistic Set 16",
  ss17: "Stylistic Set 17",
  ss18: "Stylistic Set 18",
  ss19: "Stylistic Set 19",
  ss20: "Stylistic Set 20",
};

export const DEFAULT_ON_OPENTYPE_FEATURES = new Set<string>([
  "liga",
  "clig",
  "calt",
  "kern",
  "rlig",
  "locl",
  "ccmp",
  "mark",
  "mkmk",
  "curs",
]);

export function getOpenTypeLabel(tag: string): string {
  const lower = tag.toLowerCase();
  if (OPENTYPE_FEATURE_LABELS[lower]) {
    return OPENTYPE_FEATURE_LABELS[lower];
  }
  if (/^cv\d{2}$/.test(lower)) {
    return `Character Variant ${Number(lower.slice(2))}`;
  }
  return tag.toUpperCase();
}

export function isFeatureEnabledByDefault(tag: string): boolean {
  return DEFAULT_ON_OPENTYPE_FEATURES.has(tag.toLowerCase());
}

export function buildFeatureSettingsCss(
  overrides: Record<string, boolean>
): string | undefined {
  const entries = Object.entries(overrides);
  if (entries.length === 0) return undefined;
  return entries.map(([tag, enabled]) => `"${tag}" ${enabled ? 1 : 0}`).join(", ");
}

export function buildVariationSettingsCss(
  axes: VariableAxis[],
  values: Record<string, number>
): string | undefined {
  if (axes.length === 0) return undefined;
  const parts: string[] = [];
  for (const axis of axes) {
    const val = values[axis.tag];
    if (typeof val === "number" && Number.isFinite(val)) {
      parts.push(`"${axis.tag}" ${val}`);
    }
  }
  return parts.length > 0 ? parts.join(", ") : undefined;
}

export function getAxisStep(axis: VariableAxis): number {
  const range = Math.abs(axis.maxValue - axis.minValue);
  if (range <= 2) return 0.01;
  if (range <= 20) return 0.1;
  return 1;
}

export function formatAxisValue(axis: VariableAxis, value: number): string {
  const step = getAxisStep(axis);
  if (step === 0.01) return value.toFixed(2);
  if (step === 0.1) return value.toFixed(1);
  return String(Math.round(value));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "Unexpected error";
}

export function slugifyName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "collection";
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
