import type { DarkStoreConfig, ScenarioConfig, ScenarioId, SKUItem } from './types';

/**
 * 5 Realistic Dark Stores across South-East Bengaluru (~6 km x 6 km zone).
 * Coordinates in km relative to cluster center (Koramangala/HSR boundary).
 */
export const BENGALURU_DARK_STORES: DarkStoreConfig[] = [
  {
    id: 0,
    code: 'DS-1',
    name: 'Koramangala 4th Block',
    zone: 'Koramangala',
    pos: { x: -0.65, z: -0.35 },
    pickersNormal: 7,
    pickersPeak: 11,
    demandWeight: 0.28,
    gatedSocietyShare: 0.42,
  },
  {
    id: 1,
    code: 'DS-2',
    name: 'HSR Layout Sector 2',
    zone: 'HSR Layout',
    pos: { x: 0.75, z: 0.95 },
    pickersNormal: 6,
    pickersPeak: 10,
    demandWeight: 0.22,
    gatedSocietyShare: 0.55,
  },
  {
    id: 2,
    code: 'DS-3',
    name: 'Indiranagar 100ft Rd',
    zone: 'Indiranagar',
    pos: { x: 0.85, z: -1.65 },
    pickersNormal: 6,
    pickersPeak: 9,
    demandWeight: 0.18,
    gatedSocietyShare: 0.35,
  },
  {
    id: 3,
    code: 'DS-4',
    name: 'BTM Layout 2nd Stage',
    zone: 'BTM Layout',
    pos: { x: -1.65, z: 1.15 },
    pickersNormal: 5,
    pickersPeak: 8,
    demandWeight: 0.16,
    gatedSocietyShare: 0.38,
  },
  {
    id: 4,
    code: 'DS-5',
    name: 'Bellandur Sarjapur Rd',
    zone: 'Bellandur',
    pos: { x: 2.05, z: 0.35 },
    pickersNormal: 6,
    pickersPeak: 9,
    demandWeight: 0.16,
    gatedSocietyShare: 0.72,
  },
];

export const SCENARIOS: Record<ScenarioId, ScenarioConfig> = {
  'SC-01': {
    id: 'SC-01',
    name: 'Bengaluru Full Day: Evening Surge + Monsoon Rain + DS-1 Stock-Out',
    shortLabel: 'SC-01 Monsoon + Stock-Out',
    description:
      '16-hour operating day (07:00–23:00) featuring morning & evening peaks, 90-minute Monsoon Rain (16 km/h cap, +32% demand, -14.3% fleet drop), and 60-minute DS-1 Koramangala A-SKU stock-out.',
    seed: 2026,
    durationMin: 960,
    startHour: 7,
    tickSec: 15,
    roadDetourFactor: 1.32,
    demandScale: 1.0,
    maxSpeedDryKmh: 28.0,
    maxSpeedRainKmh: 18.0,
    maxConsecWorkMin: 120.0,
    mandatoryBreakMin: 15.0,
    maxBatchDry: 3,
    maxBatchRain: 2,
    disruptions: [
      {
        type: 'monsoon_rain_and_fleet_drop',
        startMin: 690, // 18:30
        endMin: 780, // 20:00
        demandMultiplier: 1.32,
        speedCapKmh: 16.0,
        fleetDropoutPct: 14.3,
      },
      {
        type: 'store_sku_stockout',
        storeId: 0, // DS-1 Koramangala
        startMin: 705, // 18:45
        endMin: 765, // 19:45
        affectedOrderShare: 0.35,
      },
    ],
  },
  'SC-02': {
    id: 'SC-02',
    name: 'High-Demand Dry Peak + DS-1 Stock-Out',
    shortLabel: 'SC-02 Dry Peak + Stock-Out',
    description:
      'High-volume dry Bengaluru weekday with intense evening peak and 60-minute DS-1 Koramangala stock-out to isolate picking, batching, and stock-out recovery gains.',
    seed: 2027,
    durationMin: 960,
    startHour: 7,
    tickSec: 15,
    roadDetourFactor: 1.32,
    demandScale: 1.02,
    maxSpeedDryKmh: 28.0,
    maxSpeedRainKmh: 18.0,
    maxConsecWorkMin: 120.0,
    mandatoryBreakMin: 15.0,
    maxBatchDry: 3,
    maxBatchRain: 2,
    disruptions: [
      {
        type: 'store_sku_stockout',
        storeId: 0,
        startMin: 705,
        endMin: 765,
        affectedOrderShare: 0.32,
      },
    ],
  },
  'SC-03': {
    id: 'SC-03',
    name: 'Extreme Monsoon Burst + Extended Stock-Out',
    shortLabel: 'SC-03 Extreme Storm',
    description:
      'Stress scenario with +8% citywide demand, 110-minute heavy monsoon downpour (-16% fleet availability), and 70-minute Koramangala essential SKU stock-out.',
    seed: 2028,
    durationMin: 960,
    startHour: 7,
    tickSec: 15,
    roadDetourFactor: 1.32,
    demandScale: 1.08,
    maxSpeedDryKmh: 28.0,
    maxSpeedRainKmh: 18.0,
    maxConsecWorkMin: 120.0,
    mandatoryBreakMin: 15.0,
    maxBatchDry: 3,
    maxBatchRain: 2,
    disruptions: [
      {
        type: 'monsoon_rain_and_fleet_drop',
        startMin: 680, // 18:20
        endMin: 790, // 20:10
        demandMultiplier: 1.36,
        speedCapKmh: 15.5,
        fleetDropoutPct: 16.0,
      },
      {
        type: 'store_sku_stockout',
        storeId: 0,
        startMin: 695, // 18:35
        endMin: 765, // 19:45
        affectedOrderShare: 0.38,
      },
    ],
  },
};

