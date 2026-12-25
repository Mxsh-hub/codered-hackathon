export function SimulationLabPreview() {
  return (
    <section
      aria-label="Simulation lab workspace"
      className="rounded-[6px] border border-rule-dark bg-panel-dark p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-[15px] font-semibold text-surface">
              Simulation lab
            </h2>
            <span className="rounded-full bg-base-wash px-2.5 py-0.5 text-[11px] font-medium text-ink">
              Reserved workspace · Backend engine not connected
            </span>
          </div>
          <p className="mt-1 text-xs text-soft-dark">
            Planned interface for deterministic scenario runs (SC-01, SC-02,
            SC-03) and obstacle playback. Interactive FastAPI simulation
            controls are not connected in this frontend-only build.
          </p>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-[6px] border border-rule-dark bg-graphite p-4">
          <span className="rounded-full bg-rain-wash px-2.5 py-0.5 text-[11px] font-medium text-rain">
            SC-01 · Seed 2026
          </span>
          <h3 className="mt-2.5 font-display text-sm font-semibold text-surface">
            Evening surge + monsoon + DS-1 stock-out
          </h3>
          <p className="mt-1.5 text-xs leading-relaxed text-soft-dark">
            3,596 orders across 5 South-East Bengaluru stores with 16.0 km/h
            rain speed cap and 35% SKU depletion at DS-1 Koramangala (10.10m avg vs 23.54m Baseline).
          </p>
        </div>

        <div className="rounded-[6px] border border-rule-dark bg-graphite p-4">
          <span className="rounded-full bg-pulse-wash px-2.5 py-0.5 text-[11px] font-medium text-pulse-deep">
            SC-02 · Seed 2027
          </span>
          <h3 className="mt-2.5 font-display text-sm font-semibold text-surface">
            Dry peak + DS-1 stock-out
          </h3>
          <p className="mt-1.5 text-xs leading-relaxed text-soft-dark">
            3,575 orders testing dry peak picker congestion and instant swap /
            failover recovery (8.60 min avg vs 9.10 min Baseline).
          </p>
        </div>

        <div className="rounded-[6px] border border-rule-dark bg-graphite p-4">
          <span className="rounded-full bg-alarm-wash px-2.5 py-0.5 text-[11px] font-medium text-alarm">
            SC-03 · Seed 2028
          </span>
          <h3 className="mt-2.5 font-display text-sm font-semibold text-surface">
            Extreme surge + 110m rain + 70m stock-out
          </h3>
          <p className="mt-1.5 text-xs leading-relaxed text-soft-dark">
            4,139 orders stress-testing extreme storm endurance and rider
            fairness guardrails (14.45 min avg vs 32.61 min Baseline).
          </p>
        </div>
      </div>
    </section>
  );
}
