"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { LandingCapabilities } from "@/components/dashboard/LandingCapabilities";
import { LandingHeader } from "@/components/layout/LandingHeader";
import { APP_FULL_NAME, APP_NAME } from "@/constants";
import {
  FULL_PULSE_FLAGS,
  generateOrderStream,
  SinglePolicySimulator,
} from "@/services/simulation/engine";
import { SCENARIOS } from "@/services/simulation/scenarios";
import type { PolicySnapshot } from "@/services/simulation/types";

const BengaluruCity3D = dynamic(
  () =>
    import("@/three/BengaluruCity3D").then((mod) => ({
      default: mod.BengaluruCity3D,
    })),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-void text-[13px] text-soft-dark">
        Initializing 3D South-East Bengaluru city preview...
      </div>
    ),
  },
);

const OPERATIONAL_CHALLENGES = [
  {
    problem: "Delivery delays",
    resolution:
      "Synchronizes pick completion with rider arrival to eliminate idle waiting at store dispatch bays.",
  },
  {
    problem: "Fragmented dispatch",
    resolution:
      "Coordinates store routing, picking priority, and street-level rider assignments in one control loop.",
  },
  {
    problem: "Stock-outs",
    resolution:
      "Flags depleted high-velocity SKUs early and supports substitution or secondary-store fulfillment.",
  },
  {
    problem: "Rider shortages",
    resolution:
      "Balances fleet utilization across localities with controlled batching and safety break lookahead.",
  },
  {
    problem: "Uneven store workloads",
    resolution:
      "Detects over-utilized dark stores and shifts boundary demand smoothly to nearby hubs.",
  },
  {
    problem: "Disruption recovery",
    resolution:
      "Adapts route speeds, batch limits, and fulfillment paths during monsoon slowdowns and peak surges.",
  },
] as const;

function createPreviewSimulator(): SinglePolicySimulator {
  const sc = SCENARIOS["SC-01"];
  const { orders } = generateOrderStream(sc);
  const sim = new SinglePolicySimulator("pulse", sc, orders, FULL_PULSE_FLAGS);
  const ticks = Math.floor(682 / (sc.tickSec / 60)); // ~18:22 evening peak preview
  for (let i = 0; i < ticks; i++) {
    sim.stepTick();
  }
  return sim;
}

