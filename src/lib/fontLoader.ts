import { api } from "./ipc";
import type { FontRecord } from "../types/ipc";

const MAX_LOADED_FONTS = 150;

const loadedFaces = new Map<string, FontFace>();
const inFlightLoads = new Map<string, Promise<string>>();
const failedFontIds = new Set<string>();

export function getFontFamilyName(font: Pick<FontRecord, "id">): string {
  const safePrefix = font.id.slice(0, 16).replace(/[^a-zA-Z0-9_-]/g, "_");
  return `fontura_${safePrefix}`;
}

export function isFontLoaded(fontId: string): boolean {
  return loadedFaces.has(fontId);
}

export function getLoadedFontCount(): number {
  return loadedFaces.size;
}

export function clearFontLoaderFailures(): void {
  failedFontIds.clear();
}

export function evictAllFonts(): void {
  for (const face of loadedFaces.values()) {
    document.fonts.delete(face);
  }
  loadedFaces.clear();
  failedFontIds.clear();
}

function touchLru(fontId: string, face: FontFace): void {
  if (loadedFaces.has(fontId)) {
    loadedFaces.delete(fontId);
  }
  loadedFaces.set(fontId, face);
}

function evictOldestIfNeeded(keepId: string): void {
  while (loadedFaces.size > MAX_LOADED_FONTS) {
    const oldestKey = loadedFaces.keys().next().value;
    if (oldestKey === undefined || oldestKey === keepId) {
      break;
    }
    const oldestFace = loadedFaces.get(oldestKey);
    loadedFaces.delete(oldestKey);
    if (oldestFace) {
      document.fonts.delete(oldestFace);
    }
  }
}

function buildDescriptors(font: FontRecord): FontFaceDescriptors | undefined {
  if (!font.isVariable) {
    return undefined;
  }
  const wght = font.variableAxes.find((axis) => axis.tag === "wght");
  if (!wght) {
    return undefined;
  }
  const min = Math.max(1, Math.min(1000, Math.round(wght.minValue)));
  const max = Math.max(1, Math.min(1000, Math.round(wght.maxValue)));
  if (min < max) {
    return { weight: `${min} ${max}` };
  }
  return undefined;
}

function toArrayBuffer(raw: ArrayBuffer | Uint8Array | number[]): ArrayBuffer {
  if (raw instanceof ArrayBuffer) {
    return raw;
  }
  if (raw instanceof Uint8Array) {
    return raw.buffer.slice(
      raw.byteOffset,
      raw.byteOffset + raw.byteLength
    ) as ArrayBuffer;
  }
  return new Uint8Array(raw).buffer;
}

async function fetchViaProtocol(
  fontId: string,
  family: string,
  descriptors?: FontFaceDescriptors
): Promise<FontFace> {
  const url = `http://fontura.localhost/font/${encodeURIComponent(fontId)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Protocol fetch failed (${response.status}) for ${fontId}`);
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error(`Protocol returned empty payload for ${fontId}`);
  }
  const face = new FontFace(family, buffer, descriptors);
  await face.load();
  return face;
}

async function fetchViaIpcFallback(
  fontId: string,
  family: string,
  descriptors?: FontFaceDescriptors
): Promise<FontFace> {
  const raw = await api.getFontBytes(fontId);
  const buffer = toArrayBuffer(
    raw as unknown as ArrayBuffer | Uint8Array | number[]
  );
  if (buffer.byteLength === 0) {
    throw new Error(`IPC returned empty font bytes for ${fontId}`);
  }
  const face = new FontFace(family, buffer, descriptors);
  await face.load();
  return face;
}

export async function ensureFontLoaded(font: FontRecord): Promise<string> {
  const family = getFontFamilyName(font);
  const existing = loadedFaces.get(font.id);
  if (existing) {
    touchLru(font.id, existing);
    return family;
  }

  if (failedFontIds.has(font.id)) {
    throw new Error(`Font previously failed to load: ${font.familyName}`);
  }

  const pending = inFlightLoads.get(font.id);
  if (pending) {
    return pending;
  }

  const descriptors = buildDescriptors(font);

  const loadPromise = (async () => {
    let face: FontFace;
    try {
      face = await fetchViaProtocol(font.id, family, descriptors);
    } catch {
      try {
        face = await fetchViaIpcFallback(font.id, family, descriptors);
      } catch (fallbackErr) {
        failedFontIds.add(font.id);
        throw fallbackErr instanceof Error
          ? fallbackErr
          : new Error(String(fallbackErr));
      }
    }

    document.fonts.add(face);
    touchLru(font.id, face);
    evictOldestIfNeeded(font.id);
    return family;
  })();

  inFlightLoads.set(font.id, loadPromise);
  try {
    return await loadPromise;
  } finally {
    inFlightLoads.delete(font.id);
  }
}
