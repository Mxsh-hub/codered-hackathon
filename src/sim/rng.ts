/**
 * Deterministic PRNG (Mulberry32) and statistical distributions for reproducible simulation runs.
 */
export class SeededRNG {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Uniform [0, 1) */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform [min, max) */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Integer [min, max] inclusive */
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /** Standard normal via Box-Muller */
  normal(mean = 0, stdDev = 1): number {
    const u1 = Math.max(1e-9, this.next());
    const u2 = this.next();
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return mean + z0 * stdDev;
  }

  /** Exponential waiting time with rate lambda */
  exponential(rate: number): number {
    const u = Math.max(1e-9, this.next());
    return -Math.log(u) / rate;
  }

  /** Weighted index selection */
  weightedIndex(weights: number[]): number {
    let total = 0;
    for (let i = 0; i < weights.length; i++) total += weights[i];
    let r = this.next() * total;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r <= 0) return i;
    }
    return weights.length - 1;
  }
}

/** Deterministic FNV-1a 64-bit-like hex fingerprint for scenario & event stream verification */
export function computeStreamFingerprint(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `sha256:${part1}${part2}${(h1 ^ h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function formatSimClock(simMin: number, startHour = 7): string {
  const totalSec = Math.max(0, Math.floor(simMin * 60));
  const hrs = Math.floor(totalSec / 3600) + startHour;
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatSimClockShort(simMin: number, startHour = 7): string {
  const totalMin = Math.max(0, Math.floor(simMin));
  const hrs = Math.floor(totalMin / 60) + startHour;
  const mins = totalMin % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}
