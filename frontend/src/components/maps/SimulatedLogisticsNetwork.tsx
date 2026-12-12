"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib";
import {
  LANDING_SCENARIOS,
  SIMULATED_DARK_STORES,
  SIMULATED_DESTINATIONS,
  SIMULATED_ROUTES,
  type LandingScenarioId,
} from "@/services/mock/landingNetwork";

interface SimulatedLogisticsNetworkProps {
  scenarioId?: LandingScenarioId;
  onSelectScenario?: (id: LandingScenarioId) => void;
}

interface RiderFrameState {
  x: number;
  y: number;
  opacity: number;
}

function evaluateSmoothCorridor(
  sx: number,
  sy: number,
  cx: number,
  cy: number,
  ex: number,
  ey: number,
  linearT: number,
): RiderFrameState {
  // Sinusoidal S-curve ease for realistic acceleration out of store bays
  // and smooth deceleration approaching customer drop-offs.
  const t = 0.5 - 0.5 * Math.cos(Math.PI * linearT);
  const u = 1 - t;
  const x = u * u * sx + 2 * u * t * cx + t * t * ex;
  const y = u * u * sy + 2 * u * t * cy + t * t * ey;

  let opacity = 1;
  if (linearT < 0.08) {
    opacity = linearT / 0.08;
  } else if (linearT > 0.92) {
    opacity = (1 - linearT) / 0.08;
  }

  return { x, y, opacity: Math.max(0.2, opacity) };
}

