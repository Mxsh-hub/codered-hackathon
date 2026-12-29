"use client";


import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AnimatePresence,
  motion,
  MotionConfig,
} from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BatteryCharging,
  Bike,
  CheckCircle2,
  Clock,
  MapPin,
  PackageCheck,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShoppingBag,
  Wifi,
  WifiOff,
  Zap,
} from "lucide-react";
import { cn } from "@/lib";
import { resolveApiBaseUrl } from "@/config/env";
import { pulseApi } from "@/services/api";
import { BENGALURU_DARK_STORES } from "@/services/simulation/scenarios";
import type { RiderTelemetryResult } from "@/types";

interface RiderPreset {
  id: number;
  name: string;
  storeId: number;
  vehicle: string;
  lat: number;
  lon: number;
  xKm: number;
  zKm: number;
  defaultOrderId: number;
}

const DEMO_RIDERS: RiderPreset[] = [
  {
    id: 1,
    name: "Arjun K.",
    storeId: 0,
    vehicle: "EV Scooter",
    lat: 12.9352,
    lon: 77.6245,
    xKm: 2.2,
    zKm: 3.0,
    defaultOrderId: 1042,
  },
  {
    id: 7,
    name: "Priya M.",
    storeId: 1,
    vehicle: "EV Scooter",
    lat: 12.9116,
    lon: 77.6474,
    xKm: 3.7,
    zKm: 2.1,
    defaultOrderId: 1088,
  },
  {
    id: 14,
    name: "Vikram S.",
    storeId: 2,
    vehicle: "EV Bike",
    lat: 12.9719,
    lon: 77.6412,
    xKm: 2.5,
    zKm: 4.6,
    defaultOrderId: 1105,
  },
  {
    id: 22,
    name: "Deepak R.",
    storeId: 3,
    vehicle: "EV Scooter",
    lat: 12.9166,
    lon: 77.6101,
    xKm: 1.4,
    zKm: 1.6,
    defaultOrderId: 1129,
  },
  {
    id: 31,
    name: "Karthik N.",
    storeId: 4,
    vehicle: "EV Bike",
    lat: 12.9255,
    lon: 77.6762,
    xKm: 4.8,
    zKm: 2.4,
    defaultOrderId: 1154,
  },
  {
    id: 42,
    name: "Sneha P.",
    storeId: 0,
    vehicle: "EV Scooter",
    lat: 12.9345,
    lon: 77.6291,
    xKm: 2.6,
    zKm: 2.8,
    defaultOrderId: 1171,
  },
];

interface TelemetryLogEntry {
  id: string;
  action: "delivered" | "incident";
  riderId: number;
  riderName: string;
  timestamp: string;
  latencyMs: number;
  ok: boolean;
  result?: RiderTelemetryResult;
  error?: string;
}

const SLA_TARGET_MIN = 10.0;
const RING_RADIUS = 23;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const COMPLETED_ORDERS_STORAGE_KEY = "rapid-flow:rider-demo:completed-orders";

