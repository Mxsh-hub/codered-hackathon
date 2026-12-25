import type { HealthTone, NavItem } from "@/types";

export const APP_NAME = "Rapid Flow";
export const APP_FULL_NAME =
  "Predictive Unified Logistics & Synchronized Execution";

export const OPS_NAV_ITEMS: NavItem[] = [
  {
    id: "overview",
    label: "Overview",
    description: "3D city status & priority incidents",
    group: "OPERATIONS",
  },
  {
    id: "live-operations",
    label: "Live Map",
    description: "Geographical route & entity investigation",
    group: "OPERATIONS",
  },
  {
    id: "orders",
    label: "Orders",
    description: "Fulfillment pipeline, delays & customer demo",
    group: "OPERATIONS",
  },
  {
    id: "riders",
    label: "Riders",
    description: "Fleet management & delay explanations",
    group: "OPERATIONS",
  },
  {
    id: "dark-stores",
    label: "Dark Stores",
    description: "Locality fulfillment & inventory health",
    group: "OPERATIONS",
  },
  {
    id: "alerts",
    label: "Alerts & Recovery",
    description: "Explainable incidents & decision timelines",
    group: "INTELLIGENCE",
  },
  {
    id: "engine-xray",
    label: "Engine X-Ray",
    description: "Live solver, router, safety & Hawkes trace",
    group: "INTELLIGENCE",
  },
  {
    id: "simulation-lab",
    label: "Simulation Lab",
    description: "Scenario playback, results & benchmarks",
    group: "INTELLIGENCE",
  },
  {
    id: "settings",
    label: "Settings",
    description: "Control tower workspace preferences",
    group: "PREFERENCES",
  },
];

export const TELEMETRY_TONE_BADGE: Record<HealthTone, string> = {
  healthy: "border-transparent bg-ok-wash text-ok-text",
  warning: "border-transparent bg-pulse-wash text-amber-text",
  critical: "border-transparent bg-alarm-wash text-alarm-text",
  neutral: "border-transparent bg-base-wash text-soft-dark",
};

export const TONE_BADGE_CLASSES: Record<HealthTone, string> =
  TELEMETRY_TONE_BADGE;

export const TONE_DOT_CLASSES: Record<HealthTone, string> = {
  healthy: "bg-ok",
  warning: "bg-pulse",
  critical: "bg-alarm",
  neutral: "bg-base",
};
