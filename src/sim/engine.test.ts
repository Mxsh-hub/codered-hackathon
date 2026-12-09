import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DualSimulationController,
  generateOrderStream,
  runLatencyStressTest,
  runReproducibleBenchmark,
} from './engine';
import { SCENARIOS } from './scenarios';

test('deterministic reproducibility: identical seed yields identical stream hash and KPIs', () => {
  const genA = generateOrderStream(SCENARIOS['SC-01']);
  const genB = generateOrderStream(SCENARIOS['SC-01']);

  assert.equal(genA.streamHash, genB.streamHash);
  assert.equal(genA.orders.length, genB.orders.length);
  assert.ok(genA.orders.length >= 2800, `Expected thousands of orders/day, got ${genA.orders.length}`);

  const ctrl1 = new DualSimulationController('SC-01');
  const ctrl2 = new DualSimulationController('SC-01');
  ctrl1.jumpToMinute(740);
  ctrl2.jumpToMinute(740);

  const s1 = ctrl1.getSnapshot();
  const s2 = ctrl2.getSnapshot();
  assert.equal(s1.pulse.kpis.avgDeliveryMin, s2.pulse.kpis.avgDeliveryMin);
  assert.equal(s1.pulse.kpis.withinSlaPct, s2.pulse.kpis.withinSlaPct);
  assert.equal(s1.baseline.kpis.avgDeliveryMin, s2.baseline.kpis.avgDeliveryMin);
});

test('SC-01 challenge targets: PULSE beats Baseline on delivery time, SLA, cost, ETA MAE, and 100% safety', () => {
  const report = runReproducibleBenchmark('SC-01');
  const { baseline, pulse } = report;

  const delivReductionPct = ((baseline.avgDeliveryMin - pulse.avgDeliveryMin) / baseline.avgDeliveryMin) * 100;
  const slaRelativeGainPct = ((pulse.withinSlaPct - baseline.withinSlaPct) / Math.max(1, baseline.withinSlaPct)) * 100;

  console.log('SC-01 Verified Metrics:', {
    totalOrders: report.totalOrders,
    baselineAvgMin: baseline.avgDeliveryMin,
    pulseAvgMin: pulse.avgDeliveryMin,
    delivReductionPct: Number(delivReductionPct.toFixed(1)),
    baselineSlaPct: baseline.withinSlaPct,
    pulseSlaPct: pulse.withinSlaPct,
    slaRelativeGainPct: Number(slaRelativeGainPct.toFixed(1)),
    baselineCost: baseline.costPerOrderInr,
    pulseCost: pulse.costPerOrderInr,
    pulseEtaMae: pulse.etaMaeMin,
    baselineCancels: baseline.cancelledStockout,
    pulseCancels: pulse.cancelledStockout,
    pulseMaxConsec: pulse.maxConsecWorkMin,
    pulseSafety: pulse.safetyCompliant,
    stress550Ms: report.stressTest550Ms,
  });

  // Target 1: >= 15% lower avg delivery time OR >= 20% relative SLA gain, without increasing cost per order
  assert.ok(
    delivReductionPct >= 15 || slaRelativeGainPct >= 20,
    `Expected >=15% delivery reduction (${delivReductionPct.toFixed(1)}%) or >=20% SLA gain (${slaRelativeGainPct.toFixed(1)}%)`,
  );
  assert.ok(
    pulse.costPerOrderInr <= baseline.costPerOrderInr,
    `PULSE cost (₹${pulse.costPerOrderInr}) must be <= Baseline (₹${baseline.costPerOrderInr})`,
  );

  // Target 2: Fast decisions (< 2000ms at 550+ orders) & ETA MAE < 2.0 min
  assert.ok(report.stressTest550Ms < 2000, `Expected <2000ms latency, got ${report.stressTest550Ms}ms`);
  assert.ok(pulse.etaMaeMin < 2.0, `Expected ETA MAE < 2.0 min, got ${pulse.etaMaeMin} min`);

  // Target 3 & 4: Zero stock-out cancellations and 100% safety compliance
  assert.equal(pulse.cancelledStockout, 0, 'PULSE must recover 100% of DS-1 stock-out orders');
  assert.ok(baseline.cancelledStockout > 0, 'Baseline should experience DS-1 stock-out cancellations');
  assert.equal(pulse.safetyCompliant, true, 'PULSE must obey 100% speed and mandatory break safety limits');
  assert.ok(pulse.maxConsecWorkMin <= 120.0, `Max continuous riding ${pulse.maxConsecWorkMin} exceeded 120 min`);
  assert.ok(pulse.maxSpeedDryKmh <= 28.0);
  assert.ok(pulse.maxSpeedRainKmh <= 18.0);
});

test('550 concurrent order latency stress test completes well under 2000ms', () => {
  const ms = runLatencyStressTest(550);
  assert.ok(ms < 2000, `Latency stress test took ${ms}ms (limit 2000ms)`);
});

test('customer order prototype injection computes decomposed ETA and inserts live order', () => {
  const ctrl = new DualSimulationController('SC-01');
  ctrl.jumpToMinute(710); // 18:50 -> Rain + DS-1 Stockout active

  const eta = ctrl.pulseSim.estimateCustomerETA(
    { x: -0.95, z: -0.05 },
    4,
    true,
    true,
    true,
    ctrl.overrides,
  );
  assert.equal(eta.stockoutDetected, true);
  assert.equal(eta.substitutionAvailable, true);
  assert.equal(eta.flexNudgeAvailable, true);
  assert.ok(eta.totalMin > 4 && eta.highMin > eta.lowMin);

  const injected = ctrl.pulseSim.injectCustomerOrder({
    pos: { x: -0.95, z: -0.05 },
    label: 'Koramangala 4th Block',
    itemCount: 4,
    basketValueInr: 420,
    skuNames: ['Amul Taaza Toned Milk', 'Licious Classic Brown Eggs'],
    hasHighVelSku: true,
    acceptSubstitution: true,
    acceptFlexSlot: true,
    isGatedSociety: true,
    overrides: ctrl.overrides,
  });

  assert.equal(injected.wasSubstituted, true);
  assert.equal(injected.wasFlexNudged, true);
  assert.equal(injected.isCustomerInjected, true);
  assert.ok(ctrl.pulseSim.activeOrders.some((o) => o.id === injected.id));
});