export function LandingExperienceClient() {
  const simRef = useRef<SinglePolicySimulator | null>(null);
  if (!simRef.current) {
    simRef.current = createPreviewSimulator();
  }

  const [snapshot, setSnapshot] = useState<PolicySnapshot>(() =>
    simRef.current!.getSnapshot(),
  );
  const snapshotRef = useRef<PolicySnapshot>(snapshot);
  snapshotRef.current = snapshot;

  useEffect(() => {
    const mediaReduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (mediaReduce) return;

    const timer = window.setInterval(() => {
      const sim = simRef.current;
      if (!sim) return;
      if (sim.simMin >= 740) {
        const refreshed = createPreviewSimulator();
        simRef.current = refreshed;
        const next = refreshed.getSnapshot();
        snapshotRef.current = next;
        setSnapshot(next);
      } else {
        sim.stepTick();
        const next = sim.getSnapshot();
        snapshotRef.current = next;
        setSnapshot(next);
      }
    }, 1800);

    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-graphite text-surface">
      <LandingHeader />

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-14 px-4 py-10 sm:px-6 lg:px-8 lg:py-14">
        {/* Hero Section + Authentic 3D Urban City Preview */}
        <section
          aria-labelledby="hero-heading"
          className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-10"
        >
          <div className="space-y-5 lg:col-span-5">
            <p className="inline-flex items-center gap-2 rounded-full border border-rule-dark bg-mint px-3 py-1 text-[12px] font-medium text-surface">
              <span className="h-2 w-2 rounded-full bg-pulse" />
              South-East Bengaluru · Operations platform
            </p>

            <h1
              id="hero-heading"
              className="font-display text-[clamp(30px,4.5vw,44px)] font-bold leading-[1.08] tracking-[-0.01em] text-surface"
            >
              Intelligent logistics for faster urban deliveries.
            </h1>

            <p className="max-w-[62ch] text-[15px] leading-[1.55] text-soft-dark">
              PULSE coordinates dark stores, inventory, picking queues, delivery
              riders, and customer orders within a unified operational network
              so urban teams can spot bottlenecks early and keep deliveries
              moving.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href="/ops"
                className="inline-flex h-11 items-center justify-center gap-2 rounded-[10px] bg-pulse px-5 text-[14px] font-semibold text-ink transition-colors hover:bg-pulse-deep hover:text-[#F4F5F0]"
              >
                <span>Enter operations control tower</span>
                <span aria-hidden="true">→</span>
              </Link>

              <Link
                href="/ops?tab=simulation-lab"
                className="inline-flex h-11 items-center justify-center rounded-[10px] border border-rule-dark bg-panel-dark px-4 text-[14px] font-medium text-surface transition-colors hover:bg-mint/60"
              >
                Explore simulation lab
              </Link>
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="overflow-hidden rounded-[14px] border border-rule-dark bg-panel-dark p-3 shadow-[0_1px_2px_rgba(25,44,38,0.04)]">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[13px]">
                <span className="font-display text-[15px] font-semibold text-surface">
                  Interactive 3D urban network preview
                </span>
                <span className="rounded-full bg-mint px-2.5 py-0.5 text-[12px] font-medium text-surface">
                  Simulated · drag to orbit
                </span>
              </div>
              <div className="h-[340px] w-full overflow-hidden rounded-[10px] border border-rule-dark sm:h-[400px]">
                <BengaluruCity3D
                  snapshotRef={snapshotRef}
                  snapshot={snapshot}
                  cameraPreset="overview"
                  showStores
                  showRiders
                  showDestinations
                  showRoutes
                  showLabels
                />
              </div>
            </div>
          </div>
        </section>

        {/* Problem & Solution */}
        <section
          id="challenges"
          aria-labelledby="challenges-heading"
          className="border-t border-rule-dark pt-12"
        >
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
            <div className="lg:col-span-4">
              <p className="text-[13px] font-medium text-teal-text">
                Operational challenges
              </p>
              <h2
                id="challenges-heading"
                className="mt-1 font-display text-[24px] font-semibold leading-[1.2] text-surface"
              >
                Built for hyperlocal fulfillment complexity
              </h2>
              <p className="mt-3 text-[14px] leading-relaxed text-soft-dark">
                Quick-commerce operations break down when store picking,
                inventory, and rider dispatch operate in separate silos. PULSE
                connects these decisions across every locality.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-x-8 gap-y-4 border-t border-rule-dark pt-6 sm:grid-cols-2 lg:col-span-8 lg:border-t-0 lg:pt-0">
              {OPERATIONAL_CHALLENGES.map((item) => (
                <div
                  key={item.problem}
                  className="border-b border-rule-dark pb-4"
                >
                  <h3 className="font-display text-[15px] font-semibold text-surface">
                    {item.problem}
                  </h3>
                  <p className="mt-1.5 text-[14px] leading-relaxed text-soft-dark">
                    {item.resolution}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Four Core Capabilities */}
        <LandingCapabilities />

        {/* Muted Mint Product Preview Strip */}
        <section
          aria-label="Workspace overview"
          className="rounded-[14px] border border-rule-dark bg-mint p-5 shadow-[0_1px_2px_rgba(25,44,38,0.04)] sm:p-6"
        >
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-center">
            <div className="space-y-1.5 lg:col-span-5">
              <p className="text-[13px] font-medium text-teal-text">
                Inside the platform
              </p>
              <h2 className="font-display text-[22px] font-semibold leading-[1.2] text-surface">
                Operations control tower and simulation lab
              </h2>
              <p className="text-[14px] leading-relaxed text-soft-dark">
                Monitor live dark-store workloads, trace delivery routes in 3D
                or 2D, inspect delayed rider causes, and test operational
                disruptions in a dedicated replay environment.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-7">
              <Link
                href="/ops"
                className="rounded-[12px] border border-rule-dark bg-panel-dark p-4 transition-colors hover:border-forest"
              >
                <p className="font-display text-[15px] font-semibold text-surface">
                  3D city overview
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-soft-dark">
                  Watch active dark stores, street-level riders, and priority
                  incidents across localities.
                </p>
              </Link>

              <Link
                href="/ops?tab=dark-stores"
                className="rounded-[12px] border border-rule-dark bg-panel-dark p-4 transition-colors hover:border-forest"
              >
                <p className="font-display text-[15px] font-semibold text-surface">
                  Store &amp; order views
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-soft-dark">
                  Inspect inventory health, picking queues, rider delay reasons,
                  and recovery timelines.
                </p>
              </Link>

              <Link
                href="/ops?tab=simulation-lab"
                className="rounded-[12px] border border-rule-dark bg-panel-dark p-4 transition-colors hover:border-forest"
              >
                <p className="font-display text-[15px] font-semibold text-surface">
                  Simulation lab
                </p>
                <p className="mt-1 text-[13px] leading-relaxed text-soft-dark">
                  Configure scenarios, replay 3D disruptions, and review verified
                  benchmark datasets.
                </p>
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/10 bg-forest text-sidebar-ink/80">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-[13px] sm:px-6 lg:px-8">
          <span>
            {APP_NAME} — {APP_FULL_NAME}
          </span>
          <span>Simulated urban digital twin · South-East Bengaluru</span>
        </div>
      </footer>
    </div>
  );
}
