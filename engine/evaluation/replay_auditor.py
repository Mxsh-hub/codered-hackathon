"""BYO-CSV/Parquet counterfactual identical-stream replay auditor (Baseline vs. Rapid Flow)."""

from __future__ import annotations

import hashlib
import io
import json
import logging
import math
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Final, List, Literal, Optional, Sequence, Tuple

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field

from engine.core.pulse_engine import PulseCoreEngine
from engine.evaluation.kpi import SimulationKPIs, compute_kpis
from engine.evaluation.unit_economics import (
    CfoAssumptions,
    CfoPnlReport,
    compute_cfo_pnl_from_breakdowns,
)
from engine.shared.config import settings
from engine.shared.contracts import (
    ActiveObstacle,
    ObstacleType,
    OrderEvent,
    OrderStatus,
    RiderStatus,
    RuntimeMode,
)
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    CLUSTER_CENTER_LAT,
    CLUSTER_CENTER_LON,
    euclidean_km,
    latlng_to_cell,
    latlon_to_local_km,
    local_km_to_latlon,
)
from engine.simulator.baseline import BaselinePolicy
from engine.simulator.twin import ScenarioConfig, SimPyWorldTwin

logger = logging.getLogger(__name__)

SAMPLE_REPLAYS_DIR: Final[Path] = Path(__file__).resolve().parent.parent.parent / "data" / "sample_replays"
MAX_CONCURRENT_REPLAYS_PER_TENANT: Final[int] = 2
_MAX_COMPACT_SUMMARY_BYTES: Final[int] = 2048
_STOCKOUT_PHANTOM_WARN_RATIO: Final[float] = 0.25
_DEFAULT_PILOT_CTA: Final[Dict[str, str]] = {
    "label": "Upgrade to Live Pilot",
    "target": "/ops",
}

ReplayJobStatus = Literal["pending", "running", "completed", "failed"]


class ReplayPresetInfo(BaseModel):
    """Metadata descriptor for a bundled anonymized 24h replay CSV preset."""

    model_config = ConfigDict(from_attributes=True)

    preset_id: str
    title: str
    description: str
    filename: str
    row_count: int = 0
    rain_window_label: str = "None"
    duration_hours: float = 24.0


class ReplayValidationError(ValueError):
    """Raised when an uploaded CSV/Parquet replay fails schema or content validation."""


class ReplayQuotaExceededError(RuntimeError):
    """Raised when a tenant exceeds the concurrent active replay job quota."""


class ReplaySlaComparison(BaseModel):
    """Side-by-side identical-clock SLA metrics (no shifted-promise bias)."""

    model_config = ConfigDict(from_attributes=True)

    baseline_strict_10min_pct: float = 0.0
    rapid_flow_strict_10min_pct: float = 0.0
    strict_10min_delta_pp: float = 0.0
    baseline_rain_14min_pct: float = 0.0
    rapid_flow_rain_14min_pct: float = 0.0
    rain_14min_delta_pp: float = 0.0
    baseline_all_14min_pct: float = 0.0
    rapid_flow_all_14min_pct: float = 0.0
    rain_order_count: int = 0
    rapid_flow_flex_nudged_count: int = 0
    baseline_flex_nudged_count: int = 0
    fairness_note: str = (
        "Both Baseline and Rapid Flow are graded on identical clocks: strict <=10.0 min "
        "and identical <=14.0 min during rain windows. flex_nudged_count is reported separately."
    )


class ReplayJobRecord(BaseModel):
    """Full status and counterfactual audit result for a replay job."""

    model_config = ConfigDict(from_attributes=True)

    job_id: str
    tenant_id: str = "default"
    preset_id: Optional[str] = None
    source_type: Literal["preset", "upload"] = "upload"
    source_name: str
    provenance: Literal["synthetic_benchmark", "uploaded_replay", "live"] = "uploaded_replay"
    status: ReplayJobStatus = "pending"
    progress_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    created_at_utc: str
    completed_at_utc: Optional[str] = None
    orders_loaded: int = 0
    duration_min: float = 0.0
    rain_windows: List[Tuple[float, float]] = Field(default_factory=list)
    input_sha256: Optional[str] = None
    stream_sha256: Optional[str] = None
    artifact_uri: Optional[str] = None
    actuals_summary: Optional[Dict[str, Any]] = None
    baseline_kpis: Optional[Dict[str, Any]] = None
    rapid_flow_kpis: Optional[Dict[str, Any]] = None
    sla_comparison: Optional[ReplaySlaComparison] = None
    unit_economics: Optional[CfoPnlReport] = None
    elapsed_sec: float = 0.0
    error: Optional[str] = None
    warnings: List[str] = Field(default_factory=list)


_PRESET_SPECS: Final[Dict[str, Dict[str, str]]] = {
    "monsoon_peak_bengaluru": {
        "title": "Monsoon Peak Bengaluru (24h Anonymized)",
        "description": (
            "Anonymized 24-hour South-East Bengaluru order stream with evening surge, "
            "90-minute monsoon rainfall window (18:30-20:00), and DS-1 stockout stress."
        ),
        "filename": "monsoon_peak_bengaluru.csv",
        "rain_window_label": "18:30-20:00 (90 min)",
    },
    "normal_weekday_bengaluru": {
        "title": "Normal Weekday Bengaluru (24h Anonymized)",
        "description": (
            "Anonymized 24-hour dry-weather weekday order stream covering morning essentials, "
            "lunch lift, and evening dinner peak across 5 dark stores."
        ),
        "filename": "normal_weekday_bengaluru.csv",
        "rain_window_label": "Dry (0 min)",
    },
}


def _utc_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).isoformat()


def _parse_bool(value: Any, default: bool = False) -> bool:
    """Convert common CSV boolean encodings safely."""
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return default
    if isinstance(value, bool):
        return value
    s = str(value).strip().lower()
    if s in ("1", "true", "yes", "y", "t"):
        return True
    if s in ("0", "false", "no", "n", "f", ""):
        return False
    return default


def _coerce_order_id(raw: Any, fallback_idx: int) -> int:
    """Map numeric or anonymized string order IDs deterministically to positive ints."""
    if raw is None or (isinstance(raw, float) and math.isnan(raw)):
        return fallback_idx
    if isinstance(raw, (int,)):
        return max(1, int(raw))
    text = str(raw).strip()
    if text.isdigit():
        return max(1, int(text))
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:8]
    return max(1, int(digest, 16) % 1_000_000_000)


