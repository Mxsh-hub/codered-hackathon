"""Stateless, read-only dry-run routes exposing core optimization primitives."""

from __future__ import annotations

import asyncio
import math
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException

from api.auth import TenantContext, get_tenant_context
from api.routes import get_session_manager
from api.schemas import (
    AuditSafetyComplianceRequest,
    AuditSafetyComplianceResponse,
    ForecastH3RebalanceRequest,
    ForecastH3RebalanceResponse,
    PlanRescueDryRunRequest,
    PlanRescueDryRunResponse,
    PrioritizePickQueueRequest,
    PrioritizePickQueueResponse,
    RouteOrderDryRunRequest,
    RouteOrderDryRunResponse,
)
from api.session_manager import GatewaySessionManager
from engine.core.jit_picker import JitPicker
from engine.core.pulse_engine import PulseCoreEngine
from engine.core.repositioner import H3DemandRepositioner
from engine.core.rescue import IncidentRescueHandler
from engine.evaluation.kpi import compute_kpis
from engine.evaluation.safety_audit import verify_safety_audit
from engine.shared.contracts import (
    DarkStoreState,
    OrderEvent,
    OrderStatus,
    RiderState,
    RiderStatus,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    latlon_to_local_km,
    local_km_to_h3,
    local_km_to_latlon,
)

router = APIRouter(prefix="/api/v1/dry-run", tags=["dry-run"])


def _canonical_stores() -> List[DarkStoreState]:
    """Build fresh canonical Bengaluru DarkStoreState records with no session side effects."""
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


def _resolve_coords(
    *,
    lat: Optional[float],
    lon: Optional[float],
    x_km: Optional[float],
    z_km: Optional[float],
    default_x: float = 0.0,
    default_z: float = 0.0,
) -> Tuple[float, float, float, float]:
    """Resolve consistent (x_km, z_km, lat, lon) tuple from either coordinate pair."""
    if x_km is not None and z_km is not None:
        rx, rz = float(x_km), float(z_km)
        rlat, rlon = local_km_to_latlon(rx, rz)
        return (rx, rz, rlat, rlon)
    if lat is not None and lon is not None:
        rlat, rlon = float(lat), float(lon)
        rx, rz = latlon_to_local_km(rlat, rlon)
        return (rx, rz, rlat, rlon)
    rlat, rlon = local_km_to_latlon(default_x, default_z)
    return (default_x, default_z, rlat, rlon)


def _nearest_store_id(stores: List[DarkStoreState], x_km: float, z_km: float) -> int:
    """Return store_id nearest in Euclidean km to (x_km, z_km)."""
    if not stores:
        return 0
    return min(stores, key=lambda s: math.hypot(x_km - s.x_km, z_km - s.z_km)).store_id


async def _load_readonly_snapshot(
    *,
    manager: GatewaySessionManager,
    tenant_id: str,
    session_id: Optional[str],
    default_sim_min: float = 0.0,
) -> Tuple[WorldSnapshot, Optional[Dict[int, Dict[str, int]]], str]:
    """Deep-copy an existing session snapshot read-only, or build a canonical default."""
    if session_id is None:
        snap = WorldSnapshot(
            session_id="stateless-dry-run",
            tenant_id=tenant_id,
            runtime_mode=RuntimeMode.LIVE,
            sim_min=default_sim_min,
            clock="07:00:00",
            stores=_canonical_stores(),
        )
        return (snap, None, "canonical_default")

    session = manager._resolve_existing_session(  # noqa: SLF001
        session_id=session_id, tenant_id=tenant_id
    )
    if session is None:
        raise HTTPException(
            status_code=404,
            detail=f"Session '{session_id}' not found for tenant '{tenant_id}'.",
        )

    ctrl = session.controller
    async with session.async_lock:
        if ctrl.pulse_twin is not None:
            snap = ctrl.pulse_twin.export_public_snapshot().model_copy(deep=True)
            stocks = {
                int(sid): dict(stock_map)
                for sid, stock_map in ctrl.pulse_twin.store_stocks.items()
            }
        else:
            raw_snap = await asyncio.to_thread(ctrl.client.get_state, session_id)
            snap = raw_snap.model_copy(deep=True)
            stocks = None

    return (snap, stocks, "session_snapshot")


