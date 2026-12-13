import { TONE_BADGE_CLASSES, TONE_DOT_CLASSES } from "@/constants";
import { cn } from "@/lib";
import type { KpiMetric } from "@/types";

interface KpiCardsGridProps {
  metrics: KpiMetric[];
}

function KpiMetricIcon({ id }: { id: string }) {
  switch (id) {
    case "total-orders":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
          <path d="M4 5.5L10 2.5L16 5.5V14.5L10 17.5L4 14.5V5.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M4 5.5L10 8.5L16 5.5M10 8.5V17.5" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      );
    case "active-riders":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
          <circle cx="5.5" cy="14" r="2.3" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="14.5" cy="14" r="2.3" stroke="currentColor" strokeWidth="1.5" />
          <path d="M5.5 14L8.5 8.5H12.5L14.5 14M10 8.5L11.5 5.5H14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "completed-deliveries":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
          <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.5" />
          <path d="M7 10.2L9.2 12.4L13.5 7.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
          <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10 6.2V10.3L12.7 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
  }
}

export function KpiCardsGrid({ metrics }: KpiCardsGridProps) {
  return (
    <section aria-label="Operational shift snapshot metrics">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map((metric) => (
          <article
            key={metric.id}
            className="flex flex-col justify-between rounded-[6px] border border-rule-dark bg-panel-dark p-4 transition-colors hover:border-soft-dark/50"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[13px] font-medium text-soft-dark">
                  {metric.label}
                </p>
                <p className="mt-2 font-display text-[28px] font-semibold leading-none tracking-tight text-surface">
                  {metric.value}
                </p>
              </div>

              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border border-rule-dark bg-track-dark text-pulse">
                <KpiMetricIcon id={metric.id} />
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between gap-2 border-t border-rule-dark pt-3">
              <span className="inline-flex items-center gap-1.5 text-xs text-soft-dark">
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    TONE_DOT_CLASSES[metric.tone],
                  )}
                />
                {metric.sublabel}
              </span>

              <span
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                  TONE_BADGE_CLASSES[metric.tone],
                )}
              >
                {metric.deltaLabel}
              </span>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
