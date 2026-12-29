"""BYO-CSV/Parquet counterfactual replay and editable CFO P&L unit-economics routes."""

from __future__ import annotations

import asyncio
import csv
import gc
import io
import json
import logging
import re
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse

from api.auth import TenantContext, get_tenant_context
from api.routes.economics import (
    cost_config_to_cfo_assumptions,
    resolve_effective_cost_config,
)
from api.schemas import (
    DemandBaselineMetrics,
    DemandFeatureDriver,
    DemandTrainResponse,
    ReplayCompactReportResponse,
    ReplayJobResponse,
    ReplayPresetResponse,
    UnitEconomicsRequest,
)
from db.pulse_db.pool import get_pool
from db.pulse_db.repositories import replay as replay_repo
from engine.evaluation.replay_auditor import (
    ReplayJobRecord,
    ReplayQuotaExceededError,
    ReplayValidationError,
    build_compact_replay_summary,
    list_replay_presets,
    load_preset_bytes,
    replay_job_store,
)
from engine.evaluation.unit_economics import CfoPnlReport, compute_cfo_pnl

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/replay", tags=["replay"])

_MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MiB guardrail for synchronous validation
_COMPACT_REPORT_MAX_BYTES = 2048
_TRAIN_DEMAND_LOCK = asyncio.Semaphore(1)
_DEFAULT_PILOT_CTA: Dict[str, str] = {
    "label": "Upgrade to Live Pilot",
    "target": "/ops",
}
_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
_main_loop: Optional[asyncio.AbstractEventLoop] = None


def _capture_running_loop() -> None:
    """Capture the active asyncio event loop for thread-safe DB persistence callbacks."""
    global _main_loop
    try:
        _main_loop = asyncio.get_running_loop()
    except RuntimeError:
        pass


def _is_db_pool_active() -> bool:
    """Return True when the global asyncpg connection pool is initialized."""
    try:
        get_pool()
        return True
    except RuntimeError:
        return False


def _sanitize_download_name(job_id: str) -> str:
    """Strip unsafe characters from job_id before embedding in Content-Disposition."""
    cleaned = _SAFE_FILENAME_RE.sub("_", str(job_id or "replay")).strip("._")
    return cleaned or "replay"


def _record_to_db_payload(record: ReplayJobRecord) -> Dict[str, Any]:
    """Serialize a ReplayJobRecord into column kwargs expected by replay_repo.upsert_replay_job."""
    resolved_preset_id = record.preset_id
    if resolved_preset_id is None and record.source_type == "preset":
        resolved_preset_id = record.source_name.rsplit(".", 1)[0]
    return {
        "job_id": record.job_id,
        "tenant_id": record.tenant_id,
        "source_type": record.source_type,
        "source_name": record.source_name,
        "preset_id": resolved_preset_id,
        "provenance": record.provenance,
        "input_sha256": record.input_sha256,
        "stream_sha256": record.stream_sha256,
        "status": record.status,
        "progress_pct": float(record.progress_pct),
        "orders_loaded": int(record.orders_loaded),
        "duration_min": float(record.duration_min),
        "summary_json": build_compact_replay_summary(record),
        "artifact_uri": record.artifact_uri,
        "error_text": record.error,
        "warnings_json": list(record.warnings),
        "elapsed_sec": float(record.elapsed_sec),
        "created_at": record.created_at_utc,
        "completed_at": record.completed_at_utc,
    }


def _persist_replay_job_callback(record: ReplayJobRecord) -> None:
    """Schedule non-blocking fire-and-forget DB persistence when the pool is active."""
    if not _is_db_pool_active():
        return

    payload = _record_to_db_payload(record)

    async def _write() -> None:
        """Persist replay job metadata to Postgres without failing the replay job."""
        try:
            await replay_repo.upsert_replay_job(payload, tenant_id=record.tenant_id)
        except Exception as exc:
            logger.warning(
                "Async replay job DB write skipped for job_id=%s: %s",
                record.job_id,
                exc,
            )

    try:
        current_loop = asyncio.get_running_loop()
        current_loop.create_task(_write())
        return
    except RuntimeError:
        pass

    loop = _main_loop
    if loop is not None and loop.is_running() and not loop.is_closed():
        try:
            asyncio.run_coroutine_threadsafe(_write(), loop)
        except Exception as exc:
            logger.debug("Skipping cross-thread replay DB write: %s", exc)


