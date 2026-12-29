"""CPU-only spatio-temporal H3 Res-8 demand forecasting ML engine."""

from __future__ import annotations

from typing import Any

from engine.demand.features import (
    DEMAND_FEATURE_NAMES,
    FEATURE_HUMAN_LABELS,
    build_feature_row,
)
from engine.demand.hawkes_mle import fit_hawkes_mle, hawkes_lambda_now
from engine.demand.infer_demand_onnx import OnnxDemandModel
from engine.demand.weather_client import get_weather_for_stores

__all__ = [
    "DEMAND_FEATURE_NAMES",
    "FEATURE_HUMAN_LABELS",
    "OnnxDemandModel",
    "build_feature_row",
    "fit_hawkes_mle",
    "get_weather_for_stores",
    "hawkes_lambda_now",
    "train_demand_from_csv_bytes",
]


def __getattr__(name: str) -> Any:
    """Lazy-load trainer symbols so ``python -m engine.demand.train_demand_lgbm`` emits no warning."""
    if name == "train_demand_from_csv_bytes":
        from engine.demand.train_demand_lgbm import train_demand_from_csv_bytes

        return train_demand_from_csv_bytes
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
