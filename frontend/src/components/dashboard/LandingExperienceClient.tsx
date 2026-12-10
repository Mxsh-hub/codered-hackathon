"use client";

import Link from "next/link";
import { useState } from "react";
import { LandingCapabilities } from "@/components/dashboard/LandingCapabilities";
import { LandingHeader } from "@/components/layout/LandingHeader";
import { SimulatedLogisticsNetwork } from "@/components/maps/SimulatedLogisticsNetwork";
import { APP_FULL_NAME, APP_NAME } from "@/constants";
import { cn } from "@/lib";
import {
  DISRUPTION_RECOVERY_NARRATIVE,
  LANDING_SCENARIOS,
  PULSE_CAPABILITIES,
  VERIFIED_SC01_BENCHMARKS,
  type LandingScenarioId,
} from "@/services/mock/landingNetwork";

export function LandingExperienceClient() {
  const [scenarioId, setScenarioId] = useState<LandingScenarioId>("pulse");

  const activeScenario =
    LANDING_SCENARIOS.find((item) => item.id === scenarioId) ??
    LANDING_SCENARIOS[1];

  return (
    <div className="telemetry-backdrop flex min-h-screen flex-col text-surface">
      <LandingHeader />

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-16 px-4 py-10 sm:px-6 lg:px-8 lg:py-14">
        {/* Asymmetric Editorial Hero */}
        <section
          aria-labelledby="hero-heading"
          className="grid grid-cols-1 gap-8 border-b border-rule-dark pb-10 lg:grid-cols-12 lg:items-end"
        >
          <div className="space-y-5 lg:col-span-7">
            <div className="inline-flex items-center gap-2.5 font-mono text-[11px] uppercase tracking-wider text-soft-dark">
              <span className="h-2 w-2 rounded-full bg-pulse" />
              <span>
                SE-BLR // 5 dark stores // ~66 riders // 3,229 daily orders
                (SC-01)
              </span>
            </div>

            <h1
              id="hero-heading"
              className="font-display text-4xl font-bold leading-[1.04] tracking-tight text-surface sm:text-5xl lg:text-[3.35rem]"
            >
              A smarter way to orchestrate urban deliveries.
            </h1>

            <p className="max-w-2xl text-sm leading-relaxed text-soft-dark sm:text-base">
              PULSE connects dark stores, delivery partners and customer orders
              through an intelligent operational network, optimizing logistics
              with predictive insights and synchronized decision-making.
            </p>
          </div>

          <div className="flex flex-col gap-5 lg:col-span-5 lg:pl-6">
            {/* Unboxed hairline telemetry strip */}
            <dl className="grid grid-cols-3 divide-x divide-rule-dark border-y border-rule-dark py-3.5">
              <div className="pr-3">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-dark">
                  SC-01 Avg
                </dt>
                <dd className="mt-1 font-display text-xl font-semibold text-surface">
                  9.57 min
                </dd>
                <dd className="text-[11px] text-ok-text">-52.2% vs base</dd>
              </div>
              <div className="px-3">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-dark">
                  Within SLA
                </dt>
                <dd className="mt-1 font-display text-xl font-semibold text-surface">
                  78.48%
                </dd>
                <dd className="text-[11px] text-ok-text">+43.8% rel</dd>
              </div>
              <div className="pl-3">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-dark">
                  Stock-out loss
                </dt>
                <dd className="mt-1 font-display text-xl font-semibold text-surface">
                  0 cancels
                </dd>
                <dd className="text-[11px] text-soft-dark">vs 41 Baseline</dd>
              </div>
            </dl>

            <div className="flex flex-wrap items-center gap-3">
              <Link
                href="/ops"
                className="inline-flex h-11 items-center justify-center gap-2.5 rounded-[4px] bg-pulse px-5 text-sm font-semibold text-void transition-colors hover:bg-amber-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pulse"
              >
                <span>Enter operations control tower</span>
                <span aria-hidden="true">→</span>
              </Link>

              <a
                href="#benchmarks"
                className="inline-flex h-11 items-center justify-center rounded-[4px] border border-rule-dark bg-panel-dark px-4 text-sm font-medium text-soft-dark transition-colors hover:border-soft-dark hover:text-surface"
              >
                SC-01 evidence ↓
              </a>
            </div>
          </div>
        </section>

        {/* Central Interactive Network + Integrated Scenario Console */}
        <section
          id="network-stage"
          aria-label="Interactive South-East Bengaluru logistics network"
          className="grid grid-cols-1 gap-5 xl:grid-cols-12"
        >
          <div className="xl:col-span-8">
            <SimulatedLogisticsNetwork
              scenarioId={scenarioId}
              onSelectScenario={setScenarioId}
            />
          </div>

          <aside className="relative flex flex-col justify-between rounded-[4px] border border-rule-dark bg-panel-dark p-5 xl:col-span-4">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 right-0 h-2.5 w-2.5 border-t border-r border-pulse/60"
            />

            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark pb-3.5">
                <span className="font-mono text-[11px] uppercase tracking-wider text-muted-dark">
                  Scenario {activeScenario.stepNumber} {"//"} 03
                </span>
                <span
                  className={cn(
                    "rounded-[4px] border px-2.5 py-0.5 font-mono text-[11px]",
                    scenarioId === "pulse"
                      ? "border-pulse/40 bg-pulse-wash text-amber-text"
                      : scenarioId === "disruption"
                        ? "border-rain/40 bg-rain-wash text-[#79C7D4]"
                        : "border-base/40 bg-base-wash text-soft-dark",
                  )}
                >
                  {activeScenario.badgeText}
                </span>
              </div>

              <div>
                <h2 className="font-display text-xl font-semibold leading-snug text-surface">
                  {activeScenario.title}
                </h2>
                <p className="mt-2.5 text-sm leading-relaxed text-soft-dark">
                  {activeScenario.summary}
                </p>
              </div>

              {/* Hairline-divided SC-01 outcome rows */}
              <div className="divide-y divide-rule-dark border-y border-rule-dark">
                <div className="flex items-center justify-between py-2.5 text-xs">
                  <span className="text-soft-dark">Delivery time (SC-01)</span>
                  <span className="font-display text-sm font-semibold text-surface">
                    {activeScenario.avgDeliveryLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5 text-xs">
                  <span className="text-soft-dark">Within-SLA rate</span>
                  <span
                    className={cn(
                      "font-medium",
                      scenarioId === "baseline"
                        ? "text-soft-dark"
                        : "text-ok-text",
                    )}
                  >
                    {activeScenario.slaRateLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2.5 text-xs">
                  <span className="text-soft-dark">Stock-out impact</span>
                  <span
                    className={cn(
                      "font-medium",
                      scenarioId === "baseline"
                        ? "text-alarm-text"
                        : "text-ok-text",
                    )}
                  >
                    {activeScenario.cancellationsLabel}
                  </span>
                </div>
              </div>

              {/* Scenario switcher buttons */}
              <div className="space-y-1.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-muted-dark">
                  Select dispatch regime
                </p>
                {LANDING_SCENARIOS.map((item) => {
                  const active = item.id === scenarioId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setScenarioId(item.id)}
                      className={cn(
                        "flex w-full items-center justify-between rounded-[4px] border px-3 py-2 text-left text-xs transition-colors",
                        active
                          ? "border-pulse/60 bg-track-dark font-semibold text-surface"
                          : "border-rule-dark bg-void/50 text-soft-dark hover:border-soft-dark/60 hover:text-surface",
                      )}
                    >
                      <span>
                        <span className="mr-2 font-mono text-[11px] text-amber-text">
                          {item.stepNumber}
                        </span>
                        {item.tabLabel}
                      </span>
                      <span aria-hidden="true">→</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-6 border-t border-rule-dark pt-4">
              <Link
                href="/ops"
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-[4px] border border-pulse/60 bg-pulse-wash px-4 text-sm font-semibold text-amber-text transition-colors hover:bg-pulse hover:text-void"
              >
                <span>Open live control tower view</span>
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </aside>
        </section>

        {/* Asymmetric Verified SC-01 Benchmark Ledger + Stepped Disruption Timeline */}
        <section
          id="benchmarks"
          aria-labelledby="benchmarks-heading"
          className="space-y-12 border-t border-rule-dark pt-14"
        >
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
            {/* Left Anchor Column */}
            <div className="space-y-5 lg:col-span-4">
              <div className="inline-flex items-center gap-2 rounded-[4px] border border-ok/35 bg-ok-wash px-2.5 py-1 font-mono text-[11px] text-ok-text">
                VERIFIED BENCHMARK // SC-01 · SEED 2026
              </div>

              <h2
                id="benchmarks-heading"
                className="font-display text-2xl font-semibold tracking-tight text-surface sm:text-3xl"
              >
                Same seed, same day, two ways of dispatching
              </h2>

              <p className="text-sm leading-relaxed text-soft-dark">
                Identical-seed deterministic evaluation across 3,229 orders and
                5 South-East Bengaluru dark stores comparing{" "}
                <code className="rounded bg-panel-dark px-1.5 py-0.5 font-mono text-xs text-surface">
                  BaselinePolicy
                </code>{" "}
                against PULSE.
              </p>

              {/* Hero ratio readout */}
              <div className="border-t border-rule-dark pt-5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-muted-dark">
                  Headline delivery reduction
                </p>
                <div className="mt-2 flex items-baseline gap-3">
                  <span className="font-display text-5xl font-bold leading-none text-surface">
                    9.57
                  </span>
                  <span className="text-sm text-soft-dark">
                    min PULSE vs 20.00 min Baseline
                  </span>
                </div>
                <div className="mt-4 flex items-center gap-5 text-xs text-soft-dark">
                  <span className="inline-flex items-center gap-2">
                    <span className="h-2 w-4 rounded-full bg-pulse" />
                    PULSE (verified)
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span className="h-2 w-4 rounded-full bg-base" />
                    Baseline (verified)
                  </span>
                </div>
              </div>
            </div>

            {/* Right Open Hairline Comparison Ledger */}
            <div className="border-y border-rule-dark divide-y divide-rule-dark lg:col-span-8">
              {VERIFIED_SC01_BENCHMARKS.map((metric) => (
                <article
                  key={metric.id}
                  className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-12 sm:items-center sm:gap-4"
                >
                  <div className="sm:col-span-5">
                    <p className="text-sm font-medium text-surface">
                      {metric.label}
                    </p>
                    <p className="mt-0.5 text-xs text-soft-dark">
                      Baseline: {metric.baselineValue}
                    </p>
                  </div>

                  <div className="flex items-baseline justify-between gap-3 sm:col-span-3 sm:justify-start">
                    <span className="font-display text-2xl font-semibold leading-none text-surface">
                      {metric.pulseValue}
                    </span>
                    <span className="rounded-[4px] border border-ok/35 bg-ok-wash px-2 py-0.5 font-mono text-[11px] text-ok-text">
                      {metric.deltaLabel}
                    </span>
                  </div>

                  <div
                    className="space-y-1.5 sm:col-span-4"
                    aria-hidden="true"
                  >
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                      <div
                        style={{ width: `${metric.pulseBarPercent}%` }}
                        className="h-full rounded-full bg-pulse transition-[width] duration-500 ease-out"
                      />
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                      <div
                        style={{ width: `${metric.baselineBarPercent}%` }}
                        className="h-full rounded-full bg-base transition-[width] duration-500 ease-out"
                      />
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>

          {/* Stepped Horizontal Disruption & Recovery Sequence */}
          <div className="rounded-[4px] border border-rule-dark bg-panel-dark">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule-dark px-5 py-4">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-wider text-[#79C7D4]">
                  {DISRUPTION_RECOVERY_NARRATIVE.scenarioRef}
                </p>
                <h3 className="mt-1 font-display text-lg font-semibold text-surface">
                  {DISRUPTION_RECOVERY_NARRATIVE.problemTitle}
                </h3>
              </div>

              <button
                type="button"
                onClick={() => {
                  setScenarioId("disruption");
                  document
                    .getElementById("network-stage")
                    ?.scrollIntoView({ behavior: "smooth" });
                }}
                className="h-9 rounded-[4px] border border-rain/50 bg-rain-wash px-3.5 text-xs font-semibold text-[#79C7D4] transition-colors hover:bg-rain hover:text-void"
              >
                Inspect Stage 03 on map ↑
              </button>
            </div>

            <div className="grid grid-cols-1 divide-y divide-rule-dark md:grid-cols-2 md:divide-y-0 lg:grid-cols-4 lg:divide-x">
              <div className="p-5">
                <div className="mb-3 h-0.5 w-10 bg-alarm" />
                <span className="font-mono text-[11px] text-alarm-text">
                  01 // DISRUPTION TRIGGER
                </span>
                <p className="mt-2 text-xs leading-relaxed text-soft-dark">
                  {DISRUPTION_RECOVERY_NARRATIVE.problemDetail}
                </p>
              </div>

              <div className="p-5">
                <div className="mb-3 h-0.5 w-10 bg-base" />
                <span className="font-mono text-[11px] text-soft-dark">
                  02 // BASELINE IMPACT
                </span>
                <p className="mt-2 text-xs leading-relaxed text-soft-dark">
                  {DISRUPTION_RECOVERY_NARRATIVE.affectedImpact}
                </p>
              </div>

              <div className="p-5">
                <div className="mb-3 h-0.5 w-10 bg-pulse" />
                <span className="font-mono text-[11px] text-amber-text">
                  03 // PULSE RECOVERY
                </span>
                <p className="mt-2 text-xs leading-relaxed text-soft-dark">
                  {DISRUPTION_RECOVERY_NARRATIVE.recoveryAction}
                </p>
              </div>

              <div className="p-5">
                <div className="mb-3 h-0.5 w-10 bg-ok" />
                <span className="font-mono text-[11px] text-ok-text">
                  04 // VERIFIED OUTCOME
                </span>
                <p className="mt-2 text-xs leading-relaxed text-soft-dark">
                  {DISRUPTION_RECOVERY_NARRATIVE.verifiedBenefit}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Editorial Capabilities Index */}
        <LandingCapabilities capabilities={PULSE_CAPABILITIES} />

        {/* Closing Control Tower Entry Deck */}
        <section
          aria-label="Operations control tower entry"
          className="relative rounded-[4px] border border-rule-dark bg-panel-dark px-6 py-8 sm:px-8"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 h-3 w-3 border-b border-l border-pulse/60"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 h-3 w-3 border-t border-r border-pulse/60"
          />

          <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
            <div className="max-w-2xl space-y-1.5">
              <p className="font-mono text-[11px] uppercase tracking-wider text-amber-text">
                04 // OPERATIONS WORKSPACE
              </p>
              <h2 className="font-display text-xl font-semibold tracking-tight text-surface sm:text-2xl">
                Inspect dark-store capacity, order queues, and rider progress
              </h2>
              <p className="text-sm leading-relaxed text-soft-dark">
                Enter the {APP_NAME} Operations Control Tower to inspect the
                5-store South-East Bengaluru dispatch schematic, active order
                pipeline, fleet progress, and incident alerts.
              </p>
            </div>

            <Link
              href="/ops"
              className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-[4px] bg-pulse px-5 text-sm font-semibold text-void transition-colors hover:bg-amber-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pulse"
            >
              <span>Enter operations control tower</span>
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-rule-dark bg-void">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-5 text-xs text-soft-dark sm:px-6 lg:px-8">
          <span>
            {APP_NAME} — {APP_FULL_NAME}
          </span>
          <span className="font-mono text-[11px] text-muted-dark">
            Simulated network schematic · Verified SC-01 benchmarks · Backend
            telemetry not connected
          </span>
        </div>
      </footer>
    </div>
  );
}
