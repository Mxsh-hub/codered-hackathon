"""SimPy discrete-event Bengaluru World Twin, ScenarioLoader, and Hard Physics Safety Layer."""

from __future__ import annotations

import hashlib
import math
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple, Union

import simpy
import yaml
from pydantic import BaseModel, ConfigDict, Field

from engine.core.sku_graph import SKUGraph
from engine.shared.config import (
    DEFAULT_TICK_SEC,
    MANDATORY_BREAK_MIN,
    MANDATORY_BREAK_TRIGGER_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    SAFETY_CONSTANTS,
    SLA_TARGET_MIN,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
    SafetyConstants,
)
from engine.shared.contracts import (
    ActiveObstacle,
    BatchAssignment,
    DarkStoreState,
    DecomposedETA,
    DispatchPlan,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    OrderStatus,
    RepositionCommand,
    RescueCommand,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    CLUSTER_CENTER_LAT,
    CLUSTER_CENTER_LON,
    build_road_polyline,
    cell_neighbors,
    cluster_h3_grid,
    euclidean_km,
    latlng_to_cell,
    latlon_to_local_km,
    local_km_to_h3,
    local_km_to_latlon,
    road_distance_km,
)
from engine.world.fluctuations import StochasticFluctuationField
from engine.world.obstacles import ObstacleOrchestrator, StockoutTargetSpec

RIDER_FIRST_NAMES: Tuple[str, ...] = (
    "Arjun", "Karthik", "Rohan", "Vikram", "Deepak", "Suresh", "Manoj", "Praveen",
    "Kiran", "Naveen", "Rahul", "Harish", "Ganesh", "Santhosh", "Rajesh", "Chetan",
    "Vinay", "Nithin", "Akash", "Darshan", "Mahesh", "Ramesh", "Lokesh", "Umesh",
)

SCENARIO_ID_TO_FILE: Dict[str, Path] = {
    "SC-01": Path("data/scenarios/sc01_monsoon_stockout.yaml"),
    "SC-02": Path("data/scenarios/sc02_dry_peak_stockout.yaml"),
    "SC-03": Path("data/scenarios/sc03_extreme_surge_rain.yaml"),
}

DEFAULT_FLEET_SHIFTS: Tuple[Dict[str, Any], ...] = (
    {"shift_id": 1, "count": 38, "start_min": 0, "end_min": 480},
    {"shift_id": 2, "count": 22, "start_min": 60, "end_min": 540},
    {"shift_id": 3, "count": 38, "start_min": 420, "end_min": 900},
    {"shift_id": 4, "count": 40, "start_min": 540, "end_min": 960},
)


