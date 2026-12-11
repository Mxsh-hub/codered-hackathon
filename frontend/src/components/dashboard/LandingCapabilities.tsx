import { Compass, Route, ShieldAlert, SlidersHorizontal } from "lucide-react";

const CORE_CAPABILITIES = [
  {
    id: "store-selection",
    title: "Intelligent store selection",
    description:
      "Routes incoming orders to the dark store with available inventory, balanced picking queues, and fast road access.",
    Icon: Compass,
  },
  {
    id: "rider-allocation",
    title: "Dynamic rider allocation and routing",
    description:
      "Coordinates rider assignments and street-level micro-batches while enforcing continuous work-time and speed limits.",
    Icon: Route,
  },
  {
    id: "exception-recovery",
    title: "Operational exception recovery",
    description:
      "Detects SKU stock-outs, rain slowdowns, and store bottlenecks early to trigger substitutions and store failovers.",
    Icon: ShieldAlert,
  },
  {
    id: "simulation-analysis",
    title: "Simulation and performance analysis",
    description:
      "Tests demand surges, monsoon weather, and constrained fleets inside a deterministic urban twin before deployment.",
    Icon: SlidersHorizontal,
  },
] as const;

export function LandingCapabilities() {
  return (
    <section
      id="capabilities"
      aria-labelledby="capabilities-heading"
      className="border-t border-rule-dark pt-12"
    >
      <div className="mb-6 max-w-2xl">
        <p className="text-[13px] font-medium text-teal-text">
          Core capabilities
        </p>
        <h2
          id="capabilities-heading"
          className="mt-1 font-display text-[24px] font-semibold leading-[1.2] text-surface"
        >
          Unified coordination from shelf pick to doorstep handover
        </h2>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {CORE_CAPABILITIES.map(({ id, title, description, Icon }) => (
          <article
            key={id}
            className="rounded-[6px] border border-rule-dark bg-panel-dark p-4"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-[6px] border border-rule-dark bg-track-dark text-amber-text">
              <Icon className="h-4 w-4" aria-hidden="true" />
            </div>
            <h3 className="mt-3.5 font-display text-[15px] font-semibold text-surface">
              {title}
            </h3>
            <p className="mt-1.5 text-[14px] leading-relaxed text-soft-dark">
              {description}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
