"""Engine session lifecycle, disruption toggles, overrides, storyboard, forecast, and picker routes."""

from __future__ import annotations

import asyncio
import itertools
import math
import threading
import time
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query

from api.auth import TenantContext, get_tenant_context
from api.routes import get_session_manager, run_gateway_call
from api.routes.economics import (
    cost_config_to_cfo_assumptions,
    resolve_effective_cost_config,
)
from api.schemas import (
    CreateEngineSessionRequest,
    DisruptionToggleRequest,
    DisruptionToggleResponse,
    EngineTraceBatch,
    EngineTraceEvent,
    EngineTraceH3Cell,
    EngineTraceHawkesStore,
    EngineTraceIntensityPoint,
    EngineTraceResponse,
    EngineTraceRoutingDecision,
    EngineTraceSafetyGauge,
    EngineTraceStage,
    EngineTraceStoreCandidate,
    EngineTraceSubstitution,
    ExpiryBundleResponse,
    OperatorOverrideRequest,
    OperatorOverrideResponse,
    PickerQueueItemResponse,
    PickerQueueResponse,
    PitchStoryboardAct,
    PitchStoryboardResponse,
    SessionSummaryResponse,
    ShiftForecastAdvisoryItem,
    ShiftForecastResponse,
)
from api.session_manager import GatewaySessionManager, ManagedSession
from engine.core.cold_chain import (
    FROZEN_MAX_TRANSIT_MIN,
    StorageClass,
    classify_sku_storage,
    prioritize_fefo_pick_queue,
    suggest_near_expiry_bundles,
)
from engine.core.pulse_engine import PulseCoreEngine
from engine.core.repositioner import H3DemandRepositioner
from engine.core.shift_forecaster import (
    _HAWKES_ALPHA,
    _HAWKES_BETA,
    _HAWKES_LOOKBACK_MIN,
    _MIN_BACKGROUND_RATE_PER_MIN,
    forecast_store_bursts,
)
from engine.core.store_router import STOCKOUT_FAILOVER_RADIUS_KM
from engine.evaluation.kpi import compute_kpis
from engine.evaluation.unit_economics import compute_cfo_pnl
from engine.shared.config import (
    MANDATORY_BREAK_MIN,
    MANDATORY_BREAK_TRIGGER_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    OPERATING_SPEED_DRY_KMH,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
)
from engine.shared.contracts import (
    DarkStoreState,
    DispatchPlan,
    ObstacleType,
    OperationalRegime,
    OrderEvent,
    OrderStatus,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    angle_diff_deg,
    bearing_rad,
    cell_to_local_km,
    local_km_to_h3,
    road_distance_km,
)

router = APIRouter(prefix="/api/v1", tags=["ops"])

_REFERENCE_SESSION_ALIASES = frozenset({"demo", "default"})
_DEMAND_COST_PER_ORDER_LABEL = "₹0.006–₹0.033/order (ML + server)"
_DEMAND_MODEL_LOCK = threading.Lock()
_DEMAND_MODEL_INSTANCE: Optional[Any] = None
_DEMAND_MODEL_LOAD_ATTEMPTED = False


def _get_demand_model() -> Optional[Any]:
    """Return a thread-safe cached OnnxDemandModel singleton, or None if unavailable."""
    global _DEMAND_MODEL_INSTANCE, _DEMAND_MODEL_LOAD_ATTEMPTED
    with _DEMAND_MODEL_LOCK:
        if _DEMAND_MODEL_INSTANCE is not None and getattr(
            _DEMAND_MODEL_INSTANCE, "is_loaded", False
        ):
            return _DEMAND_MODEL_INSTANCE
        if _DEMAND_MODEL_LOAD_ATTEMPTED and _DEMAND_MODEL_INSTANCE is None:
            return None
        _DEMAND_MODEL_LOAD_ATTEMPTED = True
        try:
            from engine.demand.infer_demand_onnx import OnnxDemandModel

            _DEMAND_MODEL_INSTANCE = OnnxDemandModel()
        except Exception:
            _DEMAND_MODEL_INSTANCE = None
        return _DEMAND_MODEL_INSTANCE


def reset_demand_model_cache() -> None:
    """Invalidate the cached OnnxDemandModel singleton after retraining."""
    global _DEMAND_MODEL_INSTANCE, _DEMAND_MODEL_LOAD_ATTEMPTED
    with _DEMAND_MODEL_LOCK:
        _DEMAND_MODEL_INSTANCE = None
        _DEMAND_MODEL_LOAD_ATTEMPTED = False


def _safe_get_weather_by_store(
    stores: Sequence[Any],
    allow_network: bool = True,
) -> Tuple[Dict[int, Dict[str, Any]], str]:
    """Fetch Open-Meteo (or cached/fallback) rain probabilities per store safely."""
    if not stores:
        return ({}, "unavailable")
    try:
        from engine.demand.weather_client import get_weather_for_stores

        raw = get_weather_for_stores(list(stores), allow_network=allow_network)
    except Exception:
        return ({}, "offline_fallback")

    if not isinstance(raw, dict):
        return ({}, "offline")

    source = "offline"
    weather_by_store: Dict[int, Dict[str, Any]] = {}
    for key, val in raw.items():
        if isinstance(val, dict):
            try:
                sid = int(key)
            except (TypeError, ValueError):
                continue
            weather_by_store[sid] = dict(val)
            st_src = str(val.get("source") or "")
            if st_src == "open-meteo":
                source = "open-meteo"
    return (weather_by_store, source)


def _safe_hawkes_params_by_store(demand_model: Optional[Any]) -> Dict[int, Dict[str, float]]:
    """Extract normalized per-store Hawkes MLE parameters from OnnxDemandModel."""
    if demand_model is None or not getattr(demand_model, "is_loaded", False):
        return {}
    if not hasattr(demand_model, "get_hawkes_params"):
        return {}
    try:
        raw = demand_model.get_hawkes_params()
    except Exception:
        return {}
    if not isinstance(raw, dict):
        return {}
    by_store = raw.get("by_store") if isinstance(raw.get("by_store"), dict) else raw
    normalized: Dict[int, Dict[str, float]] = {}
    for key, val in by_store.items():
        if not isinstance(val, dict):
            continue
        try:
            sid = int(key)
        except (TypeError, ValueError):
            continue
        entry: Dict[str, float] = {}
        for p_name in ("mu", "alpha", "beta", "branching_ratio"):
            p_val = val.get(p_name)
            if isinstance(p_val, (int, float)) and math.isfinite(p_val):
                entry[p_name] = float(p_val)
        if entry:
            normalized[sid] = entry
    return normalized


def _build_ml_demand_metrics(
    demand_model: Optional[Any],
    weather_source: str,
) -> Dict[str, Any]:
    """Assemble the compact ml_demand_metrics telemetry block."""
    loaded = bool(demand_model is not None and getattr(demand_model, "is_loaded", False))
    summary: Dict[str, Any] = {}
    if loaded and hasattr(demand_model, "get_metrics_summary"):
        try:
            raw_summary = demand_model.get_metrics_summary()
            if isinstance(raw_summary, dict):
                summary = raw_summary
        except Exception:
            summary = {}
    metrics_map = summary.get("metrics") if isinstance(summary.get("metrics"), dict) else {}
    lgbm = (
        metrics_map.get("lightgbm_tweedie")
        if isinstance(metrics_map.get("lightgbm_tweedie"), dict)
        else metrics_map
    )

    def _pick(key: str, fallback_key: Optional[str] = None) -> Any:
        val = summary.get(key)
        if val is not None:
            return val
        if fallback_key and summary.get(fallback_key) is not None:
            return summary.get(fallback_key)
        val = lgbm.get(key)
        if val is not None:
            return val
        return lgbm.get(fallback_key) if fallback_key else None

    return {
        "loaded": loaded,
        "model_name": str(_pick("model_name") or "lightgbm-tweedie-p90-onnx"),
        "wape_pct": _pick("wape_pct"),
        "p90_coverage_pct": _pick("p90_coverage_pct"),
        "mae": _pick("mae"),
        "inference_ms": _pick("inference_ms", "single_row_mean_ms"),
        "weather_source": weather_source,
        "cost_per_order_inr": _DEMAND_COST_PER_ORDER_LABEL,
    }


def _avg_rain_prob(weather_by_store: Dict[int, Dict[str, Any]]) -> float:
    """Compute mean rain probability in [0, 1] across available store weather records."""
    vals: List[float] = []
    for entry in weather_by_store.values():
        raw = entry.get(
            "rain_prob_30m",
            entry.get("precip_prob_30m", entry.get("rain_probability")),
        )
        if isinstance(raw, (int, float)) and math.isfinite(raw):
            num = float(raw)
            vals.append(max(0.0, min(1.0, num / 100.0 if num > 1.0 else num)))
    return sum(vals) / len(vals) if vals else 0.0


def _resolve_read_only_session(
    manager: GatewaySessionManager,
    session_id: str,
    tenant_id: str,
) -> Optional[ManagedSession]:
    """Look up an existing session without auto-creation and enforce tenant isolation."""
    registry_lock = getattr(manager, "_registry_lock", None)
    sessions = getattr(manager, "_sessions", None)
    if registry_lock is not None and isinstance(sessions, dict):
        with registry_lock:
            raw = sessions.get(session_id)
        if raw is not None and getattr(raw, "tenant_id", tenant_id) != tenant_id:
            if session_id not in _REFERENCE_SESSION_ALIASES:
                raise HTTPException(
                    status_code=404,
                    detail=f"Session '{session_id}' not found for tenant '{tenant_id}'.",
                )
            return None
    if session_id in _REFERENCE_SESSION_ALIASES:
        # Never leak an arbitrary tenant's live session under reserved demo/default aliases.
        return None
    return manager._resolve_existing_session(  # noqa: SLF001
        session_id=session_id,
        tenant_id=tenant_id,
    )


def _format_currency_compact(amount: float, currency_code: str) -> str:
    """Format an annualized P&L figure into compact currency text for storybar chips."""
    symbol = "₹" if currency_code.upper() == "INR" else f"{currency_code.upper()} "
    if currency_code.upper() == "INR":
        crores = amount / 10_000_000.0
        if abs(crores) >= 1.0:
            return f"{symbol}{crores:,.2f} Cr/yr"
        lakhs = amount / 100_000.0
        return f"{symbol}{lakhs:,.1f} L/yr"
    if abs(amount) >= 1_000_000.0:
        return f"{symbol}{amount / 1_000_000.0:,.2f}M/yr"
    return f"{symbol}{amount:,.0f}/yr"


def _resolve_swap_prompt(
    manager: GatewaySessionManager,
    sku_id: str,
    stock_qty: Optional[int],
    *,
    force_demo_prompt: bool = False,
) -> Tuple[Optional[str], Optional[str]]:
    """Lookup an O(1) SKU substitution prompt when stock is depleted."""
    if not force_demo_prompt and (stock_qty is None or stock_qty > 0):
        return (None, None)
    sku_graph = getattr(manager, "_sku_graph", None)
    if sku_graph is None:
        return (None, None)
    subs = sku_graph.get_substitutes(sku_id)
    if not subs:
        return (None, None)
    best = subs[0]
    return (f"O(1) Swap → {best.name}", best.sku_id)