if hasattr(replay_job_store, "register_persistence_callback"):
    replay_job_store.register_persistence_callback(_persist_replay_job_callback)


def _format_ts(raw: Any) -> Optional[str]:
    """Normalize datetime or string timestamps into ISO-8601 strings."""
    if raw is None:
        return None
    if isinstance(raw, datetime):
        return raw.isoformat()
    return str(raw)


def _to_job_response(
    record: ReplayJobRecord,
    preset_id: Optional[str] = None,
) -> ReplayJobResponse:
    """Convert an internal ReplayJobRecord into the public ReplayJobResponse schema."""
    resolved_preset_id = preset_id if preset_id is not None else record.preset_id
    if resolved_preset_id is None and record.source_type == "preset":
        resolved_preset_id = record.source_name.rsplit(".", 1)[0]
    errors = [record.error] if record.error else []
    return ReplayJobResponse(
        job_id=record.job_id,
        tenant_id=record.tenant_id,
        source_type=record.source_type,
        source_name=record.source_name,
        preset_id=resolved_preset_id,
        provenance=record.provenance,
        status=record.status,
        progress_pct=record.progress_pct,
        created_at_utc=record.created_at_utc,
        completed_at_utc=record.completed_at_utc,
        orders_loaded=record.orders_loaded,
        orders_count=record.orders_loaded,
        duration_min=record.duration_min,
        rain_windows=[[float(s), float(e)] for s, e in record.rain_windows],
        input_sha256=record.input_sha256,
        stream_sha256=record.stream_sha256,
        artifact_uri=record.artifact_uri,
        actuals_summary=record.actuals_summary,
        baseline_kpis=record.baseline_kpis,
        rapid_flow_kpis=record.rapid_flow_kpis,
        sla_comparison=record.sla_comparison,
        unit_economics=record.unit_economics,
        elapsed_sec=record.elapsed_sec,
        error=record.error,
        errors=errors,
        warnings=list(record.warnings),
        pilot_cta=dict(_DEFAULT_PILOT_CTA),
    )


def _db_row_to_job_response(row: Any) -> ReplayJobResponse:
    """Convert a persisted ReplayJobRow into ReplayJobResponse."""
    data = row.model_dump() if hasattr(row, "model_dump") else dict(row)
    error_text = data.get("error_text")
    warnings_raw = data.get("warnings_json") or []
    summary_raw = data.get("summary_json") or {}
    return ReplayJobResponse(
        job_id=str(data["job_id"]),
        tenant_id=str(data.get("tenant_id") or "default"),
        source_type=data.get("source_type") or "upload",
        source_name=str(data.get("source_name") or "replay.csv"),
        preset_id=data.get("preset_id"),
        provenance=data.get("provenance") or "uploaded_replay",
        status=data.get("status") or "completed",
        progress_pct=float(data.get("progress_pct", 0.0)),
        created_at_utc=_format_ts(data.get("created_at")) or "",
        completed_at_utc=_format_ts(data.get("completed_at")),
        orders_loaded=int(data.get("orders_loaded", 0)),
        orders_count=int(data.get("orders_loaded", 0)),
        duration_min=float(data.get("duration_min", 0.0)),
        rain_windows=[],
        input_sha256=data.get("input_sha256"),
        stream_sha256=data.get("stream_sha256"),
        artifact_uri=data.get("artifact_uri"),
        actuals_summary=summary_raw.get("actuals_summary") if isinstance(summary_raw, dict) else None,
        baseline_kpis=None,
        rapid_flow_kpis=None,
        sla_comparison=None,
        unit_economics=None,
        elapsed_sec=float(data.get("elapsed_sec", 0.0)),
        error=error_text,
        errors=[error_text] if error_text else [],
        warnings=list(warnings_raw) if isinstance(warnings_raw, list) else [],
        pilot_cta=dict(_DEFAULT_PILOT_CTA),
    )


