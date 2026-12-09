import type { Vec2Km } from './types';

/**
 * SE Bengaluru Road Grid Substrate (km coordinates: -3.0..+3.0).
 * Provides realistic Manhattan-plus-diagonal arterial routing so 3D scooters
 * follow road corridors and travel distances match real ~1.32x urban circuity.
 */

export const ARTERIAL_X_ROADS = [-2.2, -1.2, -0.3, 0.65, 1.55, 2.35]; // N-S corridors (e.g., Hosur Rd, 100ft Rd, 27th Main, ORR)
export const ARTERIAL_Z_ROADS = [-2.05, -1.15, -0.35, 0.45, 1.25, 2.05]; // E-W corridors (e.g., Indiranagar 100ft, Inner Ring, Sarjapur Rd, ORR South)

export function euclideanKm(a: Vec2Km, b: Vec2Km): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return Math.hypot(dx, dz);
}

/** Realistic road distance in km incorporating urban circuity */
export function roadDistanceKm(a: Vec2Km, b: Vec2Km, detourFactor = 1.32): number {
  const euclid = euclideanKm(a, b);
  const manhattan = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
  // Blend Manhattan + Euclidean scaled to match realistic ~1.32 urban road circuity
  return Math.max(0.08, (0.55 * euclid * detourFactor + 0.45 * manhattan));
}

function nearestArterial(val: number, coords: number[]): number {
  let best = coords[0];
  let bestDist = Math.abs(val - best);
  for (let i = 1; i < coords.length; i++) {
    const d = Math.abs(val - coords[i]);
    if (d < bestDist) {
      bestDist = d;
      best = coords[i];
    }
  }
  return best;
}

/**
 * Generate a clean road-following polyline from `from` to `to`
 * using the SE Bengaluru arterial grid so 3D riders travel along streets.
 */
export function buildRoadPolyline(from: Vec2Km, to: Vec2Km): Vec2Km[] {
  const dist = euclideanKm(from, to);
  if (dist < 0.25) {
    return [{ ...from }, { ...to }];
  }

  const pts: Vec2Km[] = [{ ...from }];
  const ax1 = nearestArterial(from.x, ARTERIAL_X_ROADS);
  const az2 = nearestArterial(to.z, ARTERIAL_Z_ROADS);

  // Snap onto nearest N-S arterial, then turn onto E-W arterial near destination
  const p1: Vec2Km = { x: ax1, z: from.z };
  const p2: Vec2Km = { x: ax1, z: az2 };
  const p3: Vec2Km = { x: to.x, z: az2 };

  if (euclideanKm(pts[pts.length - 1], p1) > 0.06) pts.push(p1);
  if (euclideanKm(pts[pts.length - 1], p2) > 0.06) pts.push(p2);
  if (euclideanKm(pts[pts.length - 1], p3) > 0.06) pts.push(p3);
  if (euclideanKm(pts[pts.length - 1], to) > 0.04) pts.push({ ...to });

  return pts;
}

/** Build a multi-stop road polyline (e.g., rider -> store -> drop1 -> drop2 -> drop3) */
export function buildMultiStopRoute(stops: Vec2Km[]): Vec2Km[] {
  if (stops.length === 0) return [];
  if (stops.length === 1) return [{ ...stops[0] }];
  const combined: Vec2Km[] = [{ ...stops[0] }];
  for (let i = 0; i < stops.length - 1; i++) {
    const seg = buildRoadPolyline(stops[i], stops[i + 1]);
    for (let j = 1; j < seg.length; j++) {
      combined.push(seg[j]);
    }
  }
  return combined;
}

/** Bearing angle in radians from origin to target */
export function bearingRad(origin: Vec2Km, target: Vec2Km): number {
  return Math.atan2(target.z - origin.z, target.x - origin.x);
}

/** Smallest angular difference in degrees [0, 180] */
export function angleDiffDeg(aRad: number, bRad: number): number {
  let diff = Math.abs(aRad - bRad) % (Math.PI * 2);
  if (diff > Math.PI) diff = Math.PI * 2 - diff;
  return (diff * 180) / Math.PI;
}