def _parse_sku_list(raw: Any) -> List[str]:
    """Parse semicolon- or comma-separated SKU IDs with sensible default."""
    if raw is None or (isinstance(raw, float) and math.isnan(raw)):
        return ["sku-milk", "sku-bread"]
    text = str(raw).strip()
    if not text:
        return ["sku-milk", "sku-bread"]
    sep = ";" if ";" in text else ","
    skus = [tok.strip() for tok in text.split(sep) if tok.strip()]
    return skus if skus else ["sku-milk", "sku-bread"]


def _parse_dataframe_from_bytes(content: bytes, filename: str) -> pd.DataFrame:
    """Decode CSV or Parquet upload bytes into a pandas DataFrame."""
    if not content:
        raise ReplayValidationError("Uploaded file is empty.")
    ext = Path(filename or "").suffix.lower()
    try:
        if ext == ".parquet":
            return pd.read_parquet(io.BytesIO(content))
        if ext in (".csv", ".txt", ""):
            return pd.read_csv(io.BytesIO(content))
        raise ReplayValidationError(
            f"Unsupported file format '{ext}'. Upload a .csv or .parquet file."
        )
    except ReplayValidationError:
        raise
    except Exception as exc:
        raise ReplayValidationError(f"Failed to parse '{filename}': {exc}") from exc


def _resolve_placed_minutes(df: pd.DataFrame) -> Tuple[pd.Series, List[str]]:
    """Extract numeric placed_min series from placed_min or timestamp column."""
    warnings: List[str] = []
    cols_lower = {c.lower().strip(): c for c in df.columns}
    if "placed_min" in cols_lower:
        col = cols_lower["placed_min"]
        vals = pd.to_numeric(df[col], errors="coerce")
        if vals.isna().any():
            raise ReplayValidationError(
                f"Column '{col}' contains non-numeric or missing values."
            )
        min_v = float(vals.min())
        if min_v < 0.0:
            warnings.append(f"Shifted negative placed_min values by {-min_v:.2f} min.")
            vals = vals - min_v
        return vals.astype(float), warnings

    for ts_alias in ("timestamp", "placed_at", "order_time", "created_at"):
        if ts_alias in cols_lower:
            col = cols_lower[ts_alias]
            parsed = pd.to_datetime(df[col], errors="coerce")
            if parsed.isna().any():
                raise ReplayValidationError(
                    f"Column '{col}' contains unparseable timestamps."
                )
            t0 = parsed.min()
            mins = (parsed - t0).dt.total_seconds() / 60.0
            warnings.append(f"Derived placed_min relative to earliest timestamp in '{col}'.")
            return mins.astype(float), warnings

    raise ReplayValidationError(
        "Missing time column: include 'placed_min' (numeric minutes) or 'timestamp'."
    )


def _merge_flag_windows(
    times: Sequence[float],
    flags: Sequence[bool],
    *,
    pad_min: float = 5.0,
) -> List[Tuple[float, float]]:
    """Merge flagged order timestamps into contiguous [start_min, end_min] windows."""
    active = sorted(t for t, f in zip(times, flags) if f)
    if not active:
        return []
    windows: List[Tuple[float, float]] = []
    start = max(0.0, active[0] - pad_min)
    end = active[0] + pad_min
    for t in active[1:]:
        if t <= end + 20.0:
            end = max(end, t + pad_min)
        else:
            windows.append((round(start, 2), round(end, 2)))
            start = max(0.0, t - pad_min)
            end = t + pad_min
    windows.append((round(start, 2), round(end, 2)))
    return windows


def compute_actuals_summary(df: pd.DataFrame) -> Optional[Dict[str, Any]]:
    """Summarize optional actual_delivery_min and actual_status columns if present."""
    if df is None or df.empty:
        return None
    cols_lower = {str(c).lower().strip(): str(c) for c in df.columns}
    has_delivery = "actual_delivery_min" in cols_lower
    has_status = "actual_status" in cols_lower
    if not has_delivery and not has_status:
        return None

    summary: Dict[str, Any] = {}
    if has_delivery:
        raw_vals = df[cols_lower["actual_delivery_min"]]
        numeric = pd.to_numeric(raw_vals, errors="coerce")
        finite = numeric[numeric.notna() & numeric.map(math.isfinite)]
        out_of_range_mask = (finite < 0.0) | (finite > 120.0)
        out_of_range_count = int(out_of_range_mask.sum())
        valid = finite[~out_of_range_mask]
        summary["sample_count"] = int(len(valid))
        summary["out_of_range_count"] = out_of_range_count
        if not valid.empty:
            summary["mean_delivery_min"] = round(float(valid.mean()), 2)
            summary["p50_delivery_min"] = round(float(valid.quantile(0.50)), 2)
            summary["p90_delivery_min"] = round(float(valid.quantile(0.90)), 2)
            summary["p95_delivery_min"] = round(float(valid.quantile(0.95)), 2)
            summary["strict_10min_pct"] = round(float((valid <= 10.0).mean() * 100.0), 2)
            summary["within_14min_pct"] = round(float((valid <= 14.0).mean() * 100.0), 2)

    if has_status:
        status_counts: Dict[str, int] = {}
        for val in df[cols_lower["actual_status"]].dropna().tolist():
            key = str(val).strip().lower()
            if key:
                status_counts[key] = status_counts.get(key, 0) + 1
        summary["status_counts"] = status_counts
        summary["status_row_count"] = int(sum(status_counts.values()))

    return summary


