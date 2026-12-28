import TinyQueue from "tinyqueue";
import { euclideanKm } from "./cityGraph";
import type { Vec2Km } from "./types";

// The public Bengaluru extract stores east/south decimetres from the same
// cluster origin as localKmToLatlon, followed by outgoing OSM node indices.
type RoadNode = [number, number, ...number[]];
const CELL_KM = 0.1;
// Synthetic stops can lie well inside a lake or restricted campus. Use the
// nearest public approach in the demo area without routing outside Bengaluru.
const MAX_SNAP_KM = 1.6;

export class RoadPath {
  readonly distances = [0];
  readonly length: number;

  constructor(readonly points: Vec2Km[]) {
    for (let i = 1; i < points.length; i++) {
      this.distances.push(this.distances[i - 1] + euclideanKm(points[i - 1], points[i]));
    }
    this.length = this.distances[this.distances.length - 1];
  }

  at(distance: number): Vec2Km {
    if (distance <= 0) return this.points[0];
    if (distance >= this.length) return this.points[this.points.length - 1];
    let low = 0;
    let high = this.points.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (this.distances[middle] <= distance) low = middle;
      else high = middle;
    }
    const t = (distance - this.distances[low]) / (this.distances[high] - this.distances[low]);
    const a = this.points[low];
    const b = this.points[high];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  }

  // Keep every turn between two sub-tick positions, including interrupted animations.
  section(from: number, to: number): Vec2Km[] {
    const points = [this.at(from)];
    for (let i = 1; i < this.distances.length; i++) {
      if (this.distances[i] > from && this.distances[i] < to) points.push(this.points[i]);
    }
    if (to > from) points.push(this.at(to));
    return points;
  }
}

export class StreetRoads {
  private readonly points: Vec2Km[];
  private readonly cells = new Map<number, number[]>();
  private readonly paths = new Map<string, RoadPath>();
  private readonly costs: Float64Array;
  private readonly previous: Int32Array;

  constructor(private readonly nodes: RoadNode[]) {
    this.costs = new Float64Array(nodes.length);
    this.previous = new Int32Array(nodes.length);
    this.points = nodes.map(([east, south], index) => {
      const x = east / 10000;
      const z = south / 10000;
      const key = Math.floor(x / CELL_KM) * 1000 + Math.floor(z / CELL_KM);
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(index);
      else this.cells.set(key, [index]);
      return { x, z };
    });
  }

  private nearest(pos: Vec2Km) {
    const x = Math.floor(pos.x / CELL_KM);
    const z = Math.floor(pos.z / CELL_KM);
    let best = -1;
    let distance = MAX_SNAP_KM;
    for (let ring = 0; ring * CELL_KM <= distance; ring++) {
      for (let i = -ring; i <= ring; i++) {
        for (let j = -ring; j <= ring; j++) {
          if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
          const bucket = this.cells.get((x + i) * 1000 + z + j);
          if (!bucket) continue;
          for (const index of bucket) {
            const d = euclideanKm(pos, this.points[index]);
            if (d < distance) {
              best = index;
              distance = d;
            }
          }
        }
      }
    }
    return best;
  }

  route(from: Vec2Km, to: Vec2Km): RoadPath | null {
    const start = this.nearest(from);
    const end = this.nearest(to);
    if (start < 0 || end < 0) return null;
    const key = start + ":" + end;
    const cached = this.paths.get(key);
    if (cached) return cached;

    // A* on directed links. Crossing streets connect only at shared OSM nodes.
    const queue = new TinyQueue<{ id: number; cost: number; estimate: number }>(
      [], (a, b) => a.estimate - b.estimate,
    );
    this.costs.fill(Infinity);
    this.costs[start] = 0;
    queue.push({ id: start, cost: 0, estimate: 0 });
    while (queue.length) {
      const { id, cost } = queue.pop()!;
      if (id === end) break;
      if (cost > this.costs[id]) continue;
      const node = this.nodes[id];
      for (let i = 2; i < node.length; i++) {
        const next = node[i];
        const nextCost = cost + euclideanKm(this.points[id], this.points[next]);
        if (nextCost >= this.costs[next]) continue;
        this.costs[next] = nextCost;
        this.previous[next] = id;
        const estimate = nextCost + euclideanKm(this.points[next], this.points[end]);
        queue.push({ id: next, cost: nextCost, estimate });
      }
    }
    if (!Number.isFinite(this.costs[end])) return null;
    const points = [this.points[end]];
    for (let id = end; id !== start; id = this.previous[id]) {
      points.push(this.points[this.previous[id]]);
    }
    const path = new RoadPath(points.reverse());
    if (this.paths.size >= 1500) this.paths.delete(this.paths.keys().next().value!);
    this.paths.set(key, path);
    return path;
  }
}

let loading: Promise<StreetRoads> | undefined;

export function loadStreetRoads() {
  if (!loading) {
    loading = fetch("/bengaluru-roads.json")
      .then(async (response) => {
        if (!response.ok) throw new Error("Road network unavailable");
        const data = await response.json();
        if (!data.nodes?.length) throw new Error("Missing road network");
        return new StreetRoads(data.nodes);
      })
      .catch((error) => {
        loading = undefined;
        throw error;
      });
  }
  return loading;
}
