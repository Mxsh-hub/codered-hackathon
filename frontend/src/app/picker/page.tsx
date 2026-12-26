"use client";

import { JourneyRoute, ResumeJourney } from "@/components/order/ConnectedOrder";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AnimatePresence,
  motion,
  MotionConfig,
  useReducedMotion,
} from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  Bike,
  Check,
  CheckCircle2,
  Clock,
  Droplets,
  PackageCheck,
  RefreshCw,
  Repeat2,
  RotateCcw,
  ShoppingBag,
  Snowflake,
  Sparkles,
  Tag,
  ThermometerSnowflake,
  Wifi,
  WifiOff,
} from "lucide-react";
import { cn } from "@/lib";
import { resolveApiBaseUrl } from "@/config/env";
import { pulseApi } from "@/services/api";
import { BENGALURU_DARK_STORES } from "@/services/simulation/scenarios";
import type {
  NearExpiryBundleItem,
  PickerQueueItem,
  StorageClass,
} from "@/types";

function buildOfflineQueue(storeId: number): {
  items: PickerQueueItem[];
  near_expiry_bundles: NearExpiryBundleItem[];
} {
  const baseOrder = 1040 + storeId * 18;
  const items: PickerQueueItem[] = [
    {
      order_id: baseOrder + 1,
      sku_id: "SKU-ICE-01",
      sku_name: "NIC Belgian Chocolate Ice Cream 500ml",
      storage_class: "FROZEN_MINUS18C",
      shelf_life_hours_remaining: 148,
      thermal_cap_min: 7.4,
      fefo_boost: 9.2,
      effective_slack_min: 1.8,
      swap_suggestion: null,
    },
    {
      order_id: baseOrder + 3,
      sku_id: "SKU-DAIRY-02",
      sku_name: "Amul Taaza Toned Milk 1L",
      storage_class: "CHILLED_4C",
      shelf_life_hours_remaining: 10.5,
      thermal_cap_min: 13.2,
      fefo_boost: 8.6,
      effective_slack_min: 2.3,
      swap_suggestion: "O(1) swap ready: Nandini GoodLife Milk 1L (91% match)",
    },
    {
      order_id: baseOrder + 4,
      sku_id: "SKU-FRZ-07",
      sku_name: "McCain Smiles Crispy Fries 415g",
      storage_class: "FROZEN_MINUS18C",
      shelf_life_hours_remaining: 168,
      thermal_cap_min: 6.8,
      fefo_boost: 7.9,
      effective_slack_min: 2.6,
      swap_suggestion: null,
    },
    {
      order_id: baseOrder + 6,
      sku_id: "SKU-VEG-11",
      sku_name: "Baby Spinach & Coriander Combo 250g",
      storage_class: "CHILLED_4C",
      shelf_life_hours_remaining: 8.0,
      thermal_cap_min: 12.5,
      fefo_boost: 7.4,
      effective_slack_min: 3.1,
      swap_suggestion: null,
    },
    {
      order_id: baseOrder + 8,
      sku_id: "SKU-BAK-04",
      sku_name: "The Health Factory Sourdough 400g",
      storage_class: "AMBIENT",
      shelf_life_hours_remaining: 9.2,
      thermal_cap_min: null,
      fefo_boost: 6.1,
      effective_slack_min: 3.9,
      swap_suggestion:
        "O(1) swap ready: English Oven Multigrain Loaf 400g (88% match)",
    },
    {
      order_id: baseOrder + 11,
      sku_id: "SKU-STAP-09",
      sku_name: "Daawat Rozana Basmati Rice 1kg",
      storage_class: "AMBIENT",
      shelf_life_hours_remaining: 690,
      thermal_cap_min: null,
      fefo_boost: 0.4,
      effective_slack_min: 6.4,
      swap_suggestion: null,
    },
  ];

  const near_expiry_bundles: NearExpiryBundleItem[] = [
    {
      bundle_id: `BND-${storeId}-1`,
      primary_sku_id: "SKU-DAIRY-02",
      primary_sku_name: "Amul Taaza Milk 1L",
      pair_with_name: "Classic Sourdough Loaf",
      markdown_pct: 18,
      shelf_life_hours_remaining: 10.5,
      reason: "Clear chilled batch <12h left; boosts breakfast AOV",
    },
    {
      bundle_id: `BND-${storeId}-2`,
      primary_sku_id: "SKU-VEG-11",
      primary_sku_name: "Baby Spinach Combo 250g",
      pair_with_name: "Milky Mist Paneer 200g",
      markdown_pct: 22,
      shelf_life_hours_remaining: 8.0,
      reason: "Highest spoilage risk in zone; pair for dinner basket",
    },
  ];

  return { items, near_expiry_bundles };
}

