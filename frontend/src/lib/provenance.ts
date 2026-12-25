export type DataProvenance =
  | "synthetic_twin"
  | "byo_replay"
  | "live_production";

export type ProvenanceTone = "ok" | "rain" | "pulse" | "base";

export interface ProvenanceMeta {
  id: DataProvenance;
  label: string;
  shortLabel: string;
  tone: ProvenanceTone;
  description: string;
  badgeClass: string;
  dotClass: string;
}

export const PROVENANCE_TONE_CLASSES: Record<
  ProvenanceTone,
  { badge: string; dot: string }
> = {
  ok: {
    badge: "border-ok/40 bg-ok-wash text-ok-text",
    dot: "bg-ok",
  },
  rain: {
    badge: "border-rain/40 bg-rain-wash text-teal-text",
    dot: "bg-rain",
  },
  pulse: {
    badge: "border-pulse/45 bg-pulse-wash text-amber-text",
    dot: "bg-pulse",
  },
  base: {
    badge: "border-rule-dark bg-base-wash text-soft-dark",
    dot: "bg-base",
  },
};

export const DATA_PROVENANCE_META: Record<DataProvenance, ProvenanceMeta> = {
  synthetic_twin: {
    id: "synthetic_twin",
    label: "Synthetic Twin Benchmark",
    shortLabel: "Synthetic Twin",
    tone: "pulse",
    description:
      "Simulated South-East Bengaluru digital twin benchmark data for controlled A/B comparison, not live production telemetry.",
    badgeClass: PROVENANCE_TONE_CLASSES.pulse.badge,
    dotClass: PROVENANCE_TONE_CLASSES.pulse.dot,
  },
  byo_replay: {
    id: "byo_replay",
    label: "Uploaded BYO Replay",
    shortLabel: "BYO Replay",
    tone: "rain",
    description:
      "Replayed from an uploaded Bring-Your-Own CSV or JSON order log. Metrics reflect historical dataset playback.",
    badgeClass: PROVENANCE_TONE_CLASSES.rain.badge,
    dotClass: PROVENANCE_TONE_CLASSES.rain.dot,
  },
  live_production: {
    id: "live_production",
    label: "Live Production",
    shortLabel: "Live Production",
    tone: "ok",
    description:
      "Connected to the live backend runtime in LIVE mode. Telemetry reflects real-time production execution.",
    badgeClass: PROVENANCE_TONE_CLASSES.ok.badge,
    dotClass: PROVENANCE_TONE_CLASSES.ok.dot,
  },
};

export const DATA_PROVENANCE_LIST: readonly ProvenanceMeta[] = [
  DATA_PROVENANCE_META.synthetic_twin,
  DATA_PROVENANCE_META.byo_replay,
  DATA_PROVENANCE_META.live_production,
];

export function getProvenanceMeta(provenance: DataProvenance): ProvenanceMeta {
  return DATA_PROVENANCE_META[provenance];
}

export function resolveRuntimeProvenance(opts: {
  connectionMode: string;
  runtimeMode: string;
  isByoReplay?: boolean;
}): DataProvenance {
  if (opts.isByoReplay) {
    return "byo_replay";
  }
  if (opts.connectionMode === "backend" && opts.runtimeMode === "LIVE") {
    return "live_production";
  }
  return "synthetic_twin";
}
