"""Spatio-temporal feature schema and zero-cost feature builder for demand forecasting."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Mapping, Optional, Tuple

import h3
import numpy as np

DEMAND_FEATURE_NAMES: Tuple[str, ...] = (
    "orders_last_5m",
    "orders_last_15m",
    "orders_last_30m",
    "orders_last_60m",
    "ewma_ratio_15m_vs_60m",
    "same_hour_yesterday",
    "h3_k1_neighbor_orders_15m",
    "dist_to_nearest_store_km",
    "store_relative_rank",
    "hub_norm_ratio_15m",
    "sin_hour",
    "cos_hour",
    "is_weekend",
    "is_payday_window",
    "active_stockout_flag",
    "picker_utilization",
    "is_raining",
    "rain_forecast_next_30m",
    "hawkes_lambda_now",
)

FEATURE_HUMAN_LABELS: Dict[str, str] = {
    "orders_last_5m": "5-min arrival pulse",
    "orders_last_15m": "15-min order velocity",
    "orders_last_30m": "30-min order momentum",
    "orders_last_60m": "60-min rolling baseline",
    "ewma_ratio_15m_vs_60m": "15m vs 60m acceleration",
    "same_hour_yesterday": "Same-hour prior day",
    "h3_k1_neighbor_orders_15m": "H3 k-ring neighbor burst",
    "dist_to_nearest_store_km": "Distance to dark store",
    "store_relative_rank": "Store demand rank",
    "hub_norm_ratio_15m": "Share of hub volume",
    "sin_hour": "Diurnal hour cycle (sin)",
    "cos_hour": "Diurnal hour cycle (cos)",
    "is_weekend": "Weekend demand lift",
    "is_payday_window": "Payday window surge",
    "active_stockout_flag": "Active SKU stockout shift",
    "picker_utilization": "Dark-store picker load",
    "is_raining": "Live rain indicator",
    "rain_forecast_next_30m": "Rain forecast (30m)",
    "hawkes_lambda_now": "Hawkes λ(t) excitation",
}

FEATURE_INDEX: Dict[str, int] = {
    name: idx for idx, name in enumerate(DEMAND_FEATURE_NAMES)
}


def h3_k1_neighbors(cell: str, *, include_self: bool = False) -> Tuple[str, ...]:
    """Return sorted H3 k=1 disk neighbors for an H3 cell index."""
    if not cell:
        return ()
    try:
        ring = h3.grid_disk(str(cell), 1)
    except Exception:
        return ()
    target = str(cell)
    if include_self:
        return tuple(sorted(str(c) for c in ring))
    return tuple(sorted(str(c) for c in ring if str(c) != target))


def latlng_to_h3_res8(lat: float, lon: float, resolution: int = 8) -> str:
    """Convert WGS84 (lat, lon) coordinates to an H3 cell string (default Res-8)."""
    return str(h3.latlng_to_cell(float(lat), float(lon), int(resolution)))


def _safe_float(value: Any, default: float = 0.0) -> float:
    """Convert arbitrary scalar/bool/None to a finite Python float."""
    if value is None:
        return default
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    try:
        out = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(out):
        return default
    return out


def build_feature_row(raw: Mapping[str, Any]) -> np.ndarray:
    """Build a contiguous float32 feature vector matching DEMAND_FEATURE_NAMES.

    Missing optional derived fields (``sin_hour``/``cos_hour`` when ``hour_of_day``
    is supplied, and ``ewma_ratio_15m_vs_60m``) are filled causally without error.
    """
    hour_val: Optional[float] = None
    if "hour_of_day" in raw and raw["hour_of_day"] is not None:
        hour_val = _safe_float(raw["hour_of_day"], 12.0)

    orders_15m = _safe_float(raw.get("orders_last_15m"), 0.0)
    orders_60m = _safe_float(raw.get("orders_last_60m"), 0.0)

    vec = np.empty(len(DEMAND_FEATURE_NAMES), dtype=np.float32)
    for idx, name in enumerate(DEMAND_FEATURE_NAMES):
        if name in raw and raw[name] is not None:
            vec[idx] = np.float32(_safe_float(raw[name], 0.0))
        elif name == "sin_hour" and hour_val is not None:
            vec[idx] = np.float32(math.sin(2.0 * math.pi * (hour_val % 24.0) / 24.0))
        elif name == "cos_hour" and hour_val is not None:
            vec[idx] = np.float32(math.cos(2.0 * math.pi * (hour_val % 24.0) / 24.0))
        elif name == "ewma_ratio_15m_vs_60m":
            denom = max(orders_60m / 4.0, 0.25) + 0.5
            vec[idx] = np.float32((orders_15m + 0.5) / denom)
        else:
            vec[idx] = np.float32(0.0)
    return vec


def build_feature_matrix(records: List[Mapping[str, Any]] | Tuple[Mapping[str, Any], ...]) -> np.ndarray:
    """Stack a sequence of raw feature mappings into a contiguous (N, F) float32 matrix."""
    n = len(records)
    f = len(DEMAND_FEATURE_NAMES)
    if n == 0:
        return np.empty((0, f), dtype=np.float32)
    mat = np.empty((n, f), dtype=np.float32)
    for i, rec in enumerate(records):
        mat[i] = build_feature_row(rec)
    return np.ascontiguousarray(mat, dtype=np.float32)
