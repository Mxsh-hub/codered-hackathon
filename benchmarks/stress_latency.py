"""High-load latency stress test for standalone Port 8001 PulseCoreEngine."""

from __future__ import annotations

import argparse
import math
import random
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Sequence, Tuple
from urllib.parse import urlparse

import httpx

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from engine.shared.config import DEFAULT_SOLVER_WALL_CLOCK_CAP_MS, settings
from engine.shared.contracts import (
    DarkStoreState,
    OrderEvent,
    OrderStatus,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import BENGALURU_DARK_STORES, local_km_to_h3, local_km_to_latlon
from engine.simulator.lockstep import CoreEngineHttpClient
from engine.simulator.twin import format_sim_clock

HARD_P99_LIMIT_MS: float = 2000.0
TARGET_P99_MS: float = float(DEFAULT_SOLVER_WALL_CLOCK_CAP_MS)


def percentile(values: Sequence[float], p: float) -> float:
    """Compute the p-th percentile (0-100) from a sequence of floats."""
    if not values:
        return 0.0
    ordered = sorted(float(v) for v in values)
    idx = min(len(ordered) - 1, max(0, int(math.ceil((p / 100.0) * len(ordered))) - 1))
    return ordered[idx]


@contextmanager
def managed_core_engine(core_url: Optional[str] = None) -> Iterator[str]:
    """Yield a ready Port 8001 URL, spawning uvicorn if not already running."""
    resolved_url = (core_url or settings.CORE_ENGINE_URL).rstrip("/")
    probe = CoreEngineHttpClient(base_url=resolved_url, timeout_sec=1.5)
    try:
        body = probe.health()
        if body.get("status") == "ok":
            yield resolved_url
            return
    except httpx.HTTPError:
        pass
    finally:
        probe.close()

    parsed = urlparse(resolved_url)
    host = parsed.hostname or settings.CORE_ENGINE_HOST or "127.0.0.1"
    port = parsed.port or settings.CORE_ENGINE_PORT or 8001

    cmd = [
        sys.executable,
        "-m",
        "uvicorn",
        "engine.core.service:app",
        "--host",
        host,
        "--port",
        str(port),
        "--log-level",
        "warning",
    ]
    proc = subprocess.Popen(
        cmd,
        cwd=str(REPO_ROOT),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    wait_client = CoreEngineHttpClient(base_url=resolved_url, timeout_sec=2.0)
    try:
        wait_client.wait_until_ready(timeout_sec=20.0, poll_interval_sec=0.15)
        yield resolved_url
    except Exception as exc:
        stderr_out = ""
        if proc.poll() is not None and proc.stderr is not None:
            stderr_out = proc.stderr.read().decode("utf-8", errors="replace").strip()
        raise RuntimeError(
            f"Failed to start Port 8001 Core Engine at {resolved_url}: {exc}. {stderr_out}"
        ) from exc
    finally:
        wait_client.close()
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2.0)


def build_stress_world(
    concurrent_orders: int,
    num_riders: int = 75,
    seed: int = 2026,
) -> Tuple[List[DarkStoreState], List[RiderState], List[OrderEvent]]:
    """Build 5 Bengaluru dark stores, 75 riders, and `concurrent_orders` active orders."""
    rng = random.Random(seed)

    stores: List[DarkStoreState] = []
    for geo in BENGALURU_DARK_STORES:
        stores.append(
            DarkStoreState(
                store_id=geo.store_id,
                code=geo.code,
                name=geo.name,
                zone=geo.zone,
                x_km=geo.x_km,
                z_km=geo.z_km,
                lat=geo.lat,
                lon=geo.lon,
                h3_cell=geo.h3_cell,
                active_pickers=geo.pickers_peak,
                pickers_normal=geo.pickers_normal,
                pickers_peak=geo.pickers_peak,
                queue_count=max(1, concurrent_orders // 20),
                picking_count=max(1, concurrent_orders // 25),
                packed_wait_count=max(1, concurrent_orders // 10),
                picker_utilization=0.88,
            )
        )

    riders: List[RiderState] = []
    for rid in range(num_riders):
        home = BENGALURU_DARK_STORES[rid % len(BENGALURU_DARK_STORES)]
        rx = home.x_km + rng.uniform(-0.35, 0.35)
        rz = home.z_km + rng.uniform(-0.35, 0.35)
        rlat, rlon = local_km_to_latlon(rx, rz)
        is_enroute = rid % 4 == 0
        status = RiderStatus.DELIVERING_SINGLE if is_enroute else RiderStatus.IDLE
        riders.append(
            RiderState(
                rider_id=rid,
                name=f"Rider-{rid:02d}",
                home_store_id=home.store_id,
                shift_start_min=0.0,
                shift_end_min=960.0,
                status=status,
                x_km=round(rx, 4),
                z_km=round(rz, 4),
                lat=rlat,
                lon=rlon,
                h3_cell=local_km_to_h3(rx, rz),
                current_speed_kmh=24.0 if is_enroute else 0.0,
                busy_until_min=122.0 if is_enroute else 0.0,
                next_free_x_km=round(home.x_km + rng.uniform(-0.2, 0.2), 4),
                next_free_z_km=round(home.z_km + rng.uniform(-0.2, 0.2), 4),
                consec_work_min=rng.uniform(10.0, 65.0),
            )
        )

    orders: List[OrderEvent] = []
    status_cycle = (
        OrderStatus.PACKED_WAIT,
        OrderStatus.PACKED_WAIT,
        OrderStatus.PACKED_WAIT,
        OrderStatus.PICKING,
        OrderStatus.QUEUED_PICK,
    )
    for oid in range(1, concurrent_orders + 1):
        store = BENGALURU_DARK_STORES[oid % len(BENGALURU_DARK_STORES)]
        ox = store.x_km + rng.uniform(-1.6, 1.6)
        oz = store.z_km + rng.uniform(-1.6, 1.6)
        olat, olon = local_km_to_latlon(ox, oz)
        st = status_cycle[oid % len(status_cycle)]
        placed_min = 120.0 - rng.uniform(0.5, 5.5)
        orders.append(
            OrderEvent(
                order_id=oid,
                placed_min=round(placed_min, 3),
                x_km=round(ox, 4),
                z_km=round(oz, 4),
                lat=olat,
                lon=olon,
                h3_cell=local_km_to_h3(ox, oz),
                nearest_store_id=store.store_id,
                assigned_store_id=store.store_id,
                item_count=rng.randint(2, 6),
                basket_value_inr=round(rng.uniform(220.0, 750.0), 2),
                basket_weight_kg=round(rng.uniform(0.8, 3.5), 2),
                base_pick_min=round(rng.uniform(1.2, 2.4), 2),
                is_gated_society=(oid % 5 == 0),
                sku_ids=[f"SKU-{(oid % 40) + 1:03d}", f"SKU-{((oid + 7) % 40) + 1:03d}"],
                status=st,
                pick_start_min=round(placed_min + 0.3, 3) if st != OrderStatus.QUEUED_PICK else None,
                packed_min=round(placed_min + 1.8, 3) if st == OrderStatus.PACKED_WAIT else None,
            )
        )

    return stores, riders, orders


def run_stress_benchmark(
    concurrent_orders: int,
    ticks: int,
    core_url: Optional[str] = None,
    seed: int = 2026,
) -> Dict[str, float]:
    """Execute `ticks` solve_tick calls with `concurrent_orders` active orders on Port 8001."""
    stores, riders, orders = build_stress_world(
        concurrent_orders=concurrent_orders, num_riders=75, seed=seed
    )
    session_id = f"stress-{concurrent_orders}-{seed}"
    base_sim_min = 120.0

    solver_ms: List[float] = []
    http_ms: List[float] = []
    assignments_total = 0

    with managed_core_engine(core_url) as active_url:
        with CoreEngineHttpClient(base_url=active_url, timeout_sec=15.0) as client:
            client.create_session(
                session_id=session_id,
                runtime_mode=RuntimeMode.SIMULATION,
                sim_min=base_sim_min,
                clock=format_sim_clock(base_sim_min, start_hour=7),
                stores=stores,
                riders=riders,
                active_orders=orders,
            )
            try:
                for tick_idx in range(ticks):
                    sim_min = round(base_sim_min + tick_idx * 0.25, 4)
                    snap = WorldSnapshot(
                        session_id=session_id,
                        runtime_mode=RuntimeMode.SIMULATION,
                        sim_min=sim_min,
                        clock=format_sim_clock(sim_min, start_hour=7),
                        stores=stores,
                        riders=riders,
                        active_orders=orders,
                    )
                    t0 = time.perf_counter()
                    plan = client.solve_tick(
                        session_id=session_id,
                        sim_min=sim_min,
                        clock=snap.clock,
                        snapshot=snap,
                    )
                    elapsed_ms = (time.perf_counter() - t0) * 1000.0
                    solver_ms.append(float(plan.solver_latency_ms))
                    http_ms.append(elapsed_ms)
                    assignments_total += len(plan.assignments)
            finally:
                try:
                    client.delete_session(session_id)
                except httpx.HTTPError:
                    pass

    solver_p50 = percentile(solver_ms, 50.0)
    solver_p99 = percentile(solver_ms, 99.0)
    solver_max = max(solver_ms) if solver_ms else 0.0
    http_p50 = percentile(http_ms, 50.0)
    http_p99 = percentile(http_ms, 99.0)
    http_max = max(http_ms) if http_ms else 0.0

    print("\n=== PULSE Port 8001 Stress Latency Benchmark ===")
    print(f"Concurrent Orders : {concurrent_orders} (5 stores, 75 riders)")
    print(f"Ticks Executed    : {ticks}")
    print(f"Total Assignments : {assignments_total}")
    print(
        f"Solver Latency    : P50={solver_p50:.2f} ms | P99={solver_p99:.2f} ms | Max={solver_max:.2f} ms"
    )
    print(
        f"HTTP Round-Trip   : P50={http_p50:.2f} ms | P99={http_p99:.2f} ms | Max={http_max:.2f} ms"
    )
    target_ok = solver_p99 < TARGET_P99_MS
    print(
        f"Target (<{TARGET_P99_MS:.0f} ms)  : {'PASS' if target_ok else 'WARN (exceeds 400ms target)'}"
    )

    assert solver_p99 < HARD_P99_LIMIT_MS, (
        f"Solver P99 latency {solver_p99:.2f} ms >= {HARD_P99_LIMIT_MS:.1f} ms hard limit"
    )
    print(f"Hard Limit (<{HARD_P99_LIMIT_MS:.0f} ms): PASS")

    return {
        "concurrent_orders": float(concurrent_orders),
        "ticks": float(ticks),
        "solver_p50_ms": solver_p50,
        "solver_p99_ms": solver_p99,
        "solver_max_ms": solver_max,
        "http_p50_ms": http_p50,
        "http_p99_ms": http_p99,
        "http_max_ms": http_max,
    }


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    """Parse CLI arguments for stress_latency.py."""
    parser = argparse.ArgumentParser(
        description="Stress-test Port 8001 PulseCoreEngine latency under 550+ concurrent orders."
    )
    parser.add_argument(
        "--concurrent-orders",
        type=int,
        default=550,
        help="Number of concurrent active orders across 5 dark stores (default: 550).",
    )
    parser.add_argument(
        "--ticks",
        type=int,
        default=100,
        help="Number of 15s optimization ticks to execute (default: 100).",
    )
    parser.add_argument(
        "--core-url",
        type=str,
        default=None,
        help="Optional Port 8001 Core Engine URL; spawns local uvicorn if omitted/stopped.",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=2026,
        help="Random seed for deterministic order/rider placement (default: 2026).",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    """CLI entry point for stress_latency.py."""
    args = parse_args(argv)
    run_stress_benchmark(
        concurrent_orders=args.concurrent_orders,
        ticks=args.ticks,
        core_url=args.core_url,
        seed=args.seed,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