export const SKU_CATALOG: SKUItem[] = [
  {
    id: 'sku-milk',
    name: 'Amul Taaza Toned Milk',
    category: 'Dairy & Breakfast',
    weightLabel: '1 L Tetra',
    priceInr: 74,
    isHighVelocity: true,
    substituteName: 'Nandini GoodLife Toned Milk 1L',
    substitutePriceInr: 70,
  },
  {
    id: 'sku-eggs',
    name: 'Licious Classic Brown Eggs',
    category: 'Dairy & Breakfast',
    weightLabel: 'Pack of 12',
    priceInr: 138,
    isHighVelocity: true,
    substituteName: 'Eggoz Farm Fresh White Eggs (12)',
    substitutePriceInr: 129,
  },
  {
    id: 'sku-bread',
    name: 'The Health Factory Sourdough',
    category: 'Bakery',
    weightLabel: '400 g',
    priceInr: 95,
    isHighVelocity: true,
    substituteName: 'English Oven Multigrain Loaf 400g',
    substitutePriceInr: 85,
  },
  {
    id: 'sku-curd',
    name: 'Epigamia Greek Yogurt Natural',
    category: 'Dairy & Breakfast',
    weightLabel: '400 g Tub',
    priceInr: 165,
    isHighVelocity: false,
  },
  {
    id: 'sku-onions',
    name: 'Fresh Red Onions (Nashik)',
    category: 'Fruits & Veg',
    weightLabel: '1 kg',
    priceInr: 58,
    isHighVelocity: true,
    substituteName: 'Organic Sambar Shallots 750g',
    substitutePriceInr: 64,
  },
  {
    id: 'sku-tomatoes',
    name: 'Hybrid Vine Tomatoes',
    category: 'Fruits & Veg',
    weightLabel: '500 g',
    priceInr: 36,
    isHighVelocity: false,
  },
  {
    id: 'sku-coffee',
    name: 'Blue Tokai Cold Brew Pack',
    category: 'Beverages',
    weightLabel: '250 ml × 2',
    priceInr: 220,
    isHighVelocity: false,
  },
  {
    id: 'sku-paneer',
    name: 'Milky Mist Malai Paneer',
    category: 'Dairy & Breakfast',
    weightLabel: '200 g',
    priceInr: 112,
    isHighVelocity: true,
    substituteName: 'ID Fresh Natural Paneer 200g',
    substitutePriceInr: 118,
  },
  {
    id: 'sku-chips',
    name: 'Paper Boat Jaljeera & Makhana',
    category: 'Snacks',
    weightLabel: 'Combo Pack',
    priceInr: 145,
    isHighVelocity: false,
  },
  {
    id: 'sku-rice',
    name: 'Daawat Rozana Basmati Rice',
    category: 'Staples',
    weightLabel: '1 kg',
    priceInr: 132,
    isHighVelocity: false,
  },
];

