"""Stackable 10-type Chaos & Obstacle Orchestrator with strict safety physics bounds.

Composes concurrent real-world disruptions (`SKU_STOCKOUT`, `FLEET_SHORTAGE`,
`WEATHER_STORM`, `ROAD_WATERLOGGING`, `FLASH_DEMAND_SURGE`, `STORE_PICKER_OUTAGE`,
`RIDER_BREAKDOWN`, `RESTOCK_VAN_DELAY`, `GATE_GRIDLOCK`, `FLEET_FATIGUE_WAVE`)
without ever relaxing hard speed or break safety caps.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple, Union

import yaml

from engine.core.sku_graph import SKUGraph
from engine.shared.config import (
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    settings,
)
from engine.shared.contracts import ActiveObstacle, ObstacleType
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    CLUSTER_CENTER_LAT,
    CLUSTER_CENTER_LON,
    KM_PER_DEG_LAT,
    KM_PER_DEG_LON,
    cell_neighbors,
    cell_to_latlng,
    haversine_km,
)

MIN_SPEED_FLOOR_KMH = 5.0
MAX_DEMAND_MULTIPLIER = 5.0
MAX_FLEET_DROPOUT_PCT = 65.0
MAX_HANDOVER_EXTRA_MIN = 10.0
MAX_RESTOCK_DELAY_MIN = 240.0
MAX_FATIGUE_PRELOAD_MIN = 110.0

_BELLANDUR_WATERLOG_CELLS: Tuple[str, ...] = tuple(
    cell_neighbors(BENGALURU_DARK_STORES[4].h3_cell, k=1)
)


@dataclass(frozen=True)
class StockoutTargetSpec:
    """Resolved SKU depletion specification from an active SKU_STOCKOUT obstacle."""

    obstacle_id: str
    store_ids: Tuple[int, ...]
    scope: str
    depletion_pct: float
    affected_order_share: float
    sku_ids: Tuple[str, ...]
    restock_min: Optional[float] = None


@dataclass(frozen=True)
class RiderBreakdownTrigger:
    """Actionable RIDER_BREAKDOWN trigger for the Twin physics layer."""

    obstacle_id: str
    rider_id: Optional[int]
    count: int
    mid_trip_only: bool
    start_min: float


@dataclass(frozen=True)
class FatigueWaveSpec:
    """Actionable FLEET_FATIGUE_WAVE specification shifting riders toward 120m cap."""

    obstacle_id: str
    preloaded_work_min: float
    affected_pct: float
    store_ids: Optional[Tuple[int, ...]]
    start_min: float


CHAOS_PRESETS: Dict[str, Dict[str, Any]] = {
    "PRESET_CASCADING_STOCKOUT": {
        "name": "Cascading Multi-Store Stockout + Van Delay",
        "description": (
            "DS-1 loses 60% A-SKUs and DS-2 loses 40% A-SKUs with a 90-minute "
            "restock van delay."
        ),
        "default_start_min": 690.0,
        "default_duration_min": 90.0,
        "obstacles": (
            {
                "suffix": "ds1-stockout",
                "obstacle_type": ObstacleType.SKU_STOCKOUT,
                "severity": 1.0,
                "params": {
                    "store_ids": [0],
                    "scope": "top_a_skus",
                    "depletion_pct": 60.0,
                    "affected_order_share": 0.60,
                    "restock_min": 90.0,
                },
            },
            {
                "suffix": "ds2-stockout",
                "obstacle_type": ObstacleType.SKU_STOCKOUT,
                "severity": 1.0,
                "params": {
                    "store_ids": [1],
                    "scope": "top_a_skus",
                    "depletion_pct": 40.0,
                    "affected_order_share": 0.40,
                    "restock_min": 90.0,
                },
            },
            {
                "suffix": "van-delay",
                "obstacle_type": ObstacleType.RESTOCK_VAN_DELAY,
                "severity": 1.0,
                "params": {
                    "store_ids": [0, 1],
                    "delay_min": 90.0,
                },
            },
        ),
    },
    "PRESET_FLEET_STRIKE_40": {
        "name": "40% City-Wide Fleet Strike",
        "description": (
            "Sudden -40% city-wide driver drop during evening peak (18:15-19:45)."
        ),
        "default_start_min": 675.0,  # 18:15
        "default_duration_min": 90.0,  # -> 19:45
        "obstacles": (
            {
                "suffix": "fleet-strike",
                "obstacle_type": ObstacleType.FLEET_SHORTAGE,
                "severity": 1.0,
                "params": {
                    "dropout_pct": 40.0,
                    "scope": "city",
                    "ramp_min": 2.0,
                },
            },
        ),
    },
    "PRESET_BLACK_SWAN_MONSOON": {
        "name": "Black Swan Monsoon + Fleet Drop + Waterlogging + DS-1 Outage",
        "description": (
            "45 mm/hr storm (14 km/h cap) + -30% fleet drop + Bellandur ORR "
            "waterlogging (7 km/h) + DS-1 50% picker outage simultaneously."
        ),
        "default_start_min": 690.0,
        "default_duration_min": 90.0,
        "obstacles": (
            {
                "suffix": "monsoon-storm",
                "obstacle_type": ObstacleType.WEATHER_STORM,
                "severity": 1.0,
                "params": {
                    "center_lat": CLUSTER_CENTER_LAT,
                    "center_lon": CLUSTER_CENTER_LON,
                    "radius_km": 6.0,
                    "intensity_mm_hr": 45.0,
                    "speed_cap_kmh": 14.0,
                    "demand_multiplier": 1.38,
                },
            },
            {
                "suffix": "fleet-drop",
                "obstacle_type": ObstacleType.FLEET_SHORTAGE,
                "severity": 1.0,
                "params": {
                    "dropout_pct": 30.0,
                    "scope": "city",
                    "ramp_min": 2.0,
                },
            },
            {
                "suffix": "bellandur-waterlog",
                "obstacle_type": ObstacleType.ROAD_WATERLOGGING,
                "severity": 1.0,
                "params": {
                    "zone": "Bellandur ORR",
                    "h3_cells": list(_BELLANDUR_WATERLOG_CELLS),
                    "speed_cap_kmh": 7.0,
                },
            },
            {
                "suffix": "ds1-picker-outage",
                "obstacle_type": ObstacleType.STORE_PICKER_OUTAGE,
                "severity": 1.0,
                "params": {
                    "store_id": 0,
                    "store_ids": [0],
                    "capacity_loss_pct": 50.0,
                    "full_shutdown": False,
                },
            },
        ),
    },
    "PRESET_DS1_TOTAL_SHUTDOWN": {
        "name": "DS-1 Koramangala Total Shutdown (60m)",
        "description": (
            "DS-1 Koramangala 100% closed for 60 minutes during evening peak, "
            "forcing full multi-store catchment absorption."
        ),
        "default_start_min": 690.0,
        "default_duration_min": 60.0,
        "obstacles": (
            {
                "suffix": "ds1-shutdown",
                "obstacle_type": ObstacleType.STORE_PICKER_OUTAGE,
                "severity": 1.0,
                "params": {
                    "store_id": 0,
                    "store_ids": [0],
                    "capacity_loss_pct": 100.0,
                    "full_shutdown": True,
                },
            },
        ),
    },
}


def build_chaos_preset(
    preset_name: str,
    start_min: Optional[float] = None,
    duration_min: Optional[float] = None,
) -> List[ActiveObstacle]:
    """Build deterministic ActiveObstacle list for one of the 4 extreme chaos presets."""
    if preset_name not in CHAOS_PRESETS:
        valid = ", ".join(sorted(CHAOS_PRESETS.keys()))
        raise ValueError(f"Unknown chaos preset '{preset_name}'. Expected one of: {valid}")

    spec = CHAOS_PRESETS[preset_name]
    eff_start = float(spec["default_start_min"] if start_min is None else start_min)
    eff_dur = float(spec["default_duration_min"] if duration_min is None else duration_min)
    eff_end = eff_start + max(1.0, eff_dur)
    slug = preset_name.lower().replace("_", "-")

    built: List[ActiveObstacle] = []
    for item in spec["obstacles"]:
        obs_id = f"{slug}-{item['suffix']}-{int(round(eff_start))}"
        built.append(
            ActiveObstacle(
                obstacle_id=obs_id,
                obstacle_type=item["obstacle_type"],
                severity=float(item.get("severity", 1.0)),
                start_min=eff_start,
                end_min=eff_end,
                params=dict(item["params"]),
                active=True,
                created_by="preset",
            )
        )
    return built


def _coerce_obstacle(obs: Union[ActiveObstacle, Dict[str, Any]]) -> ActiveObstacle:
    """Validate and normalize an ActiveObstacle model or raw dict."""
    if isinstance(obs, ActiveObstacle):
        return obs
    return ActiveObstacle.model_validate(obs)


def _resolve_target_store_ids(params: Dict[str, Any]) -> Optional[Tuple[int, ...]]:
    """Extract normalized store IDs from `store_id` or `store_ids` if present."""
    if "store_id" in params and params["store_id"] is not None:
        return (int(params["store_id"]),)
    raw = params.get("store_ids")
    if raw:
        return tuple(int(sid) for sid in raw)
    return None


def _matches_store(params: Dict[str, Any], store_id: Optional[int]) -> bool:
    """Return True if obstacle params target `store_id` (or are citywide)."""
    if params.get("scope") == "city":
        return True
    targets = _resolve_target_store_ids(params)
    if not targets or store_id is None:
        return True
    return int(store_id) in targets


def _try_cell_latlon(h3_cell: str) -> Optional[Tuple[float, float]]:
    """Convert H3 string to (lat, lon) if valid, else return None for synthetic IDs."""
    if not h3_cell:
        return None
    try:
        return cell_to_latlng(h3_cell)
    except Exception:
        return None


def _point_in_polygon(
    lat: float, lon: float, polygon: Sequence[Sequence[float]]
) -> bool:
    """Ray-casting point-in-polygon check over [(lat, lon), ...] vertices."""
    n = len(polygon)
    if n < 3:
        return False
    inside = False
    j = n - 1
    for i in range(n):
        yi, xi = float(polygon[i][0]), float(polygon[i][1])
        yj, xj = float(polygon[j][0]), float(polygon[j][1])
        intersects = ((yi > lat) != (yj > lat)) and (
            lon < (xj - xi) * (lat - yi) / ((yj - yi) if abs(yj - yi) > 1e-12 else 1e-12) + xi
        )
        if intersects:
            inside = not inside
        j = i
    return inside


def _storm_covers_cell(obs: ActiveObstacle, sim_min: float, h3_cell: str) -> bool:
    """Return True if WEATHER_STORM covers `h3_cell` at `sim_min`."""
    params = obs.params or {}
    radius_km = params.get("radius_km")
    center_lat = params.get("center_lat")
    center_lon = params.get("center_lon")
    if radius_km is None or center_lat is None or center_lon is None:
        return True

    cell_pos = _try_cell_latlon(h3_cell)
    if cell_pos is None:
        return True

    s_lat = float(center_lat)
    s_lon = float(center_lon)
    drift = params.get("drift_vector")
    if drift is not None:
        elapsed = max(0.0, float(sim_min) - float(obs.start_min))
        if isinstance(drift, dict):
            if "dlat_per_min" in drift or "dlon_per_min" in drift:
                s_lat += float(drift.get("dlat_per_min", 0.0)) * elapsed
                s_lon += float(drift.get("dlon_per_min", 0.0)) * elapsed
            else:
                dx = float(drift.get("dx_km_per_min", 0.0)) * elapsed
                dz = float(drift.get("dz_km_per_min", 0.0)) * elapsed
                s_lat -= dz / KM_PER_DEG_LAT
                s_lon += dx / KM_PER_DEG_LON
        elif isinstance(drift, (list, tuple)) and len(drift) >= 2:
            d0, d1 = float(drift[0]), float(drift[1])
            s_lat -= (d1 * elapsed) / KM_PER_DEG_LAT
            s_lon += (d0 * elapsed) / KM_PER_DEG_LON

    return haversine_km(cell_pos[0], cell_pos[1], s_lat, s_lon) <= float(radius_km)


def _waterlogging_covers_cell(obs: ActiveObstacle, h3_cell: str) -> bool:
    """Return True if ROAD_WATERLOGGING affects `h3_cell`."""
    params = obs.params or {}
    cells = params.get("h3_cells") or []
    polygon = params.get("polygon") or []
    blocked_edges = params.get("blocked_edges") or []

    if cells:
        return h3_cell in cells
    if polygon:
        cell_pos = _try_cell_latlon(h3_cell)
        return cell_pos is not None and _point_in_polygon(
            cell_pos[0], cell_pos[1], polygon
        )
    return not blocked_edges


def _yaml_safe_value(value: Any) -> Any:
    """Recursively convert tuples/Enums into YAML-safe Python primitives."""
    if isinstance(value, dict):
        return {str(k): _yaml_safe_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_yaml_safe_value(v) for v in value]
    if hasattr(value, "value"):
        return value.value
    return value


class ObstacleOrchestrator:
    """Manages and composes all 10 stackable chaos obstacles within hard physics bounds."""

    def __init__(
        self,
        obstacles: Optional[Iterable[Union[ActiveObstacle, Dict[str, Any]]]] = None,
        sku_graph: Optional[SKUGraph] = None,
    ) -> None:
        """Initialize obstacle registry, optional SKU catalog cache, and trigger tracking."""
        self.obstacles: Dict[str, ActiveObstacle] = {}
        self._sku_graph: Optional[SKUGraph] = sku_graph
        self._consumed_breakdowns: set[str] = set()
        self._consumed_fatigue_waves: set[str] = set()
        if obstacles is not None:
            for item in obstacles:
                self.upsert(item)

    def _get_sku_graph(self, override: Optional[SKUGraph] = None) -> SKUGraph:
        """Return provided or lazily instantiated SKUGraph."""
        if override is not None:
            return override
        if self._sku_graph is None:
            self._sku_graph = SKUGraph()
        return self._sku_graph

    def upsert(
        self, obs: Union[ActiveObstacle, Dict[str, Any]]
    ) -> ActiveObstacle:
        """Insert or replace an ActiveObstacle by `obstacle_id`."""
        model = _coerce_obstacle(obs)
        self.obstacles[model.obstacle_id] = model
        return model

    def patch_obstacle(
        self,
        obstacle_id: str,
        severity: Optional[float] = None,
        params: Optional[Dict[str, Any]] = None,
        active: Optional[bool] = None,
        start_min: Optional[float] = None,
        end_min: Optional[float] = None,
        clear_end_min: bool = False,
    ) -> ActiveObstacle:
        """Live-tune severity, merged params, active state, or window mid-run."""
        if obstacle_id not in self.obstacles:
            raise KeyError(f"Unknown obstacle_id={obstacle_id}")

        cur = self.obstacles[obstacle_id]
        merged_params = dict(cur.params)
        if params:
            merged_params.update(params)

        next_end = None if clear_end_min else (cur.end_min if end_min is None else float(end_min))
        updated = ActiveObstacle(
            obstacle_id=cur.obstacle_id,
            obstacle_type=cur.obstacle_type,
            severity=cur.severity if severity is None else float(severity),
            start_min=cur.start_min if start_min is None else float(start_min),
            end_min=next_end,
            params=merged_params,
            active=cur.active if active is None else bool(active),
            created_by=cur.created_by,
        )
        self.obstacles[obstacle_id] = updated
        return updated

    def remove(self, obstacle_id: str) -> Optional[ActiveObstacle]:
        """Remove an obstacle immediately and return it if present."""
        self._consumed_breakdowns.discard(obstacle_id)
        self._consumed_fatigue_waves.discard(obstacle_id)
        return self.obstacles.pop(obstacle_id, None)

    def deactivate(self, obstacle_id: str) -> Optional[ActiveObstacle]:
        """Deactivate an obstacle while preserving it for YAML replay history."""
        if obstacle_id not in self.obstacles:
            return None
        return self.patch_obstacle(obstacle_id, active=False)

    def clear(self) -> None:
        """Clear all registered obstacles and one-shot consumption markers."""
        self.obstacles.clear()
        self._consumed_breakdowns.clear()
        self._consumed_fatigue_waves.clear()

    def list_all(self) -> List[ActiveObstacle]:
        """Return all registered obstacles deterministically sorted by start_min and ID."""
        return sorted(
            self.obstacles.values(), key=lambda o: (float(o.start_min), o.obstacle_id)
        )

    def active_at(self, sim_min: float) -> List[ActiveObstacle]:
        """Return all obstacles active at `sim_min` under [start_min, end_min) bounds."""
        t = float(sim_min)
        return [
            obs
            for obs in self.obstacles.values()
            if obs.active
            and float(obs.start_min) <= t
            and (obs.end_min is None or t < float(obs.end_min))
        ]

    def apply_preset(
        self,
        preset_name: str,
        start_min: Optional[float] = None,
        duration_min: Optional[float] = None,
    ) -> List[ActiveObstacle]:
        """Build and upsert all obstacles for `preset_name`, returning the injected list."""
        built = build_chaos_preset(
            preset_name=preset_name, start_min=start_min, duration_min=duration_min
        )
        for obs in built:
            self.upsert(obs)
        return built

    # ------------------------------------------------------------------
    # Strict Physics Composition Helpers across all 10 Obstacle Types
    # ------------------------------------------------------------------
    def effective_speed_cap(
        self,
        sim_min: float,
        h3_cell: str,
        base_speed: float,
        ou_mult: float,
    ) -> Tuple[float, bool]:
        """Compose weather & waterlogging speed caps strictly within [5.0, 28.0/18.0]."""
        cap = MAX_SPEED_DRY_KMH
        raining = False
        waterlog_mult = 1.0

        for obs in self.active_at(sim_min):
            params = obs.params or {}
            if obs.obstacle_type == ObstacleType.WEATHER_STORM:
                if not _storm_covers_cell(obs, sim_min, h3_cell):
                    continue
                raining = True
                if params.get("speed_cap_kmh") is not None:
                    storm_cap = float(params["speed_cap_kmh"])
                else:
                    mm_hr = float(params.get("intensity_mm_hr", 25.0)) * max(
                        0.0, float(obs.severity)
                    )
                    storm_cap = max(12.0, MAX_SPEED_RAIN_KMH - 0.10 * mm_hr)
                cap = min(cap, min(MAX_SPEED_RAIN_KMH, max(MIN_SPEED_FLOOR_KMH, storm_cap)))
            elif obs.obstacle_type == ObstacleType.ROAD_WATERLOGGING:
                if not _waterlogging_covers_cell(obs, h3_cell):
                    continue
                wl_cap = float(params.get("speed_cap_kmh", 7.0))
                cap = min(cap, max(4.0, min(MAX_SPEED_DRY_KMH, wl_cap)))
                waterlog_mult = min(waterlog_mult, float(params.get("speed_mult", 0.5)))

        legal_cap = MAX_SPEED_RAIN_KMH if raining else MAX_SPEED_DRY_KMH
        cap = min(cap, legal_cap)
        raw_speed = float(base_speed) * float(ou_mult) * waterlog_mult
        bounded = min(cap, raw_speed)
        return (round(max(MIN_SPEED_FLOOR_KMH, bounded), 4), raining)

    def blocked_edges_at(self, sim_min: float) -> List[Any]:
        """Return list of road edges blocked by active ROAD_WATERLOGGING obstacles."""
        blocked: List[Any] = []
        for obs in self.active_at(sim_min):
            if obs.obstacle_type == ObstacleType.ROAD_WATERLOGGING:
                edges = (obs.params or {}).get("blocked_edges") or []
                blocked.extend(edges)
        return blocked

    def is_edge_blocked(self, sim_min: float, edge: Any) -> bool:
        """Return True if `edge` is explicitly blocked by active ROAD_WATERLOGGING."""
        return edge in self.blocked_edges_at(sim_min)

    def effective_demand_multiplier(
        self,
        sim_min: float,
        h3_cell: Optional[str] = None,
        store_id: Optional[int] = None,
    ) -> float:
        """Compose stacked demand surges strictly capped at min(5.0, prod(multipliers))."""
        mult = 1.0
        for obs in self.active_at(sim_min):
            params = obs.params or {}
            sev = max(0.0, float(obs.severity))
            if obs.obstacle_type == ObstacleType.FLASH_DEMAND_SURGE:
                target_cells = (
                    params.get("target_h3_cells") or params.get("h3_cells") or []
                )
                if target_cells and h3_cell is not None and h3_cell not in target_cells:
                    continue
                if not _matches_store(params, store_id):
                    continue
                raw_m = max(1.0, float(params.get("multiplier", 2.0)))
                mult *= 1.0 + (raw_m - 1.0) * sev
            elif obs.obstacle_type == ObstacleType.WEATHER_STORM:
                if h3_cell is not None and not _storm_covers_cell(obs, sim_min, h3_cell):
                    continue
                if params.get("demand_multiplier") is not None:
                    raw_m = max(1.0, float(params["demand_multiplier"]))
                else:
                    mm_hr = float(params.get("intensity_mm_hr", 25.0))
                    raw_m = 1.0 + min(0.55, max(0.15, 0.15 + 0.005 * mm_hr))
                mult *= 1.0 + (raw_m - 1.0) * sev

        return round(min(MAX_DEMAND_MULTIPLIER, max(0.1, mult)), 4)

    def effective_fleet_dropout_pct(
        self,
        sim_min: float,
        store_id: Optional[int] = None,
    ) -> float:
        """Compute stacked FLEET_SHORTAGE dropout percentage (capped at 65%)."""
        drop = 0.0
        for obs in self.active_at(sim_min):
            if obs.obstacle_type != ObstacleType.FLEET_SHORTAGE:
                continue
            params = obs.params or {}
            if not _matches_store(params, store_id):
                continue
            ramp_min = float(params.get("ramp_min", 0.0))
            if ramp_min > 0.0:
                elapsed = max(0.0, float(sim_min) - float(obs.start_min))
                ramp_factor = min(1.0, elapsed / ramp_min)
            else:
                ramp_factor = 1.0
            raw_drop = max(0.0, float(params.get("dropout_pct", 20.0)))
            drop = min(
                MAX_FLEET_DROPOUT_PCT,
                drop + raw_drop * max(0.0, float(obs.severity)) * ramp_factor,
            )
        return round(drop, 4)

    def effective_picker_capacity(
        self,
        sim_min: float,
        store_id: int,
        base_pickers: int,
    ) -> Tuple[int, bool]:
        """Return `(active_pickers, full_shutdown)` under STORE_PICKER_OUTAGE."""
        total_loss_pct = 0.0
        full_shutdown = False
        for obs in self.active_at(sim_min):
            if obs.obstacle_type != ObstacleType.STORE_PICKER_OUTAGE:
                continue
            params = obs.params or {}
            if not _matches_store(params, store_id):
                continue
            if bool(params.get("full_shutdown", False)):
                full_shutdown = True
                total_loss_pct = 100.0
                break
            loss_pct = max(
                0.0, float(params.get("capacity_loss_pct", 50.0)) * max(0.0, obs.severity)
            )
            total_loss_pct = min(100.0, total_loss_pct + loss_pct)

        if full_shutdown or total_loss_pct >= 100.0 or base_pickers <= 0:
            return (0, full_shutdown or total_loss_pct >= 100.0)
        remaining = int(round(base_pickers * (1.0 - total_loss_pct / 100.0)))
        return (max(1, remaining), False)

    def effective_handover_extra_min(
        self,
        sim_min: float,
        h3_cell: str,
    ) -> float:
        """Return stacked GATE_GRIDLOCK extra handover dwell in minutes."""
        extra = 0.0
        for obs in self.active_at(sim_min):
            if obs.obstacle_type != ObstacleType.GATE_GRIDLOCK:
                continue
            params = obs.params or {}
            cells = params.get("h3_cells") or []
            if cells and h3_cell not in cells:
                continue
            add = max(0.0, float(params.get("extra_handover_min", 2.5))) * max(
                0.0, float(obs.severity)
            )
            extra = min(MAX_HANDOVER_EXTRA_MIN, extra + add)
        return round(extra, 4)

    def effective_restock_delay_min(
        self,
        sim_min: float,
        store_id: int,
    ) -> float:
        """Return stacked RESTOCK_VAN_DELAY delay (min) affecting `store_id`."""
        delay = 0.0
        for obs in self.active_at(sim_min):
            if obs.obstacle_type != ObstacleType.RESTOCK_VAN_DELAY:
                continue
            params = obs.params or {}
            if not _matches_store(params, store_id):
                continue
            raw_delay = max(0.0, float(params.get("delay_min", 60.0))) * max(
                0.0, float(obs.severity)
            )
            delay = min(MAX_RESTOCK_DELAY_MIN, delay + raw_delay)
        return round(delay, 4)

    def _resolve_stockout_sku_ids(
        self,
        params: Dict[str, Any],
        depletion_pct: float,
        sku_graph: Optional[SKUGraph],
    ) -> Tuple[str, ...]:
        """Resolve concrete target SKU IDs for an active SKU_STOCKOUT obstacle."""
        explicit = params.get("sku_ids") or []
        if explicit:
            return tuple(str(sid) for sid in explicit)

        graph = self._get_sku_graph(sku_graph)
        scope = str(params.get("scope", "top_a_skus"))
        category = params.get("category")

        if scope == "category" or category:
            cat_name = str(category or "Dairy & Breakfast")
            pool = [
                sku.sku_id
                for sku in graph.all_skus()
                if sku.category.lower() == cat_name.lower()
            ]
        else:
            # Default: top_a_skus (prioritize flagship A-SKUs first for deterministic impact)
            flagship_a = [
                sku.sku_id
                for sku in graph.all_skus()
                if sku.abc_class == "A" and sku.sku_id.startswith("sku-") and len(sku.sku_id) <= 10
            ]
            other_a = [
                sku.sku_id
                for sku in graph.all_skus()
                if sku.abc_class == "A" and sku.sku_id not in flagship_a
            ]
            pool = flagship_a + other_a

        if not pool:
            return ()
        frac = min(1.0, max(0.0, depletion_pct / 100.0))
        take_n = max(1, int(round(len(pool) * frac))) if frac > 0.0 else 0
        return tuple(pool[:take_n])

    def effective_stockout_targets(
        self,
        sim_min: float,
        store_id: Optional[int] = None,
        sku_graph: Optional[SKUGraph] = None,
    ) -> List[StockoutTargetSpec]:
        """Return resolved StockoutTargetSpec list for active SKU_STOCKOUT obstacles."""
        targets: List[StockoutTargetSpec] = []
        all_store_ids = tuple(s.store_id for s in BENGALURU_DARK_STORES)

        for obs in self.active_at(sim_min):
            if obs.obstacle_type != ObstacleType.SKU_STOCKOUT:
                continue
            params = obs.params or {}
            if not _matches_store(params, store_id):
                continue

            resolved_stores = _resolve_target_store_ids(params) or all_store_ids
            depletion_pct = min(
                100.0,
                max(0.0, float(params.get("depletion_pct", 50.0)) * max(0.0, obs.severity)),
            )
            order_share = min(
                1.0,
                max(
                    0.0,
                    float(params.get("affected_order_share", depletion_pct / 100.0)),
                ),
            )
            sku_ids = self._resolve_stockout_sku_ids(params, depletion_pct, sku_graph)
            restock_val = params.get("restock_min")
            targets.append(
                StockoutTargetSpec(
                    obstacle_id=obs.obstacle_id,
                    store_ids=resolved_stores,
                    scope=str(params.get("scope", "top_a_skus")),
                    depletion_pct=round(depletion_pct, 4),
                    affected_order_share=round(order_share, 4),
                    sku_ids=sku_ids,
                    restock_min=float(restock_val) if restock_val is not None else None,
                )
            )
        return targets

    def pending_breakdowns(
        self,
        sim_min: float,
        consume: bool = False,
    ) -> List[RiderBreakdownTrigger]:
        """Return unconsumed active RIDER_BREAKDOWN triggers at `sim_min`."""
        triggers: List[RiderBreakdownTrigger] = []
        for obs in self.active_at(sim_min):
            if obs.obstacle_type != ObstacleType.RIDER_BREAKDOWN:
                continue
            if obs.obstacle_id in self._consumed_breakdowns:
                continue
            params = obs.params or {}
            rider_id = (
                int(params["rider_id"])
                if params.get("rider_id") is not None
                else None
            )
            count = max(1, int(params.get("count", 1)))
            triggers.append(
                RiderBreakdownTrigger(
                    obstacle_id=obs.obstacle_id,
                    rider_id=rider_id,
                    count=count,
                    mid_trip_only=bool(params.get("mid_trip_only", True)),
                    start_min=float(obs.start_min),
                )
            )
            if consume:
                self._consumed_breakdowns.add(obs.obstacle_id)
        return triggers

    def mark_breakdown_consumed(self, obstacle_id: str) -> None:
        """Mark a RIDER_BREAKDOWN trigger as applied so it fires only once."""
        self._consumed_breakdowns.add(obstacle_id)

    def fatigue_wave_targets(
        self,
        sim_min: float,
        consume: bool = False,
    ) -> List[FatigueWaveSpec]:
        """Return unconsumed active FLEET_FATIGUE_WAVE specs at `sim_min`."""
        specs: List[FatigueWaveSpec] = []
        for obs in self.active_at(sim_min):
            if obs.obstacle_type != ObstacleType.FLEET_FATIGUE_WAVE:
                continue
            if obs.obstacle_id in self._consumed_fatigue_waves:
                continue
            params = obs.params or {}
            preload = min(
                MAX_FATIGUE_PRELOAD_MIN,
                max(0.0, float(params.get("preloaded_work_min", 75.0)) * max(0.0, obs.severity)),
            )
            affected_pct = min(
                100.0,
                max(0.0, float(params.get("affected_pct", 30.0))),
            )
            specs.append(
                FatigueWaveSpec(
                    obstacle_id=obs.obstacle_id,
                    preloaded_work_min=round(preload, 2),
                    affected_pct=round(affected_pct, 2),
                    store_ids=_resolve_target_store_ids(params),
                    start_min=float(obs.start_min),
                )
            )
            if consume:
                self._consumed_fatigue_waves.add(obs.obstacle_id)
        return specs

    def mark_fatigue_wave_consumed(self, obstacle_id: str) -> None:
        """Mark a FLEET_FATIGUE_WAVE obstacle as applied."""
        self._consumed_fatigue_waves.add(obstacle_id)

    # ------------------------------------------------------------------
    # Deterministic Chaos Replay YAML Export & Import
    # ------------------------------------------------------------------
    def export_obstacles_yaml(
        self,
        scenario_id: str = "CHAOS-REPLAY",
        seed: int = settings.DEFAULT_SCENARIO_SEED,
        duration_min: float = 960.0,
        path: Optional[Union[str, Path]] = None,
    ) -> str:
        """Serialize registered obstacles to deterministic YAML for bit-exact replay."""
        payload = {
            "scenario_id": str(scenario_id),
            "seed": int(seed),
            "duration_min": float(duration_min),
            "obstacles": [
                {
                    "obstacle_id": obs.obstacle_id,
                    "obstacle_type": obs.obstacle_type.value,
                    "severity": float(obs.severity),
                    "start_min": float(obs.start_min),
                    "end_min": float(obs.end_min) if obs.end_min is not None else None,
                    "active": bool(obs.active),
                    "created_by": str(obs.created_by),
                    "params": _yaml_safe_value(obs.params),
                }
                for obs in self.list_all()
            ],
        }
        yaml_text = yaml.safe_dump(payload, sort_keys=False, default_flow_style=False)
        if path is not None:
            out_path = Path(path)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(yaml_text, encoding="utf-8")
        return yaml_text

    def import_obstacles_yaml(
        self,
        yaml_text_or_path: Union[str, Path],
        replace: bool = False,
    ) -> List[ActiveObstacle]:
        """Load obstacles from exported YAML text or file path into the orchestrator."""
        if isinstance(yaml_text_or_path, Path) or (
            isinstance(yaml_text_or_path, str)
            and "\n" not in yaml_text_or_path
            and Path(yaml_text_or_path).exists()
        ):
            raw_text = Path(yaml_text_or_path).read_text(encoding="utf-8")
        else:
            raw_text = str(yaml_text_or_path)

        parsed = yaml.safe_load(raw_text) or {}
        if replace:
            self.clear()

        loaded: List[ActiveObstacle] = []
        for item in parsed.get("obstacles", []):
            loaded.append(self.upsert(item))
        return loaded