def _parse_replay_orders_impl(
    df: pd.DataFrame,
    *,
    max_orders: int = 10_000,
) -> Tuple[
    List[OrderEvent],
    List[ActiveObstacle],
    List[Tuple[float, float]],
    List[str],
    Optional[Dict[str, Any]],
]:
    """Validate and convert an uploaded CSV/Parquet DataFrame into replay orders, obstacles, and actuals."""
    if df is None or df.empty:
        raise ReplayValidationError("Replay dataset contains zero rows.")
    if len(df) > max_orders:
        raise ReplayValidationError(
            f"Replay dataset has {len(df)} rows; maximum supported per upload is {max_orders}."
        )

    cols_lower = {str(c).lower().strip(): str(c) for c in df.columns}
    has_latlon = "lat" in cols_lower and "lon" in cols_lower
    has_drop_latlon = "drop_lat" in cols_lower and "drop_lon" in cols_lower
    has_local = "x_km" in cols_lower and "z_km" in cols_lower
    if not has_latlon and not has_drop_latlon and not has_local:
        raise ReplayValidationError(
            "Missing coordinate columns: provide ('lat', 'lon'), ('drop_lat', 'drop_lon'), or ('x_km', 'z_km')."
        )

    lat_col = cols_lower["lat"] if has_latlon else (cols_lower["drop_lat"] if has_drop_latlon else None)
    lon_col = cols_lower["lon"] if has_latlon else (cols_lower["drop_lon"] if has_drop_latlon else None)
    has_store_latlon = "store_lat" in cols_lower and "store_lon" in cols_lower
    item_col = (
        cols_lower["item_count"]
        if "item_count" in cols_lower
        else (cols_lower["sku_count"] if "sku_count" in cols_lower else None)
    )

    placed_series, warnings = _resolve_placed_minutes(df)

    orders: List[OrderEvent] = []
    rain_flags: List[bool] = []
    rain_times: List[float] = []
    stockout_flags: List[bool] = []
    stockout_times: List[float] = []

    stores_meta = list(BENGALURU_DARK_STORES)
    seen_ids: set[int] = set()
    duplicate_oid_count = 0
    clamped_drop_count = 0
    store_outside_count = 0
    non_positive_basket_count = 0

    for idx, row in enumerate(df.to_dict(orient="records"), start=1):
        placed_min = float(placed_series.iloc[idx - 1])
        if lat_col is not None and lon_col is not None:
            raw_lat = row[lat_col]
            raw_lon = row[lon_col]
            try:
                lat = float(raw_lat)
                lon = float(raw_lon)
            except (TypeError, ValueError) as exc:
                raise ReplayValidationError(
                    f"Row {idx} has invalid lat/lon ({raw_lat}, {raw_lon})."
                ) from exc
            if (
                math.isnan(lat)
                or math.isnan(lon)
                or math.isinf(lat)
                or math.isinf(lon)
                or abs(lat) > 90.0
                or abs(lon) > 180.0
            ):
                raise ReplayValidationError(f"Row {idx} has invalid lat/lon ({lat}, {lon}).")
            x_km, z_km = latlon_to_local_km(lat, lon)
            # Clamp far-outside coordinates onto the 5-store Bengaluru operating box for fair simulation
            if abs(x_km) > 3.5 or abs(z_km) > 3.5:
                x_km = max(-2.8, min(2.8, x_km))
                z_km = max(-2.8, min(2.8, z_km))
                lat, lon = local_km_to_latlon(x_km, z_km)
                clamped_drop_count += 1
        else:
            raw_x = row[cols_lower["x_km"]]
            raw_z = row[cols_lower["z_km"]]
            try:
                x_km = float(raw_x)
                z_km = float(raw_z)
            except (TypeError, ValueError) as exc:
                raise ReplayValidationError(
                    f"Row {idx} has invalid x_km/z_km ({raw_x}, {raw_z})."
                ) from exc
            if math.isnan(x_km) or math.isnan(z_km) or math.isinf(x_km) or math.isinf(z_km):
                raise ReplayValidationError(f"Row {idx} has NaN x_km/z_km.")
            if abs(x_km) > 2.8 or abs(z_km) > 2.8:
                x_km = max(-2.8, min(2.8, x_km))
                z_km = max(-2.8, min(2.8, z_km))
                clamped_drop_count += 1
            lat, lon = local_km_to_latlon(x_km, z_km)

        raw_oid = row[cols_lower["order_id"]] if "order_id" in cols_lower else idx
        oid = _coerce_order_id(raw_oid, idx)
        if oid in seen_ids:
            duplicate_oid_count += 1
            while oid in seen_ids:
                oid += 1
        seen_ids.add(oid)

        ref_x, ref_z = x_km, z_km
        if has_store_latlon:
            raw_slat = row[cols_lower["store_lat"]]
            raw_slon = row[cols_lower["store_lon"]]
            if pd.notna(raw_slat) and pd.notna(raw_slon):
                try:
                    s_lat = float(raw_slat)
                    s_lon = float(raw_slon)
                    if (
                        math.isnan(s_lat)
                        or math.isnan(s_lon)
                        or math.isinf(s_lat)
                        or math.isinf(s_lon)
                        or abs(s_lat) > 90.0
                        or abs(s_lon) > 180.0
                    ):
                        store_outside_count += 1
                    else:
                        sx_km, sz_km = latlon_to_local_km(s_lat, s_lon)
                        if abs(sx_km) > 3.5 or abs(sz_km) > 3.5:
                            store_outside_count += 1
                        ref_x, ref_z = sx_km, sz_km
                except (TypeError, ValueError):
                    store_outside_count += 1

        nearest_store = min(
            stores_meta, key=lambda s: euclidean_km(s.x_km, s.z_km, ref_x, ref_z)
        )
        item_count = (
            max(1, int(float(row[item_col])))
            if item_col is not None and pd.notna(row[item_col])
            else 3
        )
        if "basket_value_inr" in cols_lower and pd.notna(row[cols_lower["basket_value_inr"]]):
            raw_basket = float(row[cols_lower["basket_value_inr"]])
            if math.isnan(raw_basket):
                basket_val = 350.0
            elif raw_basket <= 0.0:
                non_positive_basket_count += 1
                basket_val = 1.0
            else:
                basket_val = raw_basket
        else:
            basket_val = 350.0
        basket_wt = (
            max(0.1, float(row[cols_lower["basket_weight_kg"]]))
            if "basket_weight_kg" in cols_lower and pd.notna(row[cols_lower["basket_weight_kg"]])
            else 1.5
        )
        is_gated = _parse_bool(row.get(cols_lower["is_gated_society"]) if "is_gated_society" in cols_lower else False)
        accepts_sub = _parse_bool(
            row.get(cols_lower["accepts_substitution"]) if "accepts_substitution" in cols_lower else True,
            default=True,
        )
        accepts_nudge = _parse_bool(
            row.get(cols_lower["accepts_flex_nudge"]) if "accepts_flex_nudge" in cols_lower else True,
            default=True,
        )
        promised = (
            max(5.0, float(row[cols_lower["promised_sla_min"]]))
            if "promised_sla_min" in cols_lower and pd.notna(row[cols_lower["promised_sla_min"]])
            else 10.0
        )
        skus = (
            _parse_sku_list(row[cols_lower["sku_ids"]])
            if "sku_ids" in cols_lower
            else ["sku-milk", "sku-bread"]
        )
        is_rain = _parse_bool(row.get(cols_lower["is_rain"]) if "is_rain" in cols_lower else False)
        is_stockout = _parse_bool(row.get(cols_lower["is_stockout"]) if "is_stockout" in cols_lower else False)

        rain_times.append(placed_min)
        rain_flags.append(is_rain)
        stockout_times.append(placed_min)
        stockout_flags.append(is_stockout)

        base_pick = max(1.05, min(3.1, 0.72 + item_count * 0.16))
        handover = 1.2 if is_gated else 0.55

        orders.append(
            OrderEvent(
                order_id=oid,
                placed_min=round(placed_min, 4),
                x_km=round(x_km, 5),
                z_km=round(z_km, 5),
                lat=round(lat, 6),
                lon=round(lon, 6),
                h3_cell=latlng_to_cell(lat, lon),
                nearest_store_id=nearest_store.store_id,
                item_count=item_count,
                basket_value_inr=round(basket_val, 2),
                basket_weight_kg=round(basket_wt, 2),
                base_pick_min=round(base_pick, 3),
                is_gated_society=is_gated,
                handover_min=round(handover, 3),
                sku_ids=skus,
                accepts_substitution=accepts_sub,
                accepts_flex_nudge=accepts_nudge,
                promised_sla_min=round(promised, 2),
            )
        )

    orders.sort(key=lambda o: (o.placed_min, o.order_id))

    if duplicate_oid_count > 0:
        warnings.append(f"Disambiguated {duplicate_oid_count} duplicate order_id value(s).")
    if clamped_drop_count > 0:
        warnings.append(
            f"Clamped {clamped_drop_count} out-of-bounds drop coordinate(s) to the Bengaluru operating box."
        )
    if store_outside_count > 0:
        warnings.append(
            f"{store_outside_count} row(s) had store_lat/store_lon outside the cluster box; mapped to nearest store."
        )
    if non_positive_basket_count > 0:
        warnings.append(
            f"Clamped {non_positive_basket_count} zero/negative basket_value_inr row(s) to 1.0 INR."
        )
    if stockout_flags:
        stockout_ratio = sum(stockout_flags) / len(stockout_flags)
        if stockout_ratio > _STOCKOUT_PHANTOM_WARN_RATIO:
            warnings.append(
                f"High stockout ratio ({stockout_ratio * 100:.1f}%): possible phantom-inventory or WMS sync lag."
            )

    actuals_summary = compute_actuals_summary(df)
    if actuals_summary is not None and actuals_summary.get("out_of_range_count", 0) > 0:
        warnings.append(
            f"Ignored {actuals_summary['out_of_range_count']} out-of-range actual_delivery_min value(s) (< 0 or > 120 min)."
        )

    rain_windows = _merge_flag_windows(rain_times, rain_flags, pad_min=3.0)
    stockout_windows = _merge_flag_windows(stockout_times, stockout_flags, pad_min=3.0)
    obstacles: List[ActiveObstacle] = []
    for i, (s_min, e_min) in enumerate(rain_windows):
        obstacles.append(
            ActiveObstacle(
                obstacle_id=f"replay-rain-{i}",
                obstacle_type=ObstacleType.WEATHER_STORM,
                start_min=s_min,
                end_min=e_min,
                active=True,
                created_by="replay_auditor",
                params={
                    "center_lat": CLUSTER_CENTER_LAT,
                    "center_lon": CLUSTER_CENTER_LON,
                    "radius_km": 6.5,
                    "intensity_mm_hr": 20.0,
                    "speed_cap_kmh": 16.0,
                    "demand_multiplier": 1.0,
                },
            )
        )
    for i, (s_min, e_min) in enumerate(stockout_windows):
        obstacles.append(
            ActiveObstacle(
                obstacle_id=f"replay-stockout-{i}",
                obstacle_type=ObstacleType.SKU_STOCKOUT,
                start_min=s_min,
                end_min=e_min,
                active=True,
                created_by="replay_auditor",
                params={
                    "store_ids": [0],
                    "scope": "top_a_skus",
                    "depletion_pct": 35.0,
                    "sku_ids": ["sku-milk"],
                },
            )
        )

    return orders, obstacles, rain_windows, warnings, actuals_summary


