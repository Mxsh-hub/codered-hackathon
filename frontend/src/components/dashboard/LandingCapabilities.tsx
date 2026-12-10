import type { CapabilityItem } from "@/services/mock/landingNetwork";

interface LandingCapabilitiesProps {
  capabilities: CapabilityItem[];
}

function CapabilityIcon({ id }: { id: CapabilityItem["id"] }) {
  switch (id) {
    case "route-optimization":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
          <circle cx="4.5" cy="15.5" r="2" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="15.5" cy="4.5" r="2" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M6.5 15.5H10.5C12.5 15.5 13.5 14.5 13.5 12.5V8.5C13.5 6.5 14.5 4.5 13.5 4.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case "rider-allocation":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
          <circle cx="6" cy="14" r="2.2" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="14.5" cy="14" r="2.2" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M6 14L8.8 8.5H12.5L14.5 14M10 8.5L11.5 5.5H14"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "store-sync":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
          <path
            d="M3 8.5L10 3.5L17 8.5V16.5H3V8.5Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M7.5 12.5H12.5M10 10V15"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      );
    case "exception-recovery":
      return (
        <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
          <path
            d="M10 3.2L17 15.8H3L10 3.2Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M10 8V11.3"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle cx="10" cy="13.6" r="0.8" fill="currentColor" />
        </svg>
      );
  }
}

export function LandingCapabilities({
  capabilities,
}: LandingCapabilitiesProps) {
  return (
    <section
      id="capabilities"
      aria-labelledby="capabilities-heading"
      className="border-t border-rule-dark pt-14"
    >
      <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
        {/* Left editorial column */}
        <div className="space-y-4 lg:col-span-5">
          <p className="font-mono text-[11px] uppercase tracking-wider text-amber-text">
            03 // Operational architecture
          </p>
          <h2
            id="capabilities-heading"
            className="font-display text-2xl font-semibold tracking-tight text-surface sm:text-3xl"
          >
            Synchronized decisions across dark stores, pickers, and fleet
          </h2>
          <p className="text-sm leading-relaxed text-soft-dark">
            Every 15-second rolling-horizon tick coordinates store inventory,
            pick queues, micro-batched routes, and rider fatigue guardrails as
            one coupled dispatch engine.
          </p>

          <div className="border-t border-rule-dark pt-4">
            <dl className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-dark">
                  Solver cadence
                </dt>
                <dd className="mt-1 font-display text-base font-semibold text-surface">
                  15s tick · 12.19 ms
                </dd>
              </div>
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-dark">
                  Safety envelope
                </dt>
                <dd className="mt-1 font-display text-base font-semibold text-surface">
                  ≤ 120m work · 15m rest
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {/* Right open hairline-divided capability index */}
        <div className="border-y border-rule-dark divide-y divide-rule-dark lg:col-span-7">
          {capabilities.map((item, idx) => (
            <article
              key={item.id}
              className="group flex flex-col gap-3 py-5 transition-colors hover:bg-panel-dark/50 sm:flex-row sm:items-start sm:justify-between sm:gap-6 sm:px-4"
            >
              <div className="flex items-start gap-4">
                <span className="mt-0.5 font-mono text-xs text-muted-dark">
                  0{idx + 1}
                </span>
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-rule-dark bg-panel-dark text-pulse">
                  <CapabilityIcon id={item.id} />
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-surface">
                    {item.title}
                  </h3>
                  <p className="mt-1.5 max-w-xl text-xs leading-relaxed text-soft-dark sm:text-[13px]">
                    {item.description}
                  </p>
                </div>
              </div>

              <span className="shrink-0 self-start rounded-[4px] border border-rule-dark bg-track-dark px-2.5 py-1 font-mono text-[11px] text-soft-dark">
                {item.statusTag}
              </span>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
