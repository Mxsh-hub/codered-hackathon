"use client";

import { useMemo, useState } from "react";
import { TONE_BADGE_CLASSES } from "@/constants";
import { cn } from "@/lib";
import type {
  CustomerOrderNode,
  DarkStoreNode,
  DeliveryRouteLine,
  RiderMapNode,
} from "@/types";

interface LiveOperationsMapProps {
  stores: DarkStoreNode[];
  riders: RiderMapNode[];
  customers: CustomerOrderNode[];
  routes: DeliveryRouteLine[];
  searchQuery?: string;
}

type SelectedMapEntity =
  | { kind: "store"; item: DarkStoreNode }
  | { kind: "rider"; item: RiderMapNode }
  | { kind: "customer"; item: CustomerOrderNode }
  | null;

const ROUTE_STROKE: Record<DeliveryRouteLine["status"], string> = {
  active: "#E8A317",
  delayed: "#D2452B",
  queued: "#6B7F8C",
  batched: "#2F7F86",
};

const STORE_FILL: Record<DarkStoreNode["status"], string> = {
  healthy: "#12202B",
  warning: "#12202B",
  critical: "#D2452B",
  neutral: "#51636F",
};

export function LiveOperationsMap({
  stores,
  riders,
  customers,
  routes,
  searchQuery = "",
}: LiveOperationsMapProps) {
  const [selected, setSelected] = useState<SelectedMapEntity>(null);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showCustomers, setShowCustomers] = useState(true);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const storeById = useMemo(
    () => new Map(stores.map((store) => [store.id, store])),
    [stores],
  );
  const riderById = useMemo(
    () => new Map(riders.map((rider) => [rider.id, rider])),
    [riders],
  );
  const customerById = useMemo(
    () => new Map(customers.map((customer) => [customer.id, customer])),
    [customers],
  );

  const matchesSearch = (tokens: string[]) => {
    if (!normalizedQuery) return true;
    return tokens.some((token) =>
      token.toLowerCase().includes(normalizedQuery),
    );
  };

  return (
    <section
      aria-label="Simulated South-East Bengaluru dispatch schematic"
      className="flex flex-col overflow-hidden rounded-[6px] border border-rule-dark bg-panel-dark"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule-dark px-4 py-3.5 sm:px-5">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-[15px] font-semibold text-surface">
              Live operations dispatch schematic
            </h2>
            <span className="rounded-full bg-base-wash px-2.5 py-0.5 text-[11px] font-medium text-ink">
              Simulated schematic · Relative coords (not live GPS)
            </span>
          </div>
          <p className="mt-1 text-xs text-soft-dark">
            South-East Bengaluru cluster showing 5 dark stores, sample riders,
            delivery lanes, and drop-off pins. Click any marker to inspect.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowRoutes((prev) => !prev)}
            className={cn(
              "h-8 rounded-[6px] border px-3 text-xs font-medium transition-colors",
              showRoutes
                ? "border-pulse bg-pulse text-ink"
                : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
            )}
          >
            Routes {showRoutes ? "on" : "off"}
          </button>
          <button
            type="button"
            onClick={() => setShowCustomers((prev) => !prev)}
            className={cn(
              "h-8 rounded-[6px] border px-3 text-xs font-medium transition-colors",
              showCustomers
                ? "border-pulse bg-pulse text-ink"
                : "border-rule-dark bg-track-dark text-soft-dark hover:text-surface",
            )}
          >
            Drop-offs {showCustomers ? "on" : "off"}
          </button>
        </div>
      </div>

      {/* Daylight Map Stage (#EAEEEC paper canvas inside Graphite frame) */}
      <div className="bg-graphite p-3 sm:p-4">
        <div className="relative overflow-hidden rounded-[6px] border border-rule bg-paper">
          <svg
            viewBox="0 0 1000 560"
            className="block h-[360px] w-full select-none sm:h-[420px]"
            role="img"
            aria-label="Simulated South-East Bengaluru dispatch schematic with 5 dark stores, riders, routes, and customer pins"
          >
            <defs>
              <pattern
                id="ops-daylight-grid"
                width="40"
                height="40"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 40 0 L 0 0 0 40"
                  fill="none"
                  stroke="#DDE3E1"
                  strokeWidth="1"
                />
              </pattern>
            </defs>

            <rect width="1000" height="560" fill="#EAEEEC" />
            <rect width="1000" height="560" fill="url(#ops-daylight-grid)" />

            {/* South-East Bengaluru arterial schematic corridors */}
            <g fill="none" stroke="#C6D0D1" strokeLinecap="round">
              <path
                d="M 210 60 Q 380 140 340 296 T 385 500"
                strokeWidth="3.5"
              />
              <path
                d="M 520 55 Q 805 145 800 246 Q 760 410 390 465"
                strokeWidth="4"
              />
              <path d="M 90 490 Q 245 435 400 465" strokeWidth="3.2" />
              <path d="M 355 296 L 910 395" strokeWidth="2.4" />
            </g>

            {/* Quiet geography tags */}
            <g className="fill-[#51636F] text-[10px] font-medium">
              <text x="28" y="30">
                Indiranagar · North Cluster
              </text>
              <text x="640" y="95">
                Outer Ring Road · Bellandur
              </text>
              <text x="28" y="535">
                BTM Layout · Silk Board · South-West
              </text>
              <text x="720" y="535">
                HSR Layout · South-East
              </text>
            </g>

            {/* Delivery Route Lines */}
            {showRoutes &&
              routes.map((route) => {
                const store = storeById.get(route.storeId);
                const customer = customerById.get(route.customerId);
                if (!store || !customer) return null;

                const sx = store.x * 10;
                const sy = store.y * 5.6;
                const cx = customer.x * 10;
                const cy = customer.y * 5.6;
                const rider = route.riderId
                  ? riderById.get(route.riderId)
                  : undefined;

                const pathD = rider
                  ? `M ${sx} ${sy} Q ${rider.x * 10} ${rider.y * 5.6} ${cx} ${cy}`
                  : `M ${sx} ${sy} L ${cx} ${cy}`;

                const isStoreDimmed =
                  selected?.kind === "store" && selected.item.id !== store.id;

                return (
                  <path
                    key={route.id}
                    d={pathD}
                    fill="none"
                    stroke={ROUTE_STROKE[route.status]}
                    strokeWidth={
                      route.status === "delayed" || route.status === "batched"
                        ? 2.4
                        : 1.8
                    }
                    strokeDasharray={
                      route.status === "queued"
                        ? "3 5"
                        : route.status === "batched"
                          ? "7 4"
                          : route.status === "delayed"
                            ? "5 3"
                            : undefined
                    }
                    strokeOpacity={isStoreDimmed ? 0.2 : 0.88}
                  />
                );
              })}

            {/* Customer / Order Location Markers */}
            {showCustomers &&
              customers.map((customer) => {
                const cx = customer.x * 10;
                const cy = customer.y * 5.6;
                const isSelected =
                  selected?.kind === "customer" &&
                  selected.item.id === customer.id;
                const isHighlighted = matchesSearch([
                  customer.orderId,
                  customer.label,
                ]);
                const pinColor =
                  customer.status === "delayed"
                    ? "#D2452B"
                    : customer.status === "active"
                      ? "#12202B"
                      : "#6B7F8C";

                return (
                  <g
                    key={customer.id}
                    transform={`translate(${cx}, ${cy})`}
                    onClick={() =>
                      setSelected({ kind: "customer", item: customer })
                    }
                    className="cursor-pointer"
                    opacity={isHighlighted ? 1 : 0.22}
                  >
                    {isSelected && (
                      <circle
                        r="11"
                        fill="none"
                        stroke="#12202B"
                        strokeWidth="1.5"
                      />
                    )}
                    <path
                      d="M 0 -5.5 L 5.5 0 L 0 5.5 L -5.5 0 Z"
                      fill="#F7F9F8"
                      stroke={pinColor}
                      strokeWidth="1.8"
                    />
                    <text
                      x="9"
                      y="3.5"
                      className="fill-[#51636F] text-[10px] font-medium"
                    >
                      {customer.label} · {customer.orderId}
                    </text>
                  </g>
                );
              })}

            {/* 5 South-East Bengaluru Dark-Store Markers (15px circle + 3px surface edge) */}
            {stores.map((store) => {
              const sx = store.x * 10;
              const sy = store.y * 5.6;
              const isSelected =
                selected?.kind === "store" && selected.item.id === store.id;
              const isHighlighted = matchesSearch([
                store.code,
                store.name,
                store.zone,
              ]);
              const fill = STORE_FILL[store.status];

              return (
                <g
                  key={store.id}
                  transform={`translate(${sx}, ${sy})`}
                  onClick={() => setSelected({ kind: "store", item: store })}
                  className="cursor-pointer"
                  opacity={isHighlighted ? 1 : 0.22}
                >
                  {store.status !== "healthy" && (
                    <circle
                      r="15"
                      fill="none"
                      stroke={
                        store.status === "critical" ? "#D2452B" : "#E8A317"
                      }
                      strokeWidth="1.5"
                      strokeOpacity="0.65"
                    />
                  )}
                  {isSelected && (
                    <circle
                      r="14"
                      fill="none"
                      stroke="#12202B"
                      strokeWidth="1.5"
                      strokeDasharray="3 2"
                    />
                  )}
                  <circle
                    r="7.5"
                    fill={fill}
                    stroke="#F7F9F8"
                    strokeWidth="3"
                  />

                  <g transform="translate(13, -15)">
                    <rect
                      x="0"
                      y="0"
                      width="124"
                      height="30"
                      rx="6"
                      fill="#F7F9F8"
                      stroke={
                        isSelected
                          ? "#12202B"
                          : store.status === "critical"
                            ? "#D2452B"
                            : "#C6D0D1"
                      }
                      strokeWidth="1"
                    />
                    <text
                      x="8"
                      y="12.5"
                      className="fill-[#12202B] font-display text-[11px] font-semibold"
                    >
                      {store.code} {store.name}
                    </text>
                    <text
                      x="8"
                      y="24"
                      className={
                        store.status === "critical"
                          ? "fill-[#D2452B] text-[9.5px] font-medium"
                          : "fill-[#51636F] text-[9.5px]"
                      }
                    >
                      {store.activeOrders} orders · {store.statusLabel}
                    </text>
                  </g>
                </g>
              );
            })}

            {/* Rider Markers (5px single, 7px batched with surface edge) */}
            {riders.map((rider) => {
              const rx = rider.x * 10;
              const ry = rider.y * 5.6;
              const isSelected =
                selected?.kind === "rider" && selected.item.id === rider.id;
              const isHighlighted = matchesSearch([
                rider.riderId,
                rider.activeOrderId ?? "",
                rider.statusLabel,
              ]);

              const dotColor =
                rider.status === "critical"
                  ? "#D2452B"
                  : rider.isBatched
                    ? "#2F7F86"
                    : rider.status === "warning"
                      ? "#B87A00"
                      : "#E8A317";
              const radius = rider.isBatched ? 6 : 4.5;

              return (
                <g
                  key={rider.id}
                  transform={`translate(${rx}, ${ry})`}
                  onClick={() => setSelected({ kind: "rider", item: rider })}
                  className="cursor-pointer"
                  opacity={isHighlighted ? 1 : 0.22}
                >
                  {isSelected && (
                    <circle
                      r="11.5"
                      fill="none"
                      stroke="#12202B"
                      strokeWidth="1.5"
                    />
                  )}
                  <circle
                    r={radius}
                    fill={dotColor}
                    stroke="#F7F9F8"
                    strokeWidth="1.5"
                  />
                  <g transform="translate(10, -8)">
                    <rect
                      width="50"
                      height="16"
                      rx="4"
                      fill="#F7F9F8"
                      stroke="#C6D0D1"
                      strokeWidth="0.9"
                    />
                    <text
                      x="6"
                      y="11"
                      className="fill-[#12202B] font-mono text-[9px] font-medium"
                    >
                      {rider.riderId}
                    </text>
                  </g>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Map Legend & Selected Entity Bar */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-rule-dark bg-panel-dark px-3.5 py-2.5 text-xs text-surface">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border border-panel-dark bg-pulse ring-1 ring-rule-dark" />
              Rapid Flow rider
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full border border-panel-dark bg-rain ring-1 ring-rule-dark" />
              Batched trip
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full border border-panel-dark bg-alarm ring-1 ring-rule-dark" />
              Delayed rider
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded-full border-2 border-panel-dark bg-ink ring-1 ring-rule-dark" />
              Dark store (5)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded-full border-2 border-panel-dark bg-alarm ring-1 ring-rule-dark" />
              Stock-out watch
            </span>
          </div>

          {selected ? (
            <div className="flex items-center gap-2 text-xs">
              {selected.kind === "store" && (
                <span
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                    TONE_BADGE_CLASSES[selected.item.status],
                  )}
                >
                  {selected.item.code} {selected.item.name} ·{" "}
                  {selected.item.capacityPercent}% bay load ·{" "}
                  {selected.item.simCoordsLabel ?? selected.item.zone}
                </span>
              )}
              {selected.kind === "rider" && (
                <span
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                    TONE_BADGE_CLASSES[selected.item.status],
                  )}
                >
                  {selected.item.riderId} · {selected.item.statusLabel} ·{" "}
                  {selected.item.activeOrderId ?? "Standby"}
                </span>
              )}
              {selected.kind === "customer" && (
                <span className="rounded-full border border-base/30 bg-base-wash px-2.5 py-0.5 text-[11px] font-medium text-ink">
                  {selected.item.orderId} · {selected.item.label} (
                  {selected.item.status})
                </span>
              )}
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="font-medium text-soft hover:text-ink"
              >
                Clear
              </button>
            </div>
          ) : (
            <span className="text-[11px] text-soft">
              Schematic relative positions · Click any node to inspect
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
