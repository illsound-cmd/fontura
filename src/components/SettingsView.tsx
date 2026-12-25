import { open } from "@tauri-apps/plugin-dialog";
import { FileText, ShieldCheck, X } from "lucide-react";
import type { ActivationScope, AppSettings, LibraryStats } from "../types/ipc";

interface SettingsViewProps {
  settings: AppSettings;
  stats: LibraryStats;
  saving: boolean;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
}

export function SettingsView({
  settings,
  stats,
  saving,
  onUpdateSettings,
}: SettingsViewProps) {
  const handlePickOnnx = async () => {
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        title: "Select ONNX Visual Classifier Model",
        filters: [{ name: "ONNX Model", extensions: ["onnx"] }],
      });
      if (typeof selected === "string" && selected.length > 0) {
        await onUpdateSettings({ ...settings, onnxModelPath: selected });
      }
    } catch {
      // Dialog cancelled or unavailable outside Tauri runtime
    }
  };

  const handleScopeChange = (scope: ActivationScope) => {
    if (settings.activationScope === scope) return;
    void onUpdateSettings({ ...settings, activationScope: scope });
  };

  const statTiles = [
    { label: "Total Fonts", value: stats.totalFonts },
    { label: "Active", value: stats.activeFonts },
    { label: "Pinned", value: stats.pinnedFonts },
    { label: "Variable", value: stats.variableCount },
    { label: "RU", value: stats.ruCount },
    { label: "UA", value: stats.uaCount },
    { label: "HEB", value: stats.hebCount },
    { label: "Niqqud", value: stats.niqqudCount },
    { label: "YID", value: stats.yidCount },
  ];

  return (
    <div className="flex-1 overflow-y-auto bg-canvas px-8 py-8">
      <div className="mx-auto max-w-2xl space-y-8">
        {/* Heading */}
        <header className="border-b border-border pb-4">
          <div className="mb-1 text-[10px] font-medium uppercase tracking-[0.2em] text-dim">
            Preferences
          </div>
          <h1 className="text-xl font-light tracking-tight text-ink">
            Settings
          </h1>
        </header>

        {/* System Safety Notice */}
        <section className="flex items-start gap-3 rounded-sm border border-border bg-panel px-4 py-3.5">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ink" />
          <div className="text-xs leading-relaxed text-muted">
            <span className="font-medium text-ink">
              Non-destructive activation.
            </span>{" "}
            Fontura never copies fonts to{" "}
            <code className="font-mono text-[11px] text-ink">
              C:\Windows\Fonts
            </code>
            . Activation registers font paths directly from your watched
            directories and cleanly unregisters them on deactivation or Clean
            Slate.
          </div>
        </section>

        {/* Startup Behavior */}
        <section className="space-y-3">
          <div>
            <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-ink">
              Startup Behavior
            </h2>
            <p className="mt-1 text-xs text-muted">
              Choose whether Fontura restores your last active session or starts
              with a clean font table.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                void onUpdateSettings({
                  ...settings,
                  restoreActiveOnStartup: true,
                })
              }
              className={`rounded-sm border p-3.5 text-left transition-colors ${
                settings.restoreActiveOnStartup
                  ? "border-ink bg-panel"
                  : "border-border bg-surface hover:bg-hover"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink">
                  Restore active fonts on startup
                </span>
                <span
                  className={`h-2 w-2 rounded-full ${
                    settings.restoreActiveOnStartup
                      ? "bg-ink"
                      : "border border-dim"
                  }`}
                />
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                Re-activates all previously active fonts automatically when
                Fontura launches.
              </p>
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={() =>
                void onUpdateSettings({
                  ...settings,
                  restoreActiveOnStartup: false,
                })
              }
              className={`rounded-sm border p-3.5 text-left transition-colors ${
                !settings.restoreActiveOnStartup
                  ? "border-ink bg-panel"
                  : "border-border bg-surface hover:bg-hover"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink">
                  Start Clean
                </span>
                <span
                  className={`h-2 w-2 rounded-full ${
                    !settings.restoreActiveOnStartup
                      ? "bg-ink"
                      : "border border-dim"
                  }`}
                />
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                Launches with zero temporary fonts active (pinned and system
                fonts remain untouched).
              </p>
            </button>
          </div>
        </section>

        {/* Activation Scope */}
        <section className="space-y-3">
          <div>
            <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-ink">
              Activation Scope
            </h2>
            <p className="mt-1 text-xs text-muted">
              Controls Windows GDI font registration visibility across running
              applications.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => handleScopeChange("session")}
              className={`rounded-sm border p-3.5 text-left transition-colors ${
                settings.activationScope === "session"
                  ? "border-ink bg-panel"
                  : "border-border bg-surface hover:bg-hover"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink">
                  Session-wide (Photoshop / Illustrator)
                </span>
                <span
                  className={`h-2 w-2 rounded-full ${
                    settings.activationScope === "session"
                      ? "bg-ink"
                      : "border border-dim"
                  }`}
                />
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                Broadcasts <code className="font-mono text-[10px]">WM_FONTCHANGE</code>{" "}
                so Adobe Creative Cloud, Figma, and other desktop apps see
                activated fonts instantly.
              </p>
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={() => handleScopeChange("private")}
              className={`rounded-sm border p-3.5 text-left transition-colors ${
                settings.activationScope === "private"
                  ? "border-ink bg-panel"
                  : "border-border bg-surface hover:bg-hover"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink">
                  Private <code className="font-mono text-[11px]">FR_PRIVATE</code>
                </span>
                <span
                  className={`h-2 w-2 rounded-full ${
                    settings.activationScope === "private"
                      ? "bg-ink"
                      : "border border-dim"
                  }`}
                />
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                Isolates font registration strictly to the Fontura process for
                maximum OS hygiene during previewing.
              </p>
            </button>
          </div>
        </section>

        {/* Optional ONNX Model Picker */}
        <section className="space-y-3">
          <div>
            <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-ink">
              Tier 3 Visual Classifier (Optional)
            </h2>
            <p className="mt-1 text-xs text-muted">
              Select a local <code className="font-mono text-[11px]">.onnx</code>{" "}
              model to enable visual font category inference beyond OpenType
              heuristics.
            </p>
          </div>

          <div className="flex items-center gap-2 rounded-sm border border-border bg-panel p-2.5">
            <FileText className="h-4 w-4 shrink-0 text-muted" />
            <div className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink">
              {settings.onnxModelPath ? (
                settings.onnxModelPath
              ) : (
                <span className="text-dim">No ONNX model selected</span>
              )}
            </div>
            {settings.onnxModelPath && (
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void onUpdateSettings({ ...settings, onnxModelPath: null })
                }
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-border text-muted transition-colors hover:bg-hover hover:text-ink"
                title="Clear ONNX model path"
                aria-label="Clear ONNX model path"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handlePickOnnx()}
              className="btn-inverted h-7 shrink-0 rounded-sm px-3 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              Browse .onnx
            </button>
          </div>
        </section>

        {/* Library Stats Overview */}
        <section className="space-y-3">
          <h2 className="text-xs font-medium uppercase tracking-[0.14em] text-ink">
            Library Overview
          </h2>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {statTiles.map((tile) => (
              <div
                key={tile.label}
                className="rounded-sm border border-border bg-panel px-3 py-2.5"
              >
                <div className="text-[10px] uppercase tracking-[0.1em] text-dim">
                  {tile.label}
                </div>
                <div className="mt-1 font-mono text-base font-medium tabular-nums text-ink">
                  {tile.value.toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