def parse_replay_orders_with_actuals(
    df: pd.DataFrame,
    *,
    max_orders: int = 10_000,
) -> Tuple[
    List[OrderEvent],
    List[ActiveObstacle],
    List[Tuple[float, float]],
    List[str],
    Optional[Dict[str, Any]],
]:
    """Validate and convert an uploaded replay DataFrame, also returning actuals_summary."""
    return _parse_replay_orders_impl(df, max_orders=max_orders)


def parse_replay_orders(
    df: pd.DataFrame,
    *,
    max_orders: int = 10_000,
) -> Tuple[List[OrderEvent], List[ActiveObstacle], List[Tuple[float, float]], List[str]]:
    """Validate and convert an uploaded CSV/Parquet DataFrame into replay orders & obstacles."""
    orders, obstacles, rain_windows, warnings, _ = _parse_replay_orders_impl(
        df, max_orders=max_orders
    )
    return orders, obstacles, rain_windows, warnings


class _ReplayWorldTwin(SimPyWorldTwin):
    """SimPyWorldTwin subclass that strictly replays an uploaded order stream."""

    def __init__(self, replay_orders: Sequence[OrderEvent], *args: Any, **kwargs: Any) -> None:
        """Initialize twin and preload identical deep-copied replay orders."""
        super().__init__(*args, **kwargs)
        self._pending_arrivals = [o.model_copy(deep=True) for o in replay_orders]
        self._pending_arrivals.sort(key=lambda o: (o.placed_min, o.order_id))

    def _generate_minute_orders(self, minute: int) -> None:
        """Disable synthetic NHPP arrivals during counterfactual log replay."""
        _ = minute


