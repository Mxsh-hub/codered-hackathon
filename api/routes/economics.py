"""Tenant-scoped cost configuration and CFO P&L summary routes."""

from __future__ import annotations

import logging
import threading
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from api.auth import TenantContext, get_tenant_context
from api.routes import get_session_manager
from api.schemas import (
    EconomicsPnlSummaryResponse,
    TenantCostConfigRequest,
    TenantCostConfigResponse,
)
from api.session_manager import GatewaySessionManager
from db.pulse_db.pool import get_pool
from db.pulse_db.repositories import replay as replay_repo
from engine.evaluation.kpi import compute_kpis
from engine.evaluation.replay_auditor import replay_job_store
from engine.evaluation.unit_economics import (
    CfoAssumptions,
    CfoPnlReport,
    compute_cfo_pnl,
    compute_cfo_pnl_from_breakdowns,
)
from engine.shared.contracts import RuntimeMode
from engine.shared.ports import TenantSafetyAndCostConfig

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/economics", tags=["economics"])

# In-memory per-tenant fallback cache used when Postgres pool is offline.
_CACHE_LOCK = threading.Lock()
_TENANT_COST_CACHE: Dict[str, TenantCostConfigResponse] = {}

# Transparent SC-01 synthetic reference baseline when neither replay_job_id nor session_id is supplied.
_SC01_REFERENCE_BASELINE: Dict[str, float] = {
    "baseline_cost_per_order_inr": 56.8,
    "rapid_flow_cost_per_order_inr": 47.2,
    "baseline_km_per_order": 2.35,
    "rapid_flow_km_per_order": 1.78,
    "baseline_sla_pct": 61.5,
    "rapid_flow_sla_pct": 87.4,
    "baseline_cancel_rate_pct": 1.8,
    "rapid_flow_cancel_rate_pct": 0.4,
    "baseline_rider_hrs_per_order": 0.21,
    "rapid_flow_rider_hrs_per_order": 0.16,
}


