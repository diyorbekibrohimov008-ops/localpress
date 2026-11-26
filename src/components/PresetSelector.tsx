import { useState } from "react";
import { Globe, Mail, MessageSquare, SlidersHorizontal, VolumeX } from "lucide-react";
import { describeTargetForecast } from "../lib/bitratePlanner";
import { DESTINATION_PRESETS, SIMPLE_PRESET_IDS } from "../lib/presets";
import type { PresetId } from "../types/compression";

interface PresetSelectorProps {
  selectedPreset: PresetId;
  customMB: number;
  muteAudio: boolean;
  referenceOriginalBytes: number;
  onSelectPreset: (id: Exclude<PresetId, "custom">) => void;
  onChangeCustomMB: (mb: number) => void;
  onToggleMuteAudio: (muted: boolean) => void;
}

const PRESET_ICONS: Record<"discord" | "email" | "web", typeof MessageSquare> = {
  discord: MessageSquare,
  email: Mail,
  web: Globe,
};

export function PresetSelector({
  selectedPreset,
  customMB,
  muteAudio,
  referenceOriginalBytes,
  onSelectPreset,
  onChangeCustomMB,
  onToggleMuteAudio,
}: PresetSelectorProps) {
  const [showCustom, setShowCustom] = useState(false);

  const visiblePresets = SIMPLE_PRESET_IDS.map((id) =>
    DESTINATION_PRESETS.find((preset) => preset.id === id)
  ).filter((preset): preset is NonNullable<typeof preset> => Boolean(preset));

  const activeTargetMB =
    selectedPreset === "custom"
      ? customMB
      : DESTINATION_PRESETS.find((p) => p.id === selectedPreset)?.targetMB ?? customMB;

  const forecast = describeTargetForecast(activeTargetMB, referenceOriginalBytes);
  const formattedTarget = activeTargetMB.toFixed(activeTargetMB < 5 ? 1 : 0);

  return (
    <section aria-label="Pick a target size" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-slate-300">
          Pick a target size
        </span>
        <button
          type="button"
          onClick={() => setShowCustom((prev) => !prev)}
          aria-expanded={showCustom || selectedPreset === "custom"}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-slate-400 transition hover:bg-slate-900 hover:text-teal-300"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          <span>
            {showCustom || selectedPreset === "custom"
              ? `Custom (${formattedTarget} MB)`
              : "Custom size"}
          </span>
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
        {visiblePresets.map((preset) => {
          const Icon = PRESET_ICONS[preset.id as "discord" | "email" | "web"];
          const isSelected = selectedPreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelectPreset(preset.id)}
              aria-pressed={isSelected}
              className={`group flex flex-col items-center justify-center rounded-2xl border px-3 py-4 text-center transition ${
                isSelected
                  ? "border-teal-400/90 bg-teal-500/15 text-white shadow-lg shadow-teal-500/10"
                  : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:bg-slate-900"
              }`}
            >
              <span
                className={`mb-2 inline-flex h-9 w-9 items-center justify-center rounded-xl transition ${
                  isSelected
                    ? "bg-teal-400 text-slate-950"
                    : "bg-slate-800/90 text-slate-300 group-hover:bg-slate-700"
                }`}
              >
                <Icon className="h-4 w-4" />
              </span>
              <span className="text-sm font-semibold text-white">
                {preset.label}
              </span>
              <span className="mt-0.5 font-mono text-xs text-slate-400">
                Under {preset.limitLabel}
              </span>
            </button>
          );
        })}
      </div>

      {(showCustom || selectedPreset === "custom") && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <label
              htmlFor="target-size-slider"
              className="text-xs font-medium text-slate-200"
            >
              Target file size
            </label>
            <span className="font-mono text-xs font-semibold text-teal-300">
              Under {formattedTarget} MB
            </span>
          </div>

          <input
            id="target-size-slider"
            type="range"
            min={0.5}
            max={100}
            step={0.5}
            value={activeTargetMB}
            onChange={(e) => onChangeCustomMB(Number(e.target.value))}
            className="target-slider w-full cursor-pointer"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>{forecast}</span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
              <input
                type="checkbox"
                checked={muteAudio}
                onChange={(e) => onToggleMuteAudio(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-800 accent-teal-400"
              />
              <VolumeX className="h-3.5 w-3.5 text-slate-400" />
              <span>Remove sound (smaller video)</span>
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
