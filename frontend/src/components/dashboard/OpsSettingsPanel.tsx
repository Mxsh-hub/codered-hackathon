"use client";

import { RotateCcw, Settings } from "lucide-react";
import { cn } from "@/lib";
import { LOCALITY_FILTERS } from "@/services/simulation/scenarios";
import { usePulseOps } from "@/stores/PulseOpsContext";

export function OpsSettingsPanel() {
  const {
    settings,
    updateSetting,
    resetSettings,
    resetOperationalSnapshot,
  } = usePulseOps();

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="space-y-4 rounded-[14px] border border-rule-dark bg-panel-dark p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
        <div className="flex items-start justify-between gap-3 border-b border-rule-dark pb-4">
          <div className="flex items-start gap-2.5">
            <Settings className="mt-0.5 h-4 w-4 text-pulse" />
            <div>
              <h2 className="font-display text-[15px] font-semibold text-surface">
                Workspace preferences
              </h2>
              <p className="text-[13px] text-soft-dark">
                Persisted locally in your browser via localStorage.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={resetSettings}
            className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-rule-dark bg-track-dark px-3 text-[13px] font-medium text-soft-dark hover:border-surface hover:text-surface"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset defaults
          </button>
        </div>

        <div className="space-y-3 text-[14px]">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
            <div>
              <p className="font-medium text-surface">
                Default operational locality
              </p>
              <p className="text-[13px] text-soft-dark">
                Initial corridor filter applied across map, orders, and dark stores.
              </p>
            </div>
            <select
              aria-label="Default operational locality"
              value={settings.defaultLocality}
              onChange={(e) => updateSetting("defaultLocality", e.target.value)}
              className="h-8 rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
            >
              {LOCALITY_FILTERS.map((loc) => (
                <option key={loc} value={loc}>
                  {loc === "All locations" ? "All South-East Bengaluru" : loc}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
            <div>
              <p className="font-medium text-surface">Live map view mode</p>
              <p className="text-[13px] text-soft-dark">
                Open Live map in elevated 3D perspective or top-down 2D plan view.
              </p>
            </div>
            <div className="inline-flex h-8 rounded-[6px] border border-rule-dark bg-panel-dark p-0.5">
              {(["3d", "2d"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => updateSetting("mapViewMode", mode)}
                  className={
                    settings.mapViewMode === mode
                      ? "rounded-[4px] bg-track-dark px-3 text-[12px] font-semibold uppercase text-surface"
                      : "rounded-[4px] px-3 text-[12px] uppercase text-soft-dark hover:text-surface"
                  }
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3.5">
            <div>
              <p className="font-medium text-surface">
                Default simulation playback speed
              </p>
              <p className="text-[13px] text-soft-dark">
                Initial speed multiplier inside Simulation lab replay.
              </p>
            </div>
            <select
              aria-label="Default playback speed"
              value={settings.defaultPlaybackSpeed}
              onChange={(e) =>
                updateSetting(
                  "defaultPlaybackSpeed",
                  Number(e.target.value) as 1 | 5 | 15 | 40,
                )
              }
              className="h-8 rounded-[6px] border border-rule-dark bg-panel-dark px-2.5 text-[13px] text-surface focus:outline-none"
            >
              <option value={1}>1x (real-time step)</option>
              <option value={5}>5x (recommended)</option>
              <option value={15}>15x (fast scan)</option>
            </select>
          </div>

          {/* Style Guide Pill Switch Rows */}
          {[
            {
              key: "showMapLabels" as const,
              title: "Show map store labels",
              desc: "Display dark store catchment labels over the 3D city viewport.",
              tone: "bg-pulse",
            },
            {
              key: "showRoutesByDefault" as const,
              title: "Show active delivery routes",
              desc: "Render corridor routes for active riders and selected orders.",
              tone: "bg-rain",
            },
            {
              key: "reducedMotion" as const,
              title: "Reduced motion mode",
              desc: "Pause automatic clock ticking and minimize viewport transitions.",
              tone: "bg-pulse",
            },
            {
              key: "enableIncidentAlerts" as const,
              title: "Alert notifications indicator",
              desc: "Show active unacknowledged exception counts on sidebar and top header.",
              tone: "bg-alarm",
            },
          ].map((item) => {
            const on = settings[item.key];
            return (
              <button
                key={item.key}
                type="button"
                role="switch"
                aria-checked={on}
                onClick={() => updateSetting(item.key, !on)}
                className="flex w-full items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-track-dark p-3.5 text-left transition-colors hover:border-surface"
              >
                <div>
                  <p className="font-medium text-surface">{item.title}</p>
                  <p className="text-[13px] text-soft-dark">{item.desc}</p>
                </div>
                <span
                  className={cn(
                    "relative h-6 w-11 shrink-0 rounded-full border border-rule-dark transition-colors",
                    on ? item.tone : "bg-[#BFCAC9]",
                  )}
                >
                  <span
                    className={cn(
                      "absolute top-[3px] h-4 w-4 rounded-full bg-[#F7F9F8] shadow-[0_0_0_1px_#B6C4C3] transition-all",
                      on ? "left-[25px]" : "left-[3px]",
                    )}
                  />
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-rule-dark bg-mint p-4 text-[13px]">
        <div>
          <p className="font-medium text-surface">
            Reset local operational twin state
          </p>
          <p className="text-[13px] text-soft-dark">
            Restores the shared digital twin to 18:48 evening surge baseline and clears injected demo orders.
          </p>
        </div>
        <button
          type="button"
          onClick={resetOperationalSnapshot}
          className="h-8 rounded-[6px] bg-alarm px-3 text-[13px] font-medium text-[#F7F9F8] transition-colors hover:bg-ink"
        >
          Reset twin snapshot
        </button>
      </div>
    </div>
  );
}