def _coerce_order(
    raw: Dict[str, Any],
    *,
    fallback_id: int,
    stores: List[DarkStoreState],
    default_sim_min: float,
    default_status: OrderStatus = OrderStatus.QUEUED_PICK,
    default_store_id: Optional[int] = None,
) -> OrderEvent:
    """Coerce a partial dict payload into a valid deep-copied OrderEvent."""
    data = dict(raw)
    x_km, z_km, lat, lon = _resolve_coords(
        lat=data.get("lat"),
        lon=data.get("lon"),
        x_km=data.get("x_km"),
        z_km=data.get("z_km"),
    )
    data.setdefault("order_id", fallback_id)
    data.setdefault("placed_min", default_sim_min)
    data["x_km"] = x_km
    data["z_km"] = z_km
    data["lat"] = lat
    data["lon"] = lon
    data.setdefault("h3_cell", local_km_to_h3(x_km, z_km))
    if default_store_id is not None:
        data.setdefault("nearest_store_id", default_store_id)
    else:
        data.setdefault("nearest_store_id", _nearest_store_id(stores, x_km, z_km))
    data.setdefault("status", default_status)
    return OrderEvent.model_validate(data)


def _coerce_rider(
    raw: Dict[str, Any],
    *,
    fallback_id: int,
    default_store_id: int = 0,
) -> RiderState:
    """Coerce a partial dict payload into a valid RiderState."""
    data = dict(raw)
    x_km, z_km, lat, lon = _resolve_coords(
        lat=data.get("lat"),
        lon=data.get("lon"),
        x_km=data.get("x_km"),
        z_km=data.get("z_km"),
    )
    data.setdefault("rider_id", fallback_id)
    data.setdefault("home_store_id", default_store_id)
    data["x_km"] = x_km
    data["z_km"] = z_km
    data["lat"] = lat
    data["lon"] = lon
    data.setdefault("h3_cell", local_km_to_h3(x_km, z_km))
    data.setdefault("status", RiderStatus.IDLE)
    return RiderState.model_validate(data)


