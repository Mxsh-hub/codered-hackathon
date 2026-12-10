import type { HealthTone, NavItem } from "@/types";

export const APP_NAME = "PULSE";
export const APP_FULL_NAME =
  "Predictive Unified Logistics & Synchronized Execution";

export const OPS_NAV_ITEMS: NavItem[] = [
  {
    id: "overview",
    label: "Overview",
    description: "Unified control tower snapshot",
  },
  {
    id: "live-operations",
    label: "Live operations",
    description: "Dispatch schematic & route lanes",
  },
  {
    id: "orders",
    label: "Orders",
    description: "Fulfillment pipeline & queues",
  },
  {
    id: "riders",
    label: "Riders",
    description: "Fleet assignments & progress",
  },
  {
    id: "dark-stores",
    label: "Dark stores",
    description: "Micro-fulfillment node capacity",
  },
  {
    id: "alerts",
    label: "Alerts",
    description: "Exception & SLA escalations",
    badge: "3",
  },
  {
    id: "simulation-lab",
    label: "Simulation lab",
    description: "Scenario modeling workspace",
  },
  {
    id: "settings",
    label: "Settings",
    description: "Control tower UI preferences",
  },
];

// Dark-native translucent semantic badges for Architectural Telemetry surfaces.
export const TELEMETRY_TONE_BADGE: Record<HealthTone, string> = {
  healthy: "border-ok/35 bg-ok-wash text-ok-text",
  warning: "border-pulse/35 bg-pulse-wash text-amber-text",
  critical: "border-alarm/35 bg-alarm-wash text-alarm-text",
  neutral: "border-base/35 bg-base-wash text-soft-dark",
};

// Preserved daylight chip classes for /ops components until Stage 3.
export const TONE_BADGE_CLASSES: Record<HealthTone, string> = {
  healthy: "border-ok/30 bg-[#D8EDE2] text-[#2E7D5B]",
  warning: "border-pulse-deep/30 bg-[#FBEFD0] text-[#B87A00]",
  critical: "border-alarm/30 bg-[#F8DDD6] text-[#D2452B]",
  neutral: "border-base/30 bg-[#E1E7EA] text-[#12202B]",
};

export const TONE_DOT_CLASSES: Record<HealthTone, string> = {
  healthy: "bg-ok",
  warning: "bg-pulse",
  critical: "bg-alarm",
  neutral: "bg-base",
};