function RiderDemoContent() {
  const prefersReduced = useReducedMotion();
  const searchParams = useSearchParams();
  const initialSession = searchParams.get("session_id") ?? "";

  const [selectedRiderId, setSelectedRiderId] = useState<number>(DEMO_RIDERS[0].id);
  const [sessionId, setSessionId] = useState<string>(initialSession);
  const [orderIdInput, setOrderIdInput] = useState<string>(
    String(DEMO_RIDERS[0].defaultOrderId),
  );
  const [actualMinutes, setActualMinutes] = useState<number>(8.6);
  const [hasPickedUp, setHasPickedUp] = useState<boolean>(true);

  const [gatewayOnline, setGatewayOnline] = useState<boolean | null>(null);
  const [gatewayNote, setGatewayNote] = useState<string>("Checking gateway...");
  const [submitting, setSubmitting] = useState<"delivered" | "incident" | null>(
    null,
  );
  const requestInFlight = useRef(false);
  const [completedOrders, setCompletedOrders] = useState<Set<string>>(
    () => new Set(),
  );
  const [deliveredRippleKey, setDeliveredRippleKey] = useState<number>(0);
  const [incidentRippleKey, setIncidentRippleKey] = useState<number>(0);
  const [logs, setLogs] = useState<TelemetryLogEntry[]>([]);

  const selectedRider =
    DEMO_RIDERS.find((r) => r.id === selectedRiderId) ?? DEMO_RIDERS[0];
  const selectedStore =
    BENGALURU_DARK_STORES.find((s) => s.id === selectedRider.storeId) ??
    BENGALURU_DARK_STORES[0];
  const parsedOrderId = Math.round(Number(orderIdInput));
  const orderId = Number.isSafeInteger(parsedOrderId) && parsedOrderId > 0
    ? parsedOrderId
    : null;
  const trimmedSession = sessionId.trim() || undefined;
  const deliveryTarget = orderId ?? `rider-${selectedRider.id}`;
  const completionKey = JSON.stringify([trimmedSession, deliveryTarget]);
  const deliveryComplete = completedOrders.has(completionKey);
  const actionsDisabled = submitting !== null || deliveryComplete;

  const checkHealth = useCallback(async () => {
    setGatewayNote("Checking gateway...");
    try {
      const health = await pulseApi.getGatewayHealth();
      setGatewayOnline(true);
      setGatewayNote(
        `Connected · ${health.active_sessions} active session${health.active_sessions === 1 ? "" : "s"}`,
      );
    } catch (err) {
      setGatewayOnline(false);
      setGatewayNote(
        err instanceof Error ? err.message : "Backend unreachable",
      );
    }
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(
        sessionStorage.getItem(COMPLETED_ORDERS_STORAGE_KEY) ?? "[]",
      );
      if (Array.isArray(stored)) {
        setCompletedOrders(new Set(stored.filter((key) => typeof key === "string")));
      }
    } catch {
      // Completion tracking remains available in memory if storage is unavailable.
    }
  }, []);

  useEffect(() => {
    if (completedOrders.size === 0) return;
    try {
      sessionStorage.setItem(COMPLETED_ORDERS_STORAGE_KEY, JSON.stringify([...completedOrders]));
    } catch {
      // Completion tracking remains available in memory if storage is unavailable.
    }
  }, [completedOrders]);

  useEffect(() => {
    if (initialSession && !sessionId) {
      setSessionId(initialSession);
    }
  }, [initialSession, sessionId]);

  const handleSelectRider = (rider: RiderPreset) => {
    setSelectedRiderId(rider.id);
    setOrderIdInput(String(rider.defaultOrderId));
  };

  const fireTelemetry = async (action: "delivered" | "incident") => {
    if (requestInFlight.current || deliveryComplete) return;
    requestInFlight.current = true;
    setSubmitting(action);
    if (action === "delivered") {
      setDeliveredRippleKey((k) => k + 1);
    } else {
      setIncidentRippleKey((k) => k + 1);
    }

    const orderIds = orderId === null ? undefined : [orderId];
    const startMs = performance.now();

    try {
      const res = await pulseApi.sendRiderTelemetry(
        selectedRider.id,
        action === "incident"
          ? {
              session_id: trimmedSession,
              lat: selectedRider.lat,
              lon: selectedRider.lon,
              x_km: selectedRider.xKm,
              z_km: selectedRider.zKm,
              speed_kmh: 0,
              status: "BROKEN_DOWN",
              incident: true,
              has_picked_up: hasPickedUp,
              assigned_order_ids: orderIds,
              store_id: selectedRider.storeId,
            }
          : {
              session_id: trimmedSession,
              lat: selectedRider.lat,
              lon: selectedRider.lon,
              x_km: selectedRider.xKm,
              z_km: selectedRider.zKm,
              speed_kmh: 0,
              status: "IDLE",
              incident: false,
              assigned_order_ids: orderIds,
              actual_deliv_min: Number.isFinite(actualMinutes)
                ? actualMinutes
                : 8.6,
              predicted_eta_min: 9.0,
              store_id: selectedRider.storeId,
            },
      );
      if (action === "delivered") {
        setCompletedOrders((previous) => new Set([
          ...previous,
          completionKey,
          JSON.stringify([res.session_id, deliveryTarget]),
        ]));
      }
      const latencyMs = Math.round(performance.now() - startMs);
      setGatewayOnline(true);
      setGatewayNote(`Last event synced · session ${res.session_id.slice(0, 8)}`);
      setLogs((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          action,
          riderId: selectedRider.id,
          riderName: selectedRider.name,
          timestamp: new Date().toLocaleTimeString("en-IN", { hour12: false }),
          latencyMs,
          ok: true,
          result: res,
        },
        ...prev.slice(0, 9),
      ]);
    } catch (err) {
      const latencyMs = Math.round(performance.now() - startMs);
      const message =
        err instanceof Error ? err.message : "Telemetry request failed";
      if (
        err instanceof Error &&
        "isNetworkError" in err &&
        Boolean((err as { isNetworkError?: boolean }).isNetworkError)
      ) {
        setGatewayOnline(false);
        setGatewayNote("Offline — cannot reach Rapid Flow gateway");
      }
      setLogs((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          action,
          riderId: selectedRider.id,
          riderName: selectedRider.name,
          timestamp: new Date().toLocaleTimeString("en-IN", { hour12: false }),
          latencyMs,
          ok: false,
          error: message,
        },
        ...prev.slice(0, 9),
      ]);
    } finally {
      requestInFlight.current = false;
      setSubmitting(null);
    }
  };

  // SLA Countdown Ring metrics
  const safeActual = Number.isFinite(actualMinutes) ? Math.max(0.5, actualMinutes) : 8.6;
  const slaRatio = Math.min(1, safeActual / SLA_TARGET_MIN);
  const ringDashOffset = RING_CIRCUMFERENCE * (1 - slaRatio);
  const slaRingColor =
    safeActual <= 9.0
      ? "#9bd49a"
      : safeActual <= 10.5
        ? "#e5ad48"
        : "#f0a591";
  const slaRemaining = SLA_TARGET_MIN - safeActual;

  // Stream summary metrics
  const streamStats = useMemo(() => {
    const delivered = logs.filter((l) => l.action === "delivered" && l.ok).length;
    const incidents = logs.filter((l) => l.action === "incident").length;
    const avgMs =
      logs.length > 0
        ? Math.round(logs.reduce((acc, l) => acc + l.latencyMs, 0) / logs.length)
        : 0;
    return { delivered, incidents, avgMs };
  }, [logs]);

  const navSessionQuery = sessionId.trim()
    ? `?session_id=${encodeURIComponent(sessionId.trim())}`
    : "";

  const apiBase =
    typeof window !== "undefined" ? resolveApiBaseUrl() : "http://localhost:8000";

  return (
    <MotionConfig reducedMotion="user">
      <main className="rf-workspace min-h-screen bg-graphite px-4 py-5 text-surface sm:px-6 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-5">
          {/* Forest Header */}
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
                  href={`/picker${navSessionQuery}`}
                  className="inline-flex items-center gap-1.5 rounded-[9px] bg-white/10 px-2.5 py-1.5 text-[12px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                >
                  <PackageCheck className="h-3.5 w-3.5 text-pulse" />
                  /picker
                </Link>
              </nav>

              <button
                type="button"
                onClick={() => void checkHealth()}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[11px] font-medium text-sidebar-ink transition-colors hover:bg-white/20"
                aria-label="Refresh backend connection"
              >
                {gatewayOnline === true ? (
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
                  <Bike className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h1 className="font-display text-[22px] font-semibold leading-tight text-sidebar-ink sm:text-[26px]">
                    Rapid Flow Rider
                  </h1>
                  <p className="text-[12px] text-sidebar-ink/75 sm:text-[13px]">
                    Live field courier app synced to the /ops control tower
                  </p>
                </div>
              </div>

              <div className="inline-flex items-center gap-2 rounded-[10px] bg-white/10 px-3 py-1.5 text-[11px] text-sidebar-ink/90">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-pulse" />
                <span className="font-medium whitespace-nowrap">
                  {selectedStore.code} · {selectedStore.name}
                </span>
              </div>
            </div>

            <div className="mt-3.5 flex items-center gap-2 rounded-[11px] bg-white/8 px-3.5 py-2 text-[11px] text-sidebar-ink/85">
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
            </div>
          </header>

          {/* Connection Warning if Offline */}
          <AnimatePresence>
            {gatewayOnline === false && (
              <motion.div
                initial={prefersReduced ? false : { opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={prefersReduced ? undefined : { opacity: 0, y: -6 }}
                className="flex items-start gap-2.5 rounded-[14px] border border-alarm/40 bg-alarm-wash p-3.5 text-[12px] text-alarm-text"
              >
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">Backend gateway offline</p>
                  <p className="mt-0.5">
                    Cannot reach <code className="font-mono">{apiBase}</code>. Start the
                    gateway service so live rescue commands reach{" "}
                    <code className="font-mono">/ops</code>.
                  </p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* 2-Column Desktop Stage */}
          <div className="grid grid-cols-1 gap-5 min-[880px]:grid-cols-[400px_minmax(0,1fr)] min-[880px]:items-start lg:grid-cols-[440px_minmax(0,1fr)] lg:gap-6">
            {/* Left Column: Sleek Rider PWA Device Card */}
            <section
              aria-label="Rider handheld device simulator"
              className="overflow-hidden rounded-[28px] border-[3px] border-forest bg-panel-dark shadow-[0_18px_42px_rgba(25,44,38,0.16)]"
            >
              {/* Device Bezel Edge Strip */}
              <div className="flex items-center justify-between bg-forest px-5 py-2.5 text-[11px] text-sidebar-ink/85">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <span className="h-2 w-2 rounded-full bg-[#9bd49a]" />
                  Rapid Flow Fleet
                </span>
                <span className="h-1.5 w-12 rounded-full bg-white/15" aria-hidden="true" />
                <span className="inline-flex items-center gap-1 font-mono text-[10px]">
                  <BatteryCharging className="h-3.5 w-3.5 text-pulse" />
                  EV 88%
                </span>
              </div>

              {/* Live Active Trip Banner */}
              <div className="rf-network-hero px-5 py-4 text-sidebar-ink">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full bg-pulse px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.04em] text-ink">
                        <Zap className="h-2.5 w-2.5" />
                        {selectedRider.vehicle}
                      </span>
                      <span className="rounded-full bg-white/12 px-2 py-0.5 font-mono text-[10px]">
                        Rider #{selectedRider.id}
                      </span>
                    </div>
                    <h2 className="mt-2 font-display text-[20px] font-semibold leading-tight">
                      {selectedRider.name}
                    </h2>
                    <p className="text-[12px] text-sidebar-ink/75">
                      Active trip · ORD {orderIdInput || "—"}
                    </p>
                  </div>

                  {/* SVG SLA Countdown Ring */}
                  <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
                    <svg
                      viewBox="0 0 60 60"
                      className="h-16 w-16 -rotate-90"
                      aria-label={`SLA countdown: ${safeActual.toFixed(1)} of ${SLA_TARGET_MIN} minutes`}
                    >
                      <circle
                        cx="30"
                        cy="30"
                        r={RING_RADIUS}
                        fill="none"
                        stroke="rgba(232,236,232,0.18)"
                        strokeWidth="4.5"
                      />
                      <motion.circle
                        cx="30"
                        cy="30"
                        r={RING_RADIUS}
                        fill="none"
                        stroke={slaRingColor}
                        strokeWidth="4.5"
                        strokeLinecap="round"
                        strokeDasharray={RING_CIRCUMFERENCE}
                        animate={{ strokeDashoffset: ringDashOffset }}
                        transition={
                          prefersReduced
                            ? { duration: 0 }
                            : { type: "spring", stiffness: 160, damping: 24 }
                        }
                      />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                      <span className="font-display text-[13px] font-semibold leading-none tabular-nums">
                        {safeActual.toFixed(1)}m
                      </span>
                      <span className="mt-0.5 text-[8px] uppercase tracking-[0.04em] text-sidebar-ink/70">
                        {slaRemaining >= 0 ? `-${slaRemaining.toFixed(1)}` : `+${Math.abs(slaRemaining).toFixed(1)}`}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Animated Mini-Route Strip: DS-X -> Drop-off */}
                <div className="mt-4 rounded-[12px] bg-white/10 px-3.5 py-2.5">
                  <div className="flex items-center justify-between text-[10px] font-medium text-sidebar-ink/85">
                    <span className="font-mono font-semibold">{selectedStore.code}</span>
                    <span className="text-sidebar-ink/70">
                      {hasPickedUp ? "En route to customer" : "Heading to store bay"}
                    </span>
                    <span className="font-mono">Drop-off</span>
                  </div>
                  <div className="relative mt-2 flex items-center">
                    <span className="z-10 h-2.5 w-2.5 shrink-0 rounded-full bg-pulse ring-2 ring-white/30 shadow-[0_0_8px_rgba(229,173,72,0.7)]" />
                    <div className="relative mx-1.5 flex h-4 flex-1 items-center overflow-hidden">
                      <div className="h-[2px] w-full border-t-2 border-dashed border-white/35" />
                      {/* Glowing traveling EV spark dot + fading comet tail */}
                      <motion.div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center"
                        initial={prefersReduced ? { left: "48%" } : { left: "-18%" }}
                        animate={
                          prefersReduced
                            ? { left: "48%" }
                            : { left: ["-18%", "102%"] }
                        }
                        transition={
                          prefersReduced
                            ? { duration: 0 }
                            : {
                                duration: 2.1,
                                repeat: Infinity,
                                ease: "linear",
                              }
                        }
                      >
                        <span
                          className="h-[2.5px] w-8 rounded-full"
                          style={{
                            background:
                              "linear-gradient(90deg, transparent 0%, rgba(143,194,200,0.45) 45%, rgba(229,173,72,0.95) 100%)",
                          }}
                        />
                        <span className="relative -ml-1 flex h-2.5 w-2.5 items-center justify-center rounded-full bg-[#fff5d6] shadow-[0_0_12px_3px_rgba(229,173,72,0.95),0_0_20px_5px_rgba(71,125,133,0.55)]">
                          <span className="h-1 w-1 rounded-full bg-pulse" />
                        </span>
                      </motion.div>
                    </div>
                    <span className="z-10 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#9bd49a] text-forest shadow-[0_0_10px_rgba(155,212,154,0.65)]">
                      <MapPin className="h-2.5 w-2.5" />
                    </span>
                  </div>
                </div>
              </div>

              {/* Device Body Controls */}
              <div className="space-y-4 p-4 sm:p-5">
                {/* 2x3 Rider Preset Grid */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-[14px] font-semibold text-surface">
                      1. Select courier
                    </h3>
                    <span className="text-[11px] font-medium text-soft-dark">
                      {DEMO_RIDERS.length} active
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {DEMO_RIDERS.map((rider) => {
                      const store = BENGALURU_DARK_STORES.find(
                        (s) => s.id === rider.storeId,
                      );
                      const active = rider.id === selectedRider.id;
                      return (
                        <motion.button
                          key={rider.id}
                          type="button"
                          whileTap={prefersReduced ? undefined : { scale: 0.97 }}
                          onClick={() => handleSelectRider(rider)}
                          aria-pressed={active}
                          className={cn(
                            "rounded-[11px] border px-3 py-2.5 text-left transition-colors",
                            active
                              ? "border-forest bg-forest text-sidebar-ink shadow-xs"
                              : "border-rule-dark bg-track-dark text-surface hover:border-forest/65 hover:bg-mint/30",
                          )}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate text-[12px] font-semibold">
                              #{rider.id} {rider.name}
                            </span>
                          </div>
                          <p
                            className={cn(
                              "mt-0.5 truncate text-[10px]",
                              active ? "text-sidebar-ink/75" : "text-soft-dark",
                            )}
                          >
                            {store?.code ?? "DS"} · {rider.vehicle}
                          </p>
                        </motion.button>
                      );
                    })}
                  </div>
                </div>

                {/* Order, Time & Session Controls */}
                <div className="space-y-3 border-t border-rule-dark/80 pt-3.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="rider-order-id"
                        className="block text-[11px] font-medium text-soft-dark"
                      >
                        Order ID
                      </label>
                      <input
                        id="rider-order-id"
                        type="number"
                        value={orderIdInput}
                        onChange={(e) => setOrderIdInput(e.target.value)}
                        className="mt-1 h-9 w-full rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[13px] font-medium tabular-nums text-surface focus:border-forest focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="rider-actual-min"
                        className="block text-[11px] font-medium text-soft-dark"
                      >
                        Delivery time (min)
                      </label>
                      <input
                        id="rider-actual-min"
                        type="number"
                        step="0.1"
                        min="1"
                        max="120"
                        value={actualMinutes}
                        onChange={(e) =>
                          setActualMinutes(Number(e.target.value) || 8.6)
                        }
                        className="mt-1 h-9 w-full rounded-[9px] border border-rule-dark bg-track-dark px-2.5 text-[13px] font-medium tabular-nums text-surface focus:border-forest focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="rider-session-id"
                      className="block text-[11px] font-medium text-soft-dark"
                    >
                      Target /ops Session ID (optional)
                    </label>
                    <input
                      id="rider-session-id"
                      type="text"
                      value={sessionId}
                      onChange={(e) => setSessionId(e.target.value)}
                      placeholder="Auto-targets active gateway session"
                      className="mt-1 h-9 w-full rounded-[9px] border border-rule-dark bg-track-dark px-2.5 font-mono text-[11px] text-surface placeholder:font-sans placeholder:text-soft-dark focus:border-forest focus:outline-none"
                    />
                  </div>

                  <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[10px] border border-rule-dark bg-track-dark px-3 py-2.5 text-[12px] transition-colors hover:border-forest/50">
                    <span className="font-medium text-surface">
                      Bag already picked up from dark store
                    </span>
                    <input
                      type="checkbox"
                      checked={hasPickedUp}
                      onChange={(e) => setHasPickedUp(e.target.checked)}
                      className="h-4 w-4 accent-alarm"
                    />
                  </label>
                </div>

                {/* 1-Tap Tactile Action Buttons */}
                <div className="space-y-2.5 border-t border-rule-dark/80 pt-3.5">
                  <h3 className="font-display text-[14px] font-semibold text-surface">
                    2. Dispatch live event
                  </h3>

                  {/* Mark Delivered with Expanding Golden Confirmation Ripple Rings */}
                  <div className="relative">
                    <AnimatePresence>
                      {deliveredRippleKey > 0 && !prefersReduced && (
                        <>
                          <motion.span
                            key={`gold-ring-outer-${deliveredRippleKey}`}
                            aria-hidden="true"
                            initial={{ scale: 0.96, opacity: 0.95 }}
                            animate={{ scale: 1.12, opacity: 0 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.72, ease: [0.22, 1, 0.36, 1] }}
                            className="pointer-events-none absolute -inset-1 rounded-[16px] border-2 border-pulse shadow-[0_0_24px_rgba(229,173,72,0.65)]"
                          />
                          <motion.span
                            key={`gold-ring-inner-${deliveredRippleKey}`}
                            aria-hidden="true"
                            initial={{ scale: 0.98, opacity: 0.85 }}
                            animate={{ scale: 1.2, opacity: 0 }}
                            exit={{ opacity: 0 }}
                            transition={{
                              duration: 0.88,
                              delay: 0.08,
                              ease: [0.22, 1, 0.36, 1],
                            }}
                            className="pointer-events-none absolute -inset-1 rounded-[17px] border border-pulse/80"
                          />
                        </>
                      )}
                    </AnimatePresence>
                    <motion.button
                      type="button"
                      whileTap={prefersReduced || actionsDisabled ? undefined : { scale: 0.975 }}
                      disabled={actionsDisabled}
                      onClick={() => void fireTelemetry("delivered")}
                      className="relative flex min-h-[54px] w-full items-center justify-center gap-2.5 overflow-hidden rounded-[13px] bg-ok px-4 py-3 text-[14px] font-semibold text-[#F4F5F0] shadow-[0_6px_18px_rgba(113,143,112,0.3)] transition-opacity hover:opacity-95 disabled:opacity-55"
                    >
                      <AnimatePresence>
                        {deliveredRippleKey > 0 && !prefersReduced && (
                          <motion.span
                            key={`gold-burst-${deliveredRippleKey}`}
                            aria-hidden="true"
                            initial={{ scale: 0.25, opacity: 0.65 }}
                            animate={{ scale: 2.8, opacity: 0 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.68, ease: [0.22, 1, 0.36, 1] }}
                            className="pointer-events-none absolute h-20 w-20 rounded-full bg-[#f7e8ca]/65"
                          />
                        )}
                      </AnimatePresence>
                      {submitting === "delivered" ? (
                        <RefreshCw className="relative z-10 h-5 w-5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="relative z-10 h-5 w-5" />
                      )}
                      <span className="relative z-10">
                        {submitting === "delivered"
                          ? "Confirming delivery..."
                          : deliveryComplete ? "Delivery complete" : "Mark Delivered"}
                      </span>
                    </motion.button>
                  </div>

                  {/* Report Breakdown / Incident with Terracotta Shockwave Pulse */}
                  <div className="relative">
                    {!prefersReduced && (
                      <motion.span
                        aria-hidden="true"
                        animate={{
                          scale: submitting === "incident" ? [1, 1.045, 1] : [1, 1.028, 1],
                          opacity: submitting === "incident" ? [0.65, 0.15, 0.65] : [0.35, 0, 0.35],
                        }}
                        transition={{
                          duration: submitting === "incident" ? 0.9 : 2.6,
                          repeat: Infinity,
                          ease: "easeInOut",
                        }}
                        className="pointer-events-none absolute -inset-1 rounded-[16px] border-2 border-alarm/70"
                      />
                    )}
                    <AnimatePresence>
                      {incidentRippleKey > 0 && !prefersReduced && (
                        <>
                          <motion.span
                            key={`alarm-shock-1-${incidentRippleKey}`}
                            aria-hidden="true"
                            initial={{ scale: 0.96, opacity: 0.95 }}
                            animate={{ scale: 1.16, opacity: 0 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
                            className="pointer-events-none absolute -inset-1 rounded-[16px] border-2 border-alarm shadow-[0_0_26px_rgba(191,104,82,0.72)]"
                          />
                          <motion.span
                            key={`alarm-shock-2-${incidentRippleKey}`}
                            aria-hidden="true"
                            initial={{ scale: 0.98, opacity: 0.78 }}
                            animate={{ scale: 1.24, opacity: 0 }}
                            exit={{ opacity: 0 }}
                            transition={{
                              duration: 0.85,
                              delay: 0.1,
                              ease: [0.22, 1, 0.36, 1],
                            }}
                            className="pointer-events-none absolute -inset-1 rounded-[18px] border border-alarm/75 bg-alarm/10"
                          />
                        </>
                      )}
                    </AnimatePresence>
                    <motion.button
                      type="button"
                      whileTap={prefersReduced || actionsDisabled ? undefined : { scale: 0.975 }}
                      disabled={actionsDisabled}
                      onClick={() => void fireTelemetry("incident")}
                      className="relative flex min-h-[58px] w-full items-center justify-center gap-2.5 overflow-hidden rounded-[13px] bg-alarm px-4 py-3 text-[14px] font-semibold text-[#F4F5F0] shadow-[0_6px_18px_rgba(191,104,82,0.34)] transition-opacity hover:opacity-95 disabled:opacity-55"
                    >
                      <AnimatePresence>
                        {incidentRippleKey > 0 && !prefersReduced && (
                          <motion.span
                            key={`alarm-burst-${incidentRippleKey}`}
                            aria-hidden="true"
                            initial={{ scale: 0.25, opacity: 0.55 }}
                            animate={{ scale: 2.8, opacity: 0 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
                            className="pointer-events-none absolute h-20 w-20 rounded-full bg-[#f2ded9]/60"
                          />
                        )}
                      </AnimatePresence>
                      {submitting === "incident" ? (
                        <RefreshCw className="relative z-10 h-5 w-5 animate-spin" />
                      ) : (
                        <ShieldAlert className="relative z-10 h-5 w-5" />
                      )}
                      <span className="relative z-10">
                        {submitting === "incident"
                          ? "Dispatching rescue alert..."
                          : "Report Breakdown / Incident"}
                      </span>
                    </motion.button>
                  </div>

                  <p className="pt-1 text-center text-[11px] leading-relaxed text-soft-dark">
                    Sends live rider status &amp; triggers automatic rescue dispatch in{" "}
                    <Link href="/ops" className="font-semibold text-teal-text underline underline-offset-2">
                      /ops
                    </Link>
                    .
                  </p>
                </div>
              </div>
            </section>

            {/* Right Column: Live Telemetry Receipt & Rescue Stream */}
            <aside className="min-w-0 space-y-4 min-[880px]:sticky min-[880px]:top-6">
              <section className="space-y-4 rounded-[18px] border border-rule-dark bg-panel-dark p-4 shadow-[0_4px_16px_rgba(25,44,38,0.05)] sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-rule-dark bg-track-dark text-teal-text">
                      <Radio className="h-4 w-4" />
                    </span>
                    <div>
                      <h2 className="font-display text-[16px] font-semibold leading-tight text-surface">
                        Live telemetry &amp; rescue stream
                      </h2>
                      <p className="text-[11px] text-soft-dark">
                        Real-time receipts and automated rescue commands
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-track-dark px-2.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-surface">
                      {logs.length} event{logs.length === 1 ? "" : "s"}
                    </span>
                    {logs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setLogs([])}
                        className="rounded-[8px] border border-rule-dark bg-track-dark px-2.5 py-1 text-[11px] font-medium text-soft-dark transition-colors hover:border-forest hover:text-surface"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {/* Summary Stat Strip when Events Exist */}
                {logs.length > 0 && (
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="rounded-[11px] border border-ok/30 bg-ok-wash/55 px-3 py-2">
                      <p className="text-[10px] font-medium uppercase tracking-[0.04em] text-ok-text">
                        Delivered
                      </p>
                      <p className="font-display text-[20px] font-semibold tabular-nums text-surface">
                        {streamStats.delivered}
                      </p>
                    </div>
                    <div className="rounded-[11px] border border-alarm/30 bg-alarm-wash/55 px-3 py-2">
                      <p className="text-[10px] font-medium uppercase tracking-[0.04em] text-alarm-text">
                        Incidents
                      </p>
                      <p className="font-display text-[20px] font-semibold tabular-nums text-surface">
                        {streamStats.incidents}
                      </p>
                    </div>
                    <div className="rounded-[11px] border border-rule-dark bg-track-dark px-3 py-2">
                      <p className="text-[10px] font-medium uppercase tracking-[0.04em] text-soft-dark">
                        Avg latency
                      </p>
                      <p className="font-display text-[20px] font-semibold tabular-nums text-surface">
                        {streamStats.avgMs}
                        <span className="ml-0.5 text-[11px] font-normal text-soft-dark">ms</span>
                      </p>
                    </div>
                  </div>
                )}

                {logs.length === 0 ? (
                  <div className="rounded-[14px] border border-dashed border-rule-dark bg-track-dark px-5 py-10 text-center">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-rule-dark bg-panel-dark text-teal-text">
                      <Activity className="h-5 w-5" />
                    </div>
                    <p className="mt-3 font-display text-[15px] font-semibold text-surface">
                      Ready for rider events
                    </p>
                    <p className="mx-auto mt-1 max-w-sm text-[12px] leading-relaxed text-soft-dark">
                      Tap <strong className="text-surface">Mark Delivered</strong> or{" "}
                      <strong className="text-surface">Report Breakdown / Incident</strong>{" "}
                      on the rider device to stream live receipts and rescue dispatches here.
                    </p>
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1 rounded-full border border-ok/30 bg-ok-wash/60 px-2.5 py-1 font-medium text-ok-text">
                        <CheckCircle2 className="h-3 w-3" />
                        Updates SLA calibration
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full border border-alarm/30 bg-alarm-wash/60 px-2.5 py-1 font-medium text-alarm-text">
                        <ShieldAlert className="h-3 w-3" />
                        Triggers rescue reroute
                      </span>
                    </div>
                  </div>
                ) : (
                  <ul className="space-y-2.5">
                    <AnimatePresence initial={false}>
                      {logs.map((entry) => {
                        const rescueCount = entry.result?.rescue_commands.length ?? 0;
                        return (
                          <motion.li
                            key={entry.id}
                            layout={!prefersReduced}
                            initial={
                              prefersReduced
                                ? false
                                : { opacity: 0, y: -16, scale: 0.97 }
                            }
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={
                              prefersReduced
                                ? undefined
                                : { opacity: 0, scale: 0.95 }
                            }
                            transition={
                              prefersReduced
                                ? { duration: 0 }
                                : { type: "spring", stiffness: 320, damping: 26 }
                            }
                            className={cn(
                              "rounded-[13px] border p-3.5 text-[12px] shadow-xs",
                              entry.ok
                                ? entry.action === "incident"
                                  ? "border-pulse/60 bg-pulse-wash/55 text-surface"
                                  : "border-ok/40 bg-ok-wash/60 text-surface"
                                : "border-alarm/45 bg-alarm-wash text-alarm-text",
                            )}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 font-semibold">
                                {entry.ok ? (
                                  entry.action === "incident" ? (
                                    <AlertTriangle className="h-4 w-4 text-amber-text" />
                                  ) : (
                                    <CheckCircle2 className="h-4 w-4 text-ok-text" />
                                  )
                                ) : (
                                  <WifiOff className="h-4 w-4 text-alarm-text" />
                                )}
                                {entry.action === "incident"
                                  ? "Breakdown incident"
                                  : "Delivered"}{" "}
                                · #{entry.riderId} {entry.riderName}
                              </span>

                              <div className="flex items-center gap-1.5">
                                <span className="inline-flex items-center gap-1 rounded-full border border-rule-dark/70 bg-panel-dark px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-surface">
                                  <Clock className="h-2.5 w-2.5 text-teal-text" />
                                  {entry.latencyMs}ms
                                </span>
                                <span className="font-mono text-[10px] text-soft-dark tabular-nums">
                                  {entry.timestamp}
                                </span>
                              </div>
                            </div>

                            {entry.ok && entry.result && (
                              <div className="mt-2.5 space-y-2 text-[11px]">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded-full bg-panel-dark/90 px-2.5 py-0.5 font-mono text-[10px] text-surface">
                                    session {entry.result.session_id.slice(0, 10)}
                                  </span>
                                  <span className="rounded-full bg-panel-dark/90 px-2.5 py-0.5 font-medium text-surface">
                                    {entry.result.regime.replaceAll("_", " ")}
                                  </span>
                                  {rescueCount > 0 ? (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-alarm px-2.5 py-0.5 font-semibold text-[#F4F5F0]">
                                      <ShieldAlert className="h-3 w-3" />
                                      Rescue dispatched · {rescueCount} cmd
                                      {rescueCount === 1 ? "" : "s"}
                                    </span>
                                  ) : (
                                    <span className="rounded-full bg-panel-dark/80 px-2.5 py-0.5 font-medium text-soft-dark">
                                      0 rescue cmds
                                    </span>
                                  )}
                                </div>

                                {rescueCount > 0 && (
                                  <pre className="overflow-x-auto rounded-[9px] border border-pulse/40 bg-panel-dark/95 p-2.5 font-mono text-[10px] leading-relaxed text-surface">
                                    {JSON.stringify(entry.result.rescue_commands, null, 2)}
                                  </pre>
                                )}
                              </div>
                            )}

                            {!entry.ok && entry.error && (
                              <p className="mt-1.5 text-[11px] font-medium">{entry.error}</p>
                            )}
                          </motion.li>
                        );
                      })}
                    </AnimatePresence>
                  </ul>
                )}
              </section>
            </aside>
          </div>
        </div>
      </main>
    </MotionConfig>
  );
}

export default function RiderDemoPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-graphite text-[13px] text-soft-dark">
          Loading Rapid Flow Rider Demo...
        </div>
      }
    >
      <RiderDemoContent />
    </Suspense>
  );
}
