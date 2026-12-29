import type { HealthTone, NavItem } from "@/types";

export const APP_NAME = "Rapid Flow";
export const APP_FULL_NAME =
  "Predictive Unified Logistics & Synchronized Execution";

export const OPS_NAV_ITEMS: NavItem[] = [
  {
    id: "overview",
    label: "Overview",
    description: "Street map & priority incidents",
    group: "OPERATIONS",
  },
  {
    id: "street-map",
    label: "Street Map",
    description: "OpenFreeMap streets with live operations overlays",
    group: "OPERATIONS",
  },
  {
    id: "city-map",
    label: "Live Map",
    description: "Simulated 3D city and top-down view",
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
    id: "engine-xray",
    label: "Engine X-Ray",
    description: "Rider assignments, store choices, safety and demand",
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