def _enforce_compact_size(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Trim warnings/optional fields so serialized compact report stays strictly < 2048 bytes."""
    compact = dict(payload)
    warnings = list(compact.get("warnings") or [])
    compact["warnings"] = warnings
    while len(json.dumps(compact, separators=(",", ":"), default=str).encode("utf-8")) >= _COMPACT_REPORT_MAX_BYTES:
        if warnings:
            warnings.pop()
            compact["warnings"] = warnings
            continue
        if compact.get("pnl_summary") and isinstance(compact["pnl_summary"], dict):
            trimmed = dict(compact["pnl_summary"])
            trimmed.pop(next(iter(trimmed)), None)
            compact["pnl_summary"] = trimmed
            continue
        break
    return compact


def _summary_to_compact_response(summary: Dict[str, Any]) -> ReplayCompactReportResponse:
    """Validate a compact replay summary dict into ReplayCompactReportResponse (< 2 KiB)."""
    bounded = _enforce_compact_size(summary)
    return ReplayCompactReportResponse(
        job_id=str(bounded.get("job_id", "")),
        tenant_id=str(bounded.get("tenant_id", "default")),
        status=bounded.get("status", "pending"),
        provenance=bounded.get("provenance", "uploaded_replay"),
        source_name=str(bounded.get("source_name", "replay.csv")),
        preset_id=bounded.get("preset_id"),
        orders_count=int(bounded.get("orders_count", bounded.get("orders_loaded", 0)) or 0),
        duration_min=float(bounded.get("duration_min", 0.0) or 0.0),
        input_sha256=bounded.get("input_sha256"),
        stream_sha256=bounded.get("stream_sha256"),
        artifact_uri=bounded.get("artifact_uri"),
        sla_comparison=bounded.get("sla_comparison"),
        pnl_summary=bounded.get("pnl_summary"),
        warnings=list(bounded.get("warnings") or []),
        pilot_cta=dict(bounded.get("pilot_cta") or _DEFAULT_PILOT_CTA),
    )


def _db_row_to_compact_response(row: Any) -> ReplayCompactReportResponse:
    """Build a compact report response from a persisted ReplayJobRow."""
    data = row.model_dump() if hasattr(row, "model_dump") else dict(row)
    summary_raw = data.get("summary_json")
    if isinstance(summary_raw, dict) and summary_raw.get("job_id"):
        return _summary_to_compact_response(summary_raw)
    return _summary_to_compact_response(
        {
            "job_id": data.get("job_id", ""),
            "tenant_id": data.get("tenant_id", "default"),
            "status": data.get("status", "completed"),
            "provenance": data.get("provenance", "uploaded_replay"),
            "source_name": data.get("source_name", "replay.csv"),
            "preset_id": data.get("preset_id"),
            "orders_count": data.get("orders_loaded", 0),
            "duration_min": data.get("duration_min", 0.0),
            "input_sha256": data.get("input_sha256"),
            "stream_sha256": data.get("stream_sha256"),
            "artifact_uri": data.get("artifact_uri"),
            "sla_comparison": None,
            "pnl_summary": None,
            "warnings": list(data.get("warnings_json") or [])[:3],
            "pilot_cta": dict(_DEFAULT_PILOT_CTA),
        }
    )


def _build_replay_csv(job_payload: Dict[str, Any]) -> bytes:
    """Render Baseline vs. Rapid Flow replay comparison as UTF-8 CSV bytes."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["section", "metric", "baseline", "rapid_flow", "delta", "unit_or_note"])

    for meta_key in (
        "job_id",
        "tenant_id",
        "provenance",
        "source_name",
        "preset_id",
        "status",
        "orders_count",
        "duration_min",
        "input_sha256",
        "stream_sha256",
        "artifact_uri",
    ):
        writer.writerow(["metadata", meta_key, job_payload.get(meta_key, ""), "", "", ""])

    sla = job_payload.get("sla_comparison") or {}
    if isinstance(sla, dict) and sla:
        writer.writerow(
            [
                "sla",
                "strict_10min_pct",
                sla.get("baseline_strict_10min_pct", ""),
                sla.get("rapid_flow_strict_10min_pct", ""),
                sla.get("strict_10min_delta_pp", ""),
                "pct_points",
            ]
        )
        writer.writerow(
            [
                "sla",
                "rain_14min_pct",
                sla.get("baseline_rain_14min_pct", ""),
                sla.get("rapid_flow_rain_14min_pct", ""),
                sla.get("rain_14min_delta_pp", ""),
                "pct_points",
            ]
        )
        writer.writerow(
            [
                "sla",
                "all_14min_pct",
                sla.get("baseline_all_14min_pct", ""),
                sla.get("rapid_flow_all_14min_pct", ""),
                "",
                "pct",
            ]
        )

    base_k = job_payload.get("baseline_kpis") or {}
    rf_k = job_payload.get("rapid_flow_kpis") or {}
    if isinstance(base_k, dict) and isinstance(rf_k, dict) and (base_k or rf_k):
        for kpi_key, unit in (
            ("avg_delivery_min", "min"),
            ("p90_delivery_min", "min"),
            ("cost_per_order_inr", "INR"),
            ("km_per_order", "km"),
            ("completed_orders", "orders"),
            ("cancelled_orders", "orders"),
            ("flex_nudged_count", "orders"),
        ):
            b_val = base_k.get(kpi_key)
            r_val = rf_k.get(kpi_key)
            delta: Any = ""
            if isinstance(b_val, (int, float)) and isinstance(r_val, (int, float)):
                delta = round(r_val - b_val, 4)
            writer.writerow(["kpi", kpi_key, b_val if b_val is not None else "", r_val if r_val is not None else "", delta, unit])

    pnl = job_payload.get("unit_economics") or {}
    if isinstance(pnl, dict) and pnl:
        for pnl_key, unit in (
            ("total_lift_per_order_inr", "INR/order"),
            ("monthly_lift_per_store_inr", "INR/store/mo"),
            ("annual_lift_network_inr", "INR/network/yr"),
            ("dead_km_saved_per_store_month", "km/store/mo"),
            ("co2_kg_saved_network_year", "kg/network/yr"),
        ):
            writer.writerow(["pnl", pnl_key, "", pnl.get(pnl_key, ""), "", unit])

    return buf.getvalue().encode("utf-8")


async def _lookup_job_with_db_fallback(
    job_id: str,
    tenant_id: str,
) -> Tuple[Optional[ReplayJobRecord], Optional[Any]]:
    """Lookup replay job in memory first, then Postgres if pool active (tenant-scoped)."""
    try:
        return (replay_job_store.get(job_id, tenant_id=tenant_id), None)
    except KeyError:
        pass

    if _is_db_pool_active():
        try:
            row = await replay_repo.get_replay_job(job_id, tenant_id=tenant_id)
            if row is not None:
                return (None, row)
        except Exception as exc:
            logger.warning("DB fallback lookup failed for job_id=%s: %s", job_id, exc)
    return (None, None)


@router.post("/unit-economics", response_model=CfoPnlReport)
async def calculate_unit_economics(
    req: UnitEconomicsRequest,
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> CfoPnlReport:
    """Compute editable CFO P&L INR lift, dead-km saved, and CO2 savings with provenance."""
    assumptions = req.assumptions
    if assumptions is None:
        cfg = await resolve_effective_cost_config(tenant_ctx.tenant_id)
        assumptions = cost_config_to_cfo_assumptions(cfg)
    return compute_cfo_pnl(
        assumptions=assumptions,
        baseline_cost_per_order_inr=req.baseline_cost_per_order_inr,
        rapid_flow_cost_per_order_inr=req.rapid_flow_cost_per_order_inr,
        baseline_km_per_order=req.baseline_km_per_order,
        rapid_flow_km_per_order=req.rapid_flow_km_per_order,
        baseline_sla_pct=req.baseline_sla_pct,
        rapid_flow_sla_pct=req.rapid_flow_sla_pct,
        baseline_cancel_rate_pct=req.baseline_cancel_rate_pct,
        rapid_flow_cancel_rate_pct=req.rapid_flow_cancel_rate_pct,
        baseline_rider_hrs_per_order=req.baseline_rider_hrs_per_order,
        rapid_flow_rider_hrs_per_order=req.rapid_flow_rider_hrs_per_order,
        provenance=req.provenance,
    )


@router.get("/presets", response_model=List[ReplayPresetResponse])
async def get_replay_presets(
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[ReplayPresetResponse]:
    """List bundled anonymized 24h CSV replay presets available for instant audit."""
    _ = tenant_ctx
    return [ReplayPresetResponse.model_validate(p) for p in list_replay_presets()]


@router.post("/presets/{preset_id}/run", response_model=ReplayJobResponse)
async def run_replay_preset(
    preset_id: str,
    preset_seed: int = Query(default=2026, ge=0),
    max_duration_min: Optional[float] = Query(default=None, gt=0.0),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> ReplayJobResponse:
    """Start an identical-stream Baseline vs. Rapid Flow replay on a bundled preset CSV."""
    _capture_running_loop()
    try:
        content, filename = load_preset_bytes(preset_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    try:
        record = replay_job_store.create_and_start(
            content=content,
            filename=filename,
            source_type="preset",
            preset_id=preset_id,
            tenant_id=tenant_ctx.tenant_id,
            seed=preset_seed,
            max_duration_min=max_duration_min,
        )
    except ReplayQuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except ReplayValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return _to_job_response(record, preset_id=preset_id)


@router.post("/upload", response_model=ReplayJobResponse)
async def upload_replay_file(
    file: UploadFile = File(...),
    preset_seed: int = Form(default=2026),
    max_duration_min: Optional[float] = Form(default=None),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> ReplayJobResponse:
    """Validate an uploaded CSV/Parquet order log and launch a counterfactual replay job."""
    _capture_running_loop()
    filename = file.filename or "uploaded_replay.csv"
    content = await file.read()
    if len(content) > _MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Uploaded file exceeds {_MAX_UPLOAD_BYTES // (1024 * 1024)} MiB limit.",
        )

    eff_max_dur = max_duration_min if (max_duration_min is not None and max_duration_min > 0) else None
    try:
        record = replay_job_store.create_and_start(
            content=content,
            filename=filename,
            source_type="upload",
            tenant_id=tenant_ctx.tenant_id,
            seed=max(0, int(preset_seed)),
            max_duration_min=eff_max_dur,
        )
    except ReplayQuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except ReplayValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return _to_job_response(record)


@router.post("/audit", response_model=ReplayJobResponse)
async def audit_replay_upload(
    file: UploadFile = File(...),
    preset_seed: int = Form(default=2026),
    max_duration_min: Optional[float] = Form(default=None),
    realized_capture_pct: Optional[float] = Form(default=None),
    stores_count: Optional[int] = Form(default=None),
    orders_per_store_per_day: Optional[int] = Form(default=None),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> ReplayJobResponse:
    """Canonical multipart CSV/Parquet replay audit accepting optional CFO P&L overrides."""
    _capture_running_loop()
    filename = file.filename or "uploaded_replay.csv"
    content = await file.read()
    if len(content) > _MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Uploaded file exceeds {_MAX_UPLOAD_BYTES // (1024 * 1024)} MiB limit.",
        )

    if realized_capture_pct is not None and not (0.0 <= realized_capture_pct <= 100.0):
        raise HTTPException(
            status_code=400,
            detail="realized_capture_pct must be between 0 and 100.",
        )
    if stores_count is not None and stores_count < 1:
        raise HTTPException(
            status_code=400,
            detail="stores_count must be >= 1.",
        )
    if orders_per_store_per_day is not None and orders_per_store_per_day < 1:
        raise HTTPException(
            status_code=400,
            detail="orders_per_store_per_day must be >= 1.",
        )

    cfg = await resolve_effective_cost_config(tenant_ctx.tenant_id)
    assumptions = cost_config_to_cfo_assumptions(
        cfg,
        realized_capture_pct=realized_capture_pct,
        stores_count=stores_count,
        orders_per_store_per_day=orders_per_store_per_day,
    )
    eff_max_dur = max_duration_min if (max_duration_min is not None and max_duration_min > 0) else None
    try:
        record = replay_job_store.create_and_start(
            content=content,
            filename=filename,
            source_type="upload",
            tenant_id=tenant_ctx.tenant_id,
            seed=max(0, int(preset_seed)),
            max_duration_min=eff_max_dur,
            assumptions=assumptions,
        )
    except ReplayQuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except ReplayValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return _to_job_response(record)


@router.get("/jobs", response_model=List[ReplayJobResponse])
async def list_replay_jobs(
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> List[ReplayJobResponse]:
    """List tenant-scoped counterfactual replay jobs ordered newest-first."""
    _capture_running_loop()
    in_mem = [_to_job_response(r) for r in replay_job_store.list_jobs(tenant_id=tenant_ctx.tenant_id)]
    seen_ids = {item.job_id for item in in_mem}

    if _is_db_pool_active():
        try:
            db_rows = await replay_repo.list_replay_jobs(
                tenant_id=tenant_ctx.tenant_id,
                limit=50,
            )
            for row in db_rows:
                resp = _db_row_to_job_response(row)
                if resp.job_id not in seen_ids:
                    in_mem.append(resp)
                    seen_ids.add(resp.job_id)
        except Exception as exc:
            logger.warning("DB list_replay_jobs failed; serving in-memory list: %s", exc)

    in_mem.sort(key=lambda item: item.created_at_utc, reverse=True)
    return in_mem


@router.get("/jobs/{job_id}", response_model=ReplayJobResponse)
async def get_replay_job(
    job_id: str,
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> ReplayJobResponse:
    """Poll status, progress, identical-clock SLAs, KPIs, and CFO P&L for a replay job."""
    _capture_running_loop()
    record, db_row = await _lookup_job_with_db_fallback(job_id, tenant_ctx.tenant_id)
    if record is not None:
        return _to_job_response(record)
    if db_row is not None:
        return _db_row_to_job_response(db_row)
    raise HTTPException(
        status_code=404,
        detail=f"Replay job '{job_id}' not found.",
    )


@router.get("/{job_id}/report", response_model=ReplayCompactReportResponse)
async def get_replay_report(
    job_id: str,
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> ReplayCompactReportResponse:
    """Return a compact (< 2 KiB) executive replay scorecard for a tenant-scoped job."""
    _capture_running_loop()
    record, db_row = await _lookup_job_with_db_fallback(job_id, tenant_ctx.tenant_id)
    if record is not None:
        return _summary_to_compact_response(build_compact_replay_summary(record))
    if db_row is not None:
        return _db_row_to_compact_response(db_row)
    raise HTTPException(
        status_code=404,
        detail=f"Replay job '{job_id}' not found.",
    )


@router.get("/{job_id}/download")
async def download_replay_report(
    job_id: str,
    format: Literal["json", "csv"] = Query(default="json"),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> StreamingResponse:
    """Download a tenant-scoped replay audit report as JSON or CSV attachment."""
    _capture_running_loop()
    record, db_row = await _lookup_job_with_db_fallback(job_id, tenant_ctx.tenant_id)
    if record is not None:
        job_resp = _to_job_response(record)
    elif db_row is not None:
        job_resp = _db_row_to_job_response(db_row)
    else:
        raise HTTPException(
            status_code=404,
            detail=f"Replay job '{job_id}' not found.",
        )

    safe_name = _sanitize_download_name(job_resp.job_id)
    payload = job_resp.model_dump(mode="json")

    if format == "csv":
        csv_bytes = _build_replay_csv(payload)
        return StreamingResponse(
            io.BytesIO(csv_bytes),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{safe_name}.csv"'},
        )

    json_bytes = json.dumps(payload, indent=2, default=str).encode("utf-8")
    return StreamingResponse(
        io.BytesIO(json_bytes),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.json"'},
    )


def _normalize_demand_train_response(
    raw: Any,
    *,
    tenant_id: str,
    source_name: str,
    preset_id: Optional[str],
) -> DemandTrainResponse:
    """Normalize train_demand_from_csv_bytes output into DemandTrainResponse."""
    if hasattr(raw, "model_dump"):
        data: Dict[str, Any] = raw.model_dump()
    elif isinstance(raw, dict):
        data = dict(raw)
    else:
        raise ValueError("Unexpected response format from demand trainer.")

    metrics_dict: Dict[str, DemandBaselineMetrics] = {}
    baselines: List[DemandBaselineMetrics] = []
    raw_metrics = data.get("metrics")
    if isinstance(raw_metrics, dict):
        for name, entry in raw_metrics.items():
            if isinstance(entry, dict):
                payload = dict(entry)
                payload.setdefault("model_name", str(name))
                model_obj = DemandBaselineMetrics.model_validate(payload)
                metrics_dict[str(name)] = model_obj
                baselines.append(model_obj)

    top_features: List[DemandFeatureDriver] = []
    raw_features = data.get("top_features")
    if isinstance(raw_features, list):
        for entry in raw_features:
            if isinstance(entry, dict):
                payload = dict(entry)
                payload.setdefault("name", str(payload.get("feature") or "unknown"))
                payload.setdefault("label", str(payload["name"]))
                if "importance_pct" not in payload and "importance" in payload:
                    payload["importance_pct"] = float(payload["importance"])
                top_features.append(DemandFeatureDriver.model_validate(payload))

    return DemandTrainResponse(
        status=str(data.get("status") or "trained"),
        tenant_id=str(data.get("tenant_id") or tenant_id),
        source_name=str(data.get("source_name") or source_name),
        preset_id=preset_id,
        rows_used=int(data.get("rows_used", data.get("rows_loaded", 0)) or 0),
        buckets_built=int(data.get("buckets_built", 0) or 0),
        train_ms=float(data.get("train_ms", 0.0) or 0.0),
        onnx_size_kb=float(data.get("onnx_size_kb", 0.0) or 0.0),
        model_name=str(data.get("model_name") or "lightgbm-tweedie-p90-onnx"),
        metrics=metrics_dict,
        baselines=baselines,
        top_features=top_features,
        hawkes_mle_summary=(
            dict(data["hawkes_mle_summary"])
            if isinstance(data.get("hawkes_mle_summary"), dict)
            else {}
        ),
        notes=[str(n) for n in (data.get("notes") or [])],
        cost_per_order_inr=str(
            data.get("cost_per_order_inr") or "₹0.006–₹0.033/order (ML + server)"
        ),
    )


@router.post("/train-demand", response_model=DemandTrainResponse)
async def train_demand_model(
    file: Optional[UploadFile] = File(default=None),
    preset_id: Optional[str] = Form(default=None),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> DemandTrainResponse:
    """Train the CPU-only LightGBM+ONNX demand model from CSV upload or preset_id."""
    cleaned_preset = preset_id.strip() if isinstance(preset_id, str) and preset_id.strip() else None

    raw_bytes: bytes
    source_name: str
    resolved_preset_id: Optional[str] = None
    if file is not None and (file.filename or ""):
        source_name = file.filename or "demand_upload.csv"
        raw_bytes = await file.read()
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="Uploaded CSV file is empty.")
        if len(raw_bytes) > _MAX_UPLOAD_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f"Uploaded file exceeds {_MAX_UPLOAD_BYTES // (1024 * 1024)} MiB limit.",
            )
    elif file is not None:
        raw_bytes = await file.read()
        if raw_bytes:
            if len(raw_bytes) > _MAX_UPLOAD_BYTES:
                raise HTTPException(
                    status_code=413,
                    detail=f"Uploaded file exceeds {_MAX_UPLOAD_BYTES // (1024 * 1024)} MiB limit.",
                )
            source_name = "demand_upload.csv"
        elif cleaned_preset is not None:
            try:
                raw_bytes, source_name = load_preset_bytes(cleaned_preset)
            except FileNotFoundError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            resolved_preset_id = cleaned_preset
        else:
            raise HTTPException(
                status_code=400,
                detail="Provide either a non-empty CSV file upload or a valid preset_id.",
            )
    elif cleaned_preset is not None:
        try:
            raw_bytes, source_name = load_preset_bytes(cleaned_preset)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        resolved_preset_id = cleaned_preset
    else:
        raise HTTPException(
            status_code=400,
            detail="Provide either a CSV file upload or preset_id form field.",
        )

    try:
        from engine.demand.train_demand_lgbm import train_demand_from_csv_bytes
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Demand ML training engine is unavailable: {exc}",
        ) from exc

    try:
        async with _TRAIN_DEMAND_LOCK:
            result = await asyncio.to_thread(
                train_demand_from_csv_bytes,
                raw_bytes,
                source_name=source_name,
                tenant_id=tenant_ctx.tenant_id,
            )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        gc.collect()

    try:
        from api.routes.ops import reset_demand_model_cache

        reset_demand_model_cache()
    except Exception:
        pass

    return _normalize_demand_train_response(
        result,
        tenant_id=tenant_ctx.tenant_id,
        source_name=source_name,
        preset_id=resolved_preset_id,
    )