def _sc01_sample_store_specs() -> List[Dict[str, Any]]:
    """Return canonical SC-01 Bengaluru dark-store metadata dicts for offline references."""
    return [
        {
            "store_id": int(cfg.store_id),
            "code": str(cfg.code),
            "name": str(cfg.name),
            "active_pickers": int(cfg.pickers_normal),
            "queue_count": 7 if cfg.store_id == 0 else (3 if cfg.store_id == 1 else 1),
            "picking_count": 4 if cfg.store_id == 0 else 2,
            "packed_wait_count": 2 if cfg.store_id == 0 else 0,
            "picker_utilization": 0.92 if cfg.store_id == 0 else 0.48,
        }
        for cfg in BENGALURU_DARK_STORES
    ]


def _sc01_sample_arrivals(sim_min: float) -> Dict[int, List[float]]:
    """Build deterministic SC-01 arrival bursts demonstrating Hawkes surge detection."""
    return {
        0: [sim_min - d for d in (0.4, 0.9, 1.3, 1.8, 2.2, 2.7, 3.1, 3.6, 4.2, 5.0, 6.1, 7.4)],
        1: [sim_min - d for d in (1.2, 2.9, 4.5, 6.8, 8.2)],
        2: [sim_min - d for d in (2.5, 6.0, 9.5)],
        3: [sim_min - d for d in (3.0, 7.2)],
        4: [sim_min - d for d in (4.1, 8.4)],
    }


