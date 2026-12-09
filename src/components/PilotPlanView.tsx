import { CheckCircle2, ShieldCheck } from 'lucide-react';
import type { BenchmarkReport } from '../sim/types';

interface PilotPlanViewProps {
  report: BenchmarkReport;
}

const PILOT_PHASES = [
  {
    phase: '01. Shadow Mode & Calibration',
    weeks: 'Weeks 1–3',
    scope: '3-store Bengaluru cluster (Koramangala–HSR–BTM), read-only WMS & GPS mirror',
    actions:
      'Calibrate OSM travel multipliers, society gate handover priors, and online EWMA residual tracking against live dark-store order telemetry.',
    gate: 'Shadow ETA MAE < 1.5 min and P99 solver latency < 500 ms with zero operational risk.',
  },
  {
    phase: '02. Dark-Store Picking & Transparent ETA',
    weeks: 'Weeks 4–6',
    scope: '50% checkout ETA A/B test + Slack-guided batch-cohesive picking in 1 pilot store',
    actions:
      'Deploy decomposed conformal ETAs to customer checkout and transition picker handheld queues from FIFO to Minimum-Slack + spatial cohesion.',
    gate: 'Zero increase in wrong-item pick rate; checkout conversion holds steady or improves with honest rain ETAs.',
  },
  {
    phase: '03. Switchback Live Dispatch Pilot',
    weeks: 'Weeks 7–10',
    scope: 'Full PULSE micro-batching, JIT lookahead, and hysteresis store routing across 3 stores',
    actions:
      'Run 2-hour time-cluster switchback experiments (Baseline vs PULSE) stratified by peak/off-peak and weather, with a one-click revert kill switch.',
    gate: '>= +15% peak/rain SLA improvement, <= Baseline cost per order, 100% break and speed compliance.',
  },
  {
    phase: '04. Disruption Validation & City Scale-Up',
    weeks: 'Weeks 11–12',
    scope: 'Activate flexible slot nudges & smart stock-out substitutions citywide',
    actions:
      'Validate monsoon demand-shaving elasticity, audit rider hourly earnings uplift (+10% via batch bonuses), and confirm < 1% thermal/damage complaints.',
    gate: 'Sign-off on unit economics (-5% to -13% cost/order) and rider wellness audit for full Bengaluru rollout.',
  },
];