export const CUSTOMER_PRESET_PINS = [
  {
    id: 'pin-kora',
    label: 'Koramangala 4th Block · Prestige Acropolis',
    zone: 'Koramangala',
    pos: { x: -0.95, z: -0.05 },
    isGatedSociety: true,
  },
  {
    id: 'pin-hsr',
    label: 'HSR Layout Sector 2 · 27th Main Rd',
    zone: 'HSR Layout',
    pos: { x: 0.42, z: 0.72 },
    isGatedSociety: true,
  },
  {
    id: 'pin-indira',
    label: 'Indiranagar · 12th Main HAL 2nd Stage',
    zone: 'Indiranagar',
    pos: { x: 0.55, z: -1.42 },
    isGatedSociety: false,
  },
  {
    id: 'pin-btm',
    label: 'BTM 2nd Stage · 16th Main Rd',
    zone: 'BTM Layout',
    pos: { x: -1.35, z: 0.85 },
    isGatedSociety: false,
  },
  {
    id: 'pin-bellandur',
    label: 'Bellandur · Sobha Lakeview Society',
    zone: 'Bellandur',
    pos: { x: 1.85, z: 0.65 },
    isGatedSociety: true,
  },
];

export function scenarioToYaml(sc: ScenarioConfig): string {
  const lines = [
    `scenario_id: ${sc.id}`,
    `name: "${sc.name}"`,
    `seed: ${sc.seed}`,
    `duration_min: ${sc.durationMin}  # 07:00 to 23:00`,
    `tick_sec: ${sc.tickSec}`,
    `road_detour_factor: ${sc.roadDetourFactor}`,
    `demand_scale: ${sc.demandScale}`,
    `safety_guardrails:`,
    `  max_speed_dry_kmh: ${sc.maxSpeedDryKmh.toFixed(1)}`,
    `  max_speed_rain_kmh: ${sc.maxSpeedRainKmh.toFixed(1)}`,
    `  max_continuous_work_min: ${sc.maxConsecWorkMin.toFixed(1)}`,
    `  mandatory_break_min: ${sc.mandatoryBreakMin.toFixed(1)}`,
    `  max_batch_dry: ${sc.maxBatchDry}`,
    `  max_batch_rain: ${sc.maxBatchRain}`,
    `disruptions:`,
  ];
  for (const d of sc.disruptions) {
    lines.push(`  - type: ${d.type}`);
    lines.push(`    start_min: ${d.startMin}`);
    lines.push(`    end_min: ${d.endMin}`);
    if (d.demandMultiplier !== undefined) lines.push(`    demand_multiplier: ${d.demandMultiplier}`);
    if (d.speedCapKmh !== undefined) lines.push(`    speed_cap_kmh: ${d.speedCapKmh}`);
    if (d.fleetDropoutPct !== undefined) lines.push(`    fleet_dropout_pct: ${d.fleetDropoutPct}`);
    if (d.storeId !== undefined) lines.push(`    store_id: ${d.storeId}`);
    if (d.affectedOrderShare !== undefined) lines.push(`    affected_order_share: ${d.affectedOrderShare}`);
  }
  return lines.join('\n');
}
