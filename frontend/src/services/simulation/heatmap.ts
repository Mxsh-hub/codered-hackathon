import type { PolicySnapshot } from "./types";

export interface H3OverlayCell {
  h3_cell: string;
  x_km: number;
  z_km: number;
  intensity: number;
  speed_mult: number;
  kind: "demand" | "waterlog" | "gridlock";
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function deriveFallbackH3Cells(
  snap: PolicySnapshot,
  showDisruptions: boolean,
): H3OverlayCell[] {
  const cells: H3OverlayCell[] = [];
  const stepKm = 0.56;
  const dx = Math.sqrt(3) * stepKm;
  const dz = 1.5 * stepKm;

  for (let row = -3; row <= 3; row++) {
    for (let col = -3; col <= 3; col++) {
      const cx = (col + (Math.abs(row) % 2 === 1 ? 0.5 : 0)) * dx;
      const cz = row * dz;
      if (Math.abs(cx) > 2.95 || Math.abs(cz) > 2.95) continue;

      let demandScore = 0;
      let delayScore = 0;
      let rainScore = 0;

      for (let i = 0; i < snap.activeOrders.length; i++) {
        const ord = snap.activeOrders[i];
        if (ord.status === "DELIVERED" || ord.status === "CANCELLED_STOCKOUT") {
          continue;
        }
        const dist = Math.hypot(ord.pos.x - cx, ord.pos.z - cz);
        if (dist < 1.05) {
          const w = 1 - dist / 1.05;
          demandScore += w;
          if (showDisruptions && snap.simMin > ord.deadlineMin - 0.5) {
            delayScore += w * 1.15;
          }
        }
      }

      for (let i = 0; i < snap.stores.length; i++) {
        const st = snap.stores[i];
        const dist = Math.hypot(st.pos.x - cx, st.pos.z - cz);
        if (dist < 1.1) {
          const w = 1 - dist / 1.1;
          demandScore +=
            w *
            (0.42 +
              Math.min(1.15, st.queueCount * 0.1 + st.pickerUtilization * 0.58));
          if (showDisruptions && st.stockoutActive) {
            delayScore += w * 1.35;
          }
          if (showDisruptions && st.queueCount >= 7) {
            delayScore += w * 0.72;
          }
          if (
            showDisruptions &&
            snap.isRaining &&
            (st.id === 4 || st.id === 1 || st.id === 3)
          ) {
            rainScore += w * 0.92;
          }
        }
      }

      if (showDisruptions && snap.isRaining) {
        for (let i = 0; i < snap.riders.length; i++) {
          const r = snap.riders[i];
          if (
            r.status === "OFF_SHIFT" ||
            r.status === "IDLE" ||
            r.status === "ON_BREAK"
          ) {
            continue;
          }
          if (r.currentSpeedKmh > 0 && r.currentSpeedKmh < 15.5) {
            const dist = Math.hypot(r.pos.x - cx, r.pos.z - cz);
            if (dist < 0.9) {
              rainScore += (1 - dist / 0.9) * 0.5;
            }
          }
        }
      }

      if (showDisruptions && delayScore >= 0.92) {
        cells.push({
          h3_cell: `h3-${row + 3}-${col + 3}`,
          x_km: cx,
          z_km: cz,
          intensity: clamp(0.42 + delayScore * 0.24, 0.42, 0.96),
          speed_mult: 0.56,
          kind: "gridlock",
        });
      } else if (showDisruptions && rainScore >= 0.48) {
        cells.push({
          h3_cell: `h3-${row + 3}-${col + 3}`,
          x_km: cx,
          z_km: cz,
          intensity: clamp(0.38 + rainScore * 0.32, 0.38, 0.92),
          speed_mult: 0.64,
          kind: "waterlog",
        });
      } else if (demandScore >= 0.3) {
        cells.push({
          h3_cell: `h3-${row + 3}-${col + 3}`,
          x_km: cx,
          z_km: cz,
          intensity: clamp(demandScore / 2.5, 0.18, 0.95),
          speed_mult: 0.92,
          kind: "demand",
        });
      }
    }
  }

  return cells;
}