def _compute_identical_clock_sla(
    completed_orders: Sequence[OrderEvent],
    rain_windows: Sequence[Tuple[float, float]],
) -> Tuple[float, float, float, int]:
    """Return (strict_10_pct, rain_14_pct, all_14_pct, rain_order_count) on identical clocks."""
    if not completed_orders:
        return (100.0, 100.0, 100.0, 0)
    strict_10 = 0
    all_14 = 0
    rain_total = 0
    rain_14 = 0
    for order in completed_orders:
        placed = float(order.placed_min)
        delivered = float(order.delivered_min) if order.delivered_min is not None else placed
        dur = max(0.0, delivered - placed)
        if dur <= 10.0:
            strict_10 += 1
        if dur <= 14.0:
            all_14 += 1
        if any(s <= placed < e for s, e in rain_windows):
            rain_total += 1
            if dur <= 14.0:
                rain_14 += 1
    n = len(completed_orders)
    return (
        round((strict_10 / n) * 100.0, 2),
        round((rain_14 / rain_total) * 100.0, 2) if rain_total > 0 else 100.0,
        round((all_14 / n) * 100.0, 2),
        rain_total,
    )


def _step_replay_twin(
    twin: _ReplayWorldTwin,
    policy: Any,
    *,
    duration_min: float,
    drain_min: float = 20.0,
    progress_cb: Optional[Any] = None,
) -> SimulationKPIs:
    """Run a replay twin through all uploaded orders with idle-gap fast forwarding."""
    end_limit = duration_min + drain_min
    while twin.sim_min + 1e-6 < end_limit:
        if not twin._pending_arrivals and not twin.active_orders:
            break
        # Fast-forward empty idle gaps so a 24h replay completes in seconds
        if not twin.active_orders and twin._pending_arrivals:
            next_placed = twin._pending_arrivals[0].placed_min
            if next_placed - twin.sim_min > 2.0:
                jump_to = max(twin.sim_min, next_placed - 0.5)
                has_busy_rider = any(
                    r.status not in (RiderStatus.IDLE, RiderStatus.OFF_SHIFT)
                    for r in twin.riders
                )
                if not has_busy_rider:
                    twin.sim_min = jump_to
                    twin.env.run(until=jump_to)
                    twin._last_minute_stepped = int(math.floor(jump_to))
        twin.step_tick(policy)
        if progress_cb is not None:
            progress_cb(min(1.0, twin.sim_min / max(1.0, duration_min)))
    return compute_kpis(twin)


def run_counterfactual_replay_sync(
    orders: Sequence[OrderEvent],
    obstacles: Sequence[ActiveObstacle],
    rain_windows: Sequence[Tuple[float, float]],
    *,
    seed: int = 2026,
    max_duration_min: Optional[float] = None,
    drain_min: float = 20.0,
    assumptions: Optional[CfoAssumptions] = None,
    progress_cb: Optional[Any] = None,
) -> Dict[str, Any]:
    """Execute identical-stream Baseline vs. Rapid Flow replay synchronously."""
    t0 = time.perf_counter()
    if not orders:
        raise ReplayValidationError("No orders supplied for replay.")

    if max_duration_min is not None and max_duration_min > 0:
        eff_orders = [o for o in orders if o.placed_min <= max_duration_min]
        if not eff_orders:
            eff_orders = list(orders)
        duration_min = max(float(max_duration_min), max(o.placed_min for o in eff_orders) + 1.0)
    else:
        eff_orders = list(orders)
        duration_min = max(30.0, max(o.placed_min for o in eff_orders) + 1.0)

    end_cover_min = math.ceil(duration_min + drain_min + 30.0)
    # Size identical overlapping shifts to the uploaded stream's peak hourly rate
    # so orders arriving after minute 960 (e.g. evening monsoon) always have riders on shift
    # without spawning 138 idle riders on smaller CSV uploads.
    if len(eff_orders) >= 2:
        placed_sorted = sorted(o.placed_min for o in eff_orders)
        peak_oph = 1
        left = 0
        for right, t_r in enumerate(placed_sorted):
            while t_r - placed_sorted[left] > 60.0:
                left += 1
            peak_oph = max(peak_oph, right - left + 1)
    else:
        peak_oph = 1
    riders_per_shift = max(6, min(48, math.ceil(peak_oph / 3.8)))
    shift_len_min = 480.0
    fleet_shifts: List[Dict[str, Any]] = []
    shift_start = 0.0
    shift_id = 1
    while shift_start < end_cover_min:
        shift_end = min(end_cover_min, shift_start + shift_len_min + 30.0)
        fleet_shifts.append(
            {
                "shift_id": shift_id,
                "count": riders_per_shift,
                "start_min": shift_start,
                "end_min": max(shift_start + 60.0, shift_end),
            }
        )
        shift_start += shift_len_min
        shift_id += 1

    scenario = ScenarioConfig(
        scenario_id="REPLAY-CUSTOM",
        name="BYO Counterfactual Replay",
        seed=seed,
        duration_min=duration_min,
        start_hour=0,
        tick_sec=30,
        obstacles=[o.model_copy(deep=True) for o in obstacles],
        fleet_shifts=fleet_shifts,
    )

    canonical_stream = "".join(
        f"{o.order_id}:{o.placed_min}:{o.x_km}:{o.z_km}|" for o in eff_orders
    )
    stream_sha = hashlib.sha256(canonical_stream.encode("utf-8")).hexdigest()

    baseline_policy = BaselinePolicy(detour_factor=scenario.road_detour_factor)
    base_twin = _ReplayWorldTwin(
        eff_orders,
        scenario=scenario,
        seed=seed,
        session_id="replay-baseline",
        runtime_mode=RuntimeMode.SIMULATION,
        policy=baseline_policy,
        record_safety_ticks=False,
    )
    base_kpis = _step_replay_twin(
        base_twin,
        baseline_policy,
        duration_min=duration_min,
        drain_min=drain_min,
        progress_cb=(lambda p: progress_cb(p * 50.0)) if progress_cb else None,
    )

    pulse_engine = PulseCoreEngine()
    rf_twin = _ReplayWorldTwin(
        eff_orders,
        scenario=scenario,
        seed=seed,
        session_id="replay-rapid-flow",
        runtime_mode=RuntimeMode.SIMULATION,
        policy=pulse_engine,
        record_safety_ticks=False,
    )
    rf_kpis = _step_replay_twin(
        rf_twin,
        pulse_engine,
        duration_min=duration_min,
        drain_min=drain_min,
        progress_cb=(lambda p: progress_cb(50.0 + p * 50.0)) if progress_cb else None,
    )

    b_10, b_r14, b_a14, rain_cnt = _compute_identical_clock_sla(
        base_twin.completed_orders, rain_windows
    )
    r_10, r_r14, r_a14, _ = _compute_identical_clock_sla(
        rf_twin.completed_orders, rain_windows
    )
    sla_comp = ReplaySlaComparison(
        baseline_strict_10min_pct=b_10,
        rapid_flow_strict_10min_pct=r_10,
        strict_10min_delta_pp=round(r_10 - b_10, 2),
        baseline_rain_14min_pct=b_r14,
        rapid_flow_rain_14min_pct=r_r14,
        rain_14min_delta_pp=round(r_r14 - b_r14, 2),
        baseline_all_14min_pct=b_a14,
        rapid_flow_all_14min_pct=r_a14,
        rain_order_count=rain_cnt,
        rapid_flow_flex_nudged_count=rf_kpis.flex_nudged_count,
        baseline_flex_nudged_count=base_kpis.flex_nudged_count,
    )

    cfo = compute_cfo_pnl_from_breakdowns(
        base_kpis.cost_breakdown,
        rf_kpis.cost_breakdown,
        baseline_sla_pct=b_10,
        rapid_flow_sla_pct=r_10,
        baseline_total_placed=base_kpis.total_placed,
        rapid_flow_total_placed=rf_kpis.total_placed,
        assumptions=assumptions,
        provenance="uploaded_replay",
    )

    return {
        "orders_loaded": len(eff_orders),
        "duration_min": round(duration_min, 2),
        "stream_sha256": stream_sha,
        "baseline_kpis": base_kpis.model_dump(mode="json"),
        "rapid_flow_kpis": rf_kpis.model_dump(mode="json"),
        "sla_comparison": sla_comp,
        "unit_economics": cfo,
        "elapsed_sec": round(time.perf_counter() - t0, 3),
    }


