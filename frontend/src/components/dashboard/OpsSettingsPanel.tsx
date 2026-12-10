"use client";

import { useState } from "react";
import { cn } from "@/lib";

export function OpsSettingsPanel() {
  const [showIllustrativeBanner, setShowIllustrativeBanner] = useState(true);
  const [compactTables, setCompactTables] = useState(false);

  return (
    <section
      aria-label="Control tower UI settings"
      className="rounded-[6px] border border-rule-dark bg-panel-dark p-5"
    >
      <h2 className="font-display text-[15px] font-semibold text-surface">
        Control tower preferences
      </h2>
      <p className="mt-1 text-xs text-soft-dark">
        Local browser session UI toggles (no backend persistence connected).
      </p>

      <div className="mt-5 space-y-3">
        <div className="flex items-center justify-between gap-4 rounded-[6px] border border-rule-dark bg-graphite p-4">
          <div>
            <p className="text-sm font-medium text-surface">
              Show data provenance badges
            </p>
            <p className="text-xs text-soft-dark">
              Distinguish simulated shift data from verified SC-01 benchmarks.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowIllustrativeBanner((prev) => !prev)}
            aria-pressed={showIllustrativeBanner}
            className={cn(
              "h-8 rounded-[6px] border px-3 text-xs font-medium transition-colors",
              showIllustrativeBanner
                ? "border-pulse bg-pulse text-ink"
                : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
            )}
          >
            {showIllustrativeBanner ? "Enabled" : "Disabled"}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-[6px] border border-rule-dark bg-graphite p-4">
          <div>
            <p className="text-sm font-medium text-surface">
              Compact table density preference
            </p>
            <p className="text-xs text-soft-dark">
              Local preference toggle for operational table spacing.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCompactTables((prev) => !prev)}
            aria-pressed={compactTables}
            className={cn(
              "h-8 rounded-[6px] border px-3 text-xs font-medium transition-colors",
              compactTables
                ? "border-rain bg-rain text-surface"
                : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
            )}
          >
            {compactTables ? "Compact" : "Standard"}
          </button>
        </div>
      </div>
    </section>
  );
}
