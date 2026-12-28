import { buildRoadPolyline, euclideanKm } from "./cityGraph";
import { RoadPath, type StreetRoads } from "./streetRoads";
import type { PolicySnapshot, RiderState, Vec2Km } from "./types";

type Leg = NonNullable<RiderState["leg"]>;

interface RiderTrack {
  leg: Leg;
  path: RoadPath;
  distance: number;
  motion: RoadPath;
  start: number;
  duration: number;
}

const samePosition = (a: Vec2Km, b: Vec2Km) => euclideanKm(a, b) < 0.0002;

function traveled(track: RiderTrack, time: number) {
  const elapsed = Math.max(0, time - track.start);
  return track.motion.length * Math.min(1, elapsed / track.duration);
}

// Local playback advances through a sequence of schematic waypoints. Use those
// only to measure progress between stops, never as street geometry.
function localLeg(rider: RiderState, stops: Vec2Km[], dropIds: number[]): Leg {
  const points = rider.routeWaypoints;
  const cursor = Math.min(rider.waypointIndex, points.length - 1);
  let first = 0;
  for (const stop of stops) {
    const last = points.findIndex((point, index) => index > first && samePosition(point, stop));
    if (last < 0) continue;
    if (cursor < last) {
      const path = new RoadPath(points.slice(first, last + 1));
      const distance = path.distances[cursor - first] + euclideanKm(points[cursor], rider.pos);
      return {
        origin: points[first], destination: stop,
        progress: path.length ? Math.min(1, distance / path.length) : 1,
        remainingDropIds: dropIds,
      };
    }
    first = last;
  }
  return { origin: rider.pos, destination: rider.pos, progress: 1, remainingDropIds: [] };
}

// Gateways started before leg telemetry was added still report grid positions.
// Project onto their current leg and keep progress monotonic through each turn.
function legacyLeg(rider: RiderState, target: Vec2Km, origin: Vec2Km, dropIds: number[], previous?: Leg): Leg {
  const continuing = previous && samePosition(previous.destination, target);
  const from = continuing ? previous.origin : origin;
  const path = new RoadPath(buildRoadPolyline(from, target));
  let progress = 0;
  let nearest = Infinity;
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1];
    const b = path.points[i];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = euclideanKm(a, b);
    if (!length) continue;
    const ratio = ((rider.pos.x - a.x) * dx + (rider.pos.z - a.z) * dz) / (length * length);
    const t = Math.max(0, Math.min(1, ratio));
    const deviation = Math.hypot(rider.pos.x - a.x - dx * t, rider.pos.z - a.z - dz * t);
    if (deviation < nearest) {
      nearest = deviation;
      progress = (path.distances[i - 1] + length * t) / path.length;
    }
  }
  if (samePosition(rider.pos, target)) progress = 1;
  if (continuing) progress = Math.max(previous.progress, progress);
  return { origin: from, destination: target, progress, remainingDropIds: dropIds };
}

function riderLeg(rider: RiderState, snapshot: PolicySnapshot, previous?: Leg): Leg {
  const stationary = { origin: rider.pos, destination: rider.pos, progress: 1, remainingDropIds: [] };
  if (rider.status === "IDLE" || rider.status === "ON_BREAK") return stationary;
  if (rider.leg) return rider.leg;
  const store = snapshot.stores.find((item) => item.id === rider.assignedStoreId);
  const drops = rider.assignedOrderIds.flatMap((id) => {
    const order = snapshot.activeOrders.find((item) => item.id === id);
    return order ? [order] : [];
  });
  const ids = drops.map((order) => order.id);
  if (rider.routeWaypoints.length > 1 && rider.busyUntilMin > 0) {
    const stops = store ? [store.pos] : [];
    for (const id of rider.assignedOrderIds) {
      const order = drops.find((item) => item.id === id) ?? snapshot.recentDelivered.find((item) => item.id === id);
      if (order) stops.push(order.pos);
    }
    stops.push(rider.nextFreePos);
    return localLeg(rider, stops, ids);
  }
  const delivering = rider.status === "DELIVERING_SINGLE" || rider.status === "DELIVERING_BATCH";
  const target = delivering ? drops[0]?.pos : store?.pos;
  if (!target) return stationary;
  const origin = previous?.destination ?? (delivering ? store?.pos : null) ?? rider.pos;
  return legacyLeg(rider, target, origin, ids, previous);
}

export class StreetFleet {
  private tracks = new Map<number, RiderTrack>();
  private lastTick = 0;
  private simMin = -1;

  constructor(private readonly roads: StreetRoads) {}

  update(snapshot: PolicySnapshot, now: number) {
    const delta = snapshot.simMin - this.simMin;
    if (delta < 0 || delta > 2) this.tracks.clear();
    const duration = Math.max(120, Math.min(2000, now - this.lastTick));
    if (delta !== 0) this.lastTick = now;
    this.simMin = snapshot.simMin;

    const next = new Map<number, RiderTrack>();
    for (const rider of snapshot.riders) {
      if (rider.status === "OFF_SHIFT") continue;
      const previous = this.tracks.get(rider.id);
      const leg = riderLeg(rider, snapshot, previous?.leg);
      const continuing = previous && samePosition(previous.leg.origin, leg.origin)
        && samePosition(previous.leg.destination, leg.destination);
      const path = continuing ? previous.path : this.roads.route(leg.origin, leg.destination);
      if (!path) continue;
      const distance = Math.max(continuing ? previous.distance : 0, leg.progress * path.length);
      if (previous && previous.path === path && distance === previous.distance) {
        next.set(rider.id, { ...previous, leg });
        continue;
      }
      let motion = new RoadPath([path.at(distance)]);
      if (previous) {
        const points = previous.motion.section(traveled(previous, now), previous.motion.length);
        if (previous.path === path && previous.distance <= distance) {
          points.push(...path.section(previous.distance, distance).slice(1));
        } else {
          // On reassignment, exit at the next vertex instead of continuing
          // all the way to the cancelled drop or cutting across the block.
          const finish = samePosition(previous.leg.destination, leg.origin)
            ? previous.path.length
            : previous.path.distances.find((d) => d >= previous.distance) ?? previous.path.length;
          points.push(...previous.path.section(previous.distance, finish).slice(1));
          const connector = this.roads.route(points[points.length - 1], path.points[0]);
          if (!connector) continue;
          points.push(...connector.points.slice(1));
          points.push(...path.section(0, distance).slice(1));
        }
        motion = new RoadPath(points);
      }
      // A short hop in the simulator can require a long street detour. Carry
      // the untravelled part into subsequent frames instead of racing through
      // a whole neighbourhood in one tick. Scale with accelerated playback.
      const maxStepKm = Math.max(0.4, delta * 1.6);
      const motionDuration = duration * Math.max(1, motion.length / maxStepKm);
      next.set(rider.id, { leg, path, distance, motion, start: now, duration: motionDuration });
    }
    this.tracks = next;
  }

  position(id: number, now: number) {
    const track = this.tracks.get(id);
    return track?.motion.at(traveled(track, now));
  }

  moving(id: number, now: number) {
    const track = this.tracks.get(id);
    return track && track.motion.length > 0 && now < track.start + track.duration;
  }

  route(id: number) {
    return this.tracks.get(id)?.path;
  }

  headingTo(id: number, stop: Vec2Km) {
    const track = this.tracks.get(id);
    return !!track && samePosition(track.leg.destination, stop);
  }
}