def list_replay_presets() -> List[ReplayPresetInfo]:
    """List bundled anonymized 24h CSV replay presets with live row counts."""
    presets: List[ReplayPresetInfo] = []
    for preset_id, meta in _PRESET_SPECS.items():
        path = SAMPLE_REPLAYS_DIR / meta["filename"]
        row_count = 0
        if path.is_file():
            with path.open("r", encoding="utf-8") as fh:
                row_count = max(0, sum(1 for _ in fh) - 1)
        presets.append(
            ReplayPresetInfo(
                preset_id=preset_id,
                title=meta["title"],
                description=meta["description"],
                filename=meta["filename"],
                row_count=row_count,
                rain_window_label=meta["rain_window_label"],
                duration_hours=24.0,
            )
        )
    return presets


def load_preset_bytes(preset_id: str) -> Tuple[bytes, str]:
    """Read raw CSV bytes and filename for a bundled replay preset."""
    spec = _PRESET_SPECS.get(preset_id)
    if spec is None:
        raise FileNotFoundError(
            f"Unknown replay preset '{preset_id}'. Available: {', '.join(_PRESET_SPECS)}"
        )
    path = SAMPLE_REPLAYS_DIR / spec["filename"]
    if not path.is_file():
        raise FileNotFoundError(f"Preset CSV file missing on disk: {path}")
    return path.read_bytes(), spec["filename"]


def _serialized_utf8_len(payload: Dict[str, Any]) -> int:
    """Return UTF-8 byte length of a JSON-serialized summary dict."""
    return len(json.dumps(payload, ensure_ascii=False).encode("utf-8"))


def build_compact_replay_summary(record: ReplayJobRecord) -> Dict[str, Any]:
    """Build a compact replay audit summary guaranteed strictly under 2048 UTF-8 bytes."""
    preset_id = record.preset_id
    if preset_id is None and record.source_type == "preset":
        preset_id = record.source_name.rsplit(".", 1)[0]

    sla_summary: Dict[str, Any] = {}
    if record.sla_comparison is not None:
        sla = record.sla_comparison
        sla_summary = {
            "baseline_strict_10min_pct": sla.baseline_strict_10min_pct,
            "rapid_flow_strict_10min_pct": sla.rapid_flow_strict_10min_pct,
            "strict_10min_delta_pp": sla.strict_10min_delta_pp,
            "baseline_rain_14min_pct": sla.baseline_rain_14min_pct,
            "rapid_flow_rain_14min_pct": sla.rapid_flow_rain_14min_pct,
            "rain_14min_delta_pp": sla.rain_14min_delta_pp,
            "rain_order_count": sla.rain_order_count,
            "rapid_flow_flex_nudged_count": sla.rapid_flow_flex_nudged_count,
        }

    pnl_summary: Dict[str, Any] = {}
    if record.unit_economics is not None:
        ue = record.unit_economics
        pnl_summary = {
            "currency_code": ue.currency_code,
            "baseline_cost_per_order_inr": ue.baseline_cost_per_order_inr,
            "rapid_flow_cost_per_order_inr": ue.rapid_flow_cost_per_order_inr,
            "total_lift_per_order_inr": ue.total_lift_per_order_inr,
            "monthly_lift_per_store_inr": ue.monthly_lift_per_store_inr,
            "annual_lift_network_inr": ue.annual_lift_network_inr,
            "dead_km_saved_per_store_month": ue.dead_km_saved_per_store_month,
            "co2_kg_saved_per_store_month": ue.co2_kg_saved_per_store_month,
            "co2_kg_saved_network_year": ue.co2_kg_saved_network_year,
            "realized_capture_pct": ue.assumptions.realized_capture_pct,
            "stores_count": ue.assumptions.stores_count,
        }

    warnings: List[str] = [str(w)[:160] for w in record.warnings[:3]]
    summary: Dict[str, Any] = {
        "job_id": record.job_id,
        "tenant_id": record.tenant_id,
        "status": record.status,
        "provenance": record.provenance,
        "source_name": record.source_name,
        "preset_id": preset_id,
        "orders_count": record.orders_loaded,
        "duration_min": record.duration_min,
        "input_sha256": record.input_sha256,
        "stream_sha256": record.stream_sha256,
        "artifact_uri": record.artifact_uri,
        "sla_comparison": sla_summary,
        "pnl_summary": pnl_summary,
        "warnings": warnings,
        "pilot_cta": dict(_DEFAULT_PILOT_CTA),
    }

    while _serialized_utf8_len(summary) >= _MAX_COMPACT_SUMMARY_BYTES and summary["warnings"]:
        summary["warnings"].pop()

    if _serialized_utf8_len(summary) >= _MAX_COMPACT_SUMMARY_BYTES:
        summary["source_name"] = str(summary["source_name"])[:64]
        if summary["artifact_uri"] is not None:
            summary["artifact_uri"] = str(summary["artifact_uri"])[:128]

    while _serialized_utf8_len(summary) >= _MAX_COMPACT_SUMMARY_BYTES and summary["artifact_uri"]:
        summary["artifact_uri"] = None

    if _serialized_utf8_len(summary) >= _MAX_COMPACT_SUMMARY_BYTES:
        summary["source_name"] = str(summary["source_name"])[:24]
        summary["preset_id"] = str(summary["preset_id"])[:24] if summary["preset_id"] else None
        summary["tenant_id"] = str(summary["tenant_id"])[:24]

    return summary