export function SimulatedLogisticsNetwork({
  scenarioId,
  onSelectScenario,
}: SimulatedLogisticsNetworkProps) {
  const [internalScenario, setInternalScenario] =
    useState<LandingScenarioId>("pulse");
  const activeScenarioId = scenarioId ?? internalScenario;

  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const lastFrameRef = useRef<number | null>(null);

  const activeScenario = useMemo(
    () =>
      LANDING_SCENARIOS.find((item) => item.id === activeScenarioId) ??
      LANDING_SCENARIOS[1],
    [activeScenarioId],
  );

  const storeById = useMemo(
    () => new Map(SIMULATED_DARK_STORES.map((store) => [store.id, store])),
    [],
  );
  const destinationById = useMemo(
    () => new Map(SIMULATED_DESTINATIONS.map((dest) => [dest.id, dest])),
    [],
  );

  const handleScenarioClick = (id: LandingScenarioId) => {
    setInternalScenario(id);
    onSelectScenario?.(id);
  };

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setPrefersReducedMotion(mediaQuery.matches);
    updatePreference();

    mediaQuery.addEventListener("change", updatePreference);
    return () => mediaQuery.removeEventListener("change", updatePreference);
  }, []);

  useEffect(() => {
    if (prefersReducedMotion || isPaused) {
      lastFrameRef.current = null;
      return;
    }

    let rafId = 0;
    const step = (timestamp: number) => {
      if (lastFrameRef.current !== null) {
        const delta = Math.min(timestamp - lastFrameRef.current, 64);
        setElapsedMs((prev) => prev + delta);
      }
      lastFrameRef.current = timestamp;
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
      lastFrameRef.current = null;
    };
  }, [prefersReducedMotion, isPaused]);

  const isAnimating = !prefersReducedMotion && !isPaused;
  const selectedStore = selectedStoreId
    ? storeById.get(selectedStoreId)
    : undefined;

  const resolvedRoutes = useMemo(() => {
    const overrideMap = new Map(
      activeScenario.routeOverrides.map((ov) => [ov.routeId, ov]),
    );
    return SIMULATED_ROUTES.map((route) => {
      const ov = overrideMap.get(route.id);
      const effectiveStoreId = ov?.storeId ?? route.storeId;
      const isFailover =
        ov?.storeId !== undefined && ov.storeId !== route.storeId;

      return {
        ...route,
        effectiveStoreId,
        isFailover,
        originalStoreId: route.storeId,
        active: ov ? ov.active : true,
        batched: Boolean(ov?.batched),
        speedMultiplier: ov?.speedMultiplier ?? 1,
      };
    });
  }, [activeScenario]);

  const activeRiderCount = resolvedRoutes.filter((r) => r.active).length;

  return (
    <div className="relative overflow-hidden rounded-[4px] border border-rule-dark bg-panel-dark">
      {/* Subtle architectural corner reticle accents */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 h-2.5 w-2.5 border-t border-l border-pulse/60"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0 right-0 h-2.5 w-2.5 border-t border-r border-pulse/60"
      />

      {/* Top Instrumentation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule-dark bg-panel-dark px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2.5">
          <span
            className={cn(
              "h-2 w-2 rounded-full",
              activeScenario.rainMode
                ? "bg-rain"
                : activeScenarioId === "baseline"
                  ? "bg-base"
                  : "bg-pulse",
            )}
          />
          <span className="font-mono text-[11px] uppercase tracking-wider text-surface">
            Simulated logistics network · South-East Bengaluru (not live GPS)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-soft-dark">
            5 hubs / {activeRiderCount} active corridors
          </span>
          {!prefersReducedMotion && (
            <button
              type="button"
              onClick={() => setIsPaused((prev) => !prev)}
              className="h-7 rounded-[4px] border border-rule-dark bg-track-dark px-2.5 font-mono text-[11px] text-soft-dark transition-colors hover:border-soft-dark hover:text-surface"
            >
              {isPaused ? "Resume loop" : "Pause loop"}
            </button>
          )}
        </div>
      </div>

      {/* Scenario Switcher Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark bg-void/70 px-4 py-2.5 sm:px-5">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="Simulated logistics scenarios"
        >
          {LANDING_SCENARIOS.map((item) => {
            const selected = item.id === activeScenarioId;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => handleScenarioClick(item.id)}
                className={cn(
                  "inline-flex h-8 items-center gap-2 rounded-[4px] border px-3 text-xs font-medium transition-colors",
                  selected
                    ? item.id === "pulse"
                      ? "border-pulse/60 bg-pulse-wash text-amber-text"
                      : item.id === "disruption"
                        ? "border-rain/60 bg-rain-wash text-[#79C7D4]"
                        : "border-base/60 bg-base-wash text-surface"
                    : "border-rule-dark bg-panel-dark text-soft-dark hover:border-soft-dark/60 hover:text-surface",
                )}
              >
                <span className="font-mono text-[11px] opacity-80">
                  {item.stepNumber}
                </span>
                <span>{item.tabLabel}</span>
              </button>
            );
          })}
        </div>

        <span className="font-mono text-[11px] text-soft-dark">
          {activeScenario.badgeText}
        </span>
      </div>

      {/* Docked Telemetry Readout Strip (Always clear of map SVG) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark bg-void px-4 py-2 text-xs sm:px-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-mono text-[11px] text-muted-dark">
            STAGE {activeScenario.stepNumber}
          </span>
          <span className="font-semibold text-surface">
            {activeScenario.avgDeliveryLabel}
          </span>
          <span className="text-rule-dark">/</span>
          <span
            className={cn(
              "font-medium",
              activeScenarioId === "baseline" ? "text-soft-dark" : "text-ok-text",
            )}
          >
            {activeScenario.slaRateLabel}
          </span>
        </div>

        {activeScenario.rainMode ? (
          <span className="rounded-[4px] border border-rain/40 bg-rain-wash px-2.5 py-0.5 font-mono text-[11px] text-[#79C7D4]">
            Monsoon rain: 16.0 km/h cap · k ≤ 2 batching
          </span>
        ) : (
          <span className="font-mono text-[11px] text-soft-dark">
            Click any dark store to isolate routes
          </span>
        )}
      </div>

      {/* Integrated Dark-Slate Cartographic Canvas (#0B1016) */}
      <div className="relative bg-void">
        <svg
          viewBox="0 0 980 470"
          className="block h-auto w-full select-none"
          role="img"
          aria-label="Schematic South-East Bengaluru delivery network showing 5 dark stores, customer destinations, delivery corridors, and animated simulated riders"
        >
          <defs>
            <pattern
              id="tactical-grid"
              width="36"
              height="36"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M 36 0 L 0 0 0 36"
                fill="none"
                stroke="#141C25"
                strokeWidth="0.9"
              />
            </pattern>
            <radialGradient id="cluster-depth" cx="48%" cy="52%" r="52%">
              <stop offset="0%" stopColor="#172330" stopOpacity="0.6" />
              <stop offset="100%" stopColor="#0B1016" stopOpacity="0" />
            </radialGradient>
          </defs>

          <rect width="980" height="470" fill="#0B1016" />
          <rect width="980" height="470" fill="url(#cluster-depth)" />
          <rect width="980" height="470" fill="url(#tactical-grid)" />

          {/* Subtle monsoon rain atmospheric band during Scenario 03 */}
          {activeScenario.rainMode && (
            <g>
              <rect
                width="980"
                height="470"
                fill="#458996"
                fillOpacity="0.08"
              />
              <g stroke="#458996" strokeOpacity="0.18" strokeWidth="1">
                <line x1="80" y1="20" x2="40" y2="110" />
                <line x1="220" y1="45" x2="180" y2="135" />
                <line x1="410" y1="15" x2="370" y2="105" />
                <line x1="620" y1="35" x2="580" y2="125" />
                <line x1="810" y1="25" x2="770" y2="115" />
                <line x1="150" y1="260" x2="110" y2="350" />
                <line x1="540" y1="290" x2="500" y2="380" />
                <line x1="880" y1="240" x2="840" y2="330" />
              </g>
            </g>
          )}

          {/* Schematic South-East Bengaluru arterial corridors */}
          <g fill="none" stroke="#243140" strokeLinecap="round">
            <path
              d="M 220 55 Q 375 110 355 245 T 375 430"
              strokeWidth="3.5"
            />
            <path
              d="M 520 55 Q 785 130 780 235 Q 745 365 375 395"
              strokeWidth="4"
            />
            <path d="M 110 420 Q 250 355 375 395" strokeWidth="3.2" />
            <path d="M 435 240 L 895 340" strokeWidth="2.5" />
          </g>

          {/* Subtle geography labels */}
          <g className="fill-[#6E8091] font-mono text-[10px]">
            <text x="580" y="76">
              OUTER RING ROAD
            </text>
            <text x="782" y="292">
              SARJAPUR CORRIDOR
            </text>
            <text x="275" y="424">
              HOSUR RD · SILK BOARD
            </text>
          </g>

          {/* Delivery Routes */}
          {resolvedRoutes.map((route) => {
            const store = storeById.get(route.effectiveStoreId);
            const dest = destinationById.get(route.destinationId);
            if (!store || !dest) return null;

            const isStoreHighlighted =
              !selectedStoreId || selectedStoreId === store.id;

            const cx = route.isFailover
              ? (store.x + dest.x) / 2 + 42
              : route.controlX;
            const cy = route.isFailover
              ? (store.y + dest.y) / 2 - 12
              : route.controlY;
            const pathD = `M ${store.x} ${store.y} Q ${cx} ${cy} ${dest.x} ${dest.y}`;

            const strokeColor = !route.active
              ? "#253240"
              : route.batched
                ? "#458996"
                : activeScenarioId === "baseline"
                  ? "#68859A"
                  : activeScenario.rainMode
                    ? "#458996"
                    : "#D99B26";

            return (
              <g key={route.id} opacity={isStoreHighlighted ? 1 : 0.22}>
                {route.isFailover && (() => {
                  const origStore = storeById.get(route.originalStoreId);
                  if (!origStore) return null;
                  return (
                    <path
                      d={`M ${origStore.x} ${origStore.y} Q ${route.controlX} ${route.controlY} ${dest.x} ${dest.y}`}
                      fill="none"
                      stroke="#C94A38"
                      strokeWidth="1.5"
                      strokeDasharray="3 4"
                      strokeOpacity="0.7"
                    />
                  );
                })()}

                <path
                  d={pathD}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={route.active ? (route.batched ? 2.4 : 1.9) : 1.3}
                  strokeDasharray={
                    !route.active
                      ? "3 5"
                      : route.batched
                        ? "7 4"
                        : undefined
                  }
                  strokeOpacity={route.active ? 0.92 : 0.75}
                />

                {route.isFailover && (
                  <g transform={`translate(${cx - 28}, ${cy - 18})`}>
                    <rect
                      width="128"
                      height="21"
                      rx="3"
                      fill="#121821"
                      stroke="#458996"
                      strokeWidth="1"
                    />
                    <text
                      x="8"
                      y="13.5"
                      className="fill-[#79C7D4] font-mono text-[9.5px] font-medium"
                    >
                      FAILOVER: DS-3 → EJIPURA
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Customer Delivery Destinations */}
          {SIMULATED_DESTINATIONS.map((dest) => (
            <g key={dest.id} transform={`translate(${dest.x}, ${dest.y})`}>
              <path
                d="M 0 -4.5 L 4.5 0 L 0 4.5 L -4.5 0 Z"
                fill="#121821"
                stroke="#68859A"
                strokeWidth="1.5"
              />
              <text
                x="9"
                y="3.5"
                className="fill-[#8C9BA8] text-[10px] font-medium"
              >
                {dest.code}
              </text>
            </g>
          ))}

          {/* Five South-East Bengaluru Dark Stores */}
          {SIMULATED_DARK_STORES.map((store) => {
            const isStockout = activeScenario.stockoutStoreId === store.id;
            const isSelected = selectedStoreId === store.id;
            const storeFill = isStockout ? "#C94A38" : "#19222D";
            const ringColor = isStockout ? "#C94A38" : "#D99B26";

            return (
              <g
                key={store.id}
                transform={`translate(${store.x}, ${store.y})`}
                onClick={() =>
                  setSelectedStoreId((prev) =>
                    prev === store.id ? null : store.id,
                  )
                }
                className="cursor-pointer"
              >
                <circle
                  r="17"
                  fill="none"
                  stroke={ringColor}
                  strokeOpacity={
                    isStockout || activeScenarioId !== "baseline" ? 0.36 : 0.16
                  }
                  strokeWidth="1.2"
                  className={
                    isAnimating &&
                    (isStockout || activeScenarioId !== "baseline")
                      ? "origin-center motion-safe:animate-pulse"
                      : undefined
                  }
                />

                {isSelected && (
                  <circle
                    r="13.5"
                    fill="none"
                    stroke="#EDF1F5"
                    strokeWidth="1.3"
                    strokeDasharray="3 2"
                  />
                )}

                <circle
                  r="7.5"
                  fill={storeFill}
                  stroke={isStockout ? "#EDF1F5" : "#D99B26"}
                  strokeWidth="2.2"
                />

                {/* Dark-framed store label chip */}
                <g transform="translate(13, -15)">
                  <rect
                    width={isStockout ? "144" : "114"}
                    height="30"
                    rx="3"
                    fill="#121821"
                    fillOpacity="0.94"
                    stroke={
                      isStockout
                        ? "#C94A38"
                        : isSelected
                          ? "#EDF1F5"
                          : "#273545"
                    }
                    strokeWidth="1"
                  />
                  <text
                    x="8"
                    y="12.5"
                    className="fill-[#EDF1F5] font-display text-[11px] font-semibold"
                  >
                    {store.code} {store.label}
                  </text>
                  <text
                    x="8"
                    y="24"
                    className={
                      isStockout
                        ? "fill-[#E68576] text-[9.5px] font-medium"
                        : "fill-[#8C9BA8] text-[9.5px]"
                    }
                  >
                    {isStockout
                      ? "Stock-out 35% · Swapping"
                      : `${store.loadLabel} · ${store.simCoords}`}
                  </text>
                </g>
              </g>
            );
          })}

          {/* Moving Simulated Rider Dots */}
          {resolvedRoutes.map((route) => {
            if (!route.active) return null;
            const store = storeById.get(route.effectiveStoreId);
            const dest = destinationById.get(route.destinationId);
            if (!store || !dest) return null;

            const cx = route.isFailover
              ? (store.x + dest.x) / 2 + 42
              : route.controlX;
            const cy = route.isFailover
              ? (store.y + dest.y) / 2 - 12
              : route.controlY;

            const cycleMs = route.durationMs / route.speedMultiplier;
            const linearT = (route.initialPhase + elapsedMs / cycleMs) % 1;
            const frame = evaluateSmoothCorridor(
              store.x,
              store.y,
              cx,
              cy,
              dest.x,
              dest.y,
              linearT,
            );

            const dotColor = route.batched
              ? "#458996"
              : activeScenarioId === "baseline"
                ? "#68859A"
                : activeScenario.rainMode
                  ? "#458996"
                  : "#D99B26";
            const dotRadius = route.batched ? 5.8 : 4.4;

            return (
              <g
                key={`rider-${route.id}`}
                transform={`translate(${frame.x.toFixed(2)}, ${frame.y.toFixed(2)})`}
                opacity={frame.opacity}
              >
                <circle
                  r={dotRadius + 2.5}
                  fill={dotColor}
                  fillOpacity="0.16"
                />
                <circle
                  r={dotRadius}
                  fill={dotColor}
                  stroke="#0B1016"
                  strokeWidth="1.5"
                />
              </g>
            );
          })}
        </svg>

        {/* Bottom Legend & Store Inspector */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule-dark bg-panel-dark px-4 py-2.5 text-xs text-soft-dark sm:px-5">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
            <span className="inline-flex items-center gap-2 text-surface">
              <span className="h-2.5 w-2.5 rounded-full bg-pulse" />
              Rapid Flow rider
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-base" />
              Baseline rider
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-3 w-3 rounded-full bg-rain" />
              Batched trip
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-3 w-3 rounded-full border-2 border-pulse bg-track-dark" />
              Dark store (5)
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-3 w-3 rounded-full border border-surface bg-alarm" />
              Stock-out store
            </span>
          </div>

          {selectedStore ? (
            <div className="flex items-center gap-2">
              <span className="rounded-[4px] border border-rule-dark bg-track-dark px-2.5 py-0.5 font-mono text-[11px] text-surface">
                {selectedStore.code} {selectedStore.label} ·{" "}
                {selectedStore.simCoords} · {selectedStore.loadLabel}
              </span>
              <button
                type="button"
                onClick={() => setSelectedStoreId(null)}
                className="text-[11px] font-medium text-amber-text hover:text-surface"
              >
                Clear
              </button>
            </div>
          ) : (
            <span className="font-mono text-[11px] text-muted-dark">
              {prefersReducedMotion
                ? "Static preview (reduced motion enabled)"
                : isPaused
                  ? "Loop paused"
                  : "Relative simulation coordinates · Non-GPS"}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
