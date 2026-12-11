import type { Vec2Km } from "./types";

/**
 * Relative SE Bengaluru Road Grid Substrate (km coordinates: -3.0..+3.0).
 * Ensures simulated vehicles follow street corridors and intersections.
 */
export const ARTERIAL_X_ROADS = [-2.2, -1.2, -0.3, 0.65, 1.55, 2.35];
export const ARTERIAL_Z_ROADS = [-2.05, -1.15, -0.35, 0.45, 1.25, 2.05];

export function euclideanKm(a: Vec2Km, b: Vec2Km): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function roadDistanceKm(
  a: Vec2Km,
  b: Vec2Km,
  detourFactor = 1.32,
): number {
  const euclid = euclideanKm(a, b);
  const manhattan = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
  return Math.max(0.08, 0.55 * euclid * detourFactor + 0.45 * manhattan);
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

export function buildRoadPolyline(from: Vec2Km, to: Vec2Km): Vec2Km[] {
  const dist = euclideanKm(from, to);
  if (dist < 0.25) {
    return [{ ...from }, { ...to }];
  }

  const pts: Vec2Km[] = [{ ...from }];
  const ax1 = nearestArterial(from.x, ARTERIAL_X_ROADS);
  const az2 = nearestArterial(to.z, ARTERIAL_Z_ROADS);

  const p1: Vec2Km = { x: ax1, z: from.z };
  const p2: Vec2Km = { x: ax1, z: az2 };
  const p3: Vec2Km = { x: to.x, z: az2 };

  if (euclideanKm(pts[pts.length - 1], p1) > 0.06) pts.push(p1);
  if (euclideanKm(pts[pts.length - 1], p2) > 0.06) pts.push(p2);
  if (euclideanKm(pts[pts.length - 1], p3) > 0.06) pts.push(p3);
  if (euclideanKm(pts[pts.length - 1], to) > 0.04) pts.push({ ...to });

  return pts;
}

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

export function bearingRad(origin: Vec2Km, target: Vec2Km): number {
  return Math.atan2(target.z - origin.z, target.x - origin.x);
}

export function angleDiffDeg(aRad: number, bRad: number): number {
  let diff = Math.abs(aRad - bRad) % (Math.PI * 2);
  if (diff > Math.PI) diff = Math.PI * 2 - diff;
  return (diff * 180) / Math.PI;
}