def _write_replay_artifact_parquet(record: ReplayJobRecord) -> Optional[str]:
    """Persist a compact Baseline vs. Rapid Flow comparison Parquet artifact, returning URI or None."""
    try:
        out_path = Path(settings.PARQUET_OUTPUT_DIR) / "replays" / f"{record.job_id}.parquet"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        sla = record.sla_comparison
        ue = record.unit_economics
        rows: List[Dict[str, Any]] = []
        for arm, kpis in (("baseline", record.baseline_kpis or {}), ("rapid_flow", record.rapid_flow_kpis or {})):
            cost_bd = kpis.get("cost_breakdown") if isinstance(kpis.get("cost_breakdown"), dict) else {}
            is_rf = arm == "rapid_flow"
            rows.append(
                {
                    "job_id": record.job_id,
                    "tenant_id": record.tenant_id,
                    "arm": arm,
                    "source_name": record.source_name,
                    "preset_id": record.preset_id,
                    "orders_loaded": record.orders_loaded,
                    "duration_min": record.duration_min,
                    "input_sha256": record.input_sha256,
                    "stream_sha256": record.stream_sha256,
                    "strict_10min_pct": (
                        sla.rapid_flow_strict_10min_pct if is_rf else sla.baseline_strict_10min_pct
                    )
                    if sla is not None
                    else None,
                    "rain_14min_pct": (
                        sla.rapid_flow_rain_14min_pct if is_rf else sla.baseline_rain_14min_pct
                    )
                    if sla is not None
                    else None,
                    "all_14min_pct": (
                        sla.rapid_flow_all_14min_pct if is_rf else sla.baseline_all_14min_pct
                    )
                    if sla is not None
                    else None,
                    "rain_order_count": sla.rain_order_count if sla is not None else 0,
                    "flex_nudged_count": (
                        sla.rapid_flow_flex_nudged_count if is_rf else sla.baseline_flex_nudged_count
                    )
                    if sla is not None
                    else 0,
                    "completed_orders": kpis.get("completed_orders"),
                    "cancelled_orders": kpis.get("cancelled_orders"),
                    "avg_delivery_min": kpis.get("avg_delivery_min"),
                    "p95_delivery_min": kpis.get("p95_delivery_min"),
                    "total_km": cost_bd.get("total_km"),
                    "cost_per_order_inr": (
                        ue.rapid_flow_cost_per_order_inr if is_rf else ue.baseline_cost_per_order_inr
                    )
                    if ue is not None
                    else cost_bd.get("cost_per_order_inr"),
                    "monthly_lift_per_store_inr": ue.monthly_lift_per_store_inr if (is_rf and ue is not None) else 0.0,
                    "co2_kg_saved_per_store_month": (
                        ue.co2_kg_saved_per_store_month if (is_rf and ue is not None) else 0.0
                    ),
                    "currency_code": ue.currency_code if ue is not None else "INR",
                    "created_at_utc": record.created_at_utc,
                    "completed_at_utc": record.completed_at_utc,
                }
            )
        pd.DataFrame(rows).to_parquet(out_path, index=False)
        return out_path.as_posix()
    except Exception as exc:
        logger.warning("Failed to write replay parquet artifact for %s: %s", record.job_id, exc)
        return None