def _utc_iso() -> str:
    """Return current UTC timestamp formatted as an ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat()


def _is_db_pool_active() -> bool:
    """Return True when the global asyncpg connection pool is initialized."""
    try:
        get_pool()
        return True
    except RuntimeError:
        return False


def _default_cost_config(tenant_id: str) -> TenantCostConfigResponse:
    """Build canonical default TenantCostConfigResponse from engine defaults."""
    base = TenantSafetyAndCostConfig(tenant_id=tenant_id)
    assumptions = CfoAssumptions()
    return TenantCostConfigResponse(
        tenant_id=tenant_id,
        currency_code=base.currency_code,
        realized_capture_pct=assumptions.realized_capture_pct,
        aov_inr=assumptions.aov_inr,
        sla_penalty_inr=assumptions.sla_penalty_inr,
        rider_hourly_cost_inr=base.rider_shift_base_per_hr,
        fuel_cost_per_km_inr=base.fuel_running_per_km,
        batch_extra_stop_bonus_inr=base.batch_extra_stop_bonus,
        picker_labor_per_order_inr=base.picker_labor_per_order,
        flex_nudge_credit_inr=base.flex_nudge_credit,
        cancelled_order_loss_inr=base.cancelled_order_loss,
        co2_kg_per_km=base.co2_kg_per_km,
        gross_margin_pct=base.gross_margin_pct,
        orders_per_store_per_day=assumptions.orders_per_store_per_day,
        stores_count=assumptions.stores_count,
        days_per_month=assumptions.days_per_month,
        source="default",
        updated_at=None,
    )


def _row_to_cost_config_response(row: Any, tenant_id: str) -> TenantCostConfigResponse:
    """Convert a TenantCostConfigRow (or mapping) into TenantCostConfigResponse."""
    data = row.model_dump() if hasattr(row, "model_dump") else dict(row)
    updated_raw = data.get("updated_at")
    updated_str = (
        updated_raw.isoformat()
        if isinstance(updated_raw, datetime)
        else (str(updated_raw) if updated_raw is not None else None)
    )
    return TenantCostConfigResponse(
        tenant_id=str(data.get("tenant_id") or tenant_id),
        currency_code=str(data.get("currency_code") or "INR").strip().upper() or "INR",
        realized_capture_pct=float(data.get("realized_capture_pct", 65.0)),
        aov_inr=float(data.get("aov_inr", 380.0)),
        sla_penalty_inr=float(data.get("sla_penalty_inr", 15.0)),
        rider_hourly_cost_inr=float(data.get("rider_hourly_cost_inr", 100.0)),
        fuel_cost_per_km_inr=float(data.get("fuel_cost_per_km_inr", 4.5)),
        batch_extra_stop_bonus_inr=float(data.get("batch_extra_stop_bonus_inr", 12.0)),
        picker_labor_per_order_inr=float(data.get("picker_labor_per_order_inr", 9.5)),
        flex_nudge_credit_inr=float(data.get("flex_nudge_credit_inr", 10.0)),
        cancelled_order_loss_inr=float(data.get("cancelled_order_loss_inr", 45.0)),
        co2_kg_per_km=float(data.get("co2_kg_per_km", 0.082)),
        gross_margin_pct=float(data.get("gross_margin_pct", 22.0)),
        orders_per_store_per_day=int(data.get("orders_per_store_per_day", 1200)),
        stores_count=int(data.get("stores_count", 5)),
        days_per_month=float(data.get("days_per_month", 30.0)),
        source="database",
        updated_at=updated_str,
    )


async def resolve_effective_cost_config(tenant_id: str) -> TenantCostConfigResponse:
    """Resolve effective tenant cost config from DB, in-memory cache, or defaults."""
    if _is_db_pool_active():
        try:
            row = await replay_repo.get_tenant_cost_config(tenant_id=tenant_id)
            if row is not None:
                resp = _row_to_cost_config_response(row, tenant_id)
                with _CACHE_LOCK:
                    _TENANT_COST_CACHE[tenant_id] = resp
                return resp
        except Exception as exc:
            logger.warning(
                "Failed loading tenant cost config from DB for tenant=%s; using fallback: %s",
                tenant_id,
                exc,
            )

    with _CACHE_LOCK:
        cached = _TENANT_COST_CACHE.get(tenant_id)
    if cached is not None:
        return cached.model_copy(deep=True)
    return _default_cost_config(tenant_id)


def cost_config_to_cfo_assumptions(
    cfg: TenantCostConfigResponse,
    *,
    realized_capture_pct: Optional[float] = None,
    stores_count: Optional[int] = None,
    orders_per_store_per_day: Optional[int] = None,
    currency_code: Optional[str] = None,
) -> CfoAssumptions:
    """Build CfoAssumptions from a TenantCostConfigResponse with optional overrides."""
    tenant_cfg = TenantSafetyAndCostConfig(
        tenant_id=cfg.tenant_id,
        currency_code=(currency_code or cfg.currency_code).strip().upper() or "INR",
        rider_shift_base_per_hr=cfg.rider_hourly_cost_inr,
        fuel_running_per_km=cfg.fuel_cost_per_km_inr,
        batch_extra_stop_bonus=cfg.batch_extra_stop_bonus_inr,
        picker_labor_per_order=cfg.picker_labor_per_order_inr,
        flex_nudge_credit=cfg.flex_nudge_credit_inr,
        cancelled_order_loss=cfg.cancelled_order_loss_inr,
        co2_kg_per_km=cfg.co2_kg_per_km,
        gross_margin_pct=cfg.gross_margin_pct,
    )
    overrides: Dict[str, Any] = {
        "realized_capture_pct": (
            float(realized_capture_pct)
            if realized_capture_pct is not None
            else cfg.realized_capture_pct
        ),
        "aov_inr": cfg.aov_inr,
        "sla_penalty_inr": cfg.sla_penalty_inr,
        "orders_per_store_per_day": (
            int(orders_per_store_per_day)
            if orders_per_store_per_day is not None
            else cfg.orders_per_store_per_day
        ),
        "stores_count": int(stores_count) if stores_count is not None else cfg.stores_count,
        "days_per_month": cfg.days_per_month,
    }
    if currency_code is not None:
        overrides["currency_code"] = currency_code.strip().upper() or "INR"
    return CfoAssumptions.from_tenant_config(tenant_cfg, **overrides)


def _pnl_from_kpi_dicts(
    base_kpis: Dict[str, Any],
    rf_kpis: Dict[str, Any],
    *,
    assumptions: CfoAssumptions,
    sla_comparison: Optional[Dict[str, Any]] = None,
    provenance: str = "uploaded_replay",
) -> CfoPnlReport:
    """Recompute CfoPnlReport from serialized Baseline and Rapid Flow KPI dicts."""
    b_cb = base_kpis.get("cost_breakdown") or {}
    r_cb = rf_kpis.get("cost_breakdown") or {}

    b_completed = max(1, int(base_kpis.get("completed_orders") or b_cb.get("completed_orders") or 1))
    r_completed = max(1, int(rf_kpis.get("completed_orders") or r_cb.get("completed_orders") or 1))
    b_placed = max(1, int(base_kpis.get("total_placed") or b_completed))
    r_placed = max(1, int(rf_kpis.get("total_placed") or r_completed))

    b_cost = float(base_kpis.get("cost_per_order_inr") or b_cb.get("cost_per_order_inr") or 0.0)
    r_cost = float(rf_kpis.get("cost_per_order_inr") or r_cb.get("cost_per_order_inr") or 0.0)
    b_km = float(base_kpis.get("km_per_order") or (float(b_cb.get("total_km", 0.0)) / b_completed))
    r_km = float(rf_kpis.get("km_per_order") or (float(r_cb.get("total_km", 0.0)) / r_completed))

    b_hrs = (
        float(b_cb["eff_rider_hrs"]) / b_completed
        if "eff_rider_hrs" in b_cb and b_cb["eff_rider_hrs"] is not None
        else None
    )
    r_hrs = (
        float(r_cb["eff_rider_hrs"]) / r_completed
        if "eff_rider_hrs" in r_cb and r_cb["eff_rider_hrs"] is not None
        else None
    )

    if sla_comparison:
        b_sla = float(sla_comparison.get("baseline_strict_10min_pct", base_kpis.get("strict_10min_pct", 0.0)))
        r_sla = float(sla_comparison.get("rapid_flow_strict_10min_pct", rf_kpis.get("strict_10min_pct", 0.0)))
    else:
        b_sla = float(base_kpis.get("strict_10min_pct", base_kpis.get("within_sla_pct", 0.0)))
        r_sla = float(rf_kpis.get("strict_10min_pct", rf_kpis.get("within_sla_pct", 0.0)))

    b_cancel = (float(base_kpis.get("cancelled_orders") or b_cb.get("cancelled_orders") or 0) / b_placed) * 100.0
    r_cancel = (float(rf_kpis.get("cancelled_orders") or r_cb.get("cancelled_orders") or 0) / r_placed) * 100.0

    return compute_cfo_pnl(
        assumptions=assumptions,
        baseline_cost_per_order_inr=b_cost,
        rapid_flow_cost_per_order_inr=r_cost,
        baseline_km_per_order=b_km,
        rapid_flow_km_per_order=r_km,
        baseline_sla_pct=b_sla,
        rapid_flow_sla_pct=r_sla,
        baseline_cancel_rate_pct=b_cancel,
        rapid_flow_cancel_rate_pct=r_cancel,
        baseline_rider_hrs_per_order=b_hrs,
        rapid_flow_rider_hrs_per_order=r_hrs,
        provenance=provenance,  # type: ignore[arg-type]
    )


@router.get("/cost-config", response_model=TenantCostConfigResponse)
async def get_cost_config(
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> TenantCostConfigResponse:
    """Return tenant-scoped unit cost and CFO P&L configuration."""
    return await resolve_effective_cost_config(tenant_ctx.tenant_id)


@router.put("/cost-config", response_model=TenantCostConfigResponse)
async def put_cost_config(
    req: TenantCostConfigRequest,
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> TenantCostConfigResponse:
    """Validate and upsert tenant-scoped unit cost and CFO P&L configuration."""
    currency = req.currency_code.strip().upper() or "INR"
    now_iso = _utc_iso()
    payload: Dict[str, Any] = {
        "tenant_id": tenant_ctx.tenant_id,
        "currency_code": currency,
        "realized_capture_pct": req.realized_capture_pct,
        "aov_inr": req.aov_inr,
        "sla_penalty_inr": req.sla_penalty_inr,
        "rider_hourly_cost_inr": req.rider_hourly_cost_inr,
        "fuel_cost_per_km_inr": req.fuel_cost_per_km_inr,
        "batch_extra_stop_bonus_inr": req.batch_extra_stop_bonus_inr,
        "picker_labor_per_order_inr": req.picker_labor_per_order_inr,
        "flex_nudge_credit_inr": req.flex_nudge_credit_inr,
        "cancelled_order_loss_inr": req.cancelled_order_loss_inr,
        "co2_kg_per_km": req.co2_kg_per_km,
        "gross_margin_pct": req.gross_margin_pct,
        "orders_per_store_per_day": req.orders_per_store_per_day,
        "stores_count": req.stores_count,
        "days_per_month": req.days_per_month,
    }

    if _is_db_pool_active():
        try:
            row = await replay_repo.upsert_tenant_cost_config(
                payload, tenant_id=tenant_ctx.tenant_id
            )
            resp = _row_to_cost_config_response(row, tenant_ctx.tenant_id)
            with _CACHE_LOCK:
                _TENANT_COST_CACHE[tenant_ctx.tenant_id] = resp
            return resp
        except Exception as exc:
            logger.warning(
                "Failed persisting tenant cost config for tenant=%s; caching in memory: %s",
                tenant_ctx.tenant_id,
                exc,
            )

    in_mem = TenantCostConfigResponse(
        **payload,
        source="in_memory",
        updated_at=now_iso,
    )
    with _CACHE_LOCK:
        _TENANT_COST_CACHE[tenant_ctx.tenant_id] = in_mem
    return in_mem


@router.get("/pnl-summary", response_model=EconomicsPnlSummaryResponse)
async def get_pnl_summary(
    replay_job_id: Optional[str] = Query(default=None),
    session_id: Optional[str] = Query(default=None),
    realized_capture_pct: Optional[float] = Query(default=None, ge=0.0, le=100.0),
    stores_count: Optional[int] = Query(default=None, ge=1),
    orders_per_store_per_day: Optional[int] = Query(default=None, ge=1),
    currency_code: Optional[str] = Query(default=None, min_length=3, max_length=8),
    manager: GatewaySessionManager = Depends(get_session_manager),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> EconomicsPnlSummaryResponse:
    """Compute a tenant-scoped CFO P&L summary from a replay job, session, or SC-01 baseline."""
    cost_cfg = await resolve_effective_cost_config(tenant_ctx.tenant_id)
    assumptions = cost_config_to_cfo_assumptions(
        cost_cfg,
        realized_capture_pct=realized_capture_pct,
        stores_count=stores_count,
        orders_per_store_per_day=orders_per_store_per_day,
        currency_code=currency_code,
    )

    if replay_job_id:
        record = None
        try:
            record = replay_job_store.get(replay_job_id, tenant_id=tenant_ctx.tenant_id)
        except KeyError:
            record = None

        if record is not None:
            if record.status != "completed":
                raise HTTPException(
                    status_code=400,
                    detail=f"Replay job '{replay_job_id}' is not completed (status={record.status}).",
                )
            sla_dict = (
                record.sla_comparison.model_dump(mode="json")
                if record.sla_comparison is not None
                else None
            )
            pnl_report = _pnl_from_kpi_dicts(
                record.baseline_kpis or {},
                record.rapid_flow_kpis or {},
                assumptions=assumptions,
                sla_comparison=sla_dict,
                provenance="uploaded_replay",
            )
            return EconomicsPnlSummaryResponse(
                tenant_id=tenant_ctx.tenant_id,
                provenance="uploaded_replay",
                source_kind="replay_job",
                replay_job_id=replay_job_id,
                currency_code=assumptions.currency_code,
                cost_config=cost_cfg,
                pnl_report=pnl_report,
                note="Computed directly from completed tenant-scoped counterfactual replay job.",
            )

        if _is_db_pool_active():
            try:
                db_row = await replay_repo.get_replay_job(
                    replay_job_id, tenant_id=tenant_ctx.tenant_id
                )
            except Exception as exc:
                logger.warning("DB fallback lookup failed for replay_job_id=%s: %s", replay_job_id, exc)
                db_row = None
            if db_row is not None:
                row_data = db_row.model_dump() if hasattr(db_row, "model_dump") else dict(db_row)
                if row_data.get("status") != "completed":
                    raise HTTPException(
                        status_code=400,
                        detail=f"Replay job '{replay_job_id}' is not completed (status={row_data.get('status')}).",
                    )
                summary = row_data.get("summary_json") or {}
                pnl_compact = summary.get("pnl_summary") or {}
                sla_compact = summary.get("sla_comparison") or {}
                pnl_report = compute_cfo_pnl(
                    assumptions=assumptions,
                    baseline_cost_per_order_inr=float(pnl_compact.get("baseline_cost_per_order_inr", 0.0)),
                    rapid_flow_cost_per_order_inr=float(pnl_compact.get("rapid_flow_cost_per_order_inr", 0.0)),
                    baseline_km_per_order=float(pnl_compact.get("baseline_km_per_order", 0.0)),
                    rapid_flow_km_per_order=float(pnl_compact.get("rapid_flow_km_per_order", 0.0)),
                    baseline_sla_pct=float(sla_compact.get("baseline_strict_10min_pct", 0.0)),
                    rapid_flow_sla_pct=float(sla_compact.get("rapid_flow_strict_10min_pct", 0.0)),
                    baseline_cancel_rate_pct=float(pnl_compact.get("baseline_cancel_rate_pct", 0.0)),
                    rapid_flow_cancel_rate_pct=float(pnl_compact.get("rapid_flow_cancel_rate_pct", 0.0)),
                    provenance="uploaded_replay",
                )
                return EconomicsPnlSummaryResponse(
                    tenant_id=tenant_ctx.tenant_id,
                    provenance="uploaded_replay",
                    source_kind="replay_job",
                    replay_job_id=replay_job_id,
                    currency_code=assumptions.currency_code,
                    cost_config=cost_cfg,
                    pnl_report=pnl_report,
                    note="Recomputed from persisted replay job summary in database.",
                )

        raise HTTPException(
            status_code=404,
            detail=f"Replay job '{replay_job_id}' not found for tenant '{tenant_ctx.tenant_id}'.",
        )

    if session_id:
        # Strictly read-only lookup: never auto-create a session.
        session = manager._resolve_existing_session(  # noqa: SLF001
            session_id=session_id, tenant_id=tenant_ctx.tenant_id
        )
        if session is None:
            raise HTTPException(
                status_code=404,
                detail=f"Session '{session_id}' not found for tenant '{tenant_ctx.tenant_id}'.",
            )
        ctrl = session.controller
        provenance = (
            "live"
            if session.mode == RuntimeMode.LIVE
            else "synthetic_benchmark"
        )
        if ctrl.pulse_twin is not None and ctrl.baseline_twin is not None:
            base_kpis = compute_kpis(ctrl.baseline_twin)
            rf_kpis = compute_kpis(ctrl.pulse_twin)
            pnl_report = compute_cfo_pnl_from_breakdowns(
                base_kpis.cost_breakdown,
                rf_kpis.cost_breakdown,
                baseline_sla_pct=base_kpis.strict_10min_pct,
                rapid_flow_sla_pct=rf_kpis.strict_10min_pct,
                baseline_total_placed=base_kpis.total_placed,
                rapid_flow_total_placed=rf_kpis.total_placed,
                assumptions=assumptions,
                provenance=provenance,  # type: ignore[arg-type]
            )
            note = "Computed read-only from active lockstep A/B session snapshot."
        elif ctrl.pulse_twin is not None:
            rf_kpis = compute_kpis(ctrl.pulse_twin)
            b_denom = max(1, rf_kpis.completed_orders)
            b_placed = max(1, rf_kpis.total_placed)
            pnl_report = compute_cfo_pnl(
                assumptions=assumptions,
                baseline_cost_per_order_inr=rf_kpis.cost_per_order_inr,
                rapid_flow_cost_per_order_inr=rf_kpis.cost_per_order_inr,
                baseline_km_per_order=rf_kpis.km_per_order,
                rapid_flow_km_per_order=rf_kpis.km_per_order,
                baseline_sla_pct=rf_kpis.strict_10min_pct,
                rapid_flow_sla_pct=rf_kpis.strict_10min_pct,
                baseline_cancel_rate_pct=(rf_kpis.cancelled_orders / b_placed) * 100.0,
                rapid_flow_cancel_rate_pct=(rf_kpis.cancelled_orders / b_placed) * 100.0,
                baseline_rider_hrs_per_order=rf_kpis.cost_breakdown.eff_rider_hrs / b_denom,
                rapid_flow_rider_hrs_per_order=rf_kpis.cost_breakdown.eff_rider_hrs / b_denom,
                provenance=provenance,  # type: ignore[arg-type]
            )
            note = "Session has no baseline twin; showing zero-delta snapshot against Rapid Flow metrics."
        else:
            pnl_report = compute_cfo_pnl(
                assumptions=assumptions,
                provenance="live",
            )
            note = "LIVE session without simulation twin; supply replay_job_id for counterfactual delta."

        return EconomicsPnlSummaryResponse(
            tenant_id=tenant_ctx.tenant_id,
            provenance=pnl_report.provenance,
            source_kind="session",
            session_id=session_id,
            currency_code=assumptions.currency_code,
            cost_config=cost_cfg,
            pnl_report=pnl_report,
            note=note,
        )

    pnl_report = compute_cfo_pnl(
        assumptions=assumptions,
        provenance="synthetic_benchmark",
        **_SC01_REFERENCE_BASELINE,
    )
    return EconomicsPnlSummaryResponse(
        tenant_id=tenant_ctx.tenant_id,
        provenance="synthetic_benchmark",
        source_kind="synthetic_benchmark",
        currency_code=assumptions.currency_code,
        cost_config=cost_cfg,
        pnl_report=pnl_report,
        note=(
            "SC-01 synthetic reference benchmark. Provide replay_job_id or session_id "
            "for observed counterfactual unit economics."
        ),
    )


__all__ = [
    "cost_config_to_cfo_assumptions",
    "resolve_effective_cost_config",
    "router",
]