def _sc01_sample_picker_inputs(
    manager: GatewaySessionManager,
    store_id: int,
    sim_min: float,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Return SC-01 dark-store picker queue and near-expiry inventory samples."""
    sample_skus = [
        {
            "order_id": 9101 + store_id * 10,
            "sku_id": "sku-frozen-kulfi",
            "sku_name": "Amul Malai Kulfi Ice Cream Tub",
            "category": "Ice Cream & Frozen",
            "placed_min": max(0.0, sim_min - 4.2),
            "promised_sla_min": 10.0,
            "shelf_life_hours_remaining": 168.0,
            "status": "QUEUED_PICK",
            "stock_qty": 14,
            "force_swap": False,
        },
        {
            "order_id": 9102 + store_id * 10,
            "sku_id": "sku-milk",
            "sku_name": "Amul Taaza Toned Milk",
            "category": "Dairy & Breakfast",
            "placed_min": max(0.0, sim_min - 5.1),
            "promised_sla_min": 10.0,
            "shelf_life_hours_remaining": 9.5,
            "status": "QUEUED_PICK",
            "stock_qty": 0,
            "force_swap": True,
        },
        {
            "order_id": 9103 + store_id * 10,
            "sku_id": "sku-bread",
            "sku_name": "The Health Factory Sourdough",
            "category": "Bakery",
            "placed_min": max(0.0, sim_min - 3.6),
            "promised_sla_min": 10.0,
            "shelf_life_hours_remaining": 6.0,
            "status": "PICKING",
            "stock_qty": 7,
            "force_swap": False,
        },
        {
            "order_id": 9104 + store_id * 10,
            "sku_id": "sku-onions",
            "sku_name": "Fresh Red Onions (Nashik)",
            "category": "Fruits & Veg",
            "placed_min": max(0.0, sim_min - 2.4),
            "promised_sla_min": 12.0,
            "shelf_life_hours_remaining": 11.0,
            "status": "QUEUED_PICK",
            "stock_qty": 22,
            "force_swap": False,
        },
        {
            "order_id": 9105 + store_id * 10,
            "sku_id": "sku-coffee",
            "sku_name": "Blue Tokai Cold Brew Pack",
            "category": "Beverages",
            "placed_min": max(0.0, sim_min - 1.5),
            "promised_sla_min": 12.0,
            "shelf_life_hours_remaining": 720.0,
            "status": "QUEUED_PICK",
            "stock_qty": 18,
            "force_swap": False,
        },
    ]
    queue_inputs: List[Dict[str, Any]] = []
    inventory_items: List[Dict[str, Any]] = []
    for entry in sample_skus:
        storage_cls, default_shelf = classify_sku_storage(
            entry["sku_name"], entry["category"]
        )
        shelf_hours = float(entry["shelf_life_hours_remaining"] or default_shelf)
        swap_text, swap_id = _resolve_swap_prompt(
            manager,
            entry["sku_id"],
            entry["stock_qty"],
            force_demo_prompt=bool(entry["force_swap"]),
        )
        queue_inputs.append(
            {
                "order_id": entry["order_id"],
                "store_id": store_id,
                "sku_id": entry["sku_id"],
                "sku_name": entry["sku_name"],
                "category": entry["category"],
                "storage_class": storage_cls.value,
                "shelf_life_hours_remaining": shelf_hours,
                "placed_min": entry["placed_min"],
                "promised_sla_min": entry["promised_sla_min"],
                "status": entry["status"],
                "swap_suggestion": swap_text,
                "swap_sku_id": swap_id,
            }
        )
        inventory_items.append(
            {
                "sku_id": entry["sku_id"],
                "sku_name": entry["sku_name"],
                "name": entry["sku_name"],
                "category": entry["category"],
                "storage_class": storage_cls.value,
                "shelf_life_hours_remaining": shelf_hours,
                "qty": max(1, int(entry["stock_qty"])),
                "store_id": store_id,
            }
        )
    return (queue_inputs, inventory_items)


@router.post("/engine/sessions", response_model=SessionSummaryResponse)
async def create_engine_session(
    req: CreateEngineSessionRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> SessionSummaryResponse:
    """Initialize a LIVE, HYBRID, SIMULATION, or DUAL_LOCKSTEP_AB session."""
    return await run_gateway_call(
        manager.create_session(req, tenant_id=tenant_ctx.tenant_id)
    )


@router.get("/engine/sessions/{session_id}", response_model=SessionSummaryResponse)
async def get_engine_session(
    session_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> SessionSummaryResponse:
    """Retrieve summary metadata, KPIs, and playback state for an active session."""
    return await run_gateway_call(
        manager.get_session_summary(session_id, tenant_id=tenant_ctx.tenant_id)
    )


@router.delete("/engine/sessions/{session_id}")
async def delete_engine_session(
    session_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> Dict[str, str]:
    """Stop playback, close Port 8001 resources, and remove the gateway session."""
    return await run_gateway_call(
        manager.delete_session(session_id, tenant_id=tenant_ctx.tenant_id)
    )


@router.post("/ops/{session_id}/disruption", response_model=DisruptionToggleResponse)
async def toggle_ops_disruption(
    session_id: str,
    req: DisruptionToggleRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> DisruptionToggleResponse:
    """Toggle a quick ops disruption (RAIN, STOCKOUT, or FLEET_DROP) on or off."""
    return await run_gateway_call(
        manager.toggle_disruption(session_id, req, tenant_id=tenant_ctx.tenant_id)
    )


@router.post("/ops/{session_id}/override", response_model=OperatorOverrideResponse)
async def apply_ops_override(
    session_id: str,
    req: OperatorOverrideRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> OperatorOverrideResponse:
    """Apply live kill-switch, batch cap, nudge credit, or forced rebalance overrides."""
    return await run_gateway_call(
        manager.apply_override(session_id, req, tenant_id=tenant_ctx.tenant_id)
    )


@router.get("/ops/{session_id}/pitch-storyboard", response_model=PitchStoryboardResponse)
async def get_pitch_storyboard(
    session_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> PitchStoryboardResponse:
    """Return a 4-act 90-second Investor Pitch Storyboard grounded in telemetry or SC-01."""
    session = _resolve_read_only_session(manager, session_id, tenant_ctx.tenant_id)
    cost_cfg = await resolve_effective_cost_config(tenant_ctx.tenant_id)
    assumptions = cost_config_to_cfo_assumptions(cost_cfg)

    provenance: Literal["live_session", "simulation_session", "synthetic_reference"] = (
        "synthetic_reference"
    )
    sim_time_min = 65.0
    regime = "RAIN_AND_STOCKOUT"
    base_sla = 61.5
    rf_sla = 87.4
    base_cost = 56.8
    rf_cost = 47.2
    base_km = 2.35
    rf_km = 1.78
    base_cancel = 1.8
    rf_cancel = 0.4
    active_obstacles_count = 4
    swaps_count = 14
    failovers_count = 6

    if session is not None:
        ctrl = session.controller
        provenance = (
            "live_session"
            if session.mode == RuntimeMode.LIVE
            else "simulation_session"
        )
        if ctrl.pulse_twin is not None:
            async with session.async_lock:
                snap = ctrl.pulse_twin.export_public_snapshot()
                rf_kpis = compute_kpis(ctrl.pulse_twin)
                sim_time_min = float(snap.sim_min)
                regime = snap.regime.value
                active_obstacles_count = len(snap.active_obstacles)
                rf_sla = float(rf_kpis.within_sla_pct)
                rf_cost = float(rf_kpis.cost_per_order_inr or rf_cost)
                rf_km = float(rf_kpis.km_per_order or rf_km)
                rf_cancel = (
                    (rf_kpis.cancelled_orders / max(1, rf_kpis.total_placed)) * 100.0
                    if rf_kpis.total_placed > 0
                    else 0.0
                )
                swaps_count = int(rf_kpis.substituted_count)
                failovers_count = int(rf_kpis.failover_count)
                if ctrl.baseline_twin is not None:
                    b_kpis = compute_kpis(ctrl.baseline_twin)
                    base_sla = float(b_kpis.within_sla_pct)
                    base_cost = float(b_kpis.cost_per_order_inr or base_cost)
                    base_km = float(b_kpis.km_per_order or base_km)
                    base_cancel = (
                        (b_kpis.cancelled_orders / max(1, b_kpis.total_placed)) * 100.0
                        if b_kpis.total_placed > 0
                        else 0.0
                    )
        else:
            # build_copilot_context acquires session.async_lock itself; call outside lock.
            ctx = await manager.build_copilot_context(
                session_id=session.session_id,
                include_baseline_comparison=True,
                tenant_id=tenant_ctx.tenant_id,
            )
            sim_time_min = float(ctx.get("sim_time_min", 0.0))
            regime = str(ctx.get("regime", "NORMAL"))
            active_obstacles_count = len(ctx.get("active_obstacles") or [])
            p_kpi = (ctx.get("kpis") or {}).get("pulse") or {}
            if p_kpi:
                rf_sla = float(p_kpi.get("sla_pct", rf_sla))
                rf_cost = float(p_kpi.get("cost_inr", rf_cost) or rf_cost)
                rf_km = float(p_kpi.get("km_per_order", rf_km) or rf_km)
                swaps_count = int(p_kpi.get("substituted_count", swaps_count))
                failovers_count = int(p_kpi.get("failover_count", failovers_count))

    pnl_report = compute_cfo_pnl(
        assumptions=assumptions,
        baseline_cost_per_order_inr=base_cost,
        rapid_flow_cost_per_order_inr=rf_cost,
        baseline_km_per_order=base_km,
        rapid_flow_km_per_order=rf_km,
        baseline_sla_pct=base_sla,
        rapid_flow_sla_pct=rf_sla,
        baseline_cancel_rate_pct=base_cancel,
        rapid_flow_cancel_rate_pct=rf_cancel,
        provenance="live" if provenance == "live_session" else "synthetic_benchmark",
    )
    annual_impact = float(pnl_report.annual_lift_network_inr or 0.0)
    sla_delta = rf_sla - base_sla
    cost_delta = base_cost - rf_cost

    acts = [
        PitchStoryboardAct(
            act_number=1,
            title="Nominal Peak",
            duration_sec=20,
            narrative=(
                "Five dark stores absorb peak demand under decomposed queue-aware ETAs "
                "and strict 28 km/h dry safety bounds while holding balanced picker load."
            ),
            key_metric_label="Rapid Flow SLA",
            key_metric_value=f"{rf_sla:.1f}%",
            action_hint="Jump to morning peak (t=15m) and highlight store utilization rings.",
            target_sim_min=15.0,
        ),
        PitchStoryboardAct(
            act_number=2,
            title="Black Swan Monsoon + Stock-Out",
            duration_sec=22,
            narrative=(
                f"Active regime {regime} ({active_obstacles_count} stacked obstacles): "
                "storm caps speed <=18 km/h while DS-1 loses flagship dairy stock, triggering "
                f"{swaps_count} O(1) SKU swaps and {failovers_count} failover routes."
            ),
            key_metric_label="Active Obstacles",
            key_metric_value=f"{active_obstacles_count} stacked",
            action_hint="Trigger PRESET_BLACK_SWAN_MONSOON to show live storm response.",
            target_sim_min=65.0,
            preset_name="PRESET_BLACK_SWAN_MONSOON",
        ),
        PitchStoryboardAct(
            act_number=3,
            title="A/B Collapse vs Rapid Flow Hold",
            duration_sec=26,
            narrative=(
                f"Identical demand stream side-by-side: Baseline sits at {base_sla:.1f}% SLA "
                f"while Rapid Flow holds {rf_sla:.1f}% ({sla_delta:+.1f} pts) with "
                f"{cost_delta:+.2f} {assumptions.currency_code}/order savings via k<=2 batching."
            ),
            key_metric_label="A/B SLA Lift",
            key_metric_value=f"{sla_delta:+.1f} pts",
            action_hint="Compare A/B KPIs side-by-side and inspect rain batching audit.",
            target_sim_min=120.0,
        ),
        PitchStoryboardAct(
            act_number=4,
            title="Decision 2 Playbook + CFO Impact",
            duration_sec=22,
            narrative=(
                "Read-only Decision 2 Copilot synthesizes root-cause playbooks and "
                "incident triage, paired with conservative annualized unit-economics lift."
            ),
            key_metric_label="CFO Annual Lift",
            key_metric_value=_format_currency_compact(
                annual_impact, assumptions.currency_code
            ),
            action_hint="Open Copilot Drawer or jump to the CFO Unit Economics scorecard.",
        ),
    ]

    return PitchStoryboardResponse(
        session_id=session_id,
        provenance=provenance,
        total_duration_sec=sum(a.duration_sec for a in acts),
        sim_time_min=round(sim_time_min, 2),
        regime=regime,
        acts=acts,
    )


@router.get("/ops/{session_id}/shift-forecast", response_model=ShiftForecastResponse)
async def get_shift_forecast(
    session_id: str,
    horizon_min: float = Query(default=30.0, gt=5.0, le=120.0),
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> ShiftForecastResponse:
    """Forecast 30-minute per-store Hawkes demand bursts and flex-picker advisories."""
    session = _resolve_read_only_session(manager, session_id, tenant_ctx.tenant_id)
    provenance: Literal["live_session", "simulation_session", "synthetic_reference"] = (
        "synthetic_reference"
    )
    sim_min = 60.0
    stores: List[Dict[str, Any]] = []
    recent_arrivals_by_store: Dict[int, List[float]] = {}

    if session is not None:
        ctrl = session.controller
        provenance = (
            "live_session"
            if session.mode == RuntimeMode.LIVE
            else "simulation_session"
        )
        if ctrl.pulse_twin is not None:
            async with session.async_lock:
                snap = ctrl.pulse_twin.export_public_snapshot()
                sim_min = float(snap.sim_min)
                stores = [
                    {
                        "store_id": int(s.store_id),
                        "code": str(s.code or f"DS-{s.store_id + 1}"),
                        "name": str(s.name),
                        "active_pickers": int(s.active_pickers),
                        "queue_count": int(s.queue_count),
                        "picking_count": int(s.picking_count),
                        "packed_wait_count": int(s.packed_wait_count),
                        "picker_utilization": float(s.picker_utilization),
                    }
                    for s in snap.stores
                ]
                order_pool = getattr(ctrl.pulse_twin, "all_orders", None) or snap.active_orders
                for order in order_pool:
                    placed = float(getattr(order, "placed_min", 0.0))
                    if sim_min - 45.0 <= placed <= sim_min:
                        sid = getattr(order, "assigned_store_id", None)
                        if sid is None:
                            sid = getattr(order, "nearest_store_id", 0)
                        recent_arrivals_by_store.setdefault(int(sid), []).append(placed)
        else:
            # build_copilot_context acquires session.async_lock itself; call outside lock.
            ctx = await manager.build_copilot_context(
                session_id=session.session_id,
                include_baseline_comparison=False,
                tenant_id=tenant_ctx.tenant_id,
            )
            sim_min = float(ctx.get("sim_time_min", 0.0))
            for s in ctx.get("stores") or []:
                sid = int(s.get("store_id", 0))
                stores.append(
                    {
                        "store_id": sid,
                        "code": str(s.get("code") or f"DS-{sid + 1}"),
                        "name": str(s.get("name") or f"Store {sid + 1}"),
                        "active_pickers": int(s.get("active_pickers", 6)),
                        "queue_count": int(s.get("queue_count", 0)),
                        "picking_count": int(s.get("picking_count", 0)),
                        "packed_wait_count": int(s.get("packed_wait_count", 0)),
                        "picker_utilization": float(s.get("picker_utilization", 0.0)),
                    }
                )

    if not stores:
        stores = _sc01_sample_store_specs()
        recent_arrivals_by_store = _sc01_sample_arrivals(sim_min)

    # Enrich store specs with canonical lat/lon for Open-Meteo lookup if missing.
    cfg_by_id = {int(c.store_id): c for c in BENGALURU_DARK_STORES}
    is_raining_flag = False
    if session is not None and session.controller.pulse_twin is not None:
        is_raining_flag = bool(getattr(session.controller.pulse_twin, "is_raining", False))
    for st in stores:
        sid = int(st.get("store_id", 0))
        cfg = cfg_by_id.get(sid)
        if cfg is not None:
            st.setdefault("lat", float(cfg.lat))
            st.setdefault("lon", float(cfg.lon))

    demand_model = _get_demand_model()
    hawkes_params_by_store = _safe_hawkes_params_by_store(demand_model)
    weather_by_store, weather_source = await asyncio.to_thread(
        _safe_get_weather_by_store, stores, True
    )
    ml_metrics = _build_ml_demand_metrics(demand_model, weather_source)

    raw_advisories = forecast_store_bursts(
        stores,
        recent_arrivals_by_store,
        sim_min=sim_min,
        horizon_min=horizon_min,
        picker_throughput_per_hr=24.0,
        hawkes_params_by_store=hawkes_params_by_store or None,
        demand_model=demand_model,
        weather_by_store=weather_by_store or None,
        is_raining=is_raining_flag,
    )
    advisories = [
        ShiftForecastAdvisoryItem.model_validate(
            adv.model_dump() if hasattr(adv, "model_dump") else dict(adv)
        )
        for adv in raw_advisories
    ]
    return ShiftForecastResponse(
        session_id=session_id,
        provenance=provenance,
        sim_time_min=round(sim_min, 2),
        horizon_min=float(horizon_min),
        advisories=advisories,
        ml_demand_metrics=ml_metrics,
    )


@router.get("/ops/{session_id}/picker-queue", response_model=PickerQueueResponse)
async def get_picker_queue(
    session_id: str,
    store_id: int = Query(default=0, ge=0),
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> PickerQueueResponse:
    """Return FEFO+JIT prioritized picker queue, O(1) SKU swaps, and expiry bundles."""
    session = _resolve_read_only_session(manager, session_id, tenant_ctx.tenant_id)
    provenance: Literal["live_session", "simulation_session", "synthetic_reference"] = (
        "synthetic_reference"
    )
    sim_min = 60.0
    store_name = next(
        (str(cfg.name) for cfg in BENGALURU_DARK_STORES if cfg.store_id == store_id),
        f"DS-{store_id + 1}",
    )
    queue_inputs: List[Dict[str, Any]] = []
    inventory_items: List[Dict[str, Any]] = []
    sku_graph = getattr(manager, "_sku_graph", None)

    if session is not None and session.controller.pulse_twin is not None:
        provenance = (
            "live_session"
            if session.mode == RuntimeMode.LIVE
            else "simulation_session"
        )
        async with session.async_lock:
            twin = session.controller.pulse_twin
            snap = twin.export_public_snapshot()
            sim_min = float(snap.sim_min)
            matched_store = next((s for s in snap.stores if s.store_id == store_id), None)
            if matched_store is not None:
                store_name = str(matched_store.name)
            store_stocks: Dict[str, int] = dict(twin.store_stocks.get(store_id, {}))

            active_pick_orders = [
                o
                for o in snap.active_orders
                if o.assigned_store_id == store_id
                and o.status in (OrderStatus.QUEUED_PICK, OrderStatus.PICKING)
            ]
            for order in active_pick_orders:
                sku_ids = list(getattr(order, "sku_ids", None) or ["sku-milk"])
                lead_sku_id = str(sku_ids[0])
                sku_info = sku_graph.get_sku(lead_sku_id) if sku_graph is not None else None
                sku_name = str(sku_info.name) if sku_info is not None else lead_sku_id
                category = str(sku_info.category) if sku_info is not None else "General"
                storage_cls, shelf_hours = classify_sku_storage(sku_name, category)
                stock_qty = store_stocks.get(lead_sku_id)
                swap_text, swap_id = _resolve_swap_prompt(
                    manager,
                    lead_sku_id,
                    stock_qty,
                    force_demo_prompt=False,
                )
                queue_inputs.append(
                    {
                        "order_id": int(order.order_id),
                        "store_id": store_id,
                        "sku_id": lead_sku_id,
                        "sku_name": sku_name,
                        "category": category,
                        "storage_class": storage_cls.value,
                        "shelf_life_hours_remaining": float(shelf_hours),
                        "placed_min": float(order.placed_min),
                        "promised_sla_min": float(order.promised_sla_min),
                        "status": order.status.value,
                        "swap_suggestion": swap_text,
                        "swap_sku_id": swap_id,
                    }
                )

            # Populate inventory_items with flagship SKUs + low shelf-life perishables for bundles.
            for idx, (inv_sku_id, qty) in enumerate(list(store_stocks.items())[:20]):
                sku_info = sku_graph.get_sku(inv_sku_id) if sku_graph is not None else None
                sku_name = str(sku_info.name) if sku_info is not None else inv_sku_id
                category = str(sku_info.category) if sku_info is not None else "General"
                storage_cls, shelf_hours = classify_sku_storage(sku_name, category)
                effective_shelf = float(shelf_hours)
                if inv_sku_id in ("sku-bread", "sku-milk", "sku-curd"):
                    effective_shelf = min(effective_shelf, 6.0 + (idx % 5))
                inventory_items.append(
                    {
                        "sku_id": inv_sku_id,
                        "sku_name": sku_name,
                        "name": sku_name,
                        "category": category,
                        "storage_class": storage_cls.value,
                        "shelf_life_hours_remaining": effective_shelf,
                        "qty": int(qty),
                        "store_id": store_id,
                    }
                )

    if not queue_inputs:
        sample_queue, sample_inv = _sc01_sample_picker_inputs(manager, store_id, sim_min)
        queue_inputs = sample_queue
        if not inventory_items:
            inventory_items = sample_inv

    raw_prioritized = prioritize_fefo_pick_queue(queue_inputs, sim_min=sim_min)
    input_by_order: Dict[int, Dict[str, Any]] = {
        int(item["order_id"]): item for item in queue_inputs
    }
    items: List[PickerQueueItemResponse] = []
    for raw in raw_prioritized:
        data = raw.model_dump() if hasattr(raw, "model_dump") else dict(raw)
        oid = int(data.get("order_id", 0))
        src = input_by_order.get(oid, {})
        storage_val = str(
            data.get("storage_class") or src.get("storage_class") or StorageClass.AMBIENT.value
        )
        if isinstance(data.get("storage_class"), StorageClass):
            storage_val = data["storage_class"].value
        thermal_cap = data.get("thermal_cap_min")
        if thermal_cap is None and storage_val == StorageClass.FROZEN_MINUS18C.value:
            thermal_cap = float(FROZEN_MAX_TRANSIT_MIN)
        items.append(
            PickerQueueItemResponse(
                order_id=oid,
                store_id=int(data.get("store_id", src.get("store_id", store_id))),
                sku_id=str(data.get("sku_id") or src.get("sku_id") or "sku-milk"),
                sku_name=str(data.get("sku_name") or src.get("sku_name") or "SKU"),
                category=str(data.get("category") or src.get("category") or ""),
                storage_class=storage_val,
                shelf_life_hours_remaining=float(
                    data.get(
                        "shelf_life_hours_remaining",
                        src.get("shelf_life_hours_remaining", 720.0),
                    )
                ),
                thermal_cap_min=float(thermal_cap) if thermal_cap is not None else None,
                fefo_boost=float(data.get("fefo_boost", 0.0)),
                jit_slack_min=float(data.get("effective_slack_min", 0.0)),
                effective_slack_min=float(
                    data.get("effective_slack_min", 0.0)
                ),
                promised_sla_min=float(
                    data.get("promised_sla_min", src.get("promised_sla_min", 10.0))
                ),
                status=str(data.get("status") or src.get("status") or "QUEUED_PICK"),
                swap_suggestion=src.get("swap_suggestion") or data.get("swap_suggestion"),
                swap_sku_id=src.get("swap_sku_id") or data.get("swap_sku_id"),
            )
        )

    raw_bundles = suggest_near_expiry_bundles(
        inventory_items, horizon_hours=12.0, max_bundles=5
    )
    bundles: List[ExpiryBundleResponse] = []
    for idx, raw_b in enumerate(raw_bundles):
        bd = raw_b.model_dump() if hasattr(raw_b, "model_dump") else dict(raw_b)
        bundles.append(
            ExpiryBundleResponse(
                bundle_id=str(bd.get("bundle_id") or f"bnd-{store_id}-{idx + 1}"),
                primary_sku_id=str(bd.get("primary_sku_id") or bd.get("sku_id") or ""),
                primary_sku_name=str(
                    bd.get("primary_sku_name") or bd.get("sku_name") or "Near-Expiry Item"
                ),
                pair_with_sku_id=(
                    str(bd["pair_with_sku_id"]) if bd.get("pair_with_sku_id") else None
                ),
                pair_with_name=str(
                    bd.get("pair_with_name")
                    or bd.get("paired_sku_name")
                    or "Everyday Staple"
                ),
                markdown_pct=float(bd.get("markdown_pct", 20.0)),
                shelf_life_hours_remaining=float(
                    bd.get("shelf_life_hours_remaining", 6.0)
                ),
                reason=str(
                    bd.get("reason")
                    or "Clear near-expiry stock before shelf-life cutoff."
                ),
            )
        )

    return PickerQueueResponse(
        session_id=session_id,
        store_id=store_id,
        store_name=store_name,
        provenance=provenance,
        sim_time_min=round(sim_min, 2),
        frozen_max_transit_min=float(FROZEN_MAX_TRANSIT_MIN),
        items=items,
        near_expiry_bundles=bundles,
    )


# ---------------------------------------------------------------------------
# Read-Only Backend Engine X-Ray Trace Helpers & Endpoint
# ---------------------------------------------------------------------------
_HAWKES_CURVE_OFFSETS_MIN: Tuple[float, ...] = tuple(
    round(-30.0 + (60.0 * idx) / 11.0, 1) for idx in range(12)
)
_SEVERITY_SORT_RANK: Dict[str, int] = {
    "critical": 4,
    "warning": 3,
    "info": 2,
    "success": 1,
}


def _clock_for_sim_min(sim_min: float, base_sim_min: float, base_clock: str) -> str:
    """Shift a HH:MM:SS clock label by (sim_min - base_sim_min) minutes."""
    delta_sec = int(round((float(sim_min) - float(base_sim_min)) * 60.0))
    if delta_sec == 0:
        return base_clock
    parts = base_clock.split(":")
    if len(parts) != 3:
        return base_clock
    try:
        total_sec = (
            int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2]) + delta_sec
        ) % 86400
    except ValueError:
        return base_clock
    hh = total_sec // 3600
    mm = (total_sec % 3600) // 60
    ss = total_sec % 60
    return f"{hh:02d}:{mm:02d}:{ss:02d}"


def _compute_hawkes_intensity_curve(
    arrivals_min: Sequence[float],
    *,
    sim_min: float,
    backlog_orders: float,
    alpha: float = _HAWKES_ALPHA,
    beta: float = _HAWKES_BETA,
    ml_p50_orders_30m: Optional[float] = None,
    ml_p90_orders_30m: Optional[float] = None,
    offsets_min: Sequence[float] = _HAWKES_CURVE_OFFSETS_MIN,
) -> List[EngineTraceIntensityPoint]:
    """Build 12-point past-excitation + future-decay Hawkes intensity curve."""
    valid = [
        float(ts)
        for ts in arrivals_min
        if math.isfinite(float(ts))
        and (sim_min - _HAWKES_LOOKBACK_MIN) <= float(ts) <= sim_min
    ]
    eff_alpha = alpha if (0.0 < alpha < beta) else _HAWKES_ALPHA
    eff_beta = beta if (0.0 < alpha < beta) else _HAWKES_BETA
    branching_ratio = eff_alpha / eff_beta

    raw_points: List[Tuple[float, float]] = []
    if len(valid) < 3:
        mu_sparse = max(_MIN_BACKGROUND_RATE_PER_MIN, backlog_orders / 20.0)
        raw_points = [(round(float(offset), 1), round(mu_sparse, 4)) for offset in offsets_min]
    else:
        obs_rate = len(valid) / max(1.0, _HAWKES_LOOKBACK_MIN)
        mu = max(_MIN_BACKGROUND_RATE_PER_MIN, obs_rate * (1.0 - branching_ratio))
        excitation_now = sum(eff_alpha * math.exp(-eff_beta * (sim_min - ts)) for ts in valid)
        lambda_inf = mu / (1.0 - branching_ratio)
        decay_rate = eff_beta - eff_alpha
        transient_coeff = excitation_now - (mu * branching_ratio / (1.0 - branching_ratio))

        for offset in offsets_min:
            t_rel = float(offset)
            if t_rel <= 0.0:
                t_abs = sim_min + t_rel
                past_exc = sum(
                    eff_alpha * math.exp(-eff_beta * (t_abs - ts))
                    for ts in valid
                    if ts <= t_abs
                )
                lam = max(0.0, mu + past_exc)
            else:
                lam = max(0.0, lambda_inf + transient_coeff * math.exp(-decay_rate * t_rel))
            raw_points.append((round(t_rel, 1), round(lam, 4)))

    future_lams = [lam for t_rel, lam in raw_points if t_rel >= 0.0]
    future_mean = (sum(future_lams) / len(future_lams)) if future_lams else 1.0
    p50_rate = (ml_p50_orders_30m / 30.0) if ml_p50_orders_30m is not None else None
    p90_rate = (ml_p90_orders_30m / 30.0) if ml_p90_orders_30m is not None else None

    points: List[EngineTraceIntensityPoint] = []
    for t_rel, lam in raw_points:
        pt_p50: Optional[float] = None
        pt_p90: Optional[float] = None
        if t_rel >= 0.0 and p50_rate is not None:
            shape = (lam / future_mean) if future_mean > 1e-6 else 1.0
            shape = max(0.65, min(1.45, shape))
            pt_p50 = round(max(0.0, p50_rate * shape), 4)
            if p90_rate is not None:
                pt_p90 = round(max(pt_p50, p90_rate * shape), 4)
        points.append(
            EngineTraceIntensityPoint(
                t_min=t_rel,
                lambda_=lam,
                ml_p50=pt_p50,
                ml_p90=pt_p90,
            )
        )
    return points


def _batch_geometry(
    store: Optional[DarkStoreState],
    stop_orders: Sequence[OrderEvent],
    detour_factor: float,
) -> Tuple[float, float]:
    """Compute (bearing_spread_deg, distance_saved_km) for a multi-stop batch."""
    if store is None or len(stop_orders) <= 1:
        return (0.0, 0.0)
    bearings = [
        bearing_rad(store.x_km, store.z_km, o.x_km, o.z_km) for o in stop_orders
    ]
    spread = max(
        angle_diff_deg(a, b) for a, b in itertools.combinations(bearings, 2)
    )
    solo_km_sum = sum(
        road_distance_km(store.x_km, store.z_km, o.x_km, o.z_km, detour_factor)
        for o in stop_orders
    )
    route_km = 0.0
    cur_x, cur_z = store.x_km, store.z_km
    for order in stop_orders:
        route_km += road_distance_km(
            cur_x, cur_z, order.x_km, order.z_km, detour_factor
        )
        cur_x, cur_z = order.x_km, order.z_km
    saved_km = max(0.0, solo_km_sum - route_km)
    return (round(spread, 2), round(saved_km, 3))


def _order_has_frozen_sku(order: OrderEvent, sku_graph: Any) -> bool:
    """Return True if any SKU in order classifies as FROZEN_MINUS18C."""
    if sku_graph is None:
        return False
    for sku_id in order.sku_ids:
        sku = sku_graph.get_sku(sku_id)
        if sku is None:
            continue
        storage_cls, _ = classify_sku_storage(sku.name, sku.category)
        if storage_cls == StorageClass.FROZEN_MINUS18C:
            return True
    return False


def _build_routing_decision(
    order: OrderEvent,
    *,
    engine: PulseCoreEngine,
    working_snap: WorldSnapshot,
    sku_stocks: Optional[Dict[int, Dict[str, int]]],
    road_speed_kmh: float,
    regime: OperationalRegime,
) -> EngineTraceRoutingDecision:
    """Score all dark stores for one order using exact HysteresisStoreRouter logic."""
    router = engine.store_router
    stores = list(working_snap.stores)
    store_map = {s.store_id: s for s in stores}
    result = router.select_store(
        order=order,
        stores=stores,
        sku_stocks=sku_stocks,
        active_obstacles=working_snap.active_obstacles,
        regime=regime,
        road_speed_kmh=road_speed_kmh,
        sim_min=working_snap.sim_min,
    )
    home_store = store_map.get(order.nearest_store_id)
    if home_store is None and stores:
        home_store = min(
            stores,
            key=lambda s: road_distance_km(
                s.x_km, s.z_km, order.x_km, order.z_km, router.road_detour_factor
            ),
        )
    home_store_id = (
        int(home_store.store_id) if home_store is not None else int(order.nearest_store_id)
    )

    outage_obs = router._active_obstacles_of_type(  # noqa: SLF001
        working_snap.active_obstacles,
        ObstacleType.STORE_PICKER_OUTAGE,
        working_snap.sim_min,
    )
    stockout_obs = router._active_obstacles_of_type(  # noqa: SLF001
        working_snap.active_obstacles,
        ObstacleType.SKU_STOCKOUT,
        working_snap.sim_min,
    )
    van_delays = router._active_obstacles_of_type(  # noqa: SLF001
        working_snap.active_obstacles,
        ObstacleType.RESTOCK_VAN_DELAY,
        working_snap.sim_min,
    )

    is_crisis = regime == OperationalRegime.CRISIS_OVERLOAD
    home_any_outage = False
    home_stockout = False
    home_score = 0.0
    if home_store is not None:
        _, home_any_outage = router._outage_state(home_store, outage_obs)  # noqa: SLF001
        h_stock = sku_stocks.get(home_store.store_id) if sku_stocks is not None else None
        home_stockout, _ = router._missing_skus_for_store(  # noqa: SLF001
            order, home_store, h_stock, stockout_obs
        )
        h_scarcity = router._compute_scarcity_penalty(  # noqa: SLF001
            order, home_store, h_stock, van_delays, regime
        )
        home_score, _ = router._store_score(  # noqa: SLF001
            order, home_store, road_speed_kmh, h_scarcity
        )

    if is_crisis or home_any_outage or bool(outage_obs):
        radius_km = router.emergency_store_radius_km
    elif home_stockout:
        radius_km = STOCKOUT_FAILOVER_RADIUS_KM
    else:
        radius_km = router.max_store_radius_km

    candidates: List[EngineTraceStoreCandidate] = []
    for store in stores:
        s_stock = sku_stocks.get(store.store_id) if sku_stocks is not None else None
        severe_outage, _ = router._outage_state(store, outage_obs)  # noqa: SLF001
        scarcity_pen = router._compute_scarcity_penalty(  # noqa: SLF001
            order, store, s_stock, van_delays, regime
        )
        dist_km = road_distance_km(
            store.x_km,
            store.z_km,
            order.x_km,
            order.z_km,
            detour_factor=router.road_detour_factor,
        )
        travel_min = (dist_km / max(1.0, road_speed_kmh)) * 60.0
        queue_wait_min = ((store.queue_count + store.picking_count) * 1.45) / max(
            1, store.active_pickers
        )
        raw_total = travel_min + queue_wait_min + scarcity_pen
        is_home = store.store_id == home_store_id
        hysteresis_bonus = router.hysteresis_min if is_home else 0.0
        is_selected = store.store_id == result.store_id

        _, missing = router._missing_skus_for_store(  # noqa: SLF001
            order, store, s_stock, stockout_obs
        )
        rejected = False
        reject_reason: Optional[str] = None
        if not is_selected:
            if severe_outage:
                rejected = True
                reject_reason = "store_outage"
            elif missing and not (is_home and bool(result.substitutions_applied)):
                rejected = True
                reject_reason = "sku_stockout"
            elif dist_km > radius_km:
                rejected = True
                reject_reason = f"outside_{radius_km:.1f}km_radius"
            elif (
                not is_home
                and result.store_id == home_store_id
                and raw_total + router.hysteresis_min >= home_score
            ):
                rejected = True
                reject_reason = f"within_{router.hysteresis_min:.1f}m_hysteresis"

        candidates.append(
            EngineTraceStoreCandidate(
                store_id=int(store.store_id),
                store_code=str(store.code or f"DS-{store.store_id + 1}"),
                store_name=str(store.name),
                distance_km=round(dist_km, 3),
                travel_min=round(travel_min, 3),
                queue_wait_min=round(queue_wait_min, 3),
                hysteresis_bonus_min=round(hysteresis_bonus, 3),
                scarcity_penalty_min=round(scarcity_pen, 3),
                total_score=round(raw_total, 3),
                rejected=rejected,
                reject_reason=reject_reason,
                selected=is_selected,
            )
        )

    sel_store = store_map.get(result.store_id)
    sel_code = (
        str(sel_store.code or f"DS-{sel_store.store_id + 1}")
        if sel_store is not None
        else "NONE"
    )
    subs = [
        EngineTraceSubstitution(missing_sku=str(k), substitute_sku=str(v))
        for k, v in (result.substitutions_applied or {}).items()
    ]
    return EngineTraceRoutingDecision(
        order_id=int(order.order_id),
        customer_label=order.customer_label,
        home_store_id=home_store_id,
        selected_store_id=int(result.store_id),
        selected_store_code=sel_code,
        was_failover=bool(result.was_failover),
        stockout_detected=bool(result.stockout_detected),
        bulky_throttled=bool(result.bulky_throttled),
        substitutions=subs,
        reason=str(result.reason or "nearest_home_store"),
        candidates=candidates,
    )


def _build_h3_cells(
    working_snap: WorldSnapshot,
    active_orders: Sequence[OrderEvent],
) -> List[EngineTraceH3Cell]:
    """Build H3 overlay cells from active order density, observed speed, and obstacles."""
    order_counts: Dict[str, int] = {}
    for order in active_orders:
        cell = order.h3_cell or local_km_to_h3(order.x_km, order.z_km)
        order_counts[cell] = order_counts.get(cell, 0) + 1

    speed_map = working_snap.h3_observed_speed_mult or {}
    cells_by_id: Dict[str, EngineTraceH3Cell] = {}
    max_count = max(order_counts.values(), default=1)

    for cell, cnt in order_counts.items():
        x_km, z_km = cell_to_local_km(cell)
        cells_by_id[cell] = EngineTraceH3Cell(
            h3_cell=cell,
            x_km=round(x_km, 3),
            z_km=round(z_km, 3),
            intensity=round(min(1.0, max(0.0, cnt / max(1, max_count))), 3),
            speed_mult=round(float(speed_map.get(cell, 1.0)), 3),
            kind="demand",
        )

    for cell, mult in speed_map.items():
        if cell not in cells_by_id and float(mult) < 0.90:
            x_km, z_km = cell_to_local_km(cell)
            cells_by_id[cell] = EngineTraceH3Cell(
                h3_cell=cell,
                x_km=round(x_km, 3),
                z_km=round(z_km, 3),
                intensity=round(min(1.0, max(0.1, 1.0 - float(mult))), 3),
                speed_mult=round(float(mult), 3),
                kind="demand",
            )

    for obs in working_snap.active_obstacles:
        if not obs.active:
            continue
        if working_snap.sim_min < obs.start_min:
            continue
        if obs.end_min is not None and working_snap.sim_min >= obs.end_min:
            continue
        params = obs.params or {}
        if obs.obstacle_type == ObstacleType.ROAD_WATERLOGGING:
            cap = float(params.get("speed_cap_kmh", 7.0))
            waterlog_mult = max(0.25, min(1.0, cap / OPERATING_SPEED_DRY_KMH))
            intensity = round(min(1.0, max(0.45, float(obs.severity) / 2.0)), 3)
            for cell in params.get("h3_cells") or []:
                x_km, z_km = cell_to_local_km(str(cell))
                prev = cells_by_id.get(str(cell))
                eff_mult = min(prev.speed_mult, waterlog_mult) if prev else waterlog_mult
                cells_by_id[str(cell)] = EngineTraceH3Cell(
                    h3_cell=str(cell),
                    x_km=round(x_km, 3),
                    z_km=round(z_km, 3),
                    intensity=intensity,
                    speed_mult=round(eff_mult, 3),
                    kind="waterlog",
                )
        elif obs.obstacle_type == ObstacleType.GATE_GRIDLOCK:
            intensity = round(min(1.0, max(0.45, float(obs.severity) / 2.0)), 3)
            for cell in params.get("h3_cells") or []:
                x_km, z_km = cell_to_local_km(str(cell))
                prev = cells_by_id.get(str(cell))
                eff_mult = prev.speed_mult if prev else float(speed_map.get(str(cell), 0.78))
                cells_by_id[str(cell)] = EngineTraceH3Cell(
                    h3_cell=str(cell),
                    x_km=round(x_km, 3),
                    z_km=round(z_km, 3),
                    intensity=intensity,
                    speed_mult=round(eff_mult, 3),
                    kind="gridlock",
                )

    kind_priority = {"waterlog": 0, "gridlock": 1, "demand": 2}
    ordered = sorted(
        cells_by_id.values(),
        key=lambda c: (kind_priority.get(c.kind, 2), -c.intensity, c.h3_cell),
    )
    return ordered[:80]


def _build_engine_trace_payload(
    *,
    session_id: str,
    tenant_id: str,
    snap: WorldSnapshot,
    sku_graph: Any,
    sku_stocks: Optional[Dict[int, Dict[str, int]]],
    completed_tail: Sequence[OrderEvent],
    cancelled_tail: Sequence[OrderEvent],
    overrides: Dict[str, Any],
    cached_plan: Optional[DispatchPlan],
    cached_solver_latency_ms: float,
    twin_max_speed_dry: float,
    twin_max_speed_rain: float,
    twin_max_consec_work: float,
    twin_rain_batch_sizes: Sequence[int],
    demand_model: Optional[Any] = None,
    weather_by_store: Optional[Dict[int, Dict[str, Any]]] = None,
    weather_source: str = "offline_fallback",
) -> EngineTraceResponse:
    """Assemble the full read-only EngineTraceResponse from a snapshot copy."""
    t_total_0 = time.perf_counter()
    engine = PulseCoreEngine(sku_graph=sku_graph, enable_repositioning=True)

    # Stage 1: Snapshot & Telemetry
    t_stage = time.perf_counter()
    active_orders = [
        o
        for o in snap.active_orders
        if o.status not in (OrderStatus.DELIVERED, OrderStatus.CANCELLED_STOCKOUT)
    ]
    active_riders = [
        r
        for r in snap.riders
        if r.status != RiderStatus.OFF_SHIFT and not r.dropped_for_rain
    ]
    snapshot_ms = (time.perf_counter() - t_stage) * 1000.0

    # Stage 2: Regime & Safety Clamp
    t_stage = time.perf_counter()
    regime_eval = engine.evaluate_regime(snap)
    params = engine.compute_adaptation_params(snap, overrides=overrides)
    working_snap = engine._enrich_snapshot(snap, params)  # noqa: SLF001
    road_speed_kmh = (
        params.rain_speed_cap_kmh
        if (params.is_raining and params.rain_speed_cap_kmh is not None)
        else engine.tenant_config.operating_speed_dry_kmh
    )
    clamp_ms = (time.perf_counter() - t_stage) * 1000.0

    # Stage 3: Hysteresis Store Router (up to 10 active/recent orders)
    t_stage = time.perf_counter()
    order_pool_recent = sorted(
        list(active_orders),
        key=lambda o: (
            1 if o.is_customer_injected else 0,
            1 if (o.was_failover_store or o.was_substituted) else 0,
            float(o.placed_min),
            int(o.order_id),
        ),
        reverse=True,
    )
    if len(order_pool_recent) < 10:
        fallback_recent = sorted(
            list(completed_tail) + list(cancelled_tail),
            key=lambda o: (float(o.placed_min), int(o.order_id)),
            reverse=True,
        )
        seen_oids = {o.order_id for o in order_pool_recent}
        for fo in fallback_recent:
            if fo.order_id in seen_oids:
                continue
            order_pool_recent.append(fo)
            seen_oids.add(fo.order_id)
            if len(order_pool_recent) >= 10:
                break
    sample_orders = order_pool_recent[:10]
    routing_decisions = [
        _build_routing_decision(
            order,
            engine=engine,
            working_snap=working_snap,
            sku_stocks=sku_stocks,
            road_speed_kmh=road_speed_kmh,
            regime=params.regime,
        )
        for order in sample_orders
    ]
    router_ms = (time.perf_counter() - t_stage) * 1000.0

    # Stage 4: JIT + FEFO Pick Queue
    t_stage = time.perf_counter()
    pick_orders = [
        o
        for o in active_orders
        if o.status in (OrderStatus.QUEUED_PICK, OrderStatus.PICKING)
    ]
    fefo_inputs: List[Dict[str, Any]] = []
    frozen_active_orders: List[Tuple[OrderEvent, float]] = []
    for order in active_orders:
        is_frozen = _order_has_frozen_sku(order, sku_graph)
        if is_frozen:
            sid = (
                order.assigned_store_id
                if order.assigned_store_id is not None
                else order.nearest_store_id
            )
            st = next((s for s in working_snap.stores if s.store_id == sid), None)
            if st is not None:
                est_km = road_distance_km(
                    st.x_km, st.z_km, order.x_km, order.z_km, engine.detour_factor
                )
                est_min = (est_km / max(1.0, road_speed_kmh)) * 60.0
            else:
                est_min = 0.0
            frozen_active_orders.append((order, est_min))
    for order in pick_orders:
        lead_sku_id = str(order.sku_ids[0]) if order.sku_ids else "sku-milk"
        sku_info = sku_graph.get_sku(lead_sku_id) if sku_graph is not None else None
        sku_name = str(sku_info.name) if sku_info is not None else lead_sku_id
        category = str(sku_info.category) if sku_info is not None else "General"
        storage_cls, shelf_hours = classify_sku_storage(sku_name, category)
        fefo_inputs.append(
            {
                "order_id": int(order.order_id),
                "sku_id": lead_sku_id,
                "sku_name": sku_name,
                "category": category,
                "storage_class": storage_cls.value,
                "shelf_life_hours_remaining": float(shelf_hours),
                "placed_min": float(order.placed_min),
                "promised_sla_min": float(order.promised_sla_min),
            }
        )
    fefo_items = (
        prioritize_fefo_pick_queue(fefo_inputs, sim_min=working_snap.sim_min)
        if fefo_inputs
        else []
    )
    fefo_ms = (time.perf_counter() - t_stage) * 1000.0

    # Stage 5: Micro-Batch MILP Solver (read-only cache or pure dry solve)
    t_stage = time.perf_counter()
    eligible_orders = engine.batch_solver.filter_eligible_orders(
        working_snap.active_orders,
        working_snap.sim_min,
        jit_lookahead_min=params.jit_lookahead_min,
    )
    store_by_id = {s.store_id: s for s in working_snap.stores}
    candidate_batches = (
        engine.batch_solver.generate_candidate_batches(
            working_snap, eligible_orders, params.max_batch_cap, store_by_id
        )
        if eligible_orders
        else []
    )
    if cached_plan is not None:
        plan = cached_plan
        solver_latency_ms = max(0.0, float(cached_solver_latency_ms or plan.solver_latency_ms))
    else:
        plan = engine.solve_tick(working_snap, overrides=overrides or None)
        solver_latency_ms = max(0.0, float(plan.solver_latency_ms))
    deferred_order_ids = [int(oid) for oid in plan.deferred_order_ids]

    rider_by_id = {int(r.rider_id): r for r in working_snap.riders}
    order_by_id: Dict[int, OrderEvent] = {
        int(o.order_id): o
        for o in list(snap.active_orders) + list(completed_tail) + list(cancelled_tail)
    }

    batches: List[EngineTraceBatch] = []
    if plan.assignments:
        for assignment in plan.assignments:
            rider = rider_by_id.get(int(assignment.rider_id))
            store = store_by_id.get(int(assignment.store_id))
            stop_ids = [
                int(oid)
                for oid in (assignment.route_stop_order_ids or assignment.order_ids)
            ]
            stop_orders = [order_by_id[oid] for oid in stop_ids if oid in order_by_id]
            spread_deg, saved_km = _batch_geometry(
                store, stop_orders, engine.detour_factor
            )
            batch_size = max(1, len(assignment.order_ids))
            batches.append(
                EngineTraceBatch(
                    rider_id=int(assignment.rider_id),
                    rider_name=str(rider.name) if rider is not None else f"R-{assignment.rider_id}",
                    store_id=int(assignment.store_id),
                    store_code=(
                        str(store.code or f"DS-{store.store_id + 1}")
                        if store is not None
                        else f"DS-{assignment.store_id + 1}"
                    ),
                    order_ids=[int(oid) for oid in assignment.order_ids],
                    route_stop_order_ids=stop_ids,
                    batch_size=batch_size,
                    estimated_trip_min=round(float(assignment.estimated_trip_min), 3),
                    dispatch_cost=round(float(assignment.dispatch_cost), 4),
                    bearing_spread_deg=spread_deg,
                    distance_saved_km=saved_km,
                    is_enroute_lookahead=bool(assignment.is_enroute_lookahead),
                    is_batched=batch_size > 1,
                )
            )
    else:
        for rider in working_snap.riders:
            if rider.status not in (
                RiderStatus.APPROACHING_STORE,
                RiderStatus.DELIVERING_SINGLE,
                RiderStatus.DELIVERING_BATCH,
            ) or not rider.assigned_order_ids:
                continue
            sid = (
                int(rider.assigned_store_id)
                if rider.assigned_store_id is not None
                else int(rider.home_store_id)
            )
            store = store_by_id.get(sid)
            stop_ids = [int(oid) for oid in rider.assigned_order_ids]
            stop_orders = [order_by_id[oid] for oid in stop_ids if oid in order_by_id]
            spread_deg, saved_km = _batch_geometry(
                store, stop_orders, engine.detour_factor
            )
            batch_size = max(1, len(stop_ids))
            rem_trip = max(0.0, float(rider.busy_until_min) - float(working_snap.sim_min))
            batches.append(
                EngineTraceBatch(
                    rider_id=int(rider.rider_id),
                    rider_name=str(rider.name) if rider.name else f"R-{rider.rider_id}",
                    store_id=sid,
                    store_code=(
                        str(store.code or f"DS-{store.store_id + 1}")
                        if store is not None
                        else f"DS-{sid + 1}"
                    ),
                    order_ids=stop_ids,
                    route_stop_order_ids=stop_ids,
                    batch_size=batch_size,
                    estimated_trip_min=round(rem_trip, 3),
                    dispatch_cost=0.0,
                    bearing_spread_deg=spread_deg,
                    distance_saved_km=saved_km,
                    is_enroute_lookahead=False,
                    is_batched=batch_size > 1,
                )
            )

    singleton_count = sum(1 for b in batches if not b.is_batched)
    batched_order_count = sum(b.batch_size for b in batches if b.is_batched)
    candidate_batch_count = max(len(batches), len(candidate_batches))
    milp_ms = max(solver_latency_ms, (time.perf_counter() - t_stage) * 1000.0)

    # Stage 6: Rescue & H3 Reposition
    t_stage = time.perf_counter()
    rescue_cmds = list(plan.rescue_commands or [])
    repo_cmds = list(plan.reposition_commands or [])
    broken_riders = sum(
        1 for r in working_snap.riders if r.status == RiderStatus.BROKEN_DOWN
    )
    idle_riders = sum(1 for r in working_snap.riders if r.status == RiderStatus.IDLE)
    rescue_ms = (time.perf_counter() - t_stage) * 1000.0

    # Stage 7: Safety Gauges, Hawkes Burst Curves, H3 Overlay & Events
    t_stage = time.perf_counter()
    moving_speed_now = max(
        (float(r.current_speed_kmh) for r in active_riders), default=0.0
    )
    if params.is_raining:
        speed_ceiling = float(MAX_SPEED_RAIN_KMH)
        speed_current = max(
            twin_max_speed_rain,
            max((float(r.max_recorded_speed_rain) for r in snap.riders), default=0.0),
            moving_speed_now,
        )
        batch_ceiling = float(MAX_BATCH_RAIN)
        batch_current = float(
            max(
                [b.batch_size for b in batches] + [int(x) for x in twin_rain_batch_sizes] + [0]
            )
        )
    else:
        speed_ceiling = float(MAX_SPEED_DRY_KMH)
        speed_current = max(
            twin_max_speed_dry,
            max((float(r.max_recorded_speed_dry) for r in snap.riders), default=0.0),
            moving_speed_now,
        )
        batch_ceiling = float(MAX_BATCH_DRY)
        batch_current = float(max((b.batch_size for b in batches), default=0))

    max_consec = max(
        [twin_max_consec_work]
        + [float(r.consec_work_min) for r in snap.riders]
        + [float(r.max_consec_work_min) for r in snap.riders]
        + [0.0]
    )
    max_frozen_transit = max(
        (est_min for _ord, est_min in frozen_active_orders), default=0.0
    )
    frozen_compliant = max_frozen_transit <= float(FROZEN_MAX_TRANSIT_MIN) + 1e-6

    safety_gauges = [
        EngineTraceSafetyGauge(
            id="speed_cap",
            label="Rider speed",
            current=round(speed_current, 2),
            ceiling=speed_ceiling,
            unit="km/h",
            clamped_mode="RAIN" if params.is_raining else "DRY",
            compliant=speed_current <= speed_ceiling + 1e-6,
            note=(
                f"Speed limit in {'rain' if params.is_raining else 'dry weather'} is "
                f"{speed_ceiling:.0f} km/h"
            ),
        ),
        EngineTraceSafetyGauge(
            id="batch_cap",
            label="Orders per trip",
            current=round(batch_current, 1),
            ceiling=batch_ceiling,
            unit="orders",
            clamped_mode="RAIN" if params.is_raining else "DRY",
            compliant=(batch_current <= batch_ceiling + 1e-6)
            and (params.max_batch_cap <= int(batch_ceiling)),
            note=f"Up to {params.max_batch_cap} orders per rider (maximum allowed {int(batch_ceiling)})",
        ),
        EngineTraceSafetyGauge(
            id="max_consec_work",
            label="Time without a break",
            current=round(max_consec, 2),
            ceiling=float(MAX_CONTINUOUS_WORK_MIN),
            unit="min",
            clamped_mode="ALERT" if max_consec >= MANDATORY_BREAK_TRIGGER_MIN else "NORMAL",
            compliant=max_consec <= float(MAX_CONTINUOUS_WORK_MIN) + 1e-6,
            note=(
                f"A {int(MANDATORY_BREAK_MIN)} min break is due after "
                f"{int(MANDATORY_BREAK_TRIGGER_MIN)} min. Trip check covers "
                f"{int(TRIP_SAFETY_LOOKAHEAD_CAP_MIN)} min"
            ),
        ),
        EngineTraceSafetyGauge(
            id="frozen_thermal_cap",
            label="Frozen food travel time",
            current=round(max_frozen_transit, 2),
            ceiling=float(FROZEN_MAX_TRANSIT_MIN),
            unit="min",
            clamped_mode=(
                "ALERT"
                if (not frozen_compliant or max_frozen_transit >= FROZEN_MAX_TRANSIT_MIN - 2.0)
                else "NORMAL"
            ),
            compliant=frozen_compliant,
            note=(
                f"Without insulation, deliver within {FROZEN_MAX_TRANSIT_MIN:.0f} min "
                f"({len(frozen_active_orders)} active frozen orders)"
            ),
        ),
    ]

    # Hawkes Burst Forecasts + 12-point intensity curve per store
    store_specs = [
        {
            "store_id": int(s.store_id),
            "code": str(s.code or f"DS-{s.store_id + 1}"),
            "name": str(s.name),
            "lat": float(s.lat),
            "lon": float(s.lon),
            "active_pickers": int(s.active_pickers),
            "queue_count": int(s.queue_count),
            "picking_count": int(s.picking_count),
            "packed_wait_count": int(s.packed_wait_count),
            "picker_utilization": float(s.picker_utilization),
        }
        for s in working_snap.stores
    ]
    hawkes_params_by_store = _safe_hawkes_params_by_store(demand_model)
    recent_arrivals_by_store: Dict[int, List[float]] = {}
    for order in list(snap.active_orders) + list(completed_tail) + list(cancelled_tail):
        placed = float(order.placed_min)
        if working_snap.sim_min - _HAWKES_LOOKBACK_MIN <= placed <= working_snap.sim_min:
            sid = (
                int(order.assigned_store_id)
                if order.assigned_store_id is not None
                else int(order.nearest_store_id)
            )
            recent_arrivals_by_store.setdefault(sid, []).append(placed)

    raw_advisories = forecast_store_bursts(
        store_specs,
        recent_arrivals_by_store,
        sim_min=working_snap.sim_min,
        horizon_min=30.0,
        picker_throughput_per_hr=24.0,
        hawkes_params_by_store=hawkes_params_by_store or None,
        demand_model=demand_model,
        weather_by_store=weather_by_store or None,
        is_raining=bool(params.is_raining),
    )
    hawkes_stores: List[EngineTraceHawkesStore] = []
    for adv in raw_advisories:
        sid = int(adv.store_id)
        st = store_by_id.get(sid)
        backlog = (
            float(st.queue_count) + 0.5 * float(st.picking_count)
            if st is not None
            else 0.0
        )
        hp = hawkes_params_by_store.get(sid, {})
        curve = _compute_hawkes_intensity_curve(
            recent_arrivals_by_store.get(sid, ()),
            sim_min=working_snap.sim_min,
            backlog_orders=backlog,
            alpha=float(hp.get("alpha", _HAWKES_ALPHA)),
            beta=float(hp.get("beta", _HAWKES_BETA)),
            ml_p50_orders_30m=adv.ml_p50_orders_30m,
            ml_p90_orders_30m=adv.ml_p90_orders_30m,
        )
        hawkes_stores.append(
            EngineTraceHawkesStore(
                store_id=sid,
                store_code=str(adv.store_code),
                store_name=str(adv.store_name),
                expected_orders_30m=float(adv.expected_orders_30m),
                peak_rate_per_min=float(adv.peak_arrival_rate_per_min),
                current_pickers=int(adv.current_pickers),
                required_pickers=int(adv.required_pickers),
                recommended_flex_pickers=int(adv.recommended_flex_pickers),
                urgency=str(adv.urgency),
                advisory=str(adv.advisory),
                intensity_curve=curve,
                ml_p50_orders_30m=adv.ml_p50_orders_30m,
                ml_p90_orders_30m=adv.ml_p90_orders_30m,
                surge_probability=adv.surge_probability,
                ml_model_loaded=bool(adv.ml_model_loaded),
                weather_rain_prob_30m=adv.weather_rain_prob_30m,
                hawkes_mle_alpha=adv.hawkes_mle_alpha,
                hawkes_mle_beta=adv.hawkes_mle_beta,
                top_features=list(adv.top_features),
            )
        )

    h3_cells = _build_h3_cells(working_snap, active_orders)
    repositioner = H3DemandRepositioner(demand_model=demand_model)
    repositioner.record_arrivals(
        list(active_orders) + list(completed_tail[-40:]),
        working_snap.sim_min,
    )
    avg_rain_prob = _avg_rain_prob(weather_by_store or {})
    raw_h3_forecast = repositioner.forecast_h3_30m_cells(
        working_snap.sim_min,
        stores=working_snap.stores,
        is_raining=bool(params.is_raining),
        rain_prob_30m=avg_rain_prob,
    )
    h3_forecast_cells = [EngineTraceH3Cell.model_validate(c) for c in raw_h3_forecast]
    ml_demand_metrics = _build_ml_demand_metrics(demand_model, weather_source)

    # Synthesize chronological decision events (newest first, up to 24)
    events: List[EngineTraceEvent] = []
    base_sim = float(working_snap.sim_min)
    base_clock = str(working_snap.clock)

    if params.is_raining:
        cap_val = params.rain_speed_cap_kmh or MAX_SPEED_RAIN_KMH
        events.append(
            EngineTraceEvent(
                id=f"rain-cap-{int(round(base_sim * 4))}",
                sim_min=round(base_sim, 3),
                clock=base_clock,
                type="RAIN_CAP_ENGAGED",
                severity="warning",
                title="Rain limits applied",
                detail=(
                    f"Speed limited to {cap_val:.1f} km/h (maximum {MAX_SPEED_RAIN_KMH:.0f}) "
                    f"with an order limit per trip of {params.max_batch_cap}"
                ),
                target_type=None,
                target_id=None,
            )
        )

    for cmd in rescue_cmds:
        events.append(
            EngineTraceEvent(
                id=f"rescue-{cmd.command_id[:8]}",
                sim_min=round(base_sim, 3),
                clock=base_clock,
                type="RESCUE_DISPATCHED",
                severity="critical",
                title=f"Help sent (R-{cmd.incident_rider_id})",
                detail=str(cmd.reason or cmd.recovery_action),
                target_type="rider",
                target_id=int(cmd.incident_rider_id),
            )
        )

    for batch in batches:
        if not batch.is_batched:
            continue
        events.append(
            EngineTraceEvent(
                id=f"batch-{batch.rider_id}-{'-'.join(str(x) for x in batch.order_ids[:3])}",
                sim_min=round(base_sim, 3),
                clock=base_clock,
                type="BATCH_FORMED",
                severity="success",
                title=f"Trip assigned at {batch.store_code} · {batch.batch_size} order{'s' if batch.batch_size != 1 else ''}",
                detail=(
                    f"{batch.rider_name or f'R-{batch.rider_id}'} assigned "
                    f"{batch.order_ids} (saved {batch.distance_saved_km:.2f} km, "
                    f"spread {batch.bearing_spread_deg:.0f}°)"
                ),
                target_type="rider",
                target_id=int(batch.rider_id),
            )
        )

    for oid in deferred_order_ids[:6]:
        o_obj = order_by_id.get(oid)
        ev_sim = float(o_obj.placed_min) if o_obj is not None else base_sim
        events.append(
            EngineTraceEvent(
                id=f"defer-{oid}",
                sim_min=round(ev_sim, 3),
                clock=_clock_for_sim_min(ev_sim, base_sim, base_clock),
                type="ORDER_DEFERRED",
                severity="warning",
                title=f"Order #{oid} is waiting",
                detail="No rider can safely take this order yet. Checking again in 15 seconds.",
                target_type="order",
                target_id=int(oid),
            )
        )

    for rd in routing_decisions:
        o_obj = order_by_id.get(rd.order_id)
        ev_sim = float(o_obj.placed_min) if o_obj is not None else base_sim
        if rd.was_failover:
            events.append(
                EngineTraceEvent(
                    id=f"failover-{rd.order_id}",
                    sim_min=round(ev_sim, 3),
                    clock=_clock_for_sim_min(ev_sim, base_sim, base_clock),
                    type="FAILOVER_TRIGGERED",
                    severity="warning",
                    title=f"Store changed (#{rd.order_id} → {rd.selected_store_code})",
                    detail=f"Routed from store #{rd.home_store_id} ({rd.reason})",
                    target_type="order",
                    target_id=int(rd.order_id),
                )
            )
        if rd.substitutions:
            first_sub = rd.substitutions[0]
            events.append(
                EngineTraceEvent(
                    id=f"sub-{rd.order_id}-{first_sub.missing_sku}",
                    sim_min=round(ev_sim, 3),
                    clock=_clock_for_sim_min(ev_sim, base_sim, base_clock),
                    type="SKU_SUBSTITUTED",
                    severity="info",
                    title=f"Item replaced (#{rd.order_id})",
                    detail=f"{first_sub.missing_sku} → {first_sub.substitute_sku}",
                    target_type="order",
                    target_id=int(rd.order_id),
                )
            )

    for f_order, est_min in frozen_active_orders:
        if est_min >= FROZEN_MAX_TRANSIT_MIN - 2.0:
            exceeded = est_min > FROZEN_MAX_TRANSIT_MIN
            events.append(
                EngineTraceEvent(
                    id=f"thermal-{f_order.order_id}",
                    sim_min=round(base_sim, 3),
                    clock=base_clock,
                    type="THERMAL_CLAMP",
                    severity="critical" if exceeded else "warning",
                    title=f"Frozen food time limit (#{f_order.order_id})",
                    detail=(
                        f"Frozen food travel time {est_min:.1f}m vs "
                        f"{FROZEN_MAX_TRANSIT_MIN:.0f} min limit without insulation"
                    ),
                    target_type="order",
                    target_id=int(f_order.order_id),
                )
            )

    for rcmd in repo_cmds[:4]:
        events.append(
            EngineTraceEvent(
                id=f"repo-{rcmd.command_id[:8]}",
                sim_min=round(base_sim, 3),
                clock=base_clock,
                type="REPOSITION_CMD",
                severity="info",
                title=f"Move rider R-{rcmd.rider_id}",
                detail=(
                    f"Destination area {rcmd.target_h3_cell or 'cluster'} "
                    f"(demand score {rcmd.predicted_demand_score:.2f})"
                ),
                target_type="rider",
                target_id=int(rcmd.rider_id),
            )
        )

    events.sort(
        key=lambda ev: (ev.sim_min, _SEVERITY_SORT_RANK.get(ev.severity, 0), ev.id),
        reverse=True,
    )
    events = events[:24]

    failover_count = sum(1 for rd in routing_decisions if rd.was_failover)
    stockout_alert = any(rd.stockout_detected for rd in routing_decisions) or any(
        s.stockout_active or s.shutdown_active for s in working_snap.stores
    )
    dispatch_ms = (time.perf_counter() - t_stage) * 1000.0
    _ = (t_total_0, regime_eval)

    stages = [
        EngineTraceStage(
            id="snapshot",
            label="Snapshot & Telemetry",
            latency_ms=round(snapshot_ms, 3),
            items_in=len(active_orders) + len(snap.riders),
            items_out=len(working_snap.stores),
            status="ok",
            detail=(
                f"{len(working_snap.stores)} stores, {len(active_riders)} active riders, "
                f"{len(working_snap.active_obstacles)} obstacles"
            ),
        ),
        EngineTraceStage(
            id="regime_clamp",
            label="Regime & Safety Clamp",
            latency_ms=round(clamp_ms, 3),
            items_in=len(working_snap.active_obstacles),
            items_out=int(params.max_batch_cap),
            status=(
                "clamped"
                if (params.is_raining or params.regime == OperationalRegime.CRISIS_OVERLOAD)
                else "ok"
            ),
            detail=(
                f"{params.regime.value.replace('_', ' ').title()} · {'Rain' if params.is_raining else 'No rain'} · "
                f"Up to {params.max_batch_cap} orders per trip"
            ),
        ),
        EngineTraceStage(
            id="store_router",
            label="Hysteresis Store Router",
            latency_ms=round(router_ms, 3),
            items_in=len(sample_orders),
            items_out=len(routing_decisions),
            status=(
                "alert"
                if stockout_alert
                else ("clamped" if failover_count > 0 else "ok")
            ),
            detail=f"{len(routing_decisions)} orders checked, {failover_count} switched stores",
        ),
        EngineTraceStage(
            id="jit_fefo",
            label="JIT + FEFO Pick Queue",
            latency_ms=round(fefo_ms, 3),
            items_in=len(pick_orders),
            items_out=len(fefo_items),
            status="clamped" if frozen_active_orders else "ok",
            detail=(
                f"{len(fefo_items)} items to pack, {len(frozen_active_orders)} "
                f"frozen orders (up to {FROZEN_MAX_TRANSIT_MIN:.0f}m)"
            ),
        ),
        EngineTraceStage(
            id="milp_solver",
            label="Micro-Batch MILP Solver",
            latency_ms=round(milp_ms, 3),
            items_in=len(eligible_orders) if eligible_orders else len(batches),
            items_out=len(batches),
            status=(
                "alert"
                if deferred_order_ids
                else ("clamped" if params.is_raining else "ok")
            ),
            detail=(
                f"{candidate_batch_count} possible trips → "
                f"{len(batches)} chosen ({len(deferred_order_ids)} orders waiting)"
            ),
        ),
        EngineTraceStage(
            id="rescue_reposition",
            label="Rescue & H3 Reposition",
            latency_ms=round(rescue_ms, 3),
            items_in=broken_riders + idle_riders,
            items_out=len(rescue_cmds) + len(repo_cmds),
            status="alert" if rescue_cmds else "ok",
            detail=f"{len(rescue_cmds)} rescues, {len(repo_cmds)} riders asked to move",
        ),
        EngineTraceStage(
            id="dispatch_plan",
            label="Dispatch Plan Output",
            latency_ms=round(dispatch_ms, 3),
            items_in=len(batches) + len(deferred_order_ids),
            items_out=batched_order_count + singleton_count,
            status=(
                "clamped"
                if (params.is_raining or bool(deferred_order_ids))
                else "ok"
            ),
            detail=(
                f"{batched_order_count} orders grouped, {singleton_count} sent separately, "
                f"{len(deferred_order_ids)} waiting"
            ),
        ),
    ]

    return EngineTraceResponse(
        session_id=session_id,
        tenant_id=tenant_id,
        city_id=str(working_snap.city_id or "blr-se"),
        sim_min=round(float(working_snap.sim_min), 3),
        clock=str(working_snap.clock),
        source="backend_engine",
        regime=str(params.regime.value),
        is_raining=bool(params.is_raining),
        solver_backend=str(plan.solver_backend or "HIGHS"),
        solver_latency_ms=round(solver_latency_ms, 3),
        max_batch_cap=int(params.max_batch_cap),
        active_order_count=len(active_orders),
        deferred_order_ids=deferred_order_ids,
        stages=stages,
        batches=batches,
        candidate_batch_count=candidate_batch_count,
        singleton_count=singleton_count,
        batched_order_count=batched_order_count,
        routing_decisions=routing_decisions,
        safety_gauges=safety_gauges,
        hawkes_stores=hawkes_stores,
        h3_cells=h3_cells,
        h3_forecast_cells=h3_forecast_cells,
        ml_demand_metrics=ml_demand_metrics,
        events=events,
    )


@router.get("/ops/{session_id}/engine-trace", response_model=EngineTraceResponse)
async def get_engine_trace(
    session_id: str,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> EngineTraceResponse:
    """Return read-only Backend Engine X-Ray trace for an active session."""
    session = _resolve_read_only_session(manager, session_id, tenant_ctx.tenant_id)
    if session is None:
        raise HTTPException(
            status_code=404,
            detail=f"Session '{session_id}' not found for tenant '{tenant_ctx.tenant_id}'.",
        )

    ctrl = session.controller
    sku_graph = getattr(manager, "_sku_graph", None)
    sku_stocks: Optional[Dict[int, Dict[str, int]]] = None
    completed_tail: List[OrderEvent] = []
    cancelled_tail: List[OrderEvent] = []
    overrides: Dict[str, Any] = {}
    cached_plan: Optional[DispatchPlan] = None
    cached_solver_latency_ms = 0.0
    twin_max_speed_dry = 0.0
    twin_max_speed_rain = 0.0
    twin_max_consec_work = 0.0
    twin_rain_batch_sizes: List[int] = []

    if ctrl.pulse_twin is not None:
        async with session.async_lock:
            twin = ctrl.pulse_twin
            snap = twin.export_public_snapshot()
            sku_stocks = {
                int(sid): dict(smap)
                for sid, smap in getattr(twin, "store_stocks", {}).items()
            }
            completed_tail = [
                o.model_copy(update={"sku_ids": list(o.sku_ids)})
                for o in getattr(twin, "completed_orders", [])[-40:]
            ]
            cancelled_tail = [
                o.model_copy(update={"sku_ids": list(o.sku_ids)})
                for o in getattr(twin, "cancelled_orders", [])[-20:]
            ]
            overrides = dict(getattr(ctrl, "_active_overrides", {}) or {})
            cached_plan = getattr(session, "last_plan", None)
            cached_solver_latency_ms = float(
                getattr(session, "last_solver_latency_ms", 0.0) or 0.0
            )
            twin_rain_batch_sizes = list(getattr(twin, "rain_batch_sizes", []) or [])
            kpis = compute_kpis(twin)
            twin_max_speed_dry = float(kpis.max_speed_dry_kmh or 0.0)
            twin_max_speed_rain = float(kpis.max_speed_rain_kmh or 0.0)
            twin_max_consec_work = float(kpis.max_consec_work_min or 0.0)
    else:
        async with session.async_lock:
            snap = await asyncio.to_thread(ctrl.client.get_state, session_id)
            overrides = dict(getattr(ctrl, "_active_overrides", {}) or {})
            cached_plan = getattr(session, "last_plan", None)
            cached_solver_latency_ms = float(
                getattr(session, "last_solver_latency_ms", 0.0) or 0.0
            )

    demand_model = _get_demand_model()
    weather_store_list = [
        {"store_id": int(s.store_id), "lat": float(s.lat), "lon": float(s.lon)}
        for s in snap.stores
    ]
    weather_by_store, weather_source = await asyncio.to_thread(
        _safe_get_weather_by_store, weather_store_list, True
    )

    return _build_engine_trace_payload(
        session_id=session.session_id,
        tenant_id=tenant_ctx.tenant_id,
        snap=snap,
        sku_graph=sku_graph,
        sku_stocks=sku_stocks,
        completed_tail=completed_tail,
        cancelled_tail=cancelled_tail,
        overrides=overrides,
        cached_plan=cached_plan,
        cached_solver_latency_ms=cached_solver_latency_ms,
        twin_max_speed_dry=twin_max_speed_dry,
        twin_max_speed_rain=twin_max_speed_rain,
        twin_max_consec_work=twin_max_consec_work,
        twin_rain_batch_sizes=twin_rain_batch_sizes,
        demand_model=demand_model,
        weather_by_store=weather_by_store,
        weather_source=weather_source,
    )

