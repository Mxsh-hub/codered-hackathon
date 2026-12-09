import { CheckCircle2, Download, Play, ShieldCheck, Zap } from 'lucide-react';
import { SCENARIOS, scenarioToYaml } from '../sim/scenarios';
import type { BenchmarkReport, HourlyBucket, ScenarioId } from '../sim/types';

interface EvidenceViewProps {
  report: BenchmarkReport;
  scenarioId: ScenarioId;
  isRunning: boolean;
  onRunBenchmark: (id: ScenarioId) => void;
  onRunStressTest: () => void;
}

function HourlyComparisonChart({
  baselineHourly,
  pulseHourly,
}: {
  baselineHourly: HourlyBucket[];
  pulseHourly: HourlyBucket[];
}) {
  const width = 760;
  const height = 230;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxY = Math.max(
    25,
    ...baselineHourly.map((b) => b.avgDeliveryMin),
    ...pulseHourly.map((p) => p.avgDeliveryMin),
  );
  const yMaxCeil = Math.ceil(maxY / 10) * 10;

  const xForIdx = (i: number) =>
    padL + (i / Math.max(1, baselineHourly.length - 1)) * plotW;
  const yForVal = (v: number) => padT + plotH - (v / yMaxCeil) * plotH;

  const buildPath = (arr: HourlyBucket[]) =>
    arr
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${xForIdx(i).toFixed(1)} ${yForVal(pt.avgDeliveryMin).toFixed(1)}`)
      .join(' ');

  const rainStartIdx = baselineHourly.findIndex((b) => b.isRainHour);
  const rainEndIdx = [...baselineHourly].reverse().findIndex((b) => b.isRainHour);
  const hasRain = rainStartIdx >= 0;
  const lastRainIdx = hasRain ? baselineHourly.length - 1 - rainEndIdx : -1;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-auto w-full"
      role="img"
      aria-label="Hourly average delivery time comparison between Baseline and PULSE"
    >
      {/* Shaded Rain Disruption Band */}
      {hasRain && (
        <rect
          x={xForIdx(Math.max(0, rainStartIdx - 0.3))}
          y={padT}
          width={Math.max(28, xForIdx(Math.min(baselineHourly.length - 1, lastRainIdx + 0.5)) - xForIdx(Math.max(0, rainStartIdx - 0.3)))}
          height={plotH}
          fill="rgba(56, 189, 248, 0.10)"
        />
      )}

      {/* Horizontal gridlines */}
      {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
        const val = yMaxCeil * frac;
        const y = yForVal(val);
        return (
          <g key={frac}>
            <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#1e293b" strokeWidth="1" />
            <text
              x={padL - 8}
              y={y + 4}
              textAnchor="end"
              fill="#64748b"
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {Math.round(val)}m
            </text>
          </g>
        );
      })}

      {/* 10-min SLA reference line */}
      <line
        x1={padL}
        y1={yForVal(10)}
        x2={width - padR}
        y2={yForVal(10)}
        stroke="#10b981"
        strokeWidth="1"
        strokeDasharray="4 4"
        opacity="0.65"
      />
      <text
        x={width - padR - 4}
        y={yForVal(10) - 5}
        textAnchor="end"
        fill="#10b981"
        fontSize="10"
        fontFamily="JetBrains Mono, monospace"
      >
        10m SLA
      </text>

      {/* Baseline Line */}
      <path d={buildPath(baselineHourly)} fill="none" stroke="#f43f5e" strokeWidth="2.2" />
      {/* PULSE Line */}
      <path d={buildPath(pulseHourly)} fill="none" stroke="#38bdf8" strokeWidth="2.6" />

      {/* X Axis Hour Ticks */}
      {baselineHourly.map((b, i) =>
        i % 2 === 0 ? (
          <text
            key={b.hour}
            x={xForIdx(i)}
            y={height - 8}
            textAnchor="middle"
            fill="#64748b"
            fontSize="10"
            fontFamily="JetBrains Mono, monospace"
          >
            {b.label}
          </text>
        ) : null,
      )}
    </svg>
  );
}

export function EvidenceView({
  report,
  scenarioId,
  isRunning,
  onRunBenchmark,
  onRunStressTest,
}: EvidenceViewProps) {
  const { baseline, pulse, ablations, scenario, streamHash, stressTest550Ms } = report;

  const delivDropPct =
    baseline.avgDeliveryMin > 0
      ? ((baseline.avgDeliveryMin - pulse.avgDeliveryMin) / baseline.avgDeliveryMin) * 100
      : 0;
  const slaRelGainPct =
    baseline.withinSlaPct > 0
      ? ((pulse.withinSlaPct - baseline.withinSlaPct) / baseline.withinSlaPct) * 100
      : 0;
  const costDeltaPct =
    baseline.costPerOrderInr > 0
      ? ((pulse.costPerOrderInr - baseline.costPerOrderInr) / baseline.costPerOrderInr) * 100
      : 0;

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pulse-benchmark-${scenario.id.toLowerCase()}-seed-${scenario.seed}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const criteria = [
    {
      title: 'Measurable Delivery Gain',
      target: '>= 15% lower avg delivery OR >= 20% higher on-time SLA without raising cost/order',
      actual: `-${delivDropPct.toFixed(1)}% delivery time · +${slaRelGainPct.toFixed(1)}% rel. SLA · ${costDeltaPct.toFixed(1)}% cost`,
      passed: (delivDropPct >= 15 || slaRelGainPct >= 20) && pulse.costPerOrderInr <= baseline.costPerOrderInr,
    },
    {
      title: 'Fast, Accurate Decisions',
      target: '< 2,000 ms dispatch at 550+ concurrent orders · ETA MAE < 2.0 min · Deterministic',
      actual: `${stressTest550Ms.toFixed(1)} ms at 550 orders · ${pulse.etaMaeMin.toFixed(2)} min ETA MAE`,
      passed: stressTest550Ms < 2000 && pulse.etaMaeMin < 2.0,
    },
    {
      title: 'Operational Value & Stock Recovery',
      target: 'Quantify ₹/order & OPRH, improve utilization & recover stock-outs',
      actual: `₹${pulse.costPerOrderInr.toFixed(2)}/ord · ${pulse.ordersPerRiderHour.toFixed(2)} OPRH · ${pulse.cancelledStockout} cancels (vs ${baseline.cancelledStockout})`,
      passed: pulse.costPerOrderInr <= baseline.costPerOrderInr && pulse.cancelledStockout === 0,
    },
    {
      title: 'Safe & Fair Operations',
      target: '100% speed caps (28/18 km/h), <= 120m continuous riding, mandatory 15m rests',
      actual: `Max ${pulse.maxConsecWorkMin.toFixed(1)}m riding · ${pulse.mandatoryBreaksEnforced} breaks · Gini ${pulse.giniFairness.toFixed(3)}`,
      passed: pulse.safetyCompliant,
    },
  ];

  return (
    <div className="mx-auto max-w-[1280px] space-y-8 px-6 py-8">
      {/* Header & Scenario Controls */}
      <div className="flex flex-wrap items-end justify-between gap-6 border-b border-slate-800 pb-6">
        <div className="max-w-2xl">
          <div className="text-xs font-medium text-sky-400">
            Deterministic A/B Evaluation · Seed {scenario.seed} · {report.totalOrders.toLocaleString()} Orders
          </div>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-50">
            Reproducible Evidence &amp; Causal Ablation Suite
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            {scenario.description}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center rounded-md border border-slate-800 bg-[#0d1421] p-1">
            {(Object.keys(SCENARIOS) as ScenarioId[]).map((id) => (
              <button
                key={id}
                type="button"
                disabled={isRunning}
                onClick={() => onRunBenchmark(id)}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  scenarioId === id
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {id}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={isRunning}
            onClick={() => onRunBenchmark(scenarioId)}
            className="flex items-center gap-1.5 rounded-md bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isRunning ? 'Running...' : 'Re-Run Scenario'}</span>
          </button>

          <button
            type="button"
            onClick={exportJson}
            className="flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#111927] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-slate-500 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export JSON</span>
          </button>
        </div>
      </div>

      {/* 4 Evaluation Success Criteria Strip */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {criteria.map((c) => (
          <div
            key={c.title}
            className="rounded-lg border border-slate-800 bg-[#101827] p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-slate-100">{c.title}</h2>
              <span
                className={`flex items-center gap-1 font-mono text-xs font-semibold ${
                  c.passed ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                {c.passed ? 'PASS' : 'CHECK'}
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{c.target}</p>
            <div className="mt-3 border-t border-slate-800/80 pt-2.5 font-mono text-xs text-slate-200 tabular-nums">
              {c.actual}
            </div>
          </div>
        ))}
      </div>

      {/* Main Side-by-Side KPI Scorecard + Hourly Delivery Chart */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Side-by-Side Scorecard Table */}
        <section className="rounded-lg border border-slate-800 bg-[#101827] p-5 lg:col-span-7">
          <div className="flex items-baseline justify-between border-b border-slate-800 pb-3">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Side-by-Side Scorecard: Baseline vs PULSE
            </h2>
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              Identical Stream · {report.totalOrders} orders
            </span>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-medium">Operational Metric</th>
                  <th className="px-3 py-2 text-right font-medium">Baseline 1:1</th>
                  <th className="px-3 py-2 text-right font-medium text-sky-300">PULSE Engine</th>
                  <th className="py-2 pl-3 text-right font-medium">Delta</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Average Delivery Time</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">{baseline.avgDeliveryMin.toFixed(2)} min</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">{pulse.avgDeliveryMin.toFixed(2)} min</td>
                  <td className="py-2.5 pl-3 text-right font-semibold text-emerald-400">-{delivDropPct.toFixed(1)}%</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">P90 Tail Delivery Time</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">{baseline.p90DeliveryMin.toFixed(2)} min</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">{pulse.p90DeliveryMin.toFixed(2)} min</td>
                  <td className="py-2.5 pl-3 text-right text-emerald-400">
                    -{(((baseline.p90DeliveryMin - pulse.p90DeliveryMin) / Math.max(0.1, baseline.p90DeliveryMin)) * 100).toFixed(1)}%
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Within-SLA On-Time Rate</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">{baseline.withinSlaPct.toFixed(2)}%</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">{pulse.withinSlaPct.toFixed(2)}%</td>
                  <td className="py-2.5 pl-3 text-right font-semibold text-emerald-400">+{slaRelGainPct.toFixed(1)}% rel</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Strict &le;10-Min Delivery Rate</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">{baseline.strict10MinPct.toFixed(2)}%</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">{pulse.strict10MinPct.toFixed(2)}%</td>
                  <td className="py-2.5 pl-3 text-right text-emerald-400">
                    +{(pulse.strict10MinPct - baseline.strict10MinPct).toFixed(1)} pp
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Evening Peak Avg (18:00–21:00)</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">{baseline.peakAvgDeliveryMin.toFixed(2)} min</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">{pulse.peakAvgDeliveryMin.toFixed(2)} min</td>
                  <td className="py-2.5 pl-3 text-right text-emerald-400">
                    -{(((baseline.peakAvgDeliveryMin - pulse.peakAvgDeliveryMin) / Math.max(0.1, baseline.peakAvgDeliveryMin)) * 100).toFixed(1)}%
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Monsoon Rain Avg / Rain SLA</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">
                    {baseline.rainAvgDeliveryMin > 0
                      ? `${baseline.rainAvgDeliveryMin.toFixed(1)}m / ${baseline.rainSlaPct.toFixed(1)}%`
                      : 'Dry scenario'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">
                    {pulse.rainAvgDeliveryMin > 0
                      ? `${pulse.rainAvgDeliveryMin.toFixed(1)}m / ${pulse.rainSlaPct.toFixed(1)}%`
                      : 'Dry scenario'}
                  </td>
                  <td className="py-2.5 pl-3 text-right text-emerald-400">
                    {baseline.rainAvgDeliveryMin > 0
                      ? `-${(((baseline.rainAvgDeliveryMin - pulse.rainAvgDeliveryMin) / baseline.rainAvgDeliveryMin) * 100).toFixed(0)}% time`
                      : '--'}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Stock-Out Cancellations</td>
                  <td className="px-3 py-2.5 text-right text-rose-400">{baseline.cancelledStockout} lost</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-emerald-400">{pulse.cancelledStockout} lost</td>
                  <td className="py-2.5 pl-3 text-right text-emerald-400">
                    {pulse.substitutedCount} swaps · {pulse.failoverCount} reroutes
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Cost Per Completed Order</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">₹{baseline.costPerOrderInr.toFixed(2)}</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">₹{pulse.costPerOrderInr.toFixed(2)}</td>
                  <td className="py-2.5 pl-3 text-right font-semibold text-emerald-400">{costDeltaPct.toFixed(1)}%</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Travel Distance / Order</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">{baseline.kmPerOrder.toFixed(2)} km</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">{pulse.kmPerOrder.toFixed(2)} km</td>
                  <td className="py-2.5 pl-3 text-right text-emerald-400">
                    -{(((baseline.kmPerOrder - pulse.kmPerOrder) / Math.max(0.1, baseline.kmPerOrder)) * 100).toFixed(1)}%
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Customer Checkout ETA MAE</td>
                  <td className="px-3 py-2.5 text-right text-rose-400">{baseline.etaMaeMin.toFixed(2)} min</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-emerald-400">{pulse.etaMaeMin.toFixed(2)} min</td>
                  <td className="py-2.5 pl-3 text-right text-emerald-400">
                    -{(((baseline.etaMaeMin - pulse.etaMaeMin) / Math.max(0.1, baseline.etaMaeMin)) * 100).toFixed(0)}% error
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-sans text-slate-200">Workload Fairness (Gini)</td>
                  <td className="px-3 py-2.5 text-right text-slate-300">{baseline.giniFairness.toFixed(3)}</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-100">{pulse.giniFairness.toFixed(3)}</td>
                  <td className="py-2.5 pl-3 text-right text-emerald-400">Lower = Fairer</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Hourly Chart & Latency Stress Test */}
        <div className="flex flex-col gap-6 lg:col-span-5">
          <section className="rounded-lg border border-slate-800 bg-[#101827] p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Hourly Delivery Time Profile
              </h2>
              <div className="flex items-center gap-3 text-[11px] text-slate-400">
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-xs bg-rose-500" />
                  Baseline
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-xs bg-sky-400" />
                  PULSE
                </span>
              </div>
            </div>
            <div className="mt-4">
              <HourlyComparisonChart
                baselineHourly={baseline.hourly}
                pulseHourly={pulse.hourly}
              />
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Shaded band indicates the Monsoon Rain window. Baseline crosses queueing instability (&rho; &gt; 1), while PULSE micro-batching maintains bounded delivery times.
            </p>
          </section>

          {/* 550-Order Stress Test & Reproducibility Fingerprint */}
          <section className="rounded-lg border border-slate-800 bg-[#101827] p-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  550-Order Concurrency Stress Benchmark
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Rolling-horizon solver wall-clock cap: &lt; 2,000 ms
                </p>
              </div>
              <button
                type="button"
                onClick={onRunStressTest}
                className="flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0d1421] px-3 py-1.5 text-xs font-medium text-sky-300 hover:border-sky-500/60"
              >
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Re-Test 550</span>
              </button>
            </div>
            <div className="mt-4 flex items-baseline justify-between border-t border-slate-800/80 pt-3 font-mono tabular-nums">
              <div>
                <span className="text-2xl font-semibold text-emerald-400">
                  {stressTest550Ms.toFixed(1)} ms
                </span>
                <span className="ml-2 text-xs text-slate-400">
                  ({Math.max(1, Math.round(2000 / Math.max(1, stressTest550Ms)))}x faster than 2s cap)
                </span>
              </div>
              <div className="text-xs text-slate-400">
                Tick P99: {pulse.p99DecisionMs.toFixed(2)} ms
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Causal Ablation Matrix */}
      <section className="rounded-lg border border-slate-800 bg-[#101827] p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Causal Ablation Proof: Why the Improvement Occurs
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Each PULSE subsystem disabled individually on the exact same {scenario.id} order stream to isolate causal impact.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500">{streamHash}</span>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2 pr-4 font-medium">Variant</th>
                <th className="px-3 py-2 text-right font-medium">Avg Delivery</th>
                <th className="px-3 py-2 text-right font-medium">Rain Avg</th>
                <th className="px-3 py-2 text-right font-medium">Within-SLA</th>
                <th className="px-3 py-2 text-right font-medium">Cancels</th>
                <th className="px-3 py-2 text-right font-medium">km / Ord</th>
                <th className="px-3 py-2 text-right font-medium">Cost / Ord</th>
                <th className="py-2 pl-3 text-right font-medium">ETA MAE</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
              {ablations.map((row, idx) => (
                <tr key={row.id} className={idx === 0 ? 'bg-sky-500/5' : ''}>
                  <td className="py-2.5 pr-4 font-sans">
                    <div className={`font-medium ${idx === 0 ? 'text-sky-300' : 'text-slate-200'}`}>
                      {row.label}
                    </div>
                    <div className="text-[11px] text-slate-500">{row.description}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-100">
                    {row.kpis.avgDeliveryMin.toFixed(2)}m
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-300">
                    {row.kpis.rainAvgDeliveryMin > 0 ? `${row.kpis.rainAvgDeliveryMin.toFixed(2)}m` : '--'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-100">
                    {row.kpis.withinSlaPct.toFixed(1)}%
                  </td>
                  <td
                    className={`px-3 py-2.5 text-right ${
                      row.kpis.cancelledStockout > 0 ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    {row.kpis.cancelledStockout}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-300">
                    {row.kpis.kmPerOrder.toFixed(2)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-200">
                    ₹{row.kpis.costPerOrderInr.toFixed(2)}
                  </td>
                  <td className="py-2.5 pl-3 text-right text-slate-200">
                    {row.kpis.etaMaeMin.toFixed(2)}m
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Reproducible Scenario YAML Spec */}
      <section className="rounded-lg border border-slate-800 bg-[#101827] p-5">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Reproducible Scenario Specification ({scenario.id})
            </h2>
          </div>
          <span className="font-mono text-xs text-slate-400">
            Deterministic Seed: {scenario.seed}
          </span>
        </div>
        <pre className="mt-3 overflow-x-auto rounded-md bg-[#090f1a] p-4 font-mono text-xs leading-relaxed text-slate-300">
          {scenarioToYaml(scenario)}
        </pre>
      </section>
    </div>
  );
}