@router.post("/route-order", response_model=RouteOrderDryRunResponse)
async def dry_run_route_order(
    req: RouteOrderDryRunRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> RouteOrderDryRunResponse:
    """Evaluate dark-store routing without mutating any session or auto-creating HYBRID state."""
    snapshot, session_stocks, source = await _load_readonly_snapshot(
        manager=manager,
        tenant_id=tenant_ctx.tenant_id,
        session_id=req.session_id,
        default_sim_min=req.sim_min if req.sim_min is not None else 0.0,
    )
    if req.sim_min is not None:
        snapshot = snapshot.model_copy(update={"sim_min": float(req.sim_min)})
    if req.is_raining is not None:
        snapshot = snapshot.model_copy(update={"is_raining": bool(req.is_raining)})

    x_km, z_km, lat, lon = _resolve_coords(
        lat=req.lat,
        lon=req.lon,
        x_km=req.x_km,
        z_km=req.z_km,
    )
    nearest_id = _nearest_store_id(snapshot.stores, x_km, z_km)
    order = OrderEvent(
        order_id=req.order_id,
        tenant_id=tenant_ctx.tenant_id,
        placed_min=float(snapshot.sim_min),
        x_km=x_km,
        z_km=z_km,
        lat=lat,
        lon=lon,
        h3_cell=local_km_to_h3(x_km, z_km),
        nearest_store_id=nearest_id,
        sku_ids=list(req.sku_ids),
        item_count=req.item_count or max(1, len(req.sku_ids)),
        basket_value_inr=req.basket_value_inr,
        basket_weight_kg=req.basket_weight_kg,
        is_gated_society=req.is_gated_society,
        accepts_substitution=req.accepts_substitution,
        promised_sla_min=req.promised_sla_min,
    )
    sku_stocks = req.sku_stocks if req.sku_stocks is not None else session_stocks

    engine = PulseCoreEngine()
    result = engine.route_order(order, snapshot, sku_stocks=sku_stocks)
    chosen_store = next(
        (s for s in snapshot.stores if s.store_id == result.store_id), None
    )
    return RouteOrderDryRunResponse(
        stateless=True,
        source=source,  # type: ignore[arg-type]
        session_id=req.session_id,
        store_id=result.store_id,
        store_code=chosen_store.code if chosen_store else "",
        store_name=chosen_store.name if chosen_store else "",
        was_failover=result.was_failover,
        stockout_detected=result.stockout_detected,
        substitutions_applied=dict(result.substitutions_applied),
        bulky_throttled=result.bulky_throttled,
        scarcity_penalty=round(float(result.scarcity_penalty), 4),
        reason=result.reason,
    )


@router.post("/plan-rescue", response_model=PlanRescueDryRunResponse)
async def dry_run_plan_rescue(
    req: PlanRescueDryRunRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> PlanRescueDryRunResponse:
    """Evaluate mid-trip or pre-pickup incident rescue on a deep-copied snapshot."""
    snapshot, session_stocks, source = await _load_readonly_snapshot(
        manager=manager,
        tenant_id=tenant_ctx.tenant_id,
        session_id=req.session_id,
        default_sim_min=req.sim_min if req.sim_min is not None else 10.0,
    )
    sim_min = float(req.sim_min) if req.sim_min is not None else float(snapshot.sim_min)
    updates: Dict[str, Any] = {"sim_min": sim_min}
    if req.is_raining is not None:
        updates["is_raining"] = bool(req.is_raining)

    if req.riders is not None:
        working_riders = [
            _coerce_rider(r, fallback_id=idx + 1)
            for idx, r in enumerate(req.riders)
        ]
    elif snapshot.riders:
        working_riders = [r.model_copy(deep=True) for r in snapshot.riders]
    else:
        st0 = snapshot.stores[0]
        working_riders = [
            RiderState(
                rider_id=101,
                name="Incident Rider (Dry-Run)",
                home_store_id=st0.store_id,
                assigned_store_id=st0.store_id,
                status=RiderStatus.DELIVERING_SINGLE,
                x_km=st0.x_km + 0.4,
                z_km=st0.z_km + 0.2,
                lat=local_km_to_latlon(st0.x_km + 0.4, st0.z_km + 0.2)[0],
                lon=local_km_to_latlon(st0.x_km + 0.4, st0.z_km + 0.2)[1],
                h3_cell=local_km_to_h3(st0.x_km + 0.4, st0.z_km + 0.2),
                consec_work_min=35.0,
                has_picked_up=req.has_picked_up,
                assigned_order_ids=[9001],
            ),
            RiderState(
                rider_id=102,
                name="Rescue Candidate A (Dry-Run)",
                home_store_id=st0.store_id,
                status=RiderStatus.IDLE,
                x_km=st0.x_km + 0.15,
                z_km=st0.z_km + 0.1,
                lat=local_km_to_latlon(st0.x_km + 0.15, st0.z_km + 0.1)[0],
                lon=local_km_to_latlon(st0.x_km + 0.15, st0.z_km + 0.1)[1],
                h3_cell=local_km_to_h3(st0.x_km + 0.15, st0.z_km + 0.1),
                consec_work_min=20.0,
            ),
            RiderState(
                rider_id=103,
                name="Rescue Candidate B (Dry-Run)",
                home_store_id=st0.store_id,
                status=RiderStatus.IDLE,
                x_km=st0.x_km - 0.3,
                z_km=st0.z_km - 0.2,
                lat=local_km_to_latlon(st0.x_km - 0.3, st0.z_km - 0.2)[0],
                lon=local_km_to_latlon(st0.x_km - 0.3, st0.z_km - 0.2)[1],
                h3_cell=local_km_to_h3(st0.x_km - 0.3, st0.z_km - 0.2),
                consec_work_min=15.0,
            ),
        ]

    if req.incident_rider_id is not None:
        inc_rider = next(
            (r for r in working_riders if r.rider_id == req.incident_rider_id), None
        )
        if inc_rider is None:
            ix, iz, ilat, ilon = _resolve_coords(
                lat=req.incident_lat,
                lon=req.incident_lon,
                x_km=req.incident_x_km,
                z_km=req.incident_z_km,
            )
            inc_rider = RiderState(
                rider_id=req.incident_rider_id,
                name=f"Rider-{req.incident_rider_id}",
                home_store_id=snapshot.stores[0].store_id if snapshot.stores else 0,
                status=RiderStatus.DELIVERING_SINGLE,
                x_km=ix,
                z_km=iz,
                lat=ilat,
                lon=ilon,
                h3_cell=local_km_to_h3(ix, iz),
                has_picked_up=req.has_picked_up,
            )
            working_riders.append(inc_rider)
    else:
        inc_rider = working_riders[0]

    inc_updates: Dict[str, Any] = {
        "status": RiderStatus.BROKEN_DOWN,
        "has_picked_up": req.has_picked_up,
    }
    if any(
        val is not None
        for val in (req.incident_lat, req.incident_lon, req.incident_x_km, req.incident_z_km)
    ):
        ix, iz, ilat, ilon = _resolve_coords(
            lat=req.incident_lat,
            lon=req.incident_lon,
            x_km=req.incident_x_km,
            z_km=req.incident_z_km,
            default_x=inc_rider.x_km,
            default_z=inc_rider.z_km,
        )
        inc_updates.update(
            {
                "x_km": ix,
                "z_km": iz,
                "lat": ilat,
                "lon": ilon,
                "h3_cell": local_km_to_h3(ix, iz),
            }
        )
    inc_rider = inc_rider.model_copy(update=inc_updates)

    if req.orders is not None:
        all_orders = [
            _coerce_order(
                o,
                fallback_id=9001 + idx,
                stores=snapshot.stores,
                default_sim_min=max(0.0, sim_min - 3.0),
                default_status=OrderStatus.OUT_FOR_DELIVERY,
            )
            for idx, o in enumerate(req.orders)
        ]
    elif snapshot.active_orders:
        all_orders = [o.model_copy(deep=True) for o in snapshot.active_orders]
    else:
        st0 = snapshot.stores[0]
        all_orders = [
            OrderEvent(
                order_id=9001,
                placed_min=max(0.0, sim_min - 3.5),
                x_km=st0.x_km + 0.9,
                z_km=st0.z_km + 0.5,
                lat=local_km_to_latlon(st0.x_km + 0.9, st0.z_km + 0.5)[0],
                lon=local_km_to_latlon(st0.x_km + 0.9, st0.z_km + 0.5)[1],
                h3_cell=local_km_to_h3(st0.x_km + 0.9, st0.z_km + 0.5),
                nearest_store_id=st0.store_id,
                assigned_store_id=st0.store_id,
                status=OrderStatus.OUT_FOR_DELIVERY,
            )
        ]

    if req.affected_order_ids is not None:
        wanted = set(req.affected_order_ids)
        affected_orders = [o for o in all_orders if o.order_id in wanted]
    elif inc_rider.assigned_order_ids:
        wanted = set(inc_rider.assigned_order_ids)
        affected_orders = [o for o in all_orders if o.order_id in wanted]
    else:
        affected_orders = all_orders[:1]

    updates["riders"] = [
        inc_rider if r.rider_id == inc_rider.rider_id else r for r in working_riders
    ]
    updates["active_orders"] = all_orders
    working_snapshot = snapshot.model_copy(update=updates)

    sku_stocks = req.sku_stocks if req.sku_stocks is not None else session_stocks
    handler = IncidentRescueHandler()
    commands = handler.on_rider_incident(
        inc_rider,
        affected_orders,
        working_snapshot,
        sku_stocks=sku_stocks,
    )
    return PlanRescueDryRunResponse(
        stateless=True,
        source=source,  # type: ignore[arg-type]
        session_id=req.session_id,
        incident_rider_id=inc_rider.rider_id,
        affected_order_ids=[o.order_id for o in affected_orders],
        rescue_commands=[cmd.model_dump(mode="json") for cmd in commands],
    )


@router.post("/forecast-h3-rebalance", response_model=ForecastH3RebalanceResponse)
async def dry_run_forecast_h3_rebalance(
    req: ForecastH3RebalanceRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> ForecastH3RebalanceResponse:
    """Forecast 2-minute H3 demand and compute LP rider rebalancing on a deep copy."""
    snapshot, _, source = await _load_readonly_snapshot(
        manager=manager,
        tenant_id=tenant_ctx.tenant_id,
        session_id=req.session_id,
        default_sim_min=req.sim_min if req.sim_min is not None else 15.0,
    )
    sim_min = float(req.sim_min) if req.sim_min is not None else float(snapshot.sim_min)

    stores = (
        [DarkStoreState.model_validate(s) for s in req.stores]
        if req.stores is not None
        else [s.model_copy(deep=True) for s in snapshot.stores]
    )
    riders = (
        [_coerce_rider(r, fallback_id=idx + 1) for idx, r in enumerate(req.riders)]
        if req.riders is not None
        else [r.model_copy(deep=True) for r in snapshot.riders]
    )
    recent_orders = (
        [
            _coerce_order(
                o,
                fallback_id=8000 + idx,
                stores=stores,
                default_sim_min=max(0.0, sim_min - 2.0),
            )
            for idx, o in enumerate(req.recent_orders)
        ]
        if req.recent_orders is not None
        else [o.model_copy(deep=True) for o in snapshot.active_orders]
    )

    working_snapshot = snapshot.model_copy(
        update={
            "sim_min": sim_min,
            "stores": stores,
            "riders": riders,
            "active_orders": recent_orders,
        }
    )

    repositioner = H3DemandRepositioner(lookback_window_min=req.lookback_window_min)
    repositioner.record_arrivals(recent_orders, sim_min)
    forecast = repositioner.forecast_2min_demand(sim_min)
    commands = repositioner.reposition(working_snapshot, force=req.force)

    return ForecastH3RebalanceResponse(
        stateless=True,
        source=source,  # type: ignore[arg-type]
        session_id=req.session_id,
        sim_min=round(sim_min, 3),
        h3_demand_forecast=dict(forecast),
        reposition_commands=[cmd.model_dump(mode="json") for cmd in commands],
    )


@router.post("/prioritize-pick-queue", response_model=PrioritizePickQueueResponse)
async def dry_run_prioritize_pick_queue(
    req: PrioritizePickQueueRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> PrioritizePickQueueResponse:
    """Rank QUEUED_PICK orders for a store using JIT slack urgency without side effects."""
    snapshot, _, source = await _load_readonly_snapshot(
        manager=manager,
        tenant_id=tenant_ctx.tenant_id,
        session_id=req.session_id,
        default_sim_min=req.sim_min if req.sim_min is not None else 10.0,
    )
    sim_min = float(req.sim_min) if req.sim_min is not None else float(snapshot.sim_min)
    store_state = next(
        (s.model_copy(deep=True) for s in snapshot.stores if s.store_id == req.store_id),
        None,
    )
    if req.orders is not None:
        orders = [
            _coerce_order(
                o,
                fallback_id=7000 + idx,
                stores=snapshot.stores,
                default_sim_min=max(0.0, sim_min - 2.0),
                default_status=OrderStatus.QUEUED_PICK,
                default_store_id=req.store_id,
            )
            for idx, o in enumerate(req.orders)
        ]
    else:
        orders = [o.model_copy(deep=True) for o in snapshot.active_orders]

    picker = JitPicker()
    ranked = picker.prioritize_pick_queue(
        store_id=req.store_id,
        orders=orders,
        sim_min=sim_min,
        store_state=store_state,
    )
    serialized = [
        {
            "order_id": o.order_id,
            "placed_min": o.placed_min,
            "promised_sla_min": o.promised_sla_min,
            "base_pick_min": o.base_pick_min,
            "priority_boost": o.priority_boost,
            "effective_slack_min": round(
                picker.compute_effective_slack(o, sim_min, store_state), 3
            ),
            "pick_urgency_score": round(
                picker.compute_pick_urgency(o, sim_min, store_state), 3
            ),
        }
        for o in ranked
    ]
    return PrioritizePickQueueResponse(
        stateless=True,
        source=source,  # type: ignore[arg-type]
        session_id=req.session_id,
        store_id=req.store_id,
        sim_min=round(sim_min, 3),
        prioritized_order_ids=[o.order_id for o in ranked],
        prioritized_orders=serialized,
    )


@router.post("/audit-safety-compliance", response_model=AuditSafetyComplianceResponse)
async def dry_run_audit_safety_compliance(
    req: AuditSafetyComplianceRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> AuditSafetyComplianceResponse:
    """Verify hard rider safety, batching, latency, and ETA guardrails read-only."""
    if req.kpis is not None:
        source = "explicit_kpis"
        kpis_input: Any = dict(req.kpis)
    elif req.session_id is not None:
        session = manager._resolve_existing_session(  # noqa: SLF001
            session_id=req.session_id, tenant_id=tenant_ctx.tenant_id
        )
        if session is None:
            raise HTTPException(
                status_code=404,
                detail=f"Session '{req.session_id}' not found for tenant '{tenant_ctx.tenant_id}'.",
            )
        source = "session_snapshot"
        if session.controller.pulse_twin is not None:
            kpis_input = compute_kpis(session.controller.pulse_twin)
        else:
            snap, _, _ = await _load_readonly_snapshot(
                manager=manager,
                tenant_id=tenant_ctx.tenant_id,
                session_id=req.session_id,
            )
            kpis_input = {
                "max_speed_dry_kmh": max(
                    (float(r.max_recorded_speed_dry) for r in snap.riders), default=0.0
                ),
                "max_speed_rain_kmh": max(
                    (float(r.max_recorded_speed_rain) for r in snap.riders), default=0.0
                ),
                "max_consec_work_min": max(
                    (float(r.max_consec_work_min) for r in snap.riders), default=0.0
                ),
                "max_batch_dry": max(
                    (int(r.batch_size) for r in snap.riders if not snap.is_raining), default=1
                ),
                "max_batch_rain": max(
                    (int(r.batch_size) for r in snap.riders if snap.is_raining), default=0
                ),
                "p99_dispatch_latency_ms": float(snap.metadata.get("last_solver_ms", 0.0)),
                "eta_mae_min": 0.0,
            }
    else:
        source = "canonical_default"
        kpis_input = {
            "max_speed_dry_kmh": 25.5,
            "max_speed_rain_kmh": 16.0,
            "max_consec_work_min": 90.0,
            "break_durations_min": [15.0],
            "max_batch_dry": 3,
            "max_batch_rain": 2,
            "p99_dispatch_latency_ms": 120.0,
            "eta_mae_min": 0.9,
        }

    audit = verify_safety_audit(
        kpis_input,
        enforce_eta_mae=req.enforce_eta_mae,
        raise_on_failure=False,
    )
    return AuditSafetyComplianceResponse(
        stateless=True,
        source=source,  # type: ignore[arg-type]
        session_id=req.session_id,
        passed=audit.passed,
        enforce_eta_mae=audit.enforce_eta_mae,
        checks=dict(audit.checks),
        violations=list(audit.violations),
        metrics=dict(audit.metrics),
    )


__all__ = ["router"]
