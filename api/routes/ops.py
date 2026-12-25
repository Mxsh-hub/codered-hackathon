"""Engine session lifecycle, disruption toggles, overrides, storyboard, forecast, and picker routes."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, Tuple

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
from engine.core.shift_forecaster import forecast_store_bursts
from engine.evaluation.kpi import compute_kpis
from engine.evaluation.unit_economics import compute_cfo_pnl
from engine.shared.contracts import OrderStatus, RuntimeMode
from engine.shared.geo import BENGALURU_DARK_STORES

router = APIRouter(prefix="/api/v1", tags=["ops"])

_REFERENCE_SESSION_ALIASES = frozenset({"demo", "default"})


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

    raw_advisories = forecast_store_bursts(
        stores,
        recent_arrivals_by_store,
        sim_min=sim_min,
        horizon_min=horizon_min,
        picker_throughput_per_hr=24.0,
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