def format_sim_clock(sim_min: float, start_hour: int = 7) -> str:
    """Format simulation minutes from start_hour as HH:MM:SS."""
    total_sec = max(0, int(math.floor(sim_min * 60.0)))
    hrs = (total_sec // 3600) + start_hour
    mins = (total_sec % 3600) // 60
    secs = total_sec % 60
    return f"{hrs:02d}:{mins:02d}:{secs:02d}"


class ScenarioConfig(BaseModel):
    """Normalized YAML scenario specification for SimPyWorldTwin."""

    model_config = ConfigDict(extra="ignore")

    scenario_id: str = "SC-01"
    name: str = "Bengaluru Scenario"
    short_label: str = ""
    description: str = ""
    seed: int = 2026
    duration_min: float = Field(default=960.0, gt=0.0)
    start_hour: int = 7
    tick_sec: int = DEFAULT_TICK_SEC
    road_detour_factor: float = ROAD_DETOUR_FACTOR
    demand_scale: float = 1.0
    stores: List[Dict[str, Any]] = Field(default_factory=list)
    fleet_shifts: List[Dict[str, Any]] = Field(default_factory=list)
    safety_guardrails: Dict[str, Any] = Field(default_factory=dict)
    stochastic_fluctuations: Dict[str, Any] = Field(default_factory=dict)
    disruptions: List[Dict[str, Any]] = Field(default_factory=list)
    obstacles: List[ActiveObstacle] = Field(default_factory=list)


class ScenarioLoader:
    """Loads YAML scenario files and converts disruptions into ActiveObstacles."""

    @classmethod
    def resolve_path(cls, scenario: Union[str, Path]) -> Path:
        """Resolve scenario ID ('SC-01') or filesystem path to a YAML Path."""
        if isinstance(scenario, Path):
            return scenario
        key = str(scenario).strip()
        upper = key.upper()
        if upper in SCENARIO_ID_TO_FILE:
            candidate = SCENARIO_ID_TO_FILE[upper]
            if candidate.is_file():
                return candidate
            repo_root = Path(__file__).resolve().parent.parent.parent
            return repo_root / candidate
        path = Path(key)
        if path.is_file():
            return path
        repo_root = Path(__file__).resolve().parent.parent.parent
        rel = repo_root / key
        if rel.is_file():
            return rel
        raise FileNotFoundError(f"Scenario file not found for '{scenario}'")

    @classmethod
    def disruptions_to_obstacles(
        cls,
        disruptions: Sequence[Dict[str, Any]],
        scenario_id: str = "custom",
    ) -> List[ActiveObstacle]:
        """Convert legacy scenario disruption entries into normalized ActiveObstacles."""
        slug = scenario_id.lower().replace("_", "-")
        converted: List[ActiveObstacle] = []
        for idx, item in enumerate(disruptions):
            dtype = str(item.get("type", "")).lower()
            start_min = float(item.get("start_min", 0.0))
            end_val = item.get("end_min")
            end_min = float(end_val) if end_val is not None else None

            if dtype == "monsoon_rain_and_fleet_drop":
                speed_cap = float(item.get("speed_cap_kmh", OPERATING_SPEED_RAIN_KMH))
                demand_mult = float(item.get("demand_multiplier", 1.32))
                converted.append(
                    ActiveObstacle(
                        obstacle_id=f"{slug}-weather-{idx}",
                        obstacle_type=ObstacleType.WEATHER_STORM,
                        start_min=start_min,
                        end_min=end_min,
                        active=True,
                        created_by="scenario",
                        params={
                            "center_lat": CLUSTER_CENTER_LAT,
                            "center_lon": CLUSTER_CENTER_LON,
                            "radius_km": 6.0,
                            "intensity_mm_hr": 20.0,
                            "speed_cap_kmh": speed_cap,
                            "demand_multiplier": demand_mult,
                        },
                    )
                )
                drop_pct = float(item.get("fleet_dropout_pct", 0.0))
                if drop_pct > 0.0:
                    converted.append(
                        ActiveObstacle(
                            obstacle_id=f"{slug}-fleet-{idx}",
                            obstacle_type=ObstacleType.FLEET_SHORTAGE,
                            start_min=start_min,
                            end_min=end_min,
                            active=True,
                            created_by="scenario",
                            params={
                                "dropout_pct": drop_pct,
                                "scope": "city",
                                "ramp_min": 0.0,
                            },
                        )
                    )
            elif dtype == "store_sku_stockout":
                store_id = int(item.get("store_id", 0))
                share = float(item.get("affected_order_share", 0.35))
                restock = (end_min - start_min) if end_min is not None else 60.0
                converted.append(
                    ActiveObstacle(
                        obstacle_id=f"{slug}-stockout-{idx}",
                        obstacle_type=ObstacleType.SKU_STOCKOUT,
                        start_min=start_min,
                        end_min=end_min,
                        active=True,
                        created_by="scenario",
                        params={
                            "store_ids": [store_id],
                            "scope": "top_a_skus",
                            "depletion_pct": round(share * 100.0, 2),
                            "affected_order_share": share,
                            "restock_min": restock,
                        },
                    )
                )
        return converted

    @classmethod
    def load(cls, scenario: Union[str, Path]) -> ScenarioConfig:
        """Load and validate a YAML scenario into ScenarioConfig with ActiveObstacles."""
        path = cls.resolve_path(scenario)
        raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        scenario_id = str(raw.get("scenario_id", path.stem))

        raw_obstacles = raw.get("obstacles") or []
        if raw_obstacles:
            obstacles = [ActiveObstacle.model_validate(item) for item in raw_obstacles]
        else:
            obstacles = cls.disruptions_to_obstacles(
                raw.get("disruptions") or [], scenario_id=scenario_id
            )

        data = dict(raw)
        data["obstacles"] = obstacles
        return ScenarioConfig.model_validate(data)


@dataclass
class _ActiveTripPlan:
    """Internal physical execution state for a rider's assigned trip or queued trip."""

    store_id: int
    order_ids: List[int]
    stop_order_ids: List[int]
    store_dwell_min: float
    is_rendezvous: bool = False
    rendezvous_x_km: float = 0.0
    rendezvous_z_km: float = 0.0
    rendezvous_dwell_min: float = 0.5


@dataclass
class _RiderRuntime:
    """Private Twin kinematic and safety execution state per rider."""

    rider_id: int
    base_shift_start_min: float
    base_shift_end_min: float
    leg_kind: str = "NONE"  # NONE, TO_STORE, TO_RENDEZVOUS, STORE_DWELL, TO_DROP, HANDOVER, REPOS
    leg_from_x: float = 0.0
    leg_from_z: float = 0.0
    leg_to_x: float = 0.0
    leg_to_z: float = 0.0
    leg_total_km: float = 0.0
    leg_remaining_km: float = 0.0
    dwell_remaining_min: float = 0.0
    active_trip: Optional[_ActiveTripPlan] = None
    active_drop_idx: int = 0
    queued_trip: Optional[_ActiveTripPlan] = None
    queued_drop_km: float = 0.0
    breakdown_at_min: Optional[float] = None
    breakdown_until_min: Optional[float] = None
    sampled_handover_min: Dict[int, float] = field(default_factory=dict)


class SimPyWorldTwin:
    """
    Deterministic SimPy city-zone digital twin with hard physics safety enforcement.

    Simulates 5 Bengaluru dark stores, 4 overlapping shifts (38, 22, 38, 40 riders),
    1,500-SKU inventories (`SKUGraph`), continuous stochastic fluctuations
    (`StochasticFluctuationField`), 10 stackable obstacle types (`ObstacleOrchestrator`),
    and strict below-policy physical speed and mandatory rest-break invariants.
    """

    def __init__(
        self,
        scenario: Union[str, Path, ScenarioConfig] = "SC-01",
        seed: Optional[int] = None,
        session_id: Optional[str] = None,
        runtime_mode: RuntimeMode = RuntimeMode.SIMULATION,
        policy: Optional[Any] = None,
        intake_callback: Optional[Callable[..., Any]] = None,
        sku_graph: Optional[SKUGraph] = None,
        record_safety_ticks: bool = True,
    ) -> None:
        """Initialize SimPyWorldTwin from a scenario ID, YAML path, or ScenarioConfig."""
        self.scenario: ScenarioConfig = (
            scenario
            if isinstance(scenario, ScenarioConfig)
            else ScenarioLoader.load(scenario)
        )
        self.seed: int = int(self.scenario.seed if seed is None else seed)
        self.session_id: str = session_id or f"twin-{self.scenario.scenario_id.lower()}-{uuid.uuid4().hex[:8]}"
        self.runtime_mode: RuntimeMode = runtime_mode
        self.policy: Optional[Any] = policy
        self.intake_callback: Optional[Callable[..., Any]] = intake_callback
        self._custom_sku_graph: Optional[SKUGraph] = sku_graph
        self.record_safety_ticks: bool = bool(record_safety_ticks)

        self.dt_min: float = max(0.05, float(self.scenario.tick_sec) / 60.0)
        self.detour_factor: float = float(self.scenario.road_detour_factor)
        self.routing_mode: str = f"haversine_{self.detour_factor:.2f}x"
        self.osrm_active: bool = False
        self.safety: SafetyConstants = self._build_safety_constants()
        self.h3_grid: Tuple[str, ...] = tuple(cluster_h3_grid())

        self.reset(seed=self.seed)

    def _build_safety_constants(self) -> SafetyConstants:
        """Merge scenario safety_guardrails with immutable hard safety floors/caps."""
        raw = self.scenario.safety_guardrails or {}
        return SafetyConstants(
            max_speed_dry_kmh=min(MAX_SPEED_DRY_KMH, float(raw.get("max_speed_dry_kmh", MAX_SPEED_DRY_KMH))),
            max_speed_rain_kmh=min(MAX_SPEED_RAIN_KMH, float(raw.get("max_speed_rain_kmh", MAX_SPEED_RAIN_KMH))),
            operating_speed_dry_kmh=SAFETY_CONSTANTS.operating_speed_dry_kmh,
            operating_speed_rain_kmh=SAFETY_CONSTANTS.operating_speed_rain_kmh,
            max_continuous_work_min=min(
                MAX_CONTINUOUS_WORK_MIN,
                float(raw.get("max_continuous_work_min", MAX_CONTINUOUS_WORK_MIN)),
            ),
            mandatory_break_trigger_min=min(
                MANDATORY_BREAK_TRIGGER_MIN,
                float(raw.get("mandatory_break_trigger_min", MANDATORY_BREAK_TRIGGER_MIN)),
            ),
            trip_safety_lookahead_cap_min=min(
                TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
                float(raw.get("trip_safety_lookahead_cap_min", TRIP_SAFETY_LOOKAHEAD_CAP_MIN)),
            ),
            mandatory_break_min=max(
                MANDATORY_BREAK_MIN,
                float(raw.get("mandatory_break_min", MANDATORY_BREAK_MIN)),
            ),
            max_batch_dry=min(MAX_BATCH_DRY, int(raw.get("max_batch_dry", MAX_BATCH_DRY))),
            max_batch_rain=min(MAX_BATCH_RAIN, int(raw.get("max_batch_rain", MAX_BATCH_RAIN))),
            road_detour_factor=self.detour_factor,
        )

    def reset(self, seed: Optional[int] = None) -> None:
        """Reset SimPy environment, stores, fleet, inventories, fluctuations, and metrics."""
        if seed is not None:
            self.seed = int(seed)

        self.env: simpy.Environment = simpy.Environment(initial_time=0.0)
        self.sim_min: float = 0.0
        self._next_order_id: int = 1001
        self._next_injected_id: int = 90001
        self._last_generated_minute: int = -1
        self._pending_arrivals: List[OrderEvent] = []

        self.sku_graph: SKUGraph = self._custom_sku_graph or SKUGraph(seed=self.seed)
        fluct_cfg = self.scenario.stochastic_fluctuations or {}
        hawkes_cfg = fluct_cfg.get("hawkes_demand") or {}
        ou_cfg = fluct_cfg.get("ornstein_uhlenbeck_traffic") or {}
        ops_cfg = fluct_cfg.get("ops_micro_jitter") or {}
        inv_cfg = fluct_cfg.get("inventory") or {}

        self.fluctuations: StochasticFluctuationField = StochasticFluctuationField(
            h3_cells=self.h3_grid,
            seed=self.seed,
            sku_graph=self.sku_graph,
            hawkes_alpha=float(hawkes_cfg.get("alpha", 0.08)),
            hawkes_beta=float(hawkes_cfg.get("beta", 0.22)),
            hawkes_max_excitement=float(hawkes_cfg.get("max_excitement", 1.8)),
            ou_theta=float(ou_cfg.get("theta", 0.18)),
            ou_sigma=float(ou_cfg.get("sigma", 0.06)),
            handover_dip_pct=float(ops_cfg.get("picker_handover_dip_pct", 15.0)),
        )
        self.obstacles: ObstacleOrchestrator = ObstacleOrchestrator(
            obstacles=[o.model_copy(deep=True) for o in self.scenario.obstacles],
            sku_graph=self.sku_graph,
        )

        self.stores: List[DarkStoreState] = self._init_stores()
        self._store_by_id: Dict[int, DarkStoreState] = {s.store_id: s for s in self.stores}
        self._store_catchment_cells: Dict[int, Tuple[str, ...]] = {
            s.store_id: tuple(
                cell_neighbors(s.h3_cell or local_km_to_h3(s.x_km, s.z_km), k=2)
            )
            for s in self.stores
        }
        self._picker_slots: Dict[int, List[float]] = {
            s.store_id: [0.0] * max(1, s.pickers_peak) for s in self.stores
        }

        self.store_stocks: Dict[int, Dict[str, int]] = {
            s.store_id: self.sku_graph.default_store_stock(s.store_id) for s in self.stores
        }
        self._baseline_stocks: Dict[int, Dict[str, int]] = {
            sid: dict(stock) for sid, stock in self.store_stocks.items()
        }
        self._depleted_before_stockout: Dict[Tuple[int, str], int] = {}
        self._active_stockout_keys: Set[Tuple[int, str]] = set()
        self._dirty_stock_stores: Set[int] = set(self.store_stocks.keys())

        # Restock van schedule with +-20 min jitter (can be delayed by RESTOCK_VAN_DELAY)
        restock_jitter = float(inv_cfg.get("restock_jitter_min", 20.0))
        self._base_restock_schedule: Dict[int, List[float]] = (
            self.fluctuations.schedule_restock_events(
                [s.store_id for s in self.stores],
                base_restock_mins=(360.0, 600.0),
                jitter_min=restock_jitter,
            )
        )
        self._completed_restocks: Set[Tuple[int, int]] = set()

        self.riders: List[RiderState] = []
        self._rider_by_id: Dict[int, RiderState] = {}
        self._rider_rt: Dict[int, _RiderRuntime] = {}
        self.customer_arrivals: Dict[int, float] = {}
        self._init_fleet(login_jitter_min=float(ops_cfg.get("rider_login_jitter_min", 8.0)))

        self.active_orders: List[OrderEvent] = []
        self.completed_orders: List[OrderEvent] = []
        self.cancelled_orders: List[OrderEvent] = []
        self._orders_by_id: Dict[int, OrderEvent] = {}

        # Strictly observed telemetry state (never reads ground-truth h3_congestion)
        self._observed_h3_speed_mult: Dict[str, float] = {}
        self._observed_h3_handover_residual: Dict[str, float] = {}
        self._store_ewma_residual: Dict[int, float] = {s.store_id: 0.0 for s in self.stores}
        self._store_ewma_dispatch_wait: Dict[int, float] = {s.store_id: 0.0 for s in self.stores}
        self._order_base_eta: Dict[int, float] = {}

        # Obstacle runtime tracking
        self._dropped_rider_ids: Set[int] = set()
        self._active_pick_priorities: Dict[int, List[int]] = {}
        self._last_minute_stepped: int = -1

        # Benchmark & audit tracking collections
        self.total_placed: int = 0
        self.decision_latencies_ms: List[float] = []
        self.all_batch_sizes: List[int] = []
        self.rain_batch_sizes: List[int] = []
        self.break_durations_min: List[float] = []
        self.tick_records: List[Dict[str, Any]] = []
        self.rider_safety_ticks: List[Dict[str, Any]] = []
        self.solver_latency_records: List[Dict[str, Any]] = []
        self._last_safety_sample_min: float = -1.0

        raw_sig = f"{self.scenario.scenario_id}:{self.seed}:{self.scenario.duration_min}"
        self.stream_hash: str = f"sha256:{hashlib.sha256(raw_sig.encode('utf-8')).hexdigest()[:24]}"

    def _init_stores(self) -> List[DarkStoreState]:
        """Instantiate 5 SE Bengaluru dark stores matching scenario/canonical metadata."""
        if self.scenario.stores:
            stores: List[DarkStoreState] = []
            for raw in self.scenario.stores:
                x_km = float(raw["x_km"])
                z_km = float(raw["z_km"])
                lat, lon = (
                    (float(raw["lat"]), float(raw["lon"]))
                    if ("lat" in raw and "lon" in raw)
                    else local_km_to_latlon(x_km, z_km)
                )
                stores.append(
                    DarkStoreState(
                        store_id=int(raw["id"]),
                        code=str(raw["code"]),
                        name=str(raw["name"]),
                        zone=str(raw["zone"]),
                        x_km=x_km,
                        z_km=z_km,
                        lat=lat,
                        lon=lon,
                        h3_cell=latlng_to_cell(lat, lon),
                        pickers_normal=int(raw.get("pickers_normal", raw.get("pickers", 6))),
                        pickers_peak=int(raw.get("pickers_peak", 9)),
                        active_pickers=int(raw.get("pickers_normal", raw.get("pickers", 6))),
                    )
                )
            return stores

        return [
            DarkStoreState(
                store_id=cfg.store_id,
                code=cfg.code,
                name=cfg.name,
                zone=cfg.zone,
                x_km=cfg.x_km,
                z_km=cfg.z_km,
                lat=cfg.lat,
                lon=cfg.lon,
                h3_cell=cfg.h3_cell,
                pickers_normal=cfg.pickers_normal,
                pickers_peak=cfg.pickers_peak,
                active_pickers=cfg.pickers_normal,
            )
            for cfg in BENGALURU_DARK_STORES
        ]

    def _init_fleet(self, login_jitter_min: float = 8.0) -> None:
        """Create 4 overlapping shifts (38, 22, 38, 40 riders) with login jitter."""
        shifts = self.scenario.fleet_shifts or list(DEFAULT_FLEET_SHIFTS)
        weights = [cfg.demand_weight for cfg in BENGALURU_DARK_STORES]
        if len(weights) != len(self.stores):
            weights = [1.0 / max(1, len(self.stores))] * len(self.stores)
        probs = [w / sum(weights) for w in weights]

        rider_id = 1
        for shift in shifts:
            count = int(shift["count"])
            base_start = float(shift["start_min"])
            base_end = float(shift["end_min"])
            shift_len = max(60.0, base_end - base_start)

            for _ in range(count):
                store_idx = int(self.fluctuations.rng_ops.choice(len(self.stores), p=probs))
                home_store = self.stores[store_idx]
                jitter_x = float(self.fluctuations.rng_ops.uniform(-0.12, 0.12))
                jitter_z = float(self.fluctuations.rng_ops.uniform(-0.12, 0.12))
                rx = home_store.x_km + jitter_x
                rz = home_store.z_km + jitter_z
                lat, lon = local_km_to_latlon(rx, rz)
                cell = latlng_to_cell(lat, lon)

                login_jitter = self.fluctuations.sample_rider_login_jitter_min(login_jitter_min)
                if base_start <= 0.0:
                    eff_start = max(0.0, login_jitter)
                    eff_end = base_end
                else:
                    eff_start = max(0.0, base_start + login_jitter)
                    eff_end = eff_start + shift_len

                status = RiderStatus.IDLE if eff_start <= 0.0 else RiderStatus.OFF_SHIFT
                name = f"{RIDER_FIRST_NAMES[(rider_id - 1) % len(RIDER_FIRST_NAMES)]} #{rider_id:02d}"
                rider = RiderState(
                    rider_id=rider_id,
                    name=name,
                    home_store_id=home_store.store_id,
                    shift_start_min=round(eff_start, 3),
                    shift_end_min=round(eff_end, 3),
                    status=status,
                    x_km=rx,
                    z_km=rz,
                    lat=lat,
                    lon=lon,
                    h3_cell=cell,
                    next_free_x_km=rx,
                    next_free_z_km=rz,
                )
                self.riders.append(rider)
                self._rider_by_id[rider_id] = rider
                self._rider_rt[rider_id] = _RiderRuntime(
                    rider_id=rider_id,
                    base_shift_start_min=base_start,
                    base_shift_end_min=base_end,
                )
                rider_id += 1

    # ------------------------------------------------------------------
    # Public Control & Inspection API
    # ------------------------------------------------------------------
    def set_policy(self, policy: Optional[Any]) -> None:
        """Attach or replace the in-process dispatch policy."""
        self.policy = policy

    def set_intake_callback(self, callback: Optional[Callable[..., Any]]) -> None:
        """Attach or replace external order routing/ETA quote callback."""
        self.intake_callback = callback

    def pop_dirty_stock_stores(self) -> Dict[int, Dict[str, int]]:
        """Return and clear store stock maps modified since the previous sync."""
        dirty = {
            sid: dict(self.store_stocks[sid])
            for sid in sorted(self._dirty_stock_stores)
            if sid in self.store_stocks
        }
        self._dirty_stock_stores.clear()
        return dirty

    def inject_obstacle(self, obstacle: Union[ActiveObstacle, Dict[str, Any]]) -> ActiveObstacle:
        """Inject or update a stackable obstacle in ObstacleOrchestrator."""
        return self.obstacles.upsert(obstacle)

    def remove_obstacle(self, obstacle_id: str) -> Optional[ActiveObstacle]:
        """Remove an obstacle immediately by ID."""
        return self.obstacles.remove(obstacle_id)

    def apply_preset(
        self,
        preset_name: str,
        start_min: Optional[float] = None,
        duration_min: Optional[float] = None,
    ) -> List[ActiveObstacle]:
        """Inject one of the 4 extreme chaos presets at start_min."""
        eff_start = self.sim_min if start_min is None else float(start_min)
        return self.obstacles.apply_preset(
            preset_name=preset_name,
            start_min=eff_start,
            duration_min=duration_min,
        )

    def is_finished(self) -> bool:
        """Return True when duration_min elapsed and no active orders remain."""
        return self.sim_min >= self.scenario.duration_min and not self.active_orders

    def _current_weather_summary(self) -> Tuple[bool, Optional[float]]:
        """Resolve public active rain state and speed cap from active WEATHER_STORM obstacles."""
        raining = False
        cap: Optional[float] = None
        for obs in self.obstacles.active_at(self.sim_min):
            if obs.obstacle_type != ObstacleType.WEATHER_STORM:
                continue
            raining = True
            params = obs.params or {}
            if params.get("speed_cap_kmh") is not None:
                sc = float(params["speed_cap_kmh"])
            else:
                mm_hr = float(params.get("intensity_mm_hr", 20.0)) * max(0.0, obs.severity)
                sc = max(12.0, self.safety.max_speed_rain_kmh - 0.10 * mm_hr)
            sc = max(5.0, min(self.safety.max_speed_rain_kmh, sc))
            cap = sc if cap is None else min(cap, sc)
        return raining, cap

    def _compute_public_regime(self, is_raining: bool) -> OperationalRegime:
        """Compute current OperationalRegime from public active state."""
        active_riders = [
            r for r in self.riders if r.status != RiderStatus.OFF_SHIFT and not r.dropped_for_rain
        ]
        working = sum(
            1
            for r in active_riders
            if r.status
            in (
                RiderStatus.APPROACHING_STORE,
                RiderStatus.DELIVERING_SINGLE,
                RiderStatus.DELIVERING_BATCH,
            )
        )
        util = working / len(active_riders) if active_riders else (1.0 if self.active_orders else 0.0)
        max_age = max((max(0.0, self.sim_min - o.placed_min) for o in self.active_orders), default=0.0)
        est_drain = (
            len(self.active_orders) / max(0.5, len(active_riders) * 0.35)
            if self.active_orders
            else 0.0
        )
        if util > 0.92 or max(max_age, est_drain) > 20.0:
            return OperationalRegime.CRISIS_OVERLOAD

        has_stockout = any(s.stockout_active or s.shutdown_active for s in self.stores) or any(
            o.obstacle_type in (ObstacleType.SKU_STOCKOUT, ObstacleType.STORE_PICKER_OUTAGE)
            for o in self.obstacles.active_at(self.sim_min)
        )
        if is_raining and has_stockout:
            return OperationalRegime.RAIN_AND_STOCKOUT
        if is_raining:
            return OperationalRegime.RAIN_SURGE
        if has_stockout:
            return OperationalRegime.STOCKOUT_ALERT

        hour = (self.scenario.start_hour + self.sim_min / 60.0) % 24.0
        is_peak = (
            len(self.active_orders) >= 25
            or util >= 0.72
            or any(s.picker_utilization >= 0.75 for s in self.stores)
            or (8.0 <= hour < 10.0)
            or (18.0 <= hour < 21.0)
        )
        return OperationalRegime.PEAK_SURGE if is_peak else OperationalRegime.NORMAL

    def export_public_snapshot(self) -> WorldSnapshot:
        """
        Export normalized public WorldSnapshot with zero Twin ground-truth leakage.

        Guarantees:
        - Never exposes private ``StochasticFluctuationField.h3_congestion``.
        - Never exposes future obstacles (``start_min > sim_min``).
        - Exposes ``h3_observed_speed_mult`` strictly learned from noisy GPS speed pings.
        """
        active_obs = [
            obs.model_copy(update={"params": dict(obs.params)})
            for obs in self.obstacles.active_at(self.sim_min)
        ]
        is_raining, rain_cap = self._current_weather_summary()
        fleet_drop_active = self.obstacles.effective_fleet_dropout_pct(self.sim_min) > 0.0 or any(
            r.dropped_for_rain for r in self.riders
        )
        regime = self._compute_public_regime(is_raining)

        return WorldSnapshot(
            session_id=self.session_id,
            runtime_mode=self.runtime_mode,
            sim_min=round(self.sim_min, 4),
            clock=format_sim_clock(self.sim_min, self.scenario.start_hour),
            regime=regime,
            is_raining=is_raining,
            rain_speed_cap_kmh=rain_cap,
            fleet_drop_active=fleet_drop_active,
            stores=[
                s.model_copy(update={"low_stock_skus": list(s.low_stock_skus)})
                for s in self.stores
            ],
            riders=[
                r.model_copy(update={"assigned_order_ids": list(r.assigned_order_ids)})
                for r in self.riders
            ],
            active_orders=[
                o.model_copy(update={"sku_ids": list(o.sku_ids)})
                for o in self.active_orders
            ],
            active_obstacles=[
                obs.model_copy(update={"params": dict(obs.params)})
                for obs in active_obs
            ],
            h3_observed_speed_mult=dict(self._observed_h3_speed_mult),
            h3_handover_residual_min=dict(self._observed_h3_handover_residual),
            metadata={
                "ambient_speed_kmh": self.safety.operating_speed_dry_kmh,
                "scenario_id": self.scenario.scenario_id,
                "seed": self.seed,
                "routing_mode": self.routing_mode,
            },
        )

    # ------------------------------------------------------------------
    # SimPy Discrete-Event Tick Stepping
    # ------------------------------------------------------------------
    def _simpy_tick_process(self, target_t: float):
        """SimPy process advancing the environment to target_t and stepping physics."""
        delay = max(1e-9, target_t - float(self.env.now))
        yield self.env.timeout(delay)
        self.sim_min = float(self.env.now)
        self._advance_world_slice()

    def step_tick(
        self,
        plan_or_policy: Optional[Union[DispatchPlan, Any]] = None,
        overrides: Optional[Dict[str, Any]] = None,
    ) -> WorldSnapshot:
        """
        Advance the SimPy world by one 15-second tick.

        - If ``plan_or_policy`` is a ``DispatchPlan``: applies the plan at current
          ``sim_min`` and steps SimPy physics forward by 15s.
        - If ``plan_or_policy`` is a policy object (or ``None`` when ``self.policy``
          is attached): steps SimPy physics forward by 15s, exports the public
          snapshot, solves ``solve_tick(...)``, and applies the resulting plan.
        """
        target_t = round(self.sim_min + self.dt_min, 6)

        if isinstance(plan_or_policy, DispatchPlan):
            self.apply_dispatch_plan(plan_or_policy)
            self.decision_latencies_ms.append(max(0.02, float(plan_or_policy.solver_latency_ms)))
            self.solver_latency_records.append(
                {
                    "sim_min": round(self.sim_min, 3),
                    "backend": plan_or_policy.solver_backend,
                    "latency_ms": float(plan_or_policy.solver_latency_ms),
                    "active_orders": len(self.active_orders),
                    "assignments": len(plan_or_policy.assignments),
                }
            )
            self.env.run(until=self.env.process(self._simpy_tick_process(target_t)))
            self._record_tick_telemetry()
            return self.export_public_snapshot()

        active_policy = plan_or_policy if plan_or_policy is not None else self.policy
        self.env.run(until=self.env.process(self._simpy_tick_process(target_t)))

        if active_policy is not None:
            snap = self.export_public_snapshot()
            t0 = time.perf_counter()
            if hasattr(active_policy, "solve_tick"):
                plan = active_policy.solve_tick(snap, overrides=overrides)
            elif hasattr(active_policy, "solve_dispatch_tick"):
                plan = active_policy.solve_dispatch_tick(self.sim_min, snap)
            else:
                raise TypeError(
                    f"Policy {type(active_policy).__name__} must implement solve_tick or solve_dispatch_tick"
                )
            wall_ms = (time.perf_counter() - t0) * 1000.0
            reported_ms = float(getattr(plan, "solver_latency_ms", 0.0) or 0.0)
            eff_ms = max(0.02, reported_ms if reported_ms > 0.0 else wall_ms)
            self.decision_latencies_ms.append(eff_ms)
            self.solver_latency_records.append(
                {
                    "sim_min": round(self.sim_min, 3),
                    "backend": plan.solver_backend,
                    "latency_ms": eff_ms,
                    "active_orders": len(self.active_orders),
                    "assignments": len(plan.assignments),
                }
            )
            self.apply_dispatch_plan(plan)

        self._record_tick_telemetry()
        return self.export_public_snapshot()

    def run_until(
        self,
        target_min: float,
        policy: Optional[Any] = None,
        overrides: Optional[Dict[str, Any]] = None,
    ) -> WorldSnapshot:
        """Advance tick-by-tick until sim_min reaches target_min."""
        clamped = max(self.sim_min, float(target_min))
        while self.sim_min + 1e-9 < clamped:
            self.step_tick(policy, overrides=overrides)
        return self.export_public_snapshot()

    # ------------------------------------------------------------------
    # World Slice Advancement: Fluctuations, Obstacles, Arrivals, Physics
    # ------------------------------------------------------------------
    def _advance_world_slice(self) -> None:
        """Advance all Twin physics processes for the completed dt_min slice."""
        cur_min_int = int(math.floor(self.sim_min))

        # 1. Step minute-level OU H3 traffic & Hawkes decay + generate minute arrivals
        while self._last_minute_stepped < cur_min_int:
            self._last_minute_stepped += 1
            m = self._last_minute_stepped
            self.fluctuations.step_minute(tod_min=float(m))
            if m < int(self.scenario.duration_min):
                self._generate_minute_orders(m)

        # 2. Update dark store picker capacities & restock/stockout state
        self._update_stores_and_inventory()

        # 3. Trigger RIDER_BREAKDOWN & FLEET_FATIGUE_WAVE obstacle effects
        self._process_rider_obstacle_triggers()

        # 4. Move riders, clamp speeds, track consec_work, trigger mandatory >=15m breaks
        self._update_riders_physics()

        # 5. Ingest customer orders arriving up to sim_min
        self._ingest_due_orders()

        # 6. Advance store pick queues & order picking/packed transitions
        self._update_picking_and_order_counts()

    def _generate_minute_orders(self, minute: int) -> None:
        """Generate stochastic NHPP + catchment Hawkes arrivals for simulation minute `minute`."""
        city_rate_per_min = (
            self.fluctuations.diurnal_hourly_rate(float(minute), self.scenario.demand_scale) / 60.0
        )
        new_orders: List[OrderEvent] = []

        for idx, store in enumerate(self.stores):
            weight = (
                BENGALURU_DARK_STORES[idx].demand_weight
                if idx < len(BENGALURU_DARK_STORES)
                else 1.0 / max(1, len(self.stores))
            )
            store_rate = city_rate_per_min * weight
            catchment = self._store_catchment_cells.get(
                store.store_id, (store.h3_cell or local_km_to_h3(store.x_km, store.z_km),)
            )
            hawkes_mean = sum(
                self.fluctuations.demand_multiplier_for_cell(c) for c in catchment
            ) / max(1, len(catchment))
            obs_mult = self.obstacles.effective_demand_multiplier(
                float(minute), h3_cell=store.h3_cell, store_id=store.store_id
            )
            arrivals = self.fluctuations.sample_minute_arrivals(
                base_rate_per_min=store_rate,
                h3_cell=None,
                weather_mult=hawkes_mean,
                obstacle_mult=obs_mult,
            )

            for _ in range(arrivals):
                placed_min = float(minute) + float(self.fluctuations.rng_demand.random())
                angle = float(self.fluctuations.rng_demand.uniform(0.0, math.tau))
                radius_km = min(
                    1.85,
                    max(0.18, abs(float(self.fluctuations.rng_demand.normal(0.82, 0.42)))),
                )
                ox = max(-2.75, min(2.75, store.x_km + math.cos(angle) * radius_km))
                oz = max(-2.75, min(2.75, store.z_km + math.sin(angle) * radius_km))
                lat, lon = local_km_to_latlon(ox, oz)
                cell = latlng_to_cell(lat, lon)

                nearest = min(
                    self.stores,
                    key=lambda s: euclidean_km(s.x_km, s.z_km, ox, oz),
                )
                self.fluctuations.record_order_arrival(cell)
                profile = self.fluctuations.sample_basket_order_profile(
                    nearest.store_id, tod_min=float(minute)
                )
                item_count = int(profile["item_count"])
                base_pick = max(
                    1.05,
                    min(
                        3.1,
                        0.72
                        + item_count * 0.16
                        + float(self.fluctuations.rng_demand.normal(0.18, 0.15)),
                    ),
                )
                handover_base = (
                    float(self.fluctuations.rng_demand.uniform(0.95, 1.55))
                    if profile["is_gated_society"]
                    else float(self.fluctuations.rng_demand.uniform(0.40, 0.75))
                )

                oid = self._next_order_id
                self._next_order_id += 1
                new_orders.append(
                    OrderEvent(
                        order_id=oid,
                        placed_min=round(placed_min, 4),
                        x_km=round(ox, 5),
                        z_km=round(oz, 5),
                        lat=lat,
                        lon=lon,
                        h3_cell=cell,
                        nearest_store_id=nearest.store_id,
                        item_count=item_count,
                        basket_value_inr=float(profile["basket_value_inr"]),
                        basket_weight_kg=float(profile["basket_weight_kg"]),
                        base_pick_min=round(base_pick, 3),
                        is_gated_society=bool(profile["is_gated_society"]),
                        handover_min=round(handover_base, 3),
                        sku_ids=list(profile["sku_ids"]),
                        accepts_substitution=bool(profile["accepts_substitution"]),
                        accepts_flex_nudge=bool(profile["accepts_flex_nudge"]),
                        promised_sla_min=SLA_TARGET_MIN,
                    )
                )

        new_orders.sort(key=lambda o: (o.placed_min, o.order_id))
        self._pending_arrivals.extend(new_orders)
        self._pending_arrivals.sort(key=lambda o: (o.placed_min, o.order_id))

    def _apply_stockout_and_restocks(self) -> None:
        """Apply scheduled restock vans (with RESTOCK_VAN_DELAY) and SKU_STOCKOUT depletions."""
        # 1. Scheduled mid-day restock vans
        for store in self.stores:
            sid = store.store_id
            delay_min = self.obstacles.effective_restock_delay_min(self.sim_min, sid)
            for idx, base_arr in enumerate(self._base_restock_schedule.get(sid, [])):
                key = (sid, idx)
                if key in self._completed_restocks:
                    continue
                if self.sim_min >= base_arr + delay_min:
                    self._completed_restocks.add(key)
                    stock_map = self.store_stocks[sid]
                    base_map = self._baseline_stocks[sid]
                    for sku_id, target_qty in base_map.items():
                        if (sid, sku_id) not in self._active_stockout_keys and stock_map.get(sku_id, 0) < target_qty:
                            stock_map[sku_id] = target_qty
                    self._dirty_stock_stores.add(sid)

        # Fast path: only update store low_stock_skus when stock changed or stockouts are active
        active_stockout_obs = self.obstacles.effective_stockout_targets(
            self.sim_min, sku_graph=self.sku_graph
        )
        desired_zero: Set[Tuple[int, str]] = set()
        stockout_stores: Set[int] = set()
        for spec in active_stockout_obs:
            target_skus = self._resolve_effective_depleted_skus(spec)
            for sid in spec.store_ids:
                if sid not in self.store_stocks:
                    continue
                stockout_stores.add(sid)
                for sku_id in target_skus:
                    desired_zero.add((sid, sku_id))

        changed_stores: Set[int] = set()
        # Apply new zeroings
        for sid, sku_id in desired_zero:
            if (sid, sku_id) not in self._active_stockout_keys:
                cur_qty = self.store_stocks[sid].get(sku_id, 0)
                self._depleted_before_stockout[(sid, sku_id)] = cur_qty
                self.store_stocks[sid][sku_id] = 0
                self._active_stockout_keys.add((sid, sku_id))
                self._dirty_stock_stores.add(sid)
                changed_stores.add(sid)

        # Restore SKUs when obstacle expires (if no RESTOCK_VAN_DELAY blocks store)
        to_restore = [key for key in self._active_stockout_keys if key not in desired_zero]
        for sid, sku_id in to_restore:
            delay_min = self.obstacles.effective_restock_delay_min(self.sim_min, sid)
            if delay_min > 0.0:
                continue
            prev_qty = self._depleted_before_stockout.pop((sid, sku_id), 40)
            self.store_stocks[sid][sku_id] = max(prev_qty, self.store_stocks[sid].get(sku_id, 0))
            self._active_stockout_keys.discard((sid, sku_id))
            self._dirty_stock_stores.add(sid)
            changed_stores.add(sid)

        for store in self.stores:
            sid = store.store_id
            if sid in changed_stores or sid in self._dirty_stock_stores:
                smap = self.store_stocks[sid]
                low = [sku for sku, qty in smap.items() if qty <= 0]
                store.low_stock_skus = low[:50]
                store.stockout_active = (sid in stockout_stores) or bool(low)
            else:
                store.stockout_active = (sid in stockout_stores) or bool(store.low_stock_skus)

    def _resolve_effective_depleted_skus(self, spec: StockoutTargetSpec) -> Tuple[str, ...]:
        """Keep backup substitute SKUs stocked unless explicitly targeted or >=90% depleted."""
        if spec.depletion_pct >= 90.0:
            return spec.sku_ids
        # Check if obstacle explicitly supplied sku_ids by inspecting non-sub pattern vs spec
        filtered = [sid for sid in spec.sku_ids if not sid.startswith("sku-sub-")]
        return tuple(filtered) if filtered else spec.sku_ids

    def _update_stores_and_inventory(self) -> None:
        """Update store picker pools under diurnal peaks and STORE_PICKER_OUTAGE."""
        hour = (self.scenario.start_hour + self.sim_min / 60.0) % 24.0
        is_raining, _ = self._current_weather_summary()
        is_peak = is_raining or (8.0 <= hour < 10.0) or (18.0 <= hour < 21.0)

        for store in self.stores:
            base_pickers = store.pickers_peak if is_peak else store.pickers_normal
            active_pickers, shutdown = self.obstacles.effective_picker_capacity(
                self.sim_min, store.store_id, base_pickers
            )
            store.active_pickers = active_pickers
            store.shutdown_active = shutdown

        self._apply_stockout_and_restocks()

    def _process_rider_obstacle_triggers(self) -> None:
        """Apply FLEET_SHORTAGE, FLEET_FATIGUE_WAVE, and RIDER_BREAKDOWN triggers."""
        # 1. FLEET_SHORTAGE dynamic dropout selection via isolated rng_obstacles
        in_shift_ids = [
            r.rider_id
            for r in self.riders
            if r.shift_start_min <= self.sim_min < r.shift_end_min
            and r.status != RiderStatus.BROKEN_DOWN
        ]
        drop_pct = self.obstacles.effective_fleet_dropout_pct(self.sim_min)
        if drop_pct <= 0.0:
            for rider in self.riders:
                rider.dropped_for_rain = False
            self._dropped_rider_ids.clear()
        else:
            target_count = int(round(len(in_shift_ids) * min(1.0, drop_pct / 100.0)))
            current_dropped = [rid for rid in self._dropped_rider_ids if rid in in_shift_ids]
            if len(current_dropped) < target_count:
                pool = [rid for rid in in_shift_ids if rid not in self._dropped_rider_ids]
                need = target_count - len(current_dropped)
                add_pct = (need / max(1, len(pool))) * 100.0
                newly_dropped = self.fluctuations.sample_obstacle_dropout_ids(pool, add_pct)
                self._dropped_rider_ids.update(newly_dropped)
            elif len(current_dropped) > target_count:
                keep = set(sorted(current_dropped)[:target_count])
                self._dropped_rider_ids = keep

            for rider in self.riders:
                rider.dropped_for_rain = rider.rider_id in self._dropped_rider_ids

        # 2. FLEET_FATIGUE_WAVE preloaded continuous work wave
        for spec in self.obstacles.fatigue_wave_targets(self.sim_min, consume=False):
            candidates = [
                r
                for r in self.riders
                if r.status != RiderStatus.OFF_SHIFT
                and r.status != RiderStatus.BROKEN_DOWN
                and not r.dropped_for_rain
                and (spec.store_ids is None or r.home_store_id in spec.store_ids)
            ]
            if not candidates:
                continue
            chosen_ids = self.fluctuations.sample_obstacle_dropout_ids(
                [r.rider_id for r in candidates], spec.affected_pct
            )
            for rid in chosen_ids:
                rider = self._rider_by_id[rid]
                rider.consec_work_min = min(
                    self.safety.max_continuous_work_min,
                    max(rider.consec_work_min, spec.preloaded_work_min),
                )
                rider.max_consec_work_min = max(rider.max_consec_work_min, rider.consec_work_min)
                if (
                    rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING)
                    and rider.consec_work_min >= self.safety.mandatory_break_trigger_min
                ):
                    self._start_mandatory_break(rider)
            self.obstacles.mark_fatigue_wave_consumed(spec.obstacle_id)

        # 3. RIDER_BREAKDOWN mid-trip or targeted breakdowns
        for trigger in self.obstacles.pending_breakdowns(self.sim_min, consume=False):
            obs = self.obstacles.obstacles.get(trigger.obstacle_id)
            obs_end = obs.end_min if obs is not None else None
            targets: List[RiderState] = []

            if trigger.rider_id is not None and trigger.rider_id in self._rider_by_id:
                r = self._rider_by_id[trigger.rider_id]
                is_mid = r.status in (
                    RiderStatus.DELIVERING_SINGLE,
                    RiderStatus.DELIVERING_BATCH,
                    RiderStatus.APPROACHING_STORE,
                )
                if (not trigger.mid_trip_only) or is_mid:
                    targets = [r]
            else:
                delivering = [
                    r.rider_id
                    for r in self.riders
                    if r.status in (RiderStatus.DELIVERING_SINGLE, RiderStatus.DELIVERING_BATCH)
                    and r.assigned_order_ids
                ]
                approaching = [
                    r.rider_id
                    for r in self.riders
                    if r.status == RiderStatus.APPROACHING_STORE and r.assigned_order_ids
                ]
                if trigger.mid_trip_only:
                    pool = delivering or approaching
                else:
                    pool = delivering or approaching or [
                        r.rider_id for r in self.riders if r.status == RiderStatus.IDLE
                    ]
                chosen = self.fluctuations.sample_obstacle_breakdown_riders(pool, count=trigger.count)
                targets = [self._rider_by_id[rid] for rid in chosen if rid in self._rider_by_id]

            if targets:
                for rider in targets:
                    self._trigger_rider_breakdown(rider, until_min=obs_end)
                self.obstacles.mark_breakdown_consumed(trigger.obstacle_id)

    def _trigger_rider_breakdown(
        self, rider: RiderState, until_min: Optional[float] = None
    ) -> None:
        """Transition rider into BROKEN_DOWN state cleanly while keeping carried orders."""
        rt = self._rider_rt[rider.rider_id]
        rider.status = RiderStatus.BROKEN_DOWN
        rider.current_speed_kmh = 0.0
        rt.leg_kind = "NONE"
        rt.leg_remaining_km = 0.0
        rt.dwell_remaining_min = 0.0
        rt.breakdown_at_min = self.sim_min
        rt.breakdown_until_min = until_min if until_min is not None else (self.sim_min + 30.0)
        # Release any un-started queued assignment back to PACKED_WAIT
        if rt.queued_trip is not None:
            self._requeue_unpicked_orders(rt.queued_trip.order_ids)
            rt.queued_trip = None

    def _requeue_unpicked_orders(self, order_ids: Sequence[int]) -> None:
        """Return unpicked orders from an aborted assignment back to PACKED_WAIT/PICKING."""
        for oid in order_ids:
            order = self._orders_by_id.get(oid)
            if order is None or order.status in (
                OrderStatus.DELIVERED,
                OrderStatus.CANCELLED_STOCKOUT,
            ):
                continue
            order.rider_id = None
            order.assigned_min = None
            order.pickup_min = None
            order.delivered_min = None
            if order.packed_min is not None and order.packed_min <= self.sim_min:
                order.status = OrderStatus.PACKED_WAIT
            elif order.pick_start_min is not None:
                order.status = OrderStatus.PICKING
            else:
                order.status = OrderStatus.QUEUED_PICK

    def _start_mandatory_break(self, rider: RiderState) -> None:
        """Place rider on mandatory >= 15.0 min break and track break duration."""
        rt = self._rider_rt[rider.rider_id]
        brk_min = max(
            self.safety.mandatory_break_min,
            self.fluctuations.sample_stochastic_break_min(self.safety.mandatory_break_min),
        )
        self.break_durations_min.append(round(brk_min, 3))
        rider.status = RiderStatus.ON_BREAK
        rider.breaks_taken += 1
        rider.break_until_min = self.sim_min + brk_min
        rider.current_speed_kmh = 0.0
        rider.assigned_order_ids = []
        rider.assigned_store_id = None
        rider.batch_size = 0
        rider.has_picked_up = False
        rt.leg_kind = "NONE"
        rt.active_trip = None
        if rt.queued_trip is not None:
            self._requeue_unpicked_orders(rt.queued_trip.order_ids)
            rt.queued_trip = None

    def _true_physical_speed_kmh(self, rider: RiderState) -> Tuple[float, bool]:
        """Compute hard-clamped physical speed using private OU congestion & active obstacles."""
        cell = rider.h3_cell or local_km_to_h3(rider.x_km, rider.z_km)
        ou_mult = self.fluctuations.congestion_for_cell(cell)
        speed_kmh, is_raining = self.obstacles.effective_speed_cap(
            sim_min=self.sim_min,
            h3_cell=cell,
            base_speed=self.safety.operating_speed_dry_kmh,
            ou_mult=ou_mult,
        )
        # Hard Physics Safety Layer ceiling below everything
        hard_cap = self.safety.max_speed_rain_kmh if is_raining else self.safety.max_speed_dry_kmh
        clamped = max(5.0, min(hard_cap, speed_kmh))
        return clamped, is_raining

    def _record_noisy_gps_observation(
        self, rider: RiderState, true_speed_kmh: float, is_raining: bool
    ) -> None:
        """Update h3_observed_speed_mult purely from noisy GPS pings (zero truth leak)."""
        if true_speed_kmh <= 0.5:
            return
        cell = rider.h3_cell or local_km_to_h3(rider.x_km, rider.z_km)
        gps_speed = self.fluctuations.sample_noisy_gps_speed(true_speed_kmh)
        _, rain_cap = self._current_weather_summary()
        nominal = (
            (rain_cap if rain_cap is not None else self.safety.operating_speed_rain_kmh)
            if is_raining
            else self.safety.operating_speed_dry_kmh
        )
        obs_mult = max(0.25, min(1.25, gps_speed / max(4.0, nominal)))
        prev = self._observed_h3_speed_mult.get(cell, 1.0)
        self._observed_h3_speed_mult[cell] = round(0.75 * prev + 0.25 * obs_mult, 4)

    def _set_rider_leg(
        self,
        rider: RiderState,
        leg_kind: str,
        to_x: float,
        to_z: float,
    ) -> None:
        """Configure rider's current road movement segment."""
        rt = self._rider_rt[rider.rider_id]
        rt.leg_kind = leg_kind
        rt.leg_from_x = rider.x_km
        rt.leg_from_z = rider.z_km
        rt.leg_to_x = to_x
        rt.leg_to_z = to_z
        dist_km = road_distance_km(rider.x_km, rider.z_km, to_x, to_z, self.detour_factor)
        if euclidean_km(rider.x_km, rider.z_km, to_x, to_z) < 0.02:
            dist_km = 0.0
        rt.leg_total_km = dist_km
        rt.leg_remaining_km = dist_km

    def _advance_rider_position(
        self, rider: RiderState, move_km: float, count_empty: bool = False
    ) -> bool:
        """Advance rider along road segment by move_km; return True if target reached."""
        rt = self._rider_rt[rider.rider_id]
        if rt.leg_remaining_km <= 1e-6:
            rider.x_km = rt.leg_to_x
            rider.z_km = rt.leg_to_z
            rider.lat, rider.lon = local_km_to_latlon(rider.x_km, rider.z_km)
            rider.h3_cell = latlng_to_cell(rider.lat, rider.lon)
            return True

        step_km = min(move_km, rt.leg_remaining_km)
        rt.leg_remaining_km = max(0.0, rt.leg_remaining_km - step_km)
        rider.total_km += step_km
        if count_empty:
            rider.empty_km += step_km

        frac = 1.0 - (rt.leg_remaining_km / max(1e-6, rt.leg_total_km))
        poly = build_road_polyline(rt.leg_from_x, rt.leg_from_z, rt.leg_to_x, rt.leg_to_z)
        if len(poly) <= 1 or frac >= 1.0 - 1e-6:
            rider.x_km = rt.leg_to_x
            rider.z_km = rt.leg_to_z
        else:
            seg_lens = [
                euclidean_km(poly[i][0], poly[i][1], poly[i + 1][0], poly[i + 1][1])
                for i in range(len(poly) - 1)
            ]
            total_poly = sum(seg_lens)
            target_d = frac * total_poly
            acc = 0.0
            placed = False
            for i, slen in enumerate(seg_lens):
                if acc + slen >= target_d and slen > 1e-9:
                    local_f = (target_d - acc) / slen
                    rider.x_km = poly[i][0] + (poly[i + 1][0] - poly[i][0]) * local_f
                    rider.z_km = poly[i][1] + (poly[i + 1][1] - poly[i][1]) * local_f
                    placed = True
                    break
                acc += slen
            if not placed:
                rider.x_km, rider.z_km = poly[-1]

        rider.lat, rider.lon = local_km_to_latlon(rider.x_km, rider.z_km)
        rider.h3_cell = latlng_to_cell(rider.lat, rider.lon)
        return rt.leg_remaining_km <= 1e-6

    def _begin_trip_for_rider(self, rider: RiderState, trip: _ActiveTripPlan) -> None:
        """Start executing an assigned store-pickup or rendezvous-rescue trip."""
        rt = self._rider_rt[rider.rider_id]
        rt.active_trip = trip
        rt.active_drop_idx = 0
        rider.assigned_store_id = trip.store_id
        rider.assigned_order_ids = list(trip.order_ids)
        rider.batch_size = len(trip.order_ids)

        if trip.is_rendezvous:
            rider.has_picked_up = False
            rider.status = RiderStatus.APPROACHING_STORE
            self._set_rider_leg(
                rider, "TO_RENDEZVOUS", trip.rendezvous_x_km, trip.rendezvous_z_km
            )
        else:
            rider.has_picked_up = False
            rider.status = RiderStatus.APPROACHING_STORE
            store = self._store_by_id[trip.store_id]
            self._set_rider_leg(rider, "TO_STORE", store.x_km, store.z_km)

        self._refresh_rider_eta_fields(rider)

    def _refresh_rider_eta_fields(self, rider: RiderState) -> None:
        """Update rider.busy_until_min and next_free_x_km/z_km from current remaining work."""
        rt = self._rider_rt[rider.rider_id]
        if rider.status in (RiderStatus.IDLE, RiderStatus.OFF_SHIFT, RiderStatus.ON_BREAK, RiderStatus.BROKEN_DOWN):
            rider.busy_until_min = self.sim_min
            rider.next_free_x_km = rider.x_km
            rider.next_free_z_km = rider.z_km
            return

        if rider.status == RiderStatus.REPOSITIONING:
            v_est, _ = self._true_physical_speed_kmh(rider)
            rider.busy_until_min = self.sim_min + (rt.leg_remaining_km / max(4.0, v_est)) * 60.0
            rider.next_free_x_km = rt.leg_to_x
            rider.next_free_z_km = rt.leg_to_z
            return

        trip = rt.active_trip
        if trip is None:
            return
        v_est, _ = self._true_physical_speed_kmh(rider)
        rem_min = 0.0
        cur_x, cur_z = rider.x_km, rider.z_km

        if rt.leg_kind in ("TO_STORE", "TO_RENDEZVOUS"):
            rem_min += (rt.leg_remaining_km / max(4.0, v_est)) * 60.0
            cur_x, cur_z = rt.leg_to_x, rt.leg_to_z
            if rt.leg_kind == "TO_STORE":
                max_pack = max(
                    (
                        (o.packed_min if o.packed_min is not None else self.sim_min + o.base_pick_min)
                        for oid in trip.order_ids
                        if (o := self._orders_by_id.get(oid)) is not None
                    ),
                    default=self.sim_min,
                )
                rem_min = max(rem_min, max_pack - self.sim_min) + trip.store_dwell_min
            else:
                rem_min += trip.rendezvous_dwell_min
        elif rt.leg_kind == "STORE_DWELL":
            rem_min += rt.dwell_remaining_min
            cur_x, cur_z = rt.leg_to_x, rt.leg_to_z

        start_drop = rt.active_drop_idx
        for idx in range(start_drop, len(trip.stop_order_ids)):
            ord_obj = self._orders_by_id.get(trip.stop_order_ids[idx])
            if ord_obj is None:
                continue
            if idx == start_drop and rt.leg_kind == "TO_DROP":
                rem_min += (rt.leg_remaining_km / max(4.0, v_est)) * 60.0 + ord_obj.handover_min
            elif idx == start_drop and rt.leg_kind == "HANDOVER":
                rem_min += rt.dwell_remaining_min
            else:
                d_km = road_distance_km(cur_x, cur_z, ord_obj.x_km, ord_obj.z_km, self.detour_factor)
                rem_min += (d_km / max(4.0, v_est)) * 60.0 + ord_obj.handover_min
            cur_x, cur_z = ord_obj.x_km, ord_obj.z_km
            if ord_obj.is_customer_injected:
                self.customer_arrivals[ord_obj.order_id] = self.sim_min + rem_min

        rider.busy_until_min = round(self.sim_min + rem_min, 3)
        rider.next_free_x_km = cur_x
        rider.next_free_z_km = cur_z

    def _complete_order_delivery(self, order: OrderEvent, rider: RiderState, actual_handover: float) -> None:
        """Finalize order delivery and update observed store/H3 EWMA telemetry."""
        order.status = OrderStatus.DELIVERED
        order.delivered_min = round(self.sim_min, 4)
        order.rider_id = rider.rider_id
        if order in self.active_orders:
            self.active_orders.remove(order)
        self.completed_orders.append(order)

        sid = order.assigned_store_id if order.assigned_store_id is not None else order.nearest_store_id
        store = self._store_by_id.get(sid)
        if store is not None:
            store.orders_served += 1
            actual_deliv = max(0.5, self.sim_min - order.placed_min)
            base_no_ewma = self._order_base_eta.pop(order.order_id, None)
            if base_no_ewma is not None:
                err = max(-6.0, min(12.0, actual_deliv - base_no_ewma))
                new_ewma = max(-3.5, min(12.0, 0.90 * self._store_ewma_residual.get(sid, 0.0) + 0.10 * err))
                self._store_ewma_residual[sid] = round(new_ewma, 4)
                store.ewma_residual_min = self._store_ewma_residual[sid]

        order_h3 = order.h3_cell or local_km_to_h3(order.x_km, order.z_km)
        extra_handover = max(0.0, actual_handover - order.handover_min)
        prev_h = self._observed_h3_handover_residual.get(order_h3, 0.0)
        self._observed_h3_handover_residual[order_h3] = round(0.80 * prev_h + 0.20 * extra_handover, 4)

        rider.orders_delivered += 1

    def _finish_rider_trip(self, rider: RiderState, in_shift: bool) -> None:
        """Complete active trip, trigger mandatory >=15m break if >=90m work, or chain queued trip."""
        rt = self._rider_rt[rider.rider_id]
        rider.assigned_order_ids = []
        rider.assigned_store_id = None
        rider.batch_size = 0
        rider.has_picked_up = False
        rider.current_speed_kmh = 0.0
        rt.active_trip = None
        rt.leg_kind = "NONE"

        if rider.consec_work_min >= self.safety.mandatory_break_trigger_min:
            if in_shift and not rider.dropped_for_rain:
                self._start_mandatory_break(rider)
            else:
                if rt.queued_trip is not None:
                    self._requeue_unpicked_orders(rt.queued_trip.order_ids)
                    rt.queued_trip = None
                rider.status = RiderStatus.OFF_SHIFT
            return

        if rider.dropped_for_rain or not in_shift:
            if rt.queued_trip is not None:
                self._requeue_unpicked_orders(rt.queued_trip.order_ids)
                rt.queued_trip = None
            rider.status = RiderStatus.OFF_SHIFT
            return

        if rt.queued_trip is not None:
            next_trip = rt.queued_trip
            rt.queued_trip = None
            self._begin_trip_for_rider(rider, next_trip)
            return

        rider.status = RiderStatus.IDLE
        rider.busy_until_min = self.sim_min
        rider.next_free_x_km = rider.x_km
        rider.next_free_z_km = rider.z_km

    def _update_riders_physics(self) -> None:
        """Advance all riders for dt_min with hard speed caps and break/breakdown physics."""
        for rider in self.riders:
            rt = self._rider_rt[rider.rider_id]
            in_shift = rider.shift_start_min <= self.sim_min < rider.shift_end_min

            # Handle BROKEN_DOWN recovery & Baseline timeout rescue fallback
            if rider.status == RiderStatus.BROKEN_DOWN:
                rider.current_speed_kmh = 0.0
                if (
                    rider.assigned_order_ids
                    and rt.breakdown_at_min is not None
                    and (self.sim_min - rt.breakdown_at_min) >= 5.0
                ):
                    self._requeue_unpicked_orders(rider.assigned_order_ids)
                    rider.assigned_order_ids = []
                    rider.batch_size = 0
                    rider.has_picked_up = False
                if rt.breakdown_until_min is not None and self.sim_min >= rt.breakdown_until_min:
                    rt.breakdown_at_min = None
                    rt.breakdown_until_min = None
                    rider.status = (
                        RiderStatus.IDLE
                        if (in_shift and not rider.dropped_for_rain)
                        else RiderStatus.OFF_SHIFT
                    )
                continue

            if rider.status == RiderStatus.ON_BREAK:
                rider.current_speed_kmh = 0.0
                if self.sim_min >= rider.break_until_min:
                    rider.consec_work_min = 0.0
                    rider.status = (
                        RiderStatus.IDLE
                        if (in_shift and not rider.dropped_for_rain)
                        else RiderStatus.OFF_SHIFT
                    )
                continue

            if not in_shift or rider.dropped_for_rain:
                if rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING):
                    rider.status = RiderStatus.OFF_SHIFT
                    rider.current_speed_kmh = 0.0
                    rt.leg_kind = "NONE"
                    continue

            if rider.status == RiderStatus.OFF_SHIFT:
                if in_shift and not rider.dropped_for_rain:
                    rider.status = RiderStatus.IDLE
                    home = self._store_by_id.get(rider.home_store_id, self.stores[0])
                    rider.x_km, rider.z_km = home.x_km, home.z_km
                    rider.lat, rider.lon = local_km_to_latlon(rider.x_km, rider.z_km)
                    rider.h3_cell = latlng_to_cell(rider.lat, rider.lon)
                    rider.next_free_x_km, rider.next_free_z_km = rider.x_km, rider.z_km
                continue

            if rider.status == RiderStatus.IDLE:
                rider.current_speed_kmh = 0.0
                if rider.consec_work_min >= self.safety.mandatory_break_trigger_min:
                    self._start_mandatory_break(rider)
                    continue
                if rider.consec_work_min > 0.0:
                    rider.consec_work_min = max(0.0, rider.consec_work_min - self.dt_min * 0.5)
                continue

            if rider.status == RiderStatus.REPOSITIONING:
                v_true, is_raining = self._true_physical_speed_kmh(rider)
                rider.current_speed_kmh = round(v_true, 3)
                self._record_speed_telemetry(rider, v_true, is_raining)
                self._record_noisy_gps_observation(rider, v_true, is_raining)
                done = self._advance_rider_position(
                    rider, (v_true * self.dt_min) / 60.0, count_empty=True
                )
                if done:
                    rider.status = RiderStatus.IDLE
                    rider.current_speed_kmh = 0.0
                    rt.leg_kind = "NONE"
                else:
                    self._refresh_rider_eta_fields(rider)
                continue

            # Active trip states: APPROACHING_STORE, DELIVERING_SINGLE, DELIVERING_BATCH
            self._advance_active_trip_rider(rider, in_shift)

    def _record_speed_telemetry(
        self, rider: RiderState, v_true: float, is_raining: bool
    ) -> None:
        """Record clamped speed peaks for safety compliance auditing."""
        if is_raining:
            rider.max_recorded_speed_rain = max(rider.max_recorded_speed_rain, v_true)
        else:
            rider.max_recorded_speed_dry = max(rider.max_recorded_speed_dry, v_true)

    def _advance_active_trip_rider(self, rider: RiderState, in_shift: bool) -> None:
        """Advance a rider executing TO_STORE, STORE_DWELL, TO_DROP, or HANDOVER."""
        rt = self._rider_rt[rider.rider_id]
        trip = rt.active_trip
        if trip is None:
            self._finish_rider_trip(rider, in_shift)
            return

        # Accumulate active continuous work time
        rider.consec_work_min += self.dt_min
        rider.total_active_min += self.dt_min
        rider.max_consec_work_min = max(rider.max_consec_work_min, rider.consec_work_min)

        # Safety emergency stop before 120.0 min if still unpicked approaching store
        if (
            rider.status == RiderStatus.APPROACHING_STORE
            and not rider.has_picked_up
            and rider.consec_work_min >= self.safety.max_continuous_work_min - 3.0
        ):
            self._requeue_unpicked_orders(trip.order_ids)
            self._start_mandatory_break(rider)
            return

        if rt.leg_kind == "TO_STORE":
            v_true, is_raining = self._true_physical_speed_kmh(rider)
            rider.current_speed_kmh = round(v_true, 3)
            self._record_speed_telemetry(rider, v_true, is_raining)
            self._record_noisy_gps_observation(rider, v_true, is_raining)
            arrived = self._advance_rider_position(
                rider, (v_true * self.dt_min) / 60.0, count_empty=True
            )
            if arrived:
                rt.leg_kind = "STORE_DWELL"
                rt.dwell_remaining_min = trip.store_dwell_min
                rider.current_speed_kmh = 0.0
                self._try_depart_store(rider)

        elif rt.leg_kind == "TO_RENDEZVOUS":
            v_true, is_raining = self._true_physical_speed_kmh(rider)
            rider.current_speed_kmh = round(v_true, 3)
            self._record_speed_telemetry(rider, v_true, is_raining)
            self._record_noisy_gps_observation(rider, v_true, is_raining)
            arrived = self._advance_rider_position(
                rider, (v_true * self.dt_min) / 60.0, count_empty=True
            )
            if arrived:
                rt.leg_kind = "STORE_DWELL"
                rt.dwell_remaining_min = trip.rendezvous_dwell_min
                rider.current_speed_kmh = 0.0
                self._try_depart_store(rider)

        elif rt.leg_kind == "STORE_DWELL":
            rider.current_speed_kmh = 0.0
            rt.dwell_remaining_min = max(0.0, rt.dwell_remaining_min - self.dt_min)
            self._try_depart_store(rider)

        elif rt.leg_kind == "TO_DROP":
            v_true, is_raining = self._true_physical_speed_kmh(rider)
            rider.current_speed_kmh = round(v_true, 3)
            self._record_speed_telemetry(rider, v_true, is_raining)
            self._record_noisy_gps_observation(rider, v_true, is_raining)
            arrived = self._advance_rider_position(
                rider, (v_true * self.dt_min) / 60.0, count_empty=False
            )
            if arrived:
                oid = trip.stop_order_ids[rt.active_drop_idx]
                ord_obj = self._orders_by_id.get(oid)
                extra_grid = self.obstacles.effective_handover_extra_min(
                    self.sim_min, rider.h3_cell or ""
                )
                handover = self.fluctuations.sample_handover_min(
                    is_gated_society=(ord_obj.is_gated_society if ord_obj else False),
                    extra_gridlock_min=extra_grid,
                )
                rt.sampled_handover_min[oid] = handover
                rt.leg_kind = "HANDOVER"
                rt.dwell_remaining_min = handover
                rider.current_speed_kmh = 0.0
                self._try_finish_drop(rider, in_shift)

        elif rt.leg_kind == "HANDOVER":
            rider.current_speed_kmh = 0.0
            rt.dwell_remaining_min = max(0.0, rt.dwell_remaining_min - self.dt_min)
            self._try_finish_drop(rider, in_shift)

        if rider.status in (
            RiderStatus.APPROACHING_STORE,
            RiderStatus.DELIVERING_SINGLE,
            RiderStatus.DELIVERING_BATCH,
        ):
            self._refresh_rider_eta_fields(rider)

    def _try_depart_store(self, rider: RiderState) -> None:
        """Depart dark store or rendezvous once all batch orders are packed & dwell finished."""
        rt = self._rider_rt[rider.rider_id]
        trip = rt.active_trip
        if trip is None or rt.dwell_remaining_min > 1e-6:
            return

        if not trip.is_rendezvous:
            for oid in trip.order_ids:
                ord_obj = self._orders_by_id.get(oid)
                if ord_obj is None:
                    continue
                if ord_obj.packed_min is None or ord_obj.packed_min > self.sim_min + 1e-6:
                    return

        rider.has_picked_up = True
        rider.status = (
            RiderStatus.DELIVERING_BATCH
            if len(trip.stop_order_ids) > 1
            else RiderStatus.DELIVERING_SINGLE
        )

        store = self._store_by_id.get(trip.store_id)
        for oid in trip.order_ids:
            ord_obj = self._orders_by_id.get(oid)
            if ord_obj is None:
                continue
            ord_obj.status = OrderStatus.OUT_FOR_DELIVERY
            ord_obj.pickup_min = round(self.sim_min, 4)
            if store is not None and ord_obj.packed_min is not None:
                dispatch_wait = max(0.0, self.sim_min - ord_obj.packed_min)
                prev_w = self._store_ewma_dispatch_wait.get(store.store_id, 0.0)
                self._store_ewma_dispatch_wait[store.store_id] = round(
                    0.82 * prev_w + 0.18 * dispatch_wait, 4
                )
                store.ewma_dispatch_wait_min = self._store_ewma_dispatch_wait[store.store_id]

        rt.active_drop_idx = 0
        self._start_next_drop_leg(rider)

    def _start_next_drop_leg(self, rider: RiderState) -> None:
        """Start leg to the next customer drop stop."""
        rt = self._rider_rt[rider.rider_id]
        trip = rt.active_trip
        if trip is None or rt.active_drop_idx >= len(trip.stop_order_ids):
            return
        oid = trip.stop_order_ids[rt.active_drop_idx]
        ord_obj = self._orders_by_id.get(oid)
        if ord_obj is None:
            rt.active_drop_idx += 1
            self._start_next_drop_leg(rider)
            return
        self._set_rider_leg(rider, "TO_DROP", ord_obj.x_km, ord_obj.z_km)

    def _try_finish_drop(self, rider: RiderState, in_shift: bool) -> None:
        """Deliver current stop once handover dwell finishes and advance or end trip."""
        rt = self._rider_rt[rider.rider_id]
        trip = rt.active_trip
        if trip is None or rt.dwell_remaining_min > 1e-6:
            return

        oid = trip.stop_order_ids[rt.active_drop_idx]
        ord_obj = self._orders_by_id.get(oid)
        if ord_obj is not None and ord_obj.status != OrderStatus.DELIVERED:
            actual_handover = rt.sampled_handover_min.pop(oid, ord_obj.handover_min)
            self._complete_order_delivery(ord_obj, rider, actual_handover)

        rt.active_drop_idx += 1
        if rt.active_drop_idx < len(trip.stop_order_ids):
            self._start_next_drop_leg(rider)
        else:
            self._finish_rider_trip(rider, in_shift)

    # ------------------------------------------------------------------
    # Order Ingestion, Routing/ETA Intake & Store Picking
    # ------------------------------------------------------------------
    def _ingest_due_orders(self) -> None:
        """Onboard all generated orders with placed_min <= sim_min."""
        if not self._pending_arrivals or self._pending_arrivals[0].placed_min > self.sim_min + 1e-9:
            return
        cached_snap = self.export_public_snapshot()
        while self._pending_arrivals and self._pending_arrivals[0].placed_min <= self.sim_min + 1e-9:
            order = self._pending_arrivals.pop(0)
            self._onboard_order(order, cached_snap=cached_snap)

    def _onboard_order(
        self, order: OrderEvent, cached_snap: Optional[WorldSnapshot] = None, checkout_quote: Any = None
    ) -> OrderEvent:
        """Route, quote ETA, decrement inventory, and enqueue order into active or cancelled."""
        self.total_placed += 1
        snap = cached_snap if cached_snap is not None else self.export_public_snapshot()
        is_raining, _ = self._current_weather_summary()
        nearest_store = self._store_by_id.get(order.nearest_store_id, self.stores[0])

        # Flag whether nearest store lacks stock for any requested SKU
        nearest_stock = self.store_stocks.get(nearest_store.store_id, {})
        if order.sku_ids and any(nearest_stock.get(sid, 0) <= 0 for sid in order.sku_ids):
            order.is_stockout_sku = True

        assigned_store_id: int = nearest_store.store_id
        was_failover: bool = False
        subs_applied: Dict[str, str] = {}
        eta_breakdown: Optional[DecomposedETA] = None
        predicted_eta: float = 8.0
        flex_nudge_available: bool = False
        flex_credit: float = 0.0
        flex_extra_min: int = 0
        is_pulse_intake: bool = False

        if checkout_quote is not None or self.intake_callback is not None:
            res = checkout_quote if checkout_quote is not None else self.intake_callback(order, snap, self.store_stocks)
            if isinstance(res, OrderEvent):
                order = res
                assigned_store_id = (
                    order.assigned_store_id
                    if order.assigned_store_id is not None
                    else order.nearest_store_id
                )
                if order.status == OrderStatus.CANCELLED_STOCKOUT:
                    assigned_store_id = -1
            else:
                # Supports QuoteResponse (BaseModel or dict) or CheckoutQuoteDetails
                if hasattr(res, "eta") and hasattr(res, "routing"):
                    eta_breakdown = res.eta
                    assigned_store_id = res.routing.store_id
                    was_failover = res.routing.was_failover
                    subs_applied = dict(res.substitutions_applied)
                    flex_nudge_available = bool(eta_breakdown.flex_nudge_available)
                    flex_credit = float(res.flex_nudge_credit_inr)
                    flex_extra_min = int(res.flex_nudge_extra_min)
                    predicted_eta = float(eta_breakdown.total_min)
                else:
                    data = res.model_dump() if isinstance(res, BaseModel) else dict(res)
                    reason = str(data.get("reason", ""))
                    if "cancelled" in reason or "no_failover" in reason or data.get("assigned_store_id", 0) < 0:
                        assigned_store_id = -1
                    else:
                        assigned_store_id = int(data.get("assigned_store_id", nearest_store.store_id))
                    was_failover = bool(data.get("was_failover", False))
                    subs_applied = dict(data.get("substitutions_applied") or {})
                    flex_nudge_available = bool(data.get("flex_nudge_available", False))
                    flex_credit = float(data.get("flex_nudge_credit_inr", 0.0))
                    flex_extra_min = int(data.get("flex_nudge_extra_min", 0))
                    predicted_eta = float(data.get("total_min", 8.0))
                    if "pick_queue_min" in data:
                        eta_breakdown = DecomposedETA.model_validate(data)
            is_pulse_intake = True

        elif self.policy is not None and hasattr(self.policy, "quote_checkout_with_details"):
            details = self.policy.quote_checkout_with_details(
                order, snap, sku_stocks=self.store_stocks
            )
            eta_breakdown = details.eta
            assigned_store_id = details.routing.store_id
            was_failover = details.routing.was_failover
            subs_applied = dict(details.substitutions_applied)
            flex_nudge_available = bool(eta_breakdown.flex_nudge_available)
            flex_credit = float(details.flex_nudge_credit_inr)
            flex_extra_min = int(details.flex_nudge_extra_min)
            predicted_eta = float(eta_breakdown.total_min)
            is_pulse_intake = True

        elif self.policy is not None and hasattr(self.policy, "route_order"):
            routing = self.policy.route_order(order, snap, sku_stocks=self.store_stocks)
            assigned_store_id = routing.store_id
            was_failover = routing.was_failover
            subs_applied = dict(routing.substitutions_applied)
            if hasattr(self.policy, "quote_checkout"):
                eta_breakdown = self.policy.quote_checkout(
                    order, snap, sku_stocks=self.store_stocks
                )
                predicted_eta = float(eta_breakdown.total_min)
                flex_nudge_available = bool(eta_breakdown.flex_nudge_available)
                flex_credit = 10.0 if flex_nudge_available else 0.0
                flex_extra_min = 6 if flex_nudge_available else 0
            is_pulse_intake = type(self.policy).__name__ != "BaselinePolicy"

        else:
            # Standalone fallback when Twin runs without policy or intake callback
            if order.is_stockout_sku:
                assigned_store_id = -1
            else:
                assigned_store_id = nearest_store.store_id
            dist_km = road_distance_km(
                nearest_store.x_km, nearest_store.z_km, order.x_km, order.z_km, self.detour_factor
            )
            predicted_eta = round(2.0 + (dist_km / 22.0) * 60.0 + order.handover_min, 2)

        if assigned_store_id < 0:
            order.status = OrderStatus.CANCELLED_STOCKOUT
            order.assigned_store_id = nearest_store.store_id
            order.predicted_eta_min = predicted_eta
            order.eta_breakdown = eta_breakdown
            nearest_store.orders_cancelled += 1
            self.cancelled_orders.append(order)
            self._orders_by_id[order.order_id] = order
            return order

        order.assigned_store_id = assigned_store_id
        order.was_failover_store = was_failover
        if subs_applied:
            order.was_substituted = True
            order.sku_ids = [subs_applied.get(sid, sid) for sid in order.sku_ids]
            assigned_store = self._store_by_id.get(assigned_store_id)
            if assigned_store is not None:
                assigned_store.orders_substituted += 1
        if was_failover:
            nearest_store.orders_diverted_out += 1

        # Decrement store SKU inventory for fulfilled basket
        target_stock = self.store_stocks.get(assigned_store_id)
        if target_stock is not None and order.sku_ids:
            for sid in order.sku_ids:
                if target_stock.get(sid, 0) > 0:
                    target_stock[sid] -= 1
            self._dirty_stock_stores.add(assigned_store_id)

        # Apply identical base Rain SLA clock to BOTH arms; track opt-in flex nudges transparently
        base_sla = 14.0 if is_raining else SLA_TARGET_MIN
        if (
            is_pulse_intake
            and flex_nudge_available
            and flex_credit > 0.0
            and order.accepts_flex_nudge
        ):
            order.was_flex_nudged = True
            order.nudge_credit_inr = round(flex_credit, 2)
            order.promised_sla_min = base_sla + (flex_extra_min if flex_extra_min > 0 else 6)
        else:
            order.promised_sla_min = base_sla

        order.predicted_eta_min = predicted_eta
        order.eta_breakdown = eta_breakdown
        if is_pulse_intake:
            used_ewma = (
                self._store_ewma_residual.get(assigned_store_id, 0.0)
                if eta_breakdown is not None
                else 0.0
            )
            self._order_base_eta[order.order_id] = predicted_eta - used_ewma
        order.status = OrderStatus.QUEUED_PICK
        self.active_orders.append(order)
        self._orders_by_id[order.order_id] = order
        return order

    def inject_customer_order(
        self,
        *,
        x_km: Optional[float] = None,
        z_km: Optional[float] = None,
        lat: Optional[float] = None,
        lon: Optional[float] = None,
        sku_ids: Optional[List[str]] = None,
        item_count: Optional[int] = None,
        basket_value_inr: Optional[float] = None,
        basket_weight_kg: Optional[float] = None,
        is_gated_society: bool = False,
        accepts_substitution: bool = True,
        accepts_flex_nudge: bool = False,
        customer_label: Optional[str] = None,
        label: Optional[str] = None,
        has_high_vel_sku: bool = False,
        order_id: Optional[int] = None,
        checkout_quote: Any = None,
    ) -> OrderEvent:
        """Inject a live customer order directly into the running Twin at current sim_min."""
        if x_km is not None and z_km is not None:
            ox, oz = float(x_km), float(z_km)
            olat, olon = local_km_to_latlon(ox, oz) if (lat is None or lon is None) else (float(lat), float(lon))
        elif lat is not None and lon is not None:
            olat, olon = float(lat), float(lon)
            ox, oz = latlon_to_local_km(olat, olon)
        else:
            ox, oz = 0.0, 0.0
            olat, olon = CLUSTER_CENTER_LAT, CLUSTER_CENTER_LON

        cell = latlng_to_cell(olat, olon)
        nearest = min(self.stores, key=lambda s: euclidean_km(s.x_km, s.z_km, ox, oz))
        self.fluctuations.record_order_arrival(cell)

        if sku_ids is None:
            sku_ids = ["sku-milk", "sku-bread", "sku-eggs"] if has_high_vel_sku else ["sku-curd", "sku-tomatoes"]
        skus = self.sku_graph.filter_skus(sku_ids)
        eff_items = item_count if item_count is not None else max(1, len(sku_ids))
        eff_val = (
            float(basket_value_inr)
            if basket_value_inr is not None
            else (sum(s.price_inr for s in skus) if skus else eff_items * 110.0)
        )
        eff_wt = (
            float(basket_weight_kg)
            if basket_weight_kg is not None
            else (sum(s.weight_kg for s in skus) if skus else eff_items * 0.5)
        )
        oid = order_id if order_id is not None else self._next_injected_id
        if order_id is None:
            self._next_injected_id += 1

        order = OrderEvent(
            order_id=oid,
            placed_min=round(self.sim_min, 4),
            x_km=round(ox, 5),
            z_km=round(oz, 5),
            lat=olat,
            lon=olon,
            h3_cell=cell,
            nearest_store_id=nearest.store_id,
            item_count=eff_items,
            basket_value_inr=round(eff_val, 2),
            basket_weight_kg=round(eff_wt, 3),
            base_pick_min=round(max(1.05, 0.72 + eff_items * 0.16), 3),
            is_gated_society=bool(is_gated_society),
            handover_min=1.15 if is_gated_society else 0.55,
            sku_ids=list(sku_ids),
            accepts_substitution=bool(accepts_substitution),
            accepts_flex_nudge=bool(accepts_flex_nudge),
            is_customer_injected=True,
            customer_label=customer_label or label,
        )
        return self._onboard_order(order, checkout_quote=checkout_quote)

    def _update_picking_and_order_counts(self) -> None:
        """Advance dark-store pickers according to pick_priorities and refresh store counts."""
        for store in self.stores:
            sid = store.store_id
            store.queue_count = 0
            store.picking_count = 0
            store.packed_wait_count = 0

            # Transition finished PICKING orders -> PACKED_WAIT
            for order in self.active_orders:
                oid_store = (
                    order.assigned_store_id
                    if order.assigned_store_id is not None
                    else order.nearest_store_id
                )
                if oid_store != sid:
                    continue
                if order.packed_min is not None and self.sim_min >= order.packed_min - 1e-6:
                    if order.status == OrderStatus.PICKING:
                        order.status = OrderStatus.PACKED_WAIT

            if not store.shutdown_active and store.active_pickers > 0:
                slots = self._picker_slots[sid]
                free_slots = sum(1 for free_at in slots[: store.active_pickers] if free_at <= self.sim_min + 1e-6)
                if free_slots > 0:
                    queued = [
                        o
                        for o in self.active_orders
                        if o.status == OrderStatus.QUEUED_PICK
                        and (
                            o.assigned_store_id
                            if o.assigned_store_id is not None
                            else o.nearest_store_id
                        )
                        == sid
                    ]
                    prio = self._active_pick_priorities.get(sid)
                    if prio:
                        rank = {oid: idx for idx, oid in enumerate(prio)}
                        queued.sort(key=lambda o: (rank.get(o.order_id, 10**9), o.placed_min, o.order_id))
                    else:
                        queued.sort(key=lambda o: (o.placed_min, o.order_id))

                    for order in queued:
                        assigned_slot = next(
                            (
                                i
                                for i in range(store.active_pickers)
                                if slots[i] <= self.sim_min + 1e-6
                            ),
                            None,
                        )
                        if assigned_slot is None:
                            break
                        pick_dur = self.fluctuations.sample_pick_duration_min(
                            item_count=order.item_count,
                            tod_min=self.sim_min,
                            store_capacity_mult=1.0,
                        )
                        order.pick_start_min = round(self.sim_min, 4)
                        order.packed_min = round(self.sim_min + pick_dur, 4)
                        order.status = OrderStatus.PICKING
                        slots[assigned_slot] = order.packed_min

        for order in self.active_orders:
            sid = (
                order.assigned_store_id
                if order.assigned_store_id is not None
                else order.nearest_store_id
            )
            store = self._store_by_id.get(sid)
            if store is None:
                continue
            if order.status == OrderStatus.QUEUED_PICK:
                store.queue_count += 1
            elif order.status == OrderStatus.PICKING:
                store.picking_count += 1
            elif order.status == OrderStatus.PACKED_WAIT:
                store.packed_wait_count += 1

        for store in self.stores:
            store.picker_utilization = min(
                1.0,
                (store.queue_count + store.picking_count) / max(1, store.active_pickers),
            )

    # ------------------------------------------------------------------
    # Applying DispatchPlan, RescueCommands, and RepositionCommands
    # ------------------------------------------------------------------
    def apply_rescue_commands(self, commands: Sequence[RescueCommand]) -> None:
        """Apply RescueCommands from PulseCoreEngine or HTTP incident endpoint."""
        for cmd in commands:
            incident_rider = self._rider_by_id.get(cmd.incident_rider_id)
            was_picked_up = bool(incident_rider.has_picked_up) if incident_rider else False
            inc_x = incident_rider.x_km if incident_rider else 0.0
            inc_z = incident_rider.z_km if incident_rider else 0.0

            if incident_rider is not None:
                incident_rider.assigned_order_ids = []
                incident_rider.batch_size = 0
                incident_rider.has_picked_up = False

            affected: List[OrderEvent] = []
            for oid in cmd.affected_order_ids:
                order = self._orders_by_id.get(oid)
                if order is None or order.status in (
                    OrderStatus.DELIVERED,
                    OrderStatus.CANCELLED_STOCKOUT,
                ):
                    continue
                order.priority_boost += float(cmd.priority_boost)
                if oid in cmd.revised_eta_min:
                    order.predicted_eta_min = float(cmd.revised_eta_min[oid])
                affected.append(order)

            if not affected:
                continue

            if cmd.recovery_action == "RESCUE_RIDER_DISPATCHED" and cmd.rescue_rider_id is not None:
                rescue_rider = self._rider_by_id.get(cmd.rescue_rider_id)
                if rescue_rider is not None and rescue_rider.status not in (
                    RiderStatus.OFF_SHIFT,
                    RiderStatus.ON_BREAK,
                    RiderStatus.BROKEN_DOWN,
                ):
                    sid = (
                        affected[0].assigned_store_id
                        if affected[0].assigned_store_id is not None
                        else affected[0].nearest_store_id
                    )
                    for order in affected:
                        order.rider_id = rescue_rider.rider_id
                        order.status = OrderStatus.OUT_FOR_DELIVERY
                        order.batch_size = len(affected)
                    trip = _ActiveTripPlan(
                        store_id=sid,
                        order_ids=[o.order_id for o in affected],
                        stop_order_ids=[o.order_id for o in affected],
                        store_dwell_min=0.45,
                        is_rendezvous=True,
                        rendezvous_x_km=inc_x,
                        rendezvous_z_km=inc_z,
                        rendezvous_dwell_min=0.50,
                    )
                    if rescue_rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING):
                        self._begin_trip_for_rider(rescue_rider, trip)
                    else:
                        self._rider_rt[rescue_rider.rider_id].queued_trip = trip
                    continue

            # EXPRESS_REPICK or REQUEUED
            for order in affected:
                order.rider_id = None
                order.assigned_min = None
                order.pickup_min = None
                order.delivered_min = None
                if cmd.fallback_store_id is not None:
                    order.assigned_store_id = cmd.fallback_store_id
                if cmd.recovery_action == "EXPRESS_REPICK":
                    order.was_failover_store = True
                    order.status = OrderStatus.QUEUED_PICK
                    order.pick_start_min = None
                    order.packed_min = None
                    if cmd.fallback_store_id is not None:
                        smap = self.store_stocks.get(cmd.fallback_store_id)
                        if smap is not None:
                            for sku_id in order.sku_ids:
                                if smap.get(sku_id, 0) > 0:
                                    smap[sku_id] -= 1
                            self._dirty_stock_stores.add(cmd.fallback_store_id)
                else:
                    if (
                        not was_picked_up
                        and order.packed_min is not None
                        and order.packed_min <= self.sim_min
                    ):
                        order.status = OrderStatus.PACKED_WAIT
                    else:
                        order.status = OrderStatus.QUEUED_PICK
                        order.pick_start_min = None
                        order.packed_min = None

    def apply_dispatch_plan(self, plan: DispatchPlan) -> None:
        """Apply a DispatchPlan while enforcing hard batch, speed, and safety limits."""
        # 1. Store pick queue priorities
        if plan.pick_priorities:
            for sid, order_ids in plan.pick_priorities.items():
                self._active_pick_priorities[int(sid)] = list(order_ids)

        # 2. Mid-trip incident rescue commands
        if plan.rescue_commands:
            self.apply_rescue_commands(plan.rescue_commands)

        # 3. Rider-to-batch assignments (hard safety & batch cap enforced below policy!)
        is_raining, _ = self._current_weather_summary()
        hard_batch_cap = self.safety.max_batch_rain if is_raining else self.safety.max_batch_dry
        store_dwell = 0.65 if "BASELINE" in plan.solver_backend.upper() else 0.45

        claimed_orders: Set[int] = set()
        claimed_riders: Set[int] = set()

        for assignment in plan.assignments:
            if assignment.rider_id in claimed_riders:
                continue
            rider = self._rider_by_id.get(assignment.rider_id)
            if rider is None or rider.dropped_for_rain:
                continue
            if rider.status in (
                RiderStatus.OFF_SHIFT,
                RiderStatus.ON_BREAK,
                RiderStatus.BROKEN_DOWN,
            ):
                continue

            # Hard batch size physics clamp
            if len(assignment.order_ids) > hard_batch_cap:
                continue

            # Validate safety lookahead below policy layer
            rt = self._rider_rt[rider.rider_id]
            if rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING):
                rem_current = 0.0
            elif rider.status in (RiderStatus.DELIVERING_SINGLE, RiderStatus.DELIVERING_BATCH):
                if rt.queued_trip is not None:
                    continue
                rem_current = max(0.0, rider.busy_until_min - self.sim_min)
            else:
                continue

            if rider.consec_work_min + rem_current + assignment.estimated_trip_min > (
                self.safety.trip_safety_lookahead_cap_min + 1e-6
            ):
                continue

            # Ensure all orders in batch are valid and unassigned
            orders_ok: List[OrderEvent] = []
            valid_batch = True
            for oid in assignment.order_ids:
                if oid in claimed_orders:
                    valid_batch = False
                    break
                ord_obj = self._orders_by_id.get(oid)
                if ord_obj is None or ord_obj.status not in (
                    OrderStatus.PACKED_WAIT,
                    OrderStatus.PICKING,
                    OrderStatus.QUEUED_PICK,
                ):
                    valid_batch = False
                    break
                orders_ok.append(ord_obj)

            if not valid_batch or not orders_ok:
                continue

            stop_ids = (
                list(assignment.route_stop_order_ids)
                if assignment.route_stop_order_ids
                and set(assignment.route_stop_order_ids) == set(assignment.order_ids)
                else list(assignment.order_ids)
            )
            store = self._store_by_id.get(assignment.store_id)
            if store is None or store.shutdown_active:
                continue

            k = len(orders_ok)
            claimed_riders.add(rider.rider_id)
            free_at_est = (
                self.sim_min
                if rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING)
                else max(self.sim_min, rider.busy_until_min)
            )
            for drop_idx, ord_obj in enumerate(orders_ok):
                claimed_orders.add(ord_obj.order_id)
                ord_obj.status = OrderStatus.ASSIGNED_JIT
                ord_obj.assigned_min = round(self.sim_min, 4)
                ord_obj.rider_id = rider.rider_id
                ord_obj.batch_size = k

                # Immediate dispatch-time online EWMA residual & dispatch-wait updates
                base_no_ewma = self._order_base_eta.get(ord_obj.order_id)
                if base_no_ewma is not None:
                    frac = 1.0 if k == 1 else (0.35 + 0.65 * ((drop_idx + 1) / k))
                    proj_deliv = max(
                        1.0,
                        (free_at_est + assignment.estimated_trip_min * frac) - ord_obj.placed_min,
                    )
                    err = max(-6.0, min(12.0, proj_deliv - base_no_ewma))
                    prev_ewma = self._store_ewma_residual.get(store.store_id, 0.0)
                    new_ewma = max(-3.5, min(12.0, 0.78 * prev_ewma + 0.22 * err))
                    self._store_ewma_residual[store.store_id] = round(new_ewma, 4)
                    store.ewma_residual_min = self._store_ewma_residual[store.store_id]

                    if ord_obj.packed_min is not None:
                        d_wait = max(0.0, self.sim_min - ord_obj.packed_min)
                        prev_w = self._store_ewma_dispatch_wait.get(store.store_id, 0.0)
                        new_w = max(0.0, min(20.0, 0.78 * prev_w + 0.22 * d_wait))
                        self._store_ewma_dispatch_wait[store.store_id] = round(new_w, 4)
                        store.ewma_dispatch_wait_min = self._store_ewma_dispatch_wait[store.store_id]

            trip = _ActiveTripPlan(
                store_id=store.store_id,
                order_ids=[o.order_id for o in orders_ok],
                stop_order_ids=stop_ids,
                store_dwell_min=store_dwell,
            )
            if rider.status in (RiderStatus.IDLE, RiderStatus.REPOSITIONING):
                self._begin_trip_for_rider(rider, trip)
            else:
                rt.queued_trip = trip

            self.all_batch_sizes.append(k)
            if is_raining:
                self.rain_batch_sizes.append(k)

        # 4. Proactive repositioning commands (only for idle safety-eligible riders)
        for cmd in plan.reposition_commands:
            if cmd.rider_id in claimed_riders:
                continue
            rider = self._rider_by_id.get(cmd.rider_id)
            if (
                rider is None
                or rider.status != RiderStatus.IDLE
                or rider.dropped_for_rain
                or rider.consec_work_min >= self.safety.mandatory_break_trigger_min
            ):
                continue
            rider.status = RiderStatus.REPOSITIONING
            rider.assigned_store_id = cmd.target_store_id
            self._set_rider_leg(rider, "REPOS", cmd.target_x_km, cmd.target_z_km)
            self._refresh_rider_eta_fields(rider)

    def _record_tick_telemetry(self) -> None:
        """Record compact tick & rider safety telemetry for Parquet replay export."""
        is_raining, _ = self._current_weather_summary()
        regime = self._compute_public_regime(is_raining)
        backlog = sum(
            1
            for o in self.active_orders
            if o.status in (OrderStatus.QUEUED_PICK, OrderStatus.PICKING, OrderStatus.PACKED_WAIT)
        )
        last_lat = self.decision_latencies_ms[-1] if self.decision_latencies_ms else 0.0
        self.tick_records.append(
            {
                "sim_min": round(self.sim_min, 3),
                "regime": regime.value,
                "active_orders": len(self.active_orders),
                "backlog_count": backlog,
                "completed_orders": len(self.completed_orders),
                "cancelled_orders": len(self.cancelled_orders),
                "solver_ms": round(last_lat, 3),
            }
        )

        if not self.record_safety_ticks:
            return
        # Sample every 1.0 sim minute plus any break/breakdown boundary ticks
        should_sample = (self.sim_min - self._last_safety_sample_min) >= 1.0 - 1e-6
        if not should_sample and not any(
            r.status in (RiderStatus.ON_BREAK, RiderStatus.BROKEN_DOWN) for r in self.riders
        ):
            return
        if should_sample:
            self._last_safety_sample_min = self.sim_min
        for r in self.riders:
            if r.status == RiderStatus.OFF_SHIFT:
                continue
            self.rider_safety_ticks.append(
                {
                    "sim_min": round(self.sim_min, 3),
                    "rider_id": r.rider_id,
                    "status": r.status.value,
                    "speed_kmh": r.current_speed_kmh,
                    "consec_work_min": round(r.consec_work_min, 3),
                    "on_break": r.status == RiderStatus.ON_BREAK,
                    "is_raining": is_raining,
                    "lat": r.lat,
                    "lon": r.lon,
                }
            )