function normalizeStorageClass(raw: string): StorageClass {
  const upper = raw.toUpperCase();
  if (upper.includes("FROZEN")) return "FROZEN_MINUS18C";
  if (upper.includes("CHILLED")) return "CHILLED_4C";
  return "AMBIENT";
}

function formatStorageBadge(storageClass: string) {
  const norm = normalizeStorageClass(storageClass);
  if (norm === "FROZEN_MINUS18C") {
    return {
      label: "FROZEN -18°C",
      className: "border-rain/40 bg-rain-wash text-teal-text",
      Icon: Snowflake,
    };
  }
  if (norm === "CHILLED_4C") {
    return {
      label: "CHILLED 4°C",
      className: "border-ok/35 bg-ok-wash text-ok-text",
      Icon: Droplets,
    };
  }
  return {
    label: "AMBIENT",
    className: "border-rule-dark bg-base-wash text-soft-dark",
    Icon: PackageCheck,
  };
}

function formatShelfLife(hours: number): string {
  if (hours >= 72) {
    return `${Math.round(hours / 24)}d left`;
  }
  return `${hours.toFixed(1)}h left`;
}

function PickerDemoContent() {
  const prefersReduced = useReducedMotion();
  const searchParams = useSearchParams();
  const initialSession = searchParams.get("session_id") ?? "";
  const rawStoreStr = searchParams.get("store_id");
  const rawStoreParam = rawStoreStr !== null ? Number(rawStoreStr) : NaN;
  const initialStoreId =
    Number.isInteger(rawStoreParam) &&
    rawStoreParam >= 0 &&
    rawStoreParam < BENGALURU_DARK_STORES.length
      ? rawStoreParam
      : 0;

  const [selectedStoreId, setSelectedStoreId] = useState<number>(initialStoreId);
  const [sessionId, setSessionId] = useState<string>(initialSession);
  const [gatewayOnline, setGatewayOnline] = useState<boolean | null>(null);
  const [gatewayNote, setGatewayNote] = useState<string>("Checking gateway...");
  const [queueSource, setQueueSource] = useState<"live" | "demo">("demo");
  const [loading, setLoading] = useState<boolean>(false);
  const [simTimeMin, setSimTimeMin] = useState<number>(0);

  const [items, setItems] = useState<PickerQueueItem[]>(
    () => buildOfflineQueue(initialStoreId).items,
  );
  const [bundles, setBundles] = useState<NearExpiryBundleItem[]>(
    () => buildOfflineQueue(initialStoreId).near_expiry_bundles,
  );
  const [pickedKeys, setPickedKeys] = useState<Record<string, boolean>>({});
  const [flaggedSwaps, setFlaggedSwaps] = useState<Record<string, boolean>>({});
  const reqGenRef = useRef(0);

  const selectedStore =
    BENGALURU_DARK_STORES.find((s) => s.id === selectedStoreId) ??
    BENGALURU_DARK_STORES[0];

  const loadQueueAndHealth = useCallback(
    async (storeId: number, targetSession: string) => {
      const gen = ++reqGenRef.current;
      setLoading(true);
      const effectiveSession = targetSession.trim() || "demo";

      const [healthResult, queueResult] = await Promise.allSettled([
        pulseApi.getGatewayHealth(),
        pulseApi.getPickerQueue(effectiveSession, storeId),
      ]);

      if (gen !== reqGenRef.current) return;

      if (healthResult.status === "fulfilled") {
        setGatewayOnline(true);
        const count = healthResult.value.active_sessions;
        setGatewayNote(
          `Connected · ${count} active session${count === 1 ? "" : "s"}`,
        );
      } else {
        setGatewayOnline(false);
        setGatewayNote("Offline — showing demo FEFO queue");
      }

      if (
        queueResult.status === "fulfilled" &&
        queueResult.value.items.length > 0
      ) {
        setItems(queueResult.value.items);
        setBundles(queueResult.value.near_expiry_bundles ?? []);
        setSimTimeMin(queueResult.value.sim_time_min ?? 0);
        setQueueSource("live");
      } else if (queueResult.status === "fulfilled") {
        const fallback = buildOfflineQueue(storeId);
        setItems(fallback.items);
        setBundles(
          queueResult.value.near_expiry_bundles?.length
            ? queueResult.value.near_expiry_bundles
            : fallback.near_expiry_bundles,
        );
        setSimTimeMin(queueResult.value.sim_time_min ?? 0);
        setQueueSource("demo");
      } else {
        const fallback = buildOfflineQueue(storeId);
        setItems(fallback.items);
        setBundles(fallback.near_expiry_bundles);
        setQueueSource("demo");
      }

      setLoading(false);
    },
    [],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadQueueAndHealth(selectedStoreId, sessionId);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [loadQueueAndHealth, selectedStoreId, sessionId]);

  const itemKey = useCallback(
    (item: PickerQueueItem) =>
      `${selectedStoreId}:${item.order_id}:${item.sku_id}`,
    [selectedStoreId],
  );

  const togglePicked = (key: string) => {
    setPickedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleSwapFlag = (key: string) => {
    setFlaggedSwaps((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const { pendingItems, pickedItems } = useMemo(() => {
    const pending: Array<{ item: PickerQueueItem; rank: number; key: string }> = [];
    const done: Array<{ item: PickerQueueItem; rank: number; key: string }> = [];
    items.forEach((item, idx) => {
      const key = itemKey(item);
      if (pickedKeys[key]) {
        done.push({ item, rank: idx + 1, key });
      } else {
        pending.push({ item, rank: idx + 1, key });
      }
    });
    return { pendingItems: pending, pickedItems: done };
  }, [items, itemKey, pickedKeys]);

  const pickedCount = pickedItems.length;

  const frozenItemsCount = useMemo(
    () =>
      items.filter(
        (item) => normalizeStorageClass(item.storage_class) === "FROZEN_MINUS18C",
      ).length,
    [items],
  );

  const frozenRiskCount = useMemo(
    () =>
      items.filter(
        (item) =>
          normalizeStorageClass(item.storage_class) === "FROZEN_MINUS18C" &&
          item.thermal_cap_min !== null &&
          item.thermal_cap_min <= 8.0,
      ).length,
    [items],
  );

  const progressPct =
    items.length > 0 ? Math.round((pickedCount / items.length) * 100) : 0;

  const thermalRiskPct =
    frozenItemsCount > 0
      ? Math.round((frozenRiskCount / frozenItemsCount) * 100)
      : 0;

  const navSessionQuery = sessionId.trim()
    ? `?session_id=${encodeURIComponent(sessionId.trim())}`
    : "";

  const apiBase =
    typeof window !== "undefined" ? resolveApiBaseUrl() : "http://localhost:8000";

  return (
    <MotionConfig reducedMotion="user">
      <main className="min-h-screen bg-graphite px-4 py-5 text-surface sm:px-6 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-5">
          {/* Forest Handheld Header */}
          <header className="rounded-[18px] bg-forest p-4 text-sidebar-ink shadow-[0_8px_24px_rgba(25,44,38,0.12)] sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <nav aria-label="Quick navigation" className="flex flex-wrap items-center gap-1.5">
                <Link
                  href="/ops"
                  className="inline-flex items-center gap-1.5 rounded-[9px] bg-white/10 px-2.5 py-1.5 text-[12px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  /ops tower
                </Link>
                <Link
                  href={`/order${navSessionQuery}`}
                  className="inline-flex items-center gap-1.5 rounded-[9px] bg-white/10 px-2.5 py-1.5 text-[12px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                >
                  <ShoppingBag className="h-3.5 w-3.5 text-pulse" />
                  /order
                </Link>
                <Link
                  href={`/rider${navSessionQuery}`}
                  className="inline-flex items-center gap-1.5 rounded-[9px] bg-white/10 px-2.5 py-1.5 text-[12px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                >
                  <Bike className="h-3.5 w-3.5 text-pulse" />
                  /rider
                </Link>
              </nav>

              <button
                type="button"
                onClick={() => void loadQueueAndHealth(selectedStoreId, sessionId)}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[11px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                aria-label="Refresh backend connection and picker queue"
              >
                {loading ? (
                  <RefreshCw className="h-3 w-3 animate-spin text-pulse" />
                ) : gatewayOnline === true ? (
                  <Wifi className="h-3 w-3 text-[#9bd49a]" />
                ) : gatewayOnline === false ? (
                  <WifiOff className="h-3 w-3 text-[#f0a591]" />
                ) : (
                  <RefreshCw className="h-3 w-3 animate-spin text-pulse" />
                )}
                {gatewayOnline === true
                  ? "Live"
                  : gatewayOnline === false
                    ? "Offline"
                    : "Checking"}
              </button>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[13px] bg-pulse text-ink shadow-[0_4px_14px_rgba(229,173,72,0.3)]">
                  <PackageCheck className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h1 className="font-display text-[22px] font-semibold leading-tight text-sidebar-ink sm:text-[26px]">
                    Rapid Flow Picker
                  </h1>
                  <p className="text-[12px] text-sidebar-ink/75 sm:text-[13px]">
                    Handheld dark-store JIT + FEFO cold-chain queue
                  </p>
                </div>
              </div>

              <div className="inline-flex items-center gap-2 rounded-[10px] bg-white/10 px-3 py-1.5 text-[11px] text-sidebar-ink/90">
                <Snowflake className="h-3.5 w-3.5 shrink-0 text-[#b7dbe0]" />
                <span className="font-medium whitespace-nowrap">
                  {selectedStore.code} · {selectedStore.zone}
                </span>
              </div>
            </div>

            <div className="mt-3.5 flex items-center justify-between gap-2 rounded-[11px] bg-white/8 px-3.5 py-2 text-[11px] text-sidebar-ink/85">
              <span className="inline-flex items-center gap-2 truncate">
                <span
                  className={cn(
                    "h-1.5 w-1.5 shrink-0 rounded-full",
                    gatewayOnline === true
                      ? "bg-[#9bd49a]"
                      : gatewayOnline === false
                        ? "bg-[#f0a591]"
                        : "bg-pulse",
                  )}
                />
                <span className="truncate">{gatewayNote}</span>
              </span>
              {queueSource === "demo" && gatewayOnline === true && (
                <span className="shrink-0 whitespace-nowrap rounded-full bg-white/15 px-2.5 py-0.5 font-medium">
                  Sample queue
                </span>
              )}
            </div>
          </header>
          <ResumeJourney role="picker" />

          {/* Offline Banner */}
          <AnimatePresence>
            {gatewayOnline === false && (
              <motion.div
                initial={prefersReduced ? false : { opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={prefersReduced ? undefined : { opacity: 0, y: -6 }}
                className="flex items-start gap-2.5 rounded-[14px] border border-pulse/50 bg-pulse-wash p-3.5 text-[12px] text-amber-text"
              >
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">Offline demo queue active</p>
                  <p className="mt-0.5">
                    Could not reach <code className="font-mono">{apiBase}</code>.
                    Showing representative FEFO &amp; thermal items for{" "}
                    {selectedStore.code}.
                  </p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* 2-Column Desktop Handheld Stage */}
          <div className="grid grid-cols-1 gap-5 min-[880px]:grid-cols-[minmax(0,1fr)_310px] min-[880px]:items-start lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-6">
            {/* Left Column: JIT + FEFO Pick Queue */}
            <div className="min-w-0 space-y-4">
              <section className="space-y-3.5 rounded-[16px] border border-rule-dark bg-panel-dark p-4 shadow-[0_2px_10px_rgba(25,44,38,0.04)] sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-[17px] font-semibold text-surface">
                      JIT + FEFO pick queue
                    </h2>
                    <p className="text-[12px] text-soft-dark">
                      Prioritized by dispatch slack, thermal cap &amp; expiry boost
                    </p>
                  </div>
                  <motion.span
                    key={pendingItems.length}
                    initial={prefersReduced ? false : { scale: 1.18 }}
                    animate={{ scale: 1 }}
                    transition={
                      prefersReduced
                        ? { duration: 0 }
                        : { type: "spring", stiffness: 520, damping: 18 }
                    }
                    className="whitespace-nowrap rounded-full border border-rule-dark bg-track-dark px-3 py-1 font-mono text-[11px] font-semibold tabular-nums text-surface"
                  >
                    {pendingItems.length} left
                  </motion.span>
                </div>

                {pendingItems.length === 0 ? (
                  <motion.div
                    initial={prefersReduced ? false : { opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="rounded-[14px] border border-ok/40 bg-ok-wash/60 p-6 text-center"
                  >
                    <CheckCircle2 className="mx-auto h-8 w-8 text-ok-text" />
                    <p className="mt-2 font-display text-[16px] font-semibold text-surface">
                      All items picked for {selectedStore.code}
                    </p>
                    <p className="mt-0.5 text-[12px] text-ok-text">
                      Cold-chain totes ready for courier handoff.
                    </p>
                    <button
                      type="button"
                      onClick={() => setPickedKeys({})}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-[9px] border border-forest bg-forest px-3.5 py-2 text-[12px] font-semibold text-sidebar-ink hover:opacity-95"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-pulse" />
                      Reset queue
                    </button>
                  </motion.div>
                ) : (
                  <ul className="space-y-3">
                    <AnimatePresence mode="popLayout" initial={false}>
                      {pendingItems.map(({ item, rank, key }) => {
                        const badge = formatStorageBadge(item.storage_class);
                        const StorageIcon = badge.Icon;
                        const isFrozenWarning =
                          normalizeStorageClass(item.storage_class) ===
                            "FROZEN_MINUS18C" &&
                          item.thermal_cap_min !== null &&
                          item.thermal_cap_min <= 8.0;
                        const swapFlagged = Boolean(flaggedSwaps[key]);

                        return (
                          <motion.li
                            key={key}
                            layout={!prefersReduced}
                            initial={
                              prefersReduced
                                ? false
                                : { opacity: 0, y: 12, scale: 0.98 }
                            }
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={
                              prefersReduced
                                ? { opacity: 0 }
                                : {
                                    opacity: 0,
                                    x: 40,
                                    scale: 0.96,
                                    transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] },
                                  }
                            }
                            transition={
                              prefersReduced
                                ? { duration: 0 }
                                : { type: "spring", stiffness: 320, damping: 28 }
                            }
                            className={cn(
                              "relative overflow-hidden rounded-[14px] border p-3.5 transition-colors sm:p-4",
                              isFrozenWarning
                                ? "border-rain/65 bg-gradient-to-r from-[#d5e5e6]/60 via-[#f4f7f6]/90 to-[#f2ded9]/55 shadow-[0_4px_16px_rgba(71,125,133,0.16)] ring-1 ring-rain/30"
                                : "border-rule-dark bg-track-dark",
                            )}
                          >
                            {/* Gentle Animated Frost Glint along FROZEN -18°C <= 8m alert border */}
                            {isFrozenWarning && !prefersReduced && (
                              <>
                                <motion.span
                                  aria-hidden="true"
                                  initial={{ left: "-45%" }}
                                  animate={{ left: "110%" }}
                                  transition={{
                                    duration: 2.8,
                                    repeat: Infinity,
                                    repeatDelay: 1.4,
                                    ease: "easeInOut",
                                  }}
                                  className="pointer-events-none absolute top-0 h-[2px] w-2/5 rounded-full bg-gradient-to-r from-transparent via-[#e8f6f8] to-transparent shadow-[0_0_8px_rgba(143,194,200,0.9)]"
                                />
                                <motion.span
                                  aria-hidden="true"
                                  initial={{ right: "-45%" }}
                                  animate={{ right: "110%" }}
                                  transition={{
                                    duration: 2.8,
                                    delay: 0.7,
                                    repeat: Infinity,
                                    repeatDelay: 1.4,
                                    ease: "easeInOut",
                                  }}
                                  className="pointer-events-none absolute bottom-0 h-[2px] w-2/5 rounded-full bg-gradient-to-r from-transparent via-[#bf6852]/75 to-transparent shadow-[0_0_8px_rgba(191,104,82,0.5)]"
                                />
                                <motion.span
                                  aria-hidden="true"
                                  initial={{ x: "-100%" }}
                                  animate={{ x: "220%" }}
                                  transition={{
                                    duration: 3.6,
                                    repeat: Infinity,
                                    repeatDelay: 1.8,
                                    ease: "easeInOut",
                                  }}
                                  className="pointer-events-none absolute inset-y-0 left-0 w-1/2 -skew-x-12 bg-gradient-to-r from-transparent via-white/45 to-transparent"
                                />
                              </>
                            )}

                            <div className="relative z-10 flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded-full bg-forest px-2.5 py-0.5 font-mono text-[10px] font-semibold text-sidebar-ink">
                                    #{rank} · ORD {item.order_id}
                                  </span>
                                  <span
                                    className={cn(
                                      "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                                      badge.className,
                                    )}
                                  >
                                    <StorageIcon className="h-3 w-3 shrink-0" />
                                    {badge.label}
                                  </span>
                                </div>

                                <p className="mt-2 text-[15px] font-semibold leading-snug text-surface">
                                  {item.sku_name}
                                </p>
                                <p className="font-mono text-[11px] text-soft-dark">
                                  {item.sku_id}
                                </p>
                              </div>

                              <motion.button
                                type="button"
                                whileTap={prefersReduced ? undefined : { scale: 0.94 }}
                                onClick={() => togglePicked(key)}
                                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-[11px] border border-forest bg-forest px-3.5 text-[12px] font-semibold text-sidebar-ink shadow-xs transition-opacity hover:opacity-95"
                                aria-pressed={false}
                              >
                                <CheckCircle2 className="h-4 w-4 text-pulse" />
                                Mark Picked
                              </motion.button>
                            </div>

                            {/* Metrics Row */}
                            <div className="relative z-10 mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                              {item.thermal_cap_min !== null && (
                                <span
                                  className={cn(
                                    "inline-flex items-center gap-1 whitespace-nowrap rounded-[8px] border px-2.5 py-0.5 font-mono font-semibold tabular-nums",
                                    isFrozenWarning
                                      ? "border-alarm/50 bg-alarm-wash text-alarm-text"
                                      : "border-rule-dark bg-panel-dark text-surface",
                                  )}
                                >
                                  <Clock className="h-3 w-3 shrink-0" />
                                  {isFrozenWarning
                                    ? `Cap ${item.thermal_cap_min.toFixed(1)}m (≤ 8m)`
                                    : `Cap ${item.thermal_cap_min.toFixed(1)}m`}
                                </span>
                              )}

                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 py-0.5 tabular-nums text-surface">
                                Shelf {formatShelfLife(item.shelf_life_hours_remaining)}
                              </span>

                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 py-0.5 font-mono tabular-nums text-soft-dark">
                                FEFO +{item.fefo_boost.toFixed(1)}
                              </span>

                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-[8px] border border-rule-dark bg-panel-dark px-2.5 py-0.5 font-mono tabular-nums text-soft-dark">
                                Slack {item.effective_slack_min.toFixed(1)}m
                              </span>
                            </div>

                            {/* Tactile Interactive O(1) Swap Banner */}
                            {item.swap_suggestion && (
                              <motion.button
                                type="button"
                                whileHover={prefersReduced ? undefined : { scale: 1.005 }}
                                whileTap={prefersReduced ? undefined : { scale: 0.99 }}
                                onClick={() => toggleSwapFlag(key)}
                                aria-pressed={swapFlagged}
                                className={cn(
                                  "relative z-10 mt-2.5 flex w-full items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-left text-[11px] font-medium transition-colors",
                                  swapFlagged
                                    ? "border-ok/50 bg-ok-wash/80 text-ok-text"
                                    : "border-pulse/55 bg-pulse-wash/85 text-amber-text hover:border-pulse-deep hover:bg-pulse-wash",
                                )}
                              >
                                <span className="flex items-start gap-1.5">
                                  {swapFlagged ? (
                                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                  ) : (
                                    <Repeat2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                  )}
                                  <span>
                                    {item.swap_suggestion}
                                    {swapFlagged ? " — flagged for packer" : ""}
                                  </span>
                                </span>
                                <span
                                  className={cn(
                                    "shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold",
                                    swapFlagged
                                      ? "bg-ok text-[#F4F5F0]"
                                      : "bg-panel-dark/90 text-amber-text",
                                  )}
                                >
                                  {swapFlagged ? "Confirmed" : "Use swap"}
                                </span>
                              </motion.button>
                            )}
                          </motion.li>
                        );
                      })}
                    </AnimatePresence>
                  </ul>
                )}
              </section>

              {/* Picked This Shift Tray (Undoable) */}
              <AnimatePresence>
                {pickedItems.length > 0 && (
                  <motion.section
                    initial={prefersReduced ? false : { opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={prefersReduced ? undefined : { opacity: 0, y: 8 }}
                    className="space-y-2.5 rounded-[16px] border border-ok/35 bg-ok-wash/45 p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="inline-flex items-center gap-1.5 font-display text-[14px] font-semibold text-ok-text">
                        <CheckCircle2 className="h-4 w-4" />
                        <span>Picked this shift</span>
                        <motion.span
                          key={pickedItems.length}
                          initial={prefersReduced ? false : { scale: 1.18 }}
                          animate={{ scale: 1 }}
                          transition={
                            prefersReduced
                              ? { duration: 0 }
                              : { type: "spring", stiffness: 520, damping: 18 }
                          }
                          className="inline-flex items-center rounded-full bg-ok px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums text-[#F4F5F0]"
                        >
                          {pickedItems.length}
                        </motion.span>
                      </h3>
                      <button
                        type="button"
                        onClick={() => setPickedKeys({})}
                        className="text-[11px] font-medium text-ok-text underline underline-offset-2 hover:opacity-80"
                      >
                        Restore all
                      </button>
                    </div>
                    <ul className="space-y-2">
                      {pickedItems.map(({ item, rank, key }) => (
                        <motion.li
                          key={key}
                          layout={!prefersReduced}
                          initial={prefersReduced ? false : { opacity: 0, x: -12 }}
                          animate={{ opacity: 1, x: 0 }}
                          className="flex items-center justify-between gap-3 rounded-[10px] border border-ok/30 bg-panel-dark px-3 py-2 text-[12px]"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-surface line-through opacity-70">
                              #{rank} · {item.sku_name}
                            </p>
                            <p className="font-mono text-[10px] text-soft-dark">
                              ORD {item.order_id} · {item.sku_id}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => togglePicked(key)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-[8px] border border-rule-dark bg-track-dark px-2.5 py-1 text-[11px] font-medium text-surface transition-colors hover:border-forest"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Undo
                          </button>
                        </motion.li>
                      ))}
                    </ul>
                  </motion.section>
                )}
              </AnimatePresence>
            </div>

            {/* Right Column: Sticky Store Bay Selector + Progress + Thermal Gauge + Bundles */}
            <aside className="space-y-4 min-[880px]:sticky min-[880px]:top-6">
              {/* Store Bay Selector & Progress Card */}
              <section className="space-y-4 rounded-[16px] border border-rule-dark bg-panel-dark p-4 shadow-[0_2px_10px_rgba(25,44,38,0.04)] sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-[15px] font-semibold text-surface">
                    Dark store bay
                  </h2>
                  <span className="whitespace-nowrap rounded-full bg-mint px-2.5 py-0.5 text-[11px] font-medium text-surface">
                    {selectedStore.name}
                  </span>
                </div>

                {/* DS-1..DS-5 Bay Selector with Sliding Pill */}
                <div className="grid grid-cols-5 gap-1.5">
                  {BENGALURU_DARK_STORES.map((store) => {
                    const active = store.id === selectedStoreId;
                    return (
                      <button
                        key={store.id}
                        type="button"
                        onClick={() => setSelectedStoreId(store.id)}
                        aria-pressed={active}
                        className={cn(
                          "relative min-h-[44px] rounded-[10px] border px-1.5 py-2 text-center text-[12px] font-semibold transition-colors",
                          active
                            ? "border-forest text-sidebar-ink"
                            : "border-rule-dark bg-track-dark text-surface hover:border-forest/65",
                        )}
                      >
                        {active && (
                          <motion.span
                            layoutId="picker-bay-pill"
                            transition={
                              prefersReduced
                                ? { duration: 0 }
                                : { type: "spring", stiffness: 380, damping: 28 }
                            }
                            className="absolute inset-0 rounded-[9px] bg-forest"
                            aria-hidden="true"
                          />
                        )}
                        <span className="relative z-10">{store.code}</span>
                      </button>
                    );
                  })}
                </div>

                <div>
                  <label
                    htmlFor="picker-session-id"
                    className="block text-[11px] font-medium text-soft-dark"
                  >
                    Session ID (optional · uses active session or demo)
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      id="picker-session-id"
                      type="text"
                      value={sessionId}
                      onChange={(e) => setSessionId(e.target.value)}
                      placeholder="demo or /ops session_id"
                      className="h-9 min-w-0 flex-1 rounded-[9px] border border-rule-dark bg-track-dark px-2.5 font-mono text-[11px] text-surface placeholder:font-sans placeholder:text-soft-dark focus:border-forest focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void loadQueueAndHealth(selectedStoreId, sessionId)
                      }
                      disabled={loading}
                      className="inline-flex h-9 shrink-0 items-center gap-1 rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[12px] font-medium text-surface transition-colors hover:border-forest disabled:opacity-60"
                    >
                      <RefreshCw
                        className={cn("h-3.5 w-3.5", loading && "animate-spin")}
                      />
                      Sync
                    </button>
                  </div>
                </div>

                {/* Animated Picked / Total Progress Bar */}
                <div className="space-y-2 rounded-[12px] border border-rule-dark bg-track-dark p-3">
                  <div className="flex items-center justify-between text-[12px]">
                    <motion.span
                      key={pickedCount}
                      initial={
                        prefersReduced
                          ? false
                          : { scale: 1.18, backgroundColor: "rgba(229,173,72,0.28)" }
                      }
                      animate={{ scale: 1, backgroundColor: "rgba(229,173,72,0)" }}
                      transition={
                        prefersReduced
                          ? { duration: 0 }
                          : { type: "spring", stiffness: 520, damping: 18 }
                      }
                      className="inline-flex origin-left items-center gap-1 rounded-full px-2 py-0.5 font-semibold tabular-nums text-surface"
                    >
                      {pickedCount} / {items.length} picked
                    </motion.span>
                    <span className="font-mono text-[11px] tabular-nums text-soft-dark">
                      {progressPct}%
                      {queueSource === "live" && simTimeMin > 0
                        ? ` · t=${Math.round(simTimeMin)}m`
                        : ""}
                    </span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-mint/70">
                    <motion.div
                      initial={false}
                      animate={{ width: `${progressPct}%` }}
                      transition={
                        prefersReduced
                          ? { duration: 0 }
                          : { type: "spring", stiffness: 210, damping: 26 }
                      }
                      className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-forest via-[#2c5b62] to-forest"
                    >
                      {progressPct > 0 && !prefersReduced && (
                        <motion.span
                          aria-hidden="true"
                          initial={{ x: "-120%" }}
                          animate={{ x: "260%" }}
                          transition={{
                            duration: 2.1,
                            repeat: Infinity,
                            repeatDelay: 0.9,
                            ease: "easeInOut",
                          }}
                          className="pointer-events-none absolute inset-y-0 left-0 w-1/2 -skew-x-18 bg-gradient-to-r from-transparent via-white/45 to-transparent"
                        />
                      )}
                    </motion.div>
                  </div>
                </div>

                {/* Thermal-Cap Alert Gauge */}
                <div
                  className={cn(
                    "relative space-y-2 overflow-hidden rounded-[12px] border p-3",
                    frozenRiskCount > 0
                      ? "border-alarm/45 bg-alarm-wash/50"
                      : "border-rain/35 bg-rain-wash/50",
                  )}
                >
                  {frozenRiskCount > 0 && !prefersReduced && (
                    <motion.span
                      aria-hidden="true"
                      initial={{ left: "-45%" }}
                      animate={{ left: "110%" }}
                      transition={{
                        duration: 3.1,
                        repeat: Infinity,
                        repeatDelay: 1.6,
                        ease: "easeInOut",
                      }}
                      className="pointer-events-none absolute top-0 h-[2px] w-2/5 rounded-full bg-gradient-to-r from-transparent via-[#dceef0] to-transparent shadow-[0_0_8px_rgba(143,194,200,0.85)]"
                    />
                  )}
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 font-semibold",
                        frozenRiskCount > 0 ? "text-alarm-text" : "text-teal-text",
                      )}
                    >
                      {frozenRiskCount > 0 ? (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ThermometerSnowflake className="h-3.5 w-3.5 shrink-0" />
                      )}
                      Thermal-cap gauge (≤ 8.0m)
                    </span>
                    <span
                      className={cn(
                        "font-mono font-bold tabular-nums",
                        frozenRiskCount > 0 ? "text-alarm-text" : "text-teal-text",
                      )}
                    >
                      {frozenRiskCount}/{frozenItemsCount} urgent
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-panel-dark/80">
                    <motion.div
                      initial={false}
                      animate={{ width: `${thermalRiskPct}%` }}
                      transition={
                        prefersReduced
                          ? { duration: 0 }
                          : { type: "spring", stiffness: 200, damping: 26 }
                      }
                      className={cn(
                        "h-full rounded-full",
                        frozenRiskCount > 0 ? "bg-alarm" : "bg-rain",
                      )}
                    />
                  </div>
                  <p
                    className={cn(
                      "text-[11px]",
                      frozenRiskCount > 0 ? "text-alarm-text" : "text-teal-text",
                    )}
                  >
                    {frozenRiskCount > 0
                      ? `${frozenRiskCount} frozen item${frozenRiskCount === 1 ? "" : "s"} under ≤ 8.0m uninsulated cap — pack with gel liner first.`
                      : "All cold-chain totes within safe thermal margin."}
                  </p>
                </div>
              </section>

              {/* Near-Expiry Bundle Nudges Card */}
              <section className="space-y-3 rounded-[16px] border border-pulse/45 bg-pulse-wash/55 p-4 shadow-[0_2px_10px_rgba(25,44,38,0.04)] sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="inline-flex items-center gap-1.5 font-display text-[15px] font-semibold text-surface">
                    <Sparkles className="h-4 w-4 text-amber-text" />
                    Near-expiry bundle nudges
                  </h2>
                  <span className="whitespace-nowrap rounded-full bg-panel-dark px-2.5 py-0.5 text-[11px] font-semibold text-amber-text">
                    {bundles.length} active
                  </span>
                </div>

                {bundles.length === 0 ? (
                  <p className="text-[12px] text-soft-dark">
                    No SKUs within the 12-hour markdown window at {selectedStore.code}.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {bundles.map((bundle) => (
                      <motion.li
                        key={bundle.bundle_id}
                        whileHover={prefersReduced ? undefined : { y: -1 }}
                        className="rounded-[12px] border border-pulse/40 bg-panel-dark p-3 shadow-xs transition-shadow hover:shadow-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[13px] font-semibold leading-snug text-surface">
                              {bundle.primary_sku_name}{" "}
                              <span className="text-soft-dark">+</span>{" "}
                              {bundle.pair_with_name}
                            </p>
                            <p className="mt-1 text-[11px] leading-relaxed text-soft-dark">
                              {bundle.reason}
                            </p>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-pulse px-2.5 py-0.5 text-[11px] font-bold text-ink shadow-[0_2px_8px_rgba(229,173,72,0.3)]">
                            <Tag className="h-3 w-3" />
                            {Math.round(bundle.markdown_pct)}% OFF
                          </span>
                        </div>
                        <p className="mt-2 font-mono text-[10px] tabular-nums text-amber-text">
                          {bundle.primary_sku_id} ·{" "}
                          {bundle.shelf_life_hours_remaining.toFixed(1)}h shelf life left
                        </p>
                      </motion.li>
                    ))}
                  </ul>
                )}
              </section>
            </aside>
          </div>

          <p className="pb-2 text-center text-[11px] text-soft-dark">
            Powered by Rapid Flow cold-chain FEFO &amp; O(1) SKU substitution.
          </p>
        </div>
      </main>
    </MotionConfig>
  );
}

export default function PickerDemoPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-graphite text-[13px] text-soft-dark">
          Loading Rapid Flow Picker...
        </div>
      }
    >
      <JourneyRoute role="picker"><PickerDemoContent /></JourneyRoute>
    </Suspense>
  );
}
