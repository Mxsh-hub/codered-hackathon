"""Continuous stochastic urban physics for the PULSE Bengaluru World Twin.

Drives four non-static stochastic fluctuation models using four strictly isolated
`numpy.random.default_rng` streams (`rng_traffic`, `rng_demand`, `rng_ops`,
`rng_obstacles`) for Common Random Numbers (CRN) variance reduction:

1. Self-Exciting Hawkes demand bursts per H3 Res-8 cell.
2. Mean-reverting Ornstein-Uhlenbeck (OU) H3 traffic congestion (kept private
   from `PulseCoreEngine`; exposed only via Twin physics and noisy GPS speed).
3. Organic 1,500-SKU burn-down with co-purchase correlations (`Dairy+Bakery`,
   `Snacks+Beverages`, `Fresh Veg`, etc.) and jittered mid-day restock arrivals.
4. Dark-store picker shifted-Lognormal service times, shift-handover dips,
   rider login jitter, stochastic break/churn, and heavy-tailed handover dwell.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG, SKUInfo, SKUGraph
from engine.shared.config import MANDATORY_BREAK_MIN, settings
from engine.shared.geo import BENGALURU_DARK_STORES, cluster_h3_grid

# Default RNG stream offsets matching data/scenarios/sc01_monsoon_stockout.yaml
TRAFFIC_SEED_OFFSET = 101
DEMAND_SEED_OFFSET = 202
OPS_SEED_OFFSET = 303
OBSTACLES_SEED_OFFSET = 404

# Hawkes demand defaults
DEFAULT_HAWKES_ALPHA = 0.08
DEFAULT_HAWKES_BETA = 0.22
DEFAULT_HAWKES_MAX_EXCITEMENT = 1.8

# Ornstein-Uhlenbeck H3 traffic defaults
DEFAULT_OU_THETA = 0.18
DEFAULT_OU_SIGMA = 0.06
OU_CONGESTION_MIN = 0.45
OU_CONGESTION_MAX = 1.15

# ABC velocity weights within a co-purchase group
_ABC_TIER_WEIGHTS: Dict[str, float] = {
    "A": 0.65,
    "B": 0.25,
    "C": 0.10,
}

# Complementary co-purchase spillover pairings across Bengaluru Q-commerce baskets
_COMPLEMENTARY_GROUPS: Dict[str, Tuple[str, ...]] = {
    "dairy_breakfast": ("fresh_produce", "beverages_snacks", "ready_to_eat"),
    "beverages_snacks": ("ready_to_eat", "dairy_breakfast", "fresh_produce"),
    "fresh_produce": ("dairy_breakfast", "staples_cooking", "beverages_snacks"),
    "staples_cooking": ("fresh_produce", "dairy_breakfast", "home_personal"),
    "ready_to_eat": ("beverages_snacks", "dairy_breakfast", "fresh_produce"),
    "home_personal": ("staples_cooking", "dairy_breakfast", "beverages_snacks"),
}

_FLAGSHIP_IDS: frozenset[str] = frozenset(
    {
        "sku-milk",
        "sku-eggs",
        "sku-bread",
        "sku-curd",
        "sku-onions",
        "sku-tomatoes",
        "sku-coffee",
        "sku-paneer",
        "sku-chips",
        "sku-rice",
    }
)

# Default 10-minute dark-store picker handover windows (minutes from 07:00 start)
DEFAULT_SHIFT_HANDOVER_WINDOWS: Tuple[Tuple[float, float], ...] = (
    (420.0, 430.0),  # 14:00-14:10 afternoon shift transition
    (480.0, 490.0),  # 15:00-15:10 mid-afternoon transition
    (540.0, 550.0),  # 16:00-16:10 pre-evening peak transition
)


def _diurnal_target_congestion(tod_min: float) -> float:
    """Return baseline Bengaluru road congestion target for time-of-day (07:00=0)."""
    hour = 7.0 + (float(tod_min) / 60.0) % 24.0
    if 18.0 <= hour < 21.0:
        return 0.84
    if 8.0 <= hour < 10.0:
        return 0.90
    if (10.0 <= hour < 11.5) or (17.0 <= hour < 18.0) or (21.0 <= hour < 22.0):
        return 0.94
    return 1.0


def _diurnal_group_weights(tod_min: float) -> Dict[str, float]:
    """Return time-of-day co-purchase group anchor weights for Bengaluru baskets."""
    hour = 7.0 + (float(tod_min) / 60.0) % 24.0
    if hour < 11.0:
        return {
            "dairy_breakfast": 0.44,
            "fresh_produce": 0.24,
            "beverages_snacks": 0.14,
            "staples_cooking": 0.10,
            "ready_to_eat": 0.04,
            "home_personal": 0.04,
        }
    if hour < 16.5:
        return {
            "fresh_produce": 0.25,
            "staples_cooking": 0.22,
            "dairy_breakfast": 0.18,
            "beverages_snacks": 0.16,
            "home_personal": 0.11,
            "ready_to_eat": 0.08,
        }
    return {
        "beverages_snacks": 0.32,
        "dairy_breakfast": 0.24,
        "fresh_produce": 0.18,
        "ready_to_eat": 0.13,
        "staples_cooking": 0.08,
        "home_personal": 0.05,
    }


def _bounded_normal_jitter(
    rng: np.random.Generator, scale: float, max_abs: float
) -> float:
    """Draw zero-mean Gaussian jitter clipped strictly to [-max_abs, +max_abs]."""
    if max_abs <= 0.0:
        return 0.0
    return float(np.clip(rng.normal(0.0, scale), -max_abs, max_abs))


class StochasticFluctuationField:
    """
    Correlated stochastic city physics with 4 isolated CRN RNG streams.

    Stream isolation contract:
    - `rng_traffic`: Ornstein-Uhlenbeck H3 traffic and noisy GPS telemetry.
    - `rng_demand`: Hawkes burst demand, basket correlation, and order attributes.
    - `rng_ops`: Restock van jitter, picker lognormal times, login jitter, handover dwell.
    - `rng_obstacles`: Obstacle-triggered random selections (never perturbs baseline draws).
    """

    def __init__(
        self,
        h3_cells: Optional[Sequence[str]] = None,
        seed: int = settings.DEFAULT_SCENARIO_SEED,
        sku_graph: Optional[SKUGraph] = None,
        hawkes_alpha: float = DEFAULT_HAWKES_ALPHA,
        hawkes_beta: float = DEFAULT_HAWKES_BETA,
        hawkes_max_excitement: float = DEFAULT_HAWKES_MAX_EXCITEMENT,
        ou_theta: float = DEFAULT_OU_THETA,
        ou_sigma: float = DEFAULT_OU_SIGMA,
        shift_handover_windows: Sequence[Tuple[float, float]] = DEFAULT_SHIFT_HANDOVER_WINDOWS,
        handover_dip_pct: float = 15.0,
    ) -> None:
        """Initialize the 4 CRN RNG streams, per-cell OU/Hawkes state, and SKU pools."""
        self.seed = int(seed)
        cells = list(dict.fromkeys(h3_cells)) if h3_cells is not None else cluster_h3_grid()
        self.h3_cells: Tuple[str, ...] = tuple(cells)

        # Strictly isolated numpy Generator streams (CRN variance reduction)
        self.rng_traffic: np.random.Generator = np.random.default_rng(
            self.seed + TRAFFIC_SEED_OFFSET
        )
        self.rng_demand: np.random.Generator = np.random.default_rng(
            self.seed + DEMAND_SEED_OFFSET
        )
        self.rng_ops: np.random.Generator = np.random.default_rng(
            self.seed + OPS_SEED_OFFSET
        )
        self.rng_obstacles: np.random.Generator = np.random.default_rng(
            self.seed + OBSTACLES_SEED_OFFSET
        )

        self.hawkes_alpha = float(hawkes_alpha)
        self.hawkes_beta = float(hawkes_beta)
        self.hawkes_max_excitement = float(hawkes_max_excitement)
        self.ou_theta = float(ou_theta)
        self.ou_sigma = float(ou_sigma)
        self.shift_handover_windows: Tuple[Tuple[float, float], ...] = tuple(
            (float(s), float(e)) for s, e in shift_handover_windows
        )
        self.handover_dip_mult: float = max(
            0.25, min(1.0, 1.0 - float(handover_dip_pct) / 100.0)
        )

        # Private ground-truth Twin congestion and Hawkes excitement maps
        self.h3_congestion: Dict[str, float] = {h: 1.0 for h in self.h3_cells}
        self.hawkes_excitement: Dict[str, float] = {h: 0.0 for h in self.h3_cells}
        self._current_tod_min: float = 0.0

        self.sku_graph: SKUGraph = sku_graph or SKUGraph(seed=self.seed)
        self._build_sku_sampling_tables()

    def _build_sku_sampling_tables(self) -> None:
        """Precompute normalized ABC-weighted SKU pools per co-purchase group."""
        self._group_skus: Dict[str, Tuple[SKUInfo, ...]] = {}
        self._group_probs: Dict[str, np.ndarray] = {}
        self._group_nonbulky_skus: Dict[str, Tuple[SKUInfo, ...]] = {}
        self._group_nonbulky_probs: Dict[str, np.ndarray] = {}

        grouped: Dict[str, List[SKUInfo]] = {}
        for sku in self.sku_graph.all_skus():
            grouped.setdefault(sku.copurchase_group, []).append(sku)

        for group, items in grouped.items():
            self._group_skus[group] = tuple(items)
            self._group_probs[group] = self._compute_sku_weights(items)

            nonbulky = [s for s in items if s.weight_kg <= BULKY_WEIGHT_THRESHOLD_KG]
            if not nonbulky:
                nonbulky = items
            self._group_nonbulky_skus[group] = tuple(nonbulky)
            self._group_nonbulky_probs[group] = self._compute_sku_weights(nonbulky)

        self._available_groups: Tuple[str, ...] = tuple(sorted(self._group_skus.keys()))

    @staticmethod
    def _compute_sku_weights(items: Sequence[SKUInfo]) -> np.ndarray:
        """Compute normalized ABC-pareto weights across a list of SKUInfo items."""
        counts: Dict[str, int] = {"A": 0, "B": 0, "C": 0}
        for sku in items:
            counts[sku.abc_class] = counts.get(sku.abc_class, 0) + 1

        raw = np.zeros(len(items), dtype=np.float64)
        for idx, sku in enumerate(items):
            tier_mass = _ABC_TIER_WEIGHTS.get(sku.abc_class, 0.10)
            tier_count = max(1, counts.get(sku.abc_class, 1))
            boost = 2.4 if sku.sku_id in _FLAGSHIP_IDS else 1.0
            raw[idx] = (tier_mass / tier_count) * boost

        total = float(raw.sum())
        if total <= 0.0:
            return np.full(len(items), 1.0 / max(1, len(items)), dtype=np.float64)
        return raw / total

    # ------------------------------------------------------------------
    # Model 1 & Model 2: Hawkes Demand & Ornstein-Uhlenbeck H3 Traffic
    # ------------------------------------------------------------------
    def step_minute(
        self,
        tod_min: float,
        base_congestion: Optional[float] = None,
    ) -> Dict[str, float]:
        """Advance OU H3 traffic congestion and decay Hawkes excitement by 1 minute."""
        self._current_tod_min = float(tod_min)
        target_c = (
            float(base_congestion)
            if base_congestion is not None
            else _diurnal_target_congestion(self._current_tod_min)
        )
        decay = math.exp(-self.hawkes_beta)

        for cell in self.h3_cells:
            cur_c = self.h3_congestion[cell]
            noise = float(self.rng_traffic.normal())
            dc = self.ou_theta * (target_c - cur_c) + self.ou_sigma * noise
            self.h3_congestion[cell] = float(
                np.clip(cur_c + dc, OU_CONGESTION_MIN, OU_CONGESTION_MAX)
            )

        for cell in list(self.hawkes_excitement.keys()):
            self.hawkes_excitement[cell] = self.hawkes_excitement[cell] * decay

        return dict(self.h3_congestion)

    def record_order_arrival(
        self,
        h3_cell: str,
        alpha: Optional[float] = None,
    ) -> float:
        """Record an order arrival in `h3_cell`, triggering Hawkes self-excitation."""
        step_alpha = self.hawkes_alpha if alpha is None else float(alpha)
        new_exc = min(
            self.hawkes_max_excitement,
            max(0.0, self.hawkes_excitement.get(h3_cell, 0.0) + step_alpha),
        )
        self.hawkes_excitement[h3_cell] = float(new_exc)
        return float(new_exc)

    def demand_multiplier_for_cell(self, h3_cell: str) -> float:
        """Return Hawkes self-exciting demand multiplier (>= 1.0) for `h3_cell`."""
        return float(1.0 + max(0.0, self.hawkes_excitement.get(h3_cell, 0.0)))

    def congestion_for_cell(self, h3_cell: str) -> float:
        """Return ground-truth OU congestion multiplier in [0.45, 1.15] (Twin-only)."""
        return float(self.h3_congestion.get(h3_cell, 1.0))

    def sample_noisy_gps_speed(
        self,
        true_speed_kmh: float,
        noise_std_frac: float = 0.08,
    ) -> float:
        """Sample noisy rider GPS telemetry speed using `rng_traffic`."""
        if true_speed_kmh <= 0.0:
            return 0.0
        jitter = float(np.clip(self.rng_traffic.normal(1.0, noise_std_frac), 0.72, 1.22))
        return round(max(1.0, float(true_speed_kmh) * jitter), 3)

    @staticmethod
    def diurnal_hourly_rate(tod_min: float, demand_scale: float = 1.0) -> float:
        """Return baseline citywide hourly arrival rate matching src/sim/engine.ts."""
        hour = 7.0 + float(tod_min) / 60.0
        rate = 145.0
        if 8.0 <= hour < 10.0:
            rate = 242.0
        elif 10.0 <= hour < 11.5:
            rate = 175.0
        elif 17.5 <= hour < 18.0:
            rate = 225.0
        elif 18.0 <= hour < 21.0:
            rate = 338.0
        elif 21.0 <= hour < 22.0:
            rate = 210.0
        elif hour >= 22.0:
            rate = 135.0
        return float(rate * float(demand_scale))

    def sample_minute_arrivals(
        self,
        base_rate_per_min: float,
        h3_cell: Optional[str] = None,
        weather_mult: float = 1.0,
        obstacle_mult: float = 1.0,
    ) -> int:
        """Sample Poisson arrivals for 1 minute using Hawkes cell boost and `rng_demand`."""
        hawkes_mult = (
            self.demand_multiplier_for_cell(h3_cell) if h3_cell is not None else 1.0
        )
        lam = max(0.0, float(base_rate_per_min) * hawkes_mult * weather_mult * obstacle_mult)
        if lam <= 0.0:
            return 0
        return int(self.rng_demand.poisson(lam))

    # ------------------------------------------------------------------
    # Model 3: Correlated 1,500-SKU Basket Sampling & Restock Van Jitter
    # ------------------------------------------------------------------
    def _pick_anchor_group(self, tod_min: float) -> str:
        """Sample primary co-purchase group weighted by time-of-day demand."""
        weights_map = _diurnal_group_weights(tod_min)
        probs = np.array(
            [weights_map.get(g, 0.1) for g in self._available_groups], dtype=np.float64
        )
        probs /= probs.sum()
        idx = int(self.rng_demand.choice(len(self._available_groups), p=probs))
        return self._available_groups[idx]

    def _pick_sku_from_group(self, group: str, allow_bulky: bool) -> SKUInfo:
        """Draw a single ABC-weighted SKU from a co-purchase group via `rng_demand`."""
        pool = (
            self._group_skus.get(group)
            if allow_bulky
            else self._group_nonbulky_skus.get(group)
        )
        probs = (
            self._group_probs.get(group)
            if allow_bulky
            else self._group_nonbulky_probs.get(group)
        )
        if not pool or probs is None:
            fallback_group = self._available_groups[0]
            pool = self._group_nonbulky_skus[fallback_group]
            probs = self._group_nonbulky_probs[fallback_group]
        idx = int(self.rng_demand.choice(len(pool), p=probs))
        return pool[idx]

    def sample_correlated_basket(
        self,
        item_count: Optional[int] = None,
        tod_min: Optional[float] = None,
        allow_bulky: bool = True,
    ) -> List[SKUInfo]:
        """Sample a co-purchase correlated basket across ABC tiers via `rng_demand`."""
        cur_tod = self._current_tod_min if tod_min is None else float(tod_min)
        n_items = (
            max(1, min(15, int(item_count)))
            if item_count is not None
            else int(np.clip(self.rng_demand.poisson(3.2) + 1, 1, 12))
        )

        anchor_group = self._pick_anchor_group(cur_tod)
        complements = _COMPLEMENTARY_GROUPS.get(anchor_group, self._available_groups)

        basket: List[SKUInfo] = []
        for idx in range(n_items):
            if idx == 0 or float(self.rng_demand.random()) < 0.72:
                group = anchor_group
            else:
                comp_idx = int(self.rng_demand.integers(0, len(complements)))
                group = complements[comp_idx]
            basket.append(self._pick_sku_from_group(group, allow_bulky=allow_bulky))
        return basket

    def sample_basket_order_profile(
        self,
        store_id: int,
        tod_min: Optional[float] = None,
        item_count: Optional[int] = None,
        allow_bulky: bool = True,
    ) -> Dict[str, Any]:
        """Sample full basket SKUs, value, weight, and customer preference flags."""
        basket = self.sample_correlated_basket(
            item_count=item_count, tod_min=tod_min, allow_bulky=allow_bulky
        )
        gated_share = (
            BENGALURU_DARK_STORES[store_id].gated_society_share
            if 0 <= store_id < len(BENGALURU_DARK_STORES)
            else 0.45
        )
        return {
            "sku_ids": [sku.sku_id for sku in basket],
            "item_count": len(basket),
            "basket_value_inr": round(sum(sku.price_inr for sku in basket), 2),
            "basket_weight_kg": round(sum(sku.weight_kg for sku in basket), 3),
            "is_gated_society": bool(self.rng_demand.random() < gated_share),
            "accepts_substitution": bool(self.rng_demand.random() < 0.72),
            "accepts_flex_nudge": bool(self.rng_demand.random() < 0.30),
        }

    def sample_restock_arrival_min(
        self,
        scheduled_min: float = 420.0,
        jitter_min: float = 20.0,
    ) -> float:
        """Sample restock van arrival time with +-`jitter_min` via `rng_ops`."""
        jitter = _bounded_normal_jitter(
            self.rng_ops, scale=max(0.5, jitter_min * 0.5), max_abs=abs(jitter_min)
        )
        return round(max(0.0, float(scheduled_min) + jitter), 3)

    def schedule_restock_events(
        self,
        store_ids: Sequence[int],
        base_restock_mins: Sequence[float] = (360.0, 600.0),
        jitter_min: float = 20.0,
    ) -> Dict[int, List[float]]:
        """Generate deterministic jittered restock arrival times per store via `rng_ops`."""
        schedule: Dict[int, List[float]] = {}
        for sid in store_ids:
            times = sorted(
                self.sample_restock_arrival_min(base_m, jitter_min=jitter_min)
                for base_m in base_restock_mins
            )
            schedule[int(sid)] = times
        return schedule

    # ------------------------------------------------------------------
    # Model 4: Dark-Store & Rider Micro-Fluctuations
    # ------------------------------------------------------------------
    def is_shift_handover_window(self, tod_min: float) -> bool:
        """Return True if `tod_min` falls inside a 10-min picker shift handover dip."""
        t = float(tod_min)
        return any(start <= t < end for start, end in self.shift_handover_windows)

    def picker_throughput_multiplier(self, tod_min: float) -> float:
        """Return picker throughput multiplier (0.85 during 10-min shift handover, else 1.0)."""
        return self.handover_dip_mult if self.is_shift_handover_window(tod_min) else 1.0

    def sample_pick_duration_min(
        self,
        item_count: int,
        tod_min: Optional[float] = None,
        store_capacity_mult: float = 1.0,
    ) -> float:
        """Sample shifted-Lognormal picker service time adjusted for handover dips (`rng_ops`)."""
        cur_tod = self._current_tod_min if tod_min is None else float(tod_min)
        items = max(1, int(item_count))

        base_shift = 0.52 + 0.11 * items
        tail_scale = 0.42 + 0.05 * items
        lognorm_tail = float(
            self.rng_ops.lognormal(mean=math.log(tail_scale), sigma=0.45)
        )
        raw_min = base_shift + lognorm_tail

        eff_mult = max(
            0.05, float(store_capacity_mult) * self.picker_throughput_multiplier(cur_tod)
        )
        return round(min(18.0, max(0.70, raw_min / eff_mult)), 3)

    def sample_rider_login_jitter_min(self, max_jitter_min: float = 8.0) -> float:
        """Sample rider shift login jitter strictly within +-`max_jitter_min` via `rng_ops`."""
        jitter = _bounded_normal_jitter(
            self.rng_ops,
            scale=max(0.5, max_jitter_min * 0.5),
            max_abs=abs(max_jitter_min),
        )
        return round(jitter, 3)

    def sample_rider_churn(
        self,
        dt_min: float = 0.25,
        hourly_churn_rate: float = 0.015,
    ) -> bool:
        """Sample stochastic rider offline churn event over `dt_min` via `rng_ops`."""
        if dt_min <= 0.0 or hourly_churn_rate <= 0.0:
            return False
        prob = 1.0 - math.exp(-float(hourly_churn_rate) * (float(dt_min) / 60.0))
        return bool(self.rng_ops.random() < prob)

    def sample_stochastic_break_min(
        self,
        base_break_min: float = MANDATORY_BREAK_MIN,
    ) -> float:
        """Sample mandatory rest break duration (>= 15.0 min always) via `rng_ops`."""
        floor = max(MANDATORY_BREAK_MIN, float(base_break_min))
        extra = min(5.0, float(self.rng_ops.exponential(1.2)))
        return round(floor + extra, 3)

    def sample_handover_min(
        self,
        is_gated_society: bool = False,
        extra_gridlock_min: float = 0.0,
    ) -> float:
        """Sample heavy-tailed apartment/COD handover dwell via `rng_ops`."""
        if is_gated_society:
            base = 0.70
            tail = float(self.rng_ops.lognormal(mean=math.log(0.65), sigma=0.58))
        else:
            base = 0.32
            tail = float(self.rng_ops.lognormal(mean=math.log(0.30), sigma=0.42))
        total = base + tail + max(0.0, float(extra_gridlock_min))
        return round(min(15.0, max(0.35, total)), 3)

    # ------------------------------------------------------------------
    # Obstacle-Scoped CRN Helpers (strictly isolated in `rng_obstacles`)
    # ------------------------------------------------------------------
    def sample_obstacle_dropout_ids(
        self,
        candidate_ids: Sequence[int],
        dropout_pct: float,
    ) -> List[int]:
        """Select a deterministic-count subset of rider IDs to drop using `rng_obstacles`."""
        if not candidate_ids or dropout_pct <= 0.0:
            return []
        frac = min(1.0, max(0.0, float(dropout_pct) / 100.0))
        k = int(round(len(candidate_ids) * frac))
        if k <= 0:
            return []
        pool = np.array(sorted(candidate_ids), dtype=np.int64)
        k = min(k, len(pool))
        chosen = self.rng_obstacles.choice(pool, size=k, replace=False)
        return sorted(int(rid) for rid in chosen)

    def sample_obstacle_breakdown_riders(
        self,
        candidate_rider_ids: Sequence[int],
        count: int = 1,
    ) -> List[int]:
        """Sample rider breakdown IDs strictly from `rng_obstacles`."""
        if not candidate_rider_ids or count <= 0:
            return []
        pool = np.array(sorted(candidate_rider_ids), dtype=np.int64)
        k = min(int(count), len(pool))
        chosen = self.rng_obstacles.choice(pool, size=k, replace=False)
        return sorted(int(rid) for rid in chosen)
