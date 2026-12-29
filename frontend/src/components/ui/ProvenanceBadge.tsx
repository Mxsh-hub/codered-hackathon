import { FileUp, FlaskConical, Radio } from "lucide-react";
import { cn } from "@/lib";
import { getProvenanceMeta, type DataProvenance } from "@/lib/provenance";

export interface ProvenanceBadgeProps {
  provenance: DataProvenance;
  compact?: boolean;
  showIcon?: boolean;
  className?: string;
}

const PROVENANCE_ICONS = {
  synthetic_twin: FlaskConical,
  byo_replay: FileUp,
  live_production: Radio,
} as const;

export function ProvenanceBadge({
  provenance,
  compact = false,
  showIcon = true,
  className,
}: ProvenanceBadgeProps) {
  const meta = getProvenanceMeta(provenance);
  const Icon = PROVENANCE_ICONS[provenance];
  const displayLabel = compact ? meta.shortLabel : meta.label;

  return (
    <span
      role="note"
      title={meta.description}
      aria-label={`Data provenance: ${meta.label}. ${meta.description}`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-tight tracking-[0.01em]",
        meta.badgeClass,
        className,
      )}
    >
      {showIcon ? (
        <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      ) : (
        <span
          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", meta.dotClass)}
          aria-hidden="true"
        />
      )}
      <span>{displayLabel}</span>
    </span>
  );
}