export function PilotPlanView({ report }: PilotPlanViewProps) {
  const { baseline, pulse, scenario } = report;

  const costRows = [
    {
      label: 'Rider Fixed Shift Guarantee (₹110/hr)',
      base: baseline.costBreakdown.riderShiftInr,
      pulse: pulse.costBreakdown.riderShiftInr,
    },
    {
      label: 'Active EV / Fuel Running Cost (₹4.5/km)',
      base: baseline.costBreakdown.fuelKmInr,
      pulse: pulse.costBreakdown.fuelKmInr,
    },
    {
      label: 'Multi-Drop Batch Rider Bonus (₹12/extra stop)',
      base: baseline.costBreakdown.batchBonusInr,
      pulse: pulse.costBreakdown.batchBonusInr,
    },
    {
      label: 'Dark-Store Picking & Packing Labor',
      base: baseline.costBreakdown.pickingLaborInr,
      pulse: pulse.costBreakdown.pickingLaborInr,
    },
    {
      label: 'Customer Flexible-Slot Credits (₹10/nudge)',
      base: baseline.costBreakdown.nudgeCreditInr,
      pulse: pulse.costBreakdown.nudgeCreditInr,
    },
    {
      label: 'Stock-Out Cancellation Margin Loss (₹45/lost)',
      base: baseline.costBreakdown.cancellationLossInr,
      pulse: pulse.costBreakdown.cancellationLossInr,
    },
  ];

  const savingsPerOrder = baseline.costPerOrderInr - pulse.costPerOrderInr;
  const annualizedClusterSavingsInr = Math.max(0, savingsPerOrder * report.totalOrders * 365);

  return (
    <div className="mx-auto max-w-[1280px] space-y-8 px-6 py-8">
      {/* Header */}
      <div className="border-b border-slate-800 pb-6">
        <div className="text-xs font-medium text-sky-400">
          Operational Value, Safety Governance &amp; Deployment · Calibrated on {scenario.id}
        </div>
        <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-50">
          Unit Economics, Rider Safety Audit &amp; 12-Week Pilot Plan
        </h1>
        <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-slate-400">
          Quantified rupee-level cost per order, enforced rider workload and speed limits, and a low-risk switchback deployment plan for Indian metro dark-store clusters.
        </p>
      </div>

      {/* Top Economics & Safety Summary Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Unit Economics Breakdown */}
        <section className="rounded-lg border border-slate-800 bg-[#101827] p-5 lg:col-span-7">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-800 pb-3">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Cost Per Completed Order Breakdown (INR)
            </h2>
            <span className="font-mono text-xs text-emerald-400 tabular-nums">
              Saves ₹{savingsPerOrder.toFixed(2)}/order · ₹{(annualizedClusterSavingsInr / 100000).toFixed(1)}L/yr per 5-store cluster
            </span>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-medium">Cost Component</th>
                  <th className="px-3 py-2 text-right font-medium">Baseline</th>
                  <th className="px-3 py-2 text-right font-medium text-sky-300">PULSE</th>
                  <th className="py-2 pl-3 text-right font-medium">Delta</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
                {costRows.map((row) => {
                  const delta = row.pulse - row.base;
                  return (
                    <tr key={row.label}>
                      <td className="py-2.5 pr-3 font-sans text-slate-200">{row.label}</td>
                      <td className="px-3 py-2.5 text-right text-slate-300">₹{row.base.toFixed(2)}</td>
                      <td className="px-3 py-2.5 text-right text-slate-100">₹{row.pulse.toFixed(2)}</td>
                      <td
                        className={`py-2.5 pl-3 text-right ${
                          delta <= 0 ? 'text-emerald-400' : 'text-amber-300'
                        }`}
                      >
                        {delta > 0 ? '+' : ''}₹{delta.toFixed(2)}
                      </td>
                    </tr>
                  );
                })}
                <tr className="border-t border-slate-700 bg-[#0d1421] font-semibold">
                  <td className="py-3 pr-3 font-sans text-slate-50">Total Cost Per Completed Order</td>
                  <td className="px-3 py-3 text-right text-slate-200">
                    ₹{baseline.costPerOrderInr.toFixed(2)}
                  </td>
                  <td className="px-3 py-3 text-right text-sky-300">
                    ₹{pulse.costPerOrderInr.toFixed(2)}
                  </td>
                  <td className="py-3 pl-3 text-right text-emerald-400">
                    {savingsPerOrder >= 0 ? '-' : '+'}₹{Math.abs(savingsPerOrder).toFixed(2)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Rider Safety, Welfare & Fairness Audit */}
        <section className="flex flex-col justify-between rounded-lg border border-slate-800 bg-[#101827] p-5 lg:col-span-5">
          <div>
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Automated Rider Safety &amp; Fairness Audit
                </h2>
              </div>
              <span className="font-mono text-xs font-semibold text-emerald-400">
                {pulse.safetyCompliant ? '100% COMPLIANT' : 'REVIEW'}
              </span>
            </div>

            <div className="mt-4 space-y-3.5 text-xs">
              <div className="flex items-center justify-between border-b border-slate-800/70 pb-2.5">
                <div>
                  <div className="font-medium text-slate-200">Dry Urban Speed Ceiling</div>
                  <div className="text-[11px] text-slate-500">Hard physics clamp &le; 28.0 km/h</div>
                </div>
                <div className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                  {pulse.maxSpeedDryKmh.toFixed(1)} km/h
                </div>
              </div>

              <div className="flex items-center justify-between border-b border-slate-800/70 pb-2.5">
                <div>
                  <div className="font-medium text-slate-200">Monsoon Rain Speed Ceiling</div>
                  <div className="text-[11px] text-slate-500">Auto-clamped &le; 18.0 km/h during rain</div>
                </div>
                <div className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                  {pulse.maxSpeedRainKmh > 0 ? `${pulse.maxSpeedRainKmh.toFixed(1)} km/h` : 'Dry Run'}
                </div>
              </div>

              <div className="flex items-center justify-between border-b border-slate-800/70 pb-2.5">
                <div>
                  <div className="font-medium text-slate-200">Max Continuous Riding Streak</div>
                  <div className="text-[11px] text-slate-500">Mandatory 15m paid rest before 120m</div>
                </div>
                <div className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                  {pulse.maxConsecWorkMin.toFixed(1)} / 120.0 m
                </div>
              </div>

              <div className="flex items-center justify-between border-b border-slate-800/70 pb-2.5">
                <div>
                  <div className="font-medium text-slate-200">Paid Rest Breaks Enforced</div>
                  <div className="text-[11px] text-slate-500">Zero override allowed by dispatch solver</div>
                </div>
                <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                  {pulse.mandatoryBreaksEnforced} breaks
                </div>
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-slate-200">Fleet Workload Gini &amp; Productivity</div>
                  <div className="text-[11px] text-slate-500">
                    Quadratic fairness equalizer vs Baseline ({baseline.giniFairness.toFixed(3)})
                  </div>
                </div>
                <div className="font-mono text-sm font-semibold text-sky-300 tabular-nums">
                  Gini {pulse.giniFairness.toFixed(3)} · {pulse.ordersPerRiderHour.toFixed(2)} OPRH
                </div>
              </div>
            </div>
          </div>

          <div className="mt-5 border-t border-slate-800 pt-3 text-[11px] leading-relaxed text-slate-400">
            Batch size is automatically capped at K=2 during rain (K=3 dry), lifting rain trip density to{' '}
            <span className="font-mono text-slate-200 tabular-nums">{pulse.rainAvgBatchSize.toFixed(2)}x</span>{' '}
            without unsafe speeds or rider fatigue.
          </div>
        </section>
      </div>

      {/* 12-Week Phased Bengaluru Pilot Roadmap */}
      <section className="space-y-4">
        <div className="flex items-baseline justify-between">
          <h2 className="font-display text-lg font-semibold text-slate-100">
            12-Week Phased Production Pilot Roadmap
          </h2>
          <span className="text-xs text-slate-400">
            Target Cluster: Koramangala · HSR Layout · BTM Layout
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {PILOT_PHASES.map((p) => (
            <article
              key={p.phase}
              className="flex flex-col justify-between rounded-lg border border-slate-800 bg-[#101827] p-5"
            >
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="font-display text-base font-semibold text-slate-100">
                    {p.phase}
                  </h3>
                  <span className="font-mono text-xs font-medium text-sky-400 whitespace-nowrap shrink-0">
                    {p.weeks}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-400">{p.scope}</div>
                <p className="mt-3 text-xs leading-relaxed text-slate-300">{p.actions}</p>
              </div>

              <div className="mt-4 flex items-start gap-2 border-t border-slate-800/80 pt-3 text-xs text-emerald-300">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  <strong className="font-medium text-slate-200">Go/No-Go Gate:</strong> {p.gate}
                </span>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