class ReplayJobStore:
    """Thread-safe in-memory registry tracking asynchronous BYO-CSV replay jobs."""

    def __init__(self) -> None:
        """Initialize empty replay job registry with lock and optional persistence callback."""
        self._lock = threading.Lock()
        self._jobs: Dict[str, ReplayJobRecord] = {}
        self._persistence_cb: Optional[Callable[[ReplayJobRecord], None]] = None

    def register_persistence_callback(
        self,
        cb: Optional[Callable[[ReplayJobRecord], None]],
    ) -> None:
        """Register or clear a write-through callback invoked outside lock on lifecycle transitions."""
        with self._lock:
            self._persistence_cb = cb

    def _emit_persist(self, snapshot: ReplayJobRecord) -> None:
        """Safely invoke the registered persistence callback outside the store lock."""
        with self._lock:
            cb = self._persistence_cb
        if cb is None:
            return
        try:
            cb(snapshot)
        except Exception as exc:
            logger.warning("Replay persistence callback failed for %s: %s", snapshot.job_id, exc)

    def _check_tenant_quota_locked(self, tenant_id: str, max_active_per_tenant: int) -> None:
        """Raise ReplayQuotaExceededError if tenant already holds max active jobs (lock held)."""
        active = sum(
            1
            for rec in self._jobs.values()
            if rec.tenant_id == tenant_id and rec.status in ("pending", "running")
        )
        if active >= max_active_per_tenant:
            raise ReplayQuotaExceededError(
                f"Tenant '{tenant_id}' already has {active} active replay job(s) "
                f"(max {max_active_per_tenant})."
            )

    def create_and_start(
        self,
        *,
        content: bytes,
        filename: str,
        source_type: Literal["preset", "upload"] = "upload",
        preset_id: Optional[str] = None,
        tenant_id: str = "default",
        seed: int = 2026,
        max_duration_min: Optional[float] = None,
        assumptions: Optional[CfoAssumptions] = None,
        max_active_per_tenant: int = MAX_CONCURRENT_REPLAYS_PER_TENANT,
    ) -> ReplayJobRecord:
        """Validate uploaded bytes synchronously, enqueue job, and run in background thread."""
        eff_tenant = (tenant_id or "default").strip() or "default"
        eff_max_active = max(1, int(max_active_per_tenant))
        with self._lock:
            self._check_tenant_quota_locked(eff_tenant, eff_max_active)

        input_sha256 = hashlib.sha256(content).hexdigest()
        df = _parse_dataframe_from_bytes(content, filename)
        orders, obstacles, rain_windows, warnings, actuals_summary = parse_replay_orders_with_actuals(df)

        eff_preset_id = preset_id
        if eff_preset_id is None and source_type == "preset":
            eff_preset_id = filename.rsplit(".", 1)[0]

        job_id = f"replay-{uuid.uuid4().hex[:10]}"
        record = ReplayJobRecord(
            job_id=job_id,
            tenant_id=eff_tenant,
            preset_id=eff_preset_id,
            source_type=source_type,
            source_name=filename,
            provenance="uploaded_replay",
            status="pending",
            progress_pct=0.0,
            created_at_utc=_utc_iso(),
            orders_loaded=len(orders),
            duration_min=round(max(o.placed_min for o in orders) + 1.0, 2),
            rain_windows=rain_windows,
            input_sha256=input_sha256,
            actuals_summary=actuals_summary,
            warnings=warnings,
        )
        with self._lock:
            self._check_tenant_quota_locked(eff_tenant, eff_max_active)
            self._jobs[job_id] = record
            created_snapshot = record.model_copy(deep=True)
        self._emit_persist(created_snapshot)

        def _worker() -> None:
            """Execute identical-stream replay and record completion or failure."""
            with self._lock:
                self._jobs[job_id].status = "running"
                self._jobs[job_id].progress_pct = 2.0

            def _on_progress(pct: float) -> None:
                """Update job progress percentage safely."""
                with self._lock:
                    self._jobs[job_id].progress_pct = round(max(2.0, min(99.0, pct)), 1)

            try:
                out = run_counterfactual_replay_sync(
                    orders,
                    obstacles,
                    rain_windows,
                    seed=seed,
                    max_duration_min=max_duration_min,
                    assumptions=assumptions,
                    progress_cb=_on_progress,
                )
                completed_at = _utc_iso()
                with self._lock:
                    artifact_snapshot = self._jobs[job_id].model_copy(deep=True)
                artifact_snapshot.status = "completed"
                artifact_snapshot.progress_pct = 100.0
                artifact_snapshot.completed_at_utc = completed_at
                artifact_snapshot.orders_loaded = out["orders_loaded"]
                artifact_snapshot.duration_min = out["duration_min"]
                artifact_snapshot.stream_sha256 = out["stream_sha256"]
                artifact_snapshot.baseline_kpis = out["baseline_kpis"]
                artifact_snapshot.rapid_flow_kpis = out["rapid_flow_kpis"]
                artifact_snapshot.sla_comparison = out["sla_comparison"]
                artifact_snapshot.unit_economics = out["unit_economics"]
                artifact_snapshot.elapsed_sec = out["elapsed_sec"]
                artifact_uri = _write_replay_artifact_parquet(artifact_snapshot)

                with self._lock:
                    job = self._jobs[job_id]
                    job.status = "completed"
                    job.progress_pct = 100.0
                    job.completed_at_utc = completed_at
                    job.orders_loaded = out["orders_loaded"]
                    job.duration_min = out["duration_min"]
                    job.stream_sha256 = out["stream_sha256"]
                    job.artifact_uri = artifact_uri
                    job.baseline_kpis = out["baseline_kpis"]
                    job.rapid_flow_kpis = out["rapid_flow_kpis"]
                    job.sla_comparison = out["sla_comparison"]
                    job.unit_economics = out["unit_economics"]
                    job.elapsed_sec = out["elapsed_sec"]
                    done_snapshot = job.model_copy(deep=True)
                self._emit_persist(done_snapshot)
            except Exception as exc:
                with self._lock:
                    job = self._jobs[job_id]
                    job.status = "failed"
                    job.completed_at_utc = _utc_iso()
                    job.error = str(exc)
                    fail_snapshot = job.model_copy(deep=True)
                self._emit_persist(fail_snapshot)

        thread = threading.Thread(target=_worker, name=f"replay-{job_id}", daemon=True)
        thread.start()
        return self.get(job_id, tenant_id=eff_tenant)

    def get(self, job_id: str, *, tenant_id: Optional[str] = None) -> ReplayJobRecord:
        """Return a copy of the replay job record scoped to tenant_id, or raise KeyError."""
        with self._lock:
            rec = self._jobs.get(job_id)
            if rec is None or (tenant_id is not None and rec.tenant_id != tenant_id):
                raise KeyError(f"Replay job '{job_id}' not found.")
            return rec.model_copy(deep=True)

    def list_jobs(self, *, tenant_id: Optional[str] = None) -> List[ReplayJobRecord]:
        """Return tracked replay jobs newest-first, optionally scoped to tenant_id."""
        with self._lock:
            return [
                r.model_copy(deep=True)
                for r in sorted(
                    (
                        j
                        for j in self._jobs.values()
                        if tenant_id is None or j.tenant_id == tenant_id
                    ),
                    key=lambda x: x.created_at_utc,
                    reverse=True,
                )
            ]


replay_job_store = ReplayJobStore()

__all__ = [
    "MAX_CONCURRENT_REPLAYS_PER_TENANT",
    "ReplayJobRecord",
    "ReplayJobStatus",
    "ReplayJobStore",
    "ReplayPresetInfo",
    "ReplayQuotaExceededError",
    "ReplaySlaComparison",
    "ReplayValidationError",
    "SAMPLE_REPLAYS_DIR",
    "build_compact_replay_summary",
    "compute_actuals_summary",
    "list_replay_presets",
    "load_preset_bytes",
    "parse_replay_orders",
    "parse_replay_orders_with_actuals",
    "replay_job_store",
    "run_counterfactual_replay_sync",
]
