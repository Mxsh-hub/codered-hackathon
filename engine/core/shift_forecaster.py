"""Self-exciting Hawkes burst forecaster and picker flex-shift advisories.

Pure core module with zero simulator/world imports. Uses the univariate
exponential Hawkes conditional intensity:
    lambda(t) = mu + sum_{t_i <= t} alpha * exp(-beta * (t - t_i))
with exact closed-form expected demand over ``[sim_min, sim_min + horizon_min]``
and graceful sparse-history fallback.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Literal, Mapping, Optional, Sequence, Union

from pydantic import BaseModel, ConfigDict, Field

_HAWKES_ALPHA: float = 0.14
_HAWKES_BETA: float = 0.18
_HAWKES_LOOKBACK_MIN: float = 60.0
_TARGET_PICKER_UTILIZATION: float = 0.75
_BACKLOG_DRAIN_WINDOW_MIN: float = 15.0
_MIN_BACKGROUND_RATE_PER_MIN: float = 0.05


class ShiftForecastAdvisory(BaseModel):
    """Per-store predictive staffing advisory produced from Hawkes arrival intensity."""

    model_config = ConfigDict(from_attributes=True)

    store_id: int = Field(ge=0)
    store_code: str
    store_name: str
    horizon_min: float = Field(gt=0.0)
    expected_orders_30m: float = Field(ge=0.0)
    peak_arrival_rate_per_min: float = Field(ge=0.0)
    current_pickers: int = Field(ge=0)
    required_pickers: int = Field(ge=0)
    recommended_flex_pickers: int = Field(ge=0)
    lead_time_min: int = Field(ge=0)
    urgency: Literal["CALM", "WATCH", "SURGE", "CRITICAL"]
    advisory: str
    ml_p50_orders_30m: Optional[float] = None
    ml_p90_orders_30m: Optional[float] = None
    surge_probability: Optional[float] = None
    ml_model_loaded: bool = False
    weather_rain_prob_30m: Optional[float] = None
    hawkes_mle_alpha: Optional[float] = None
    hawkes_mle_beta: Optional[float] = None
    top_features: List[Dict[str, Any]] = Field(default_factory=list)


def _get_field(store: Union[BaseModel, Mapping[str, Any], Any], key: str, default: Any = None) -> Any:
    """Read a field from a store model or dictionary without mutating input."""
    if isinstance(store, Mapping):
        return store.get(key, default)
    return getattr(store, key, default)


def _hawkes_forecast(
    arrivals_min: Sequence[float],
    *,
    sim_min: float,
    horizon_min: float,
    backlog_orders: float,
    alpha: float = _HAWKES_ALPHA,
    beta: float = _HAWKES_BETA,
    lookback_min: float = _HAWKES_LOOKBACK_MIN,
) -> tuple[float, float]:
    """Compute ``(expected_orders_horizon, peak_rate_per_min)`` via exponential Hawkes."""
    valid = [
        float(ts)
        for ts in arrivals_min
        if math.isfinite(float(ts)) and (sim_min - lookback_min) <= float(ts) <= sim_min
    ]

    branching_ratio = alpha / beta  # strictly < 1.0 (sub-critical stability)
    if len(valid) < 3:
        # Sparse-history fallback: smooth nominal rate anchored by active store backlog
        mu_sparse = max(_MIN_BACKGROUND_RATE_PER_MIN, backlog_orders / 20.0)
        expected = mu_sparse * horizon_min
        return (expected, mu_sparse)

    obs_rate = len(valid) / max(1.0, lookback_min)
    mu = max(_MIN_BACKGROUND_RATE_PER_MIN, obs_rate * (1.0 - branching_ratio))

    excitation_now = sum(
        alpha * math.exp(-beta * (sim_min - ts)) for ts in valid
    )
    lambda_now = mu + excitation_now
    lambda_inf = mu / (1.0 - branching_ratio)
    decay_rate = beta - alpha

    # Closed-form integral of E[lambda(sim_min + u)] over u in [0, horizon_min]
    steady_term = lambda_inf * horizon_min
    transient_coeff = excitation_now - (mu * branching_ratio / (1.0 - branching_ratio))
    transient_term = (transient_coeff / decay_rate) * (
        1.0 - math.exp(-decay_rate * horizon_min)
    )
    expected_orders = max(0.0, steady_term + transient_term)
    peak_rate = max(lambda_now, lambda_inf)
    return (expected_orders, peak_rate)


def _extract_ml_prediction(
    pred: Any,
) -> tuple[Optional[float], Optional[float], Optional[float]]:
    """Safely extract (p50_30m, p90_30m, surge_prob) from an ONNX prediction dict."""
    if not isinstance(pred, Mapping):
        return (None, None, None)
    p50_raw = pred.get("p50_30m", pred.get("p50", pred.get("pred_p50")))
    p90_raw = pred.get("p90_30m", pred.get("p90", pred.get("pred_p90")))
    surge_raw = pred.get(
        "surge_probability", pred.get("surge_prob", pred.get("p_surge"))
    )
    p50 = (
        max(0.0, float(p50_raw))
        if isinstance(p50_raw, (int, float)) and math.isfinite(p50_raw)
        else None
    )
    p90 = (
        max(p50 if p50 is not None else 0.0, float(p90_raw))
        if isinstance(p90_raw, (int, float)) and math.isfinite(p90_raw)
        else None
    )
    surge = (
        max(0.0, min(1.0, float(surge_raw)))
        if isinstance(surge_raw, (int, float)) and math.isfinite(surge_raw)
        else None
    )
    return (p50, p90, surge)


def _extract_weather_rain_prob(entry: Any) -> Optional[float]:
    """Safely read rain probability in [0, 1] from a weather dictionary or object."""
    if entry is None:
        return None
    if isinstance(entry, Mapping):
        val = entry.get(
            "rain_prob_30m",
            entry.get("precip_prob_30m", entry.get("rain_probability")),
        )
    else:
        val = getattr(
            entry,
            "rain_prob_30m",
            getattr(entry, "precip_prob_30m", getattr(entry, "rain_probability", None)),
        )
    if isinstance(val, (int, float)) and math.isfinite(val):
        num = float(val)
        return max(0.0, min(1.0, num / 100.0 if num > 1.0 else num))
    return None


def forecast_store_bursts(
    stores: Sequence[Union[BaseModel, Mapping[str, Any]]],
    recent_arrivals_by_store: Mapping[int, Sequence[float]],
    *,
    sim_min: float = 0.0,
    horizon_min: float = 30.0,
    picker_throughput_per_hr: float = 24.0,
    hawkes_params_by_store: Optional[Mapping[int, Mapping[str, float]]] = None,
    demand_model: Optional[Any] = None,
    weather_by_store: Optional[Mapping[int, Any]] = None,
    is_raining: bool = False,
) -> List[ShiftForecastAdvisory]:
    """Forecast near-term order bursts per dark store and emit flex-picker advisories.

    Uses a self-exciting exponential Hawkes process over arrivals in
    ``[sim_min - 60, sim_min]`` and falls back gracefully when fewer than 3
    historical timestamps exist for a store. Optionally enriches advisories with
    Hawkes MLE parameters, Open-Meteo rain probability, and LightGBM+ONNX
    P50/P90/surge predictions when ``demand_model.is_loaded`` is True.
    """
    horizon = max(1.0, float(horizon_min))
    now_min = float(sim_min)
    effective_throughput_per_min = max(
        0.05, (float(picker_throughput_per_hr) / 60.0) * _TARGET_PICKER_UTILIZATION
    )
    effective_capacity_per_picker_horizon = effective_throughput_per_min * horizon

    ml_loaded = bool(
        demand_model is not None and getattr(demand_model, "is_loaded", False)
    )
    ml_preds_by_store: Dict[int, tuple[Optional[float], Optional[float], Optional[float]]] = {}
    top_features: List[Dict[str, Any]] = []
    if ml_loaded and stores:
        try:
            records: List[Dict[str, Any]] = []
            record_store_ids: List[int] = []
            minute_of_day = now_min % 1440.0
            hour_of_day = minute_of_day / 60.0
            sorted_stores = sorted(
                enumerate(stores),
                key=lambda item: (
                    -(
                        int(_get_field(item[1], "queue_count", 0) or 0)
                        + int(_get_field(item[1], "picking_count", 0) or 0)
                        + len(recent_arrivals_by_store.get(int(_get_field(item[1], "store_id", item[0]) or 0), ()))
                    ),
                    int(_get_field(item[1], "store_id", item[0]) or 0),
                ),
            )
            rank_by_sid = {
                int(_get_field(st, "store_id", orig_idx) or 0): rank_i / max(1, len(sorted_stores) - 1)
                for rank_i, (orig_idx, st) in enumerate(sorted_stores)
            }
            c15_by_sid: Dict[int, float] = {}
            for idx, store in enumerate(stores):
                sid = int(_get_field(store, "store_id", idx) or 0)
                arrs = [
                    float(ts)
                    for ts in recent_arrivals_by_store.get(sid, ())
                    if math.isfinite(float(ts)) and (now_min - 60.0) <= float(ts) <= now_min
                ]
                c15_by_sid[sid] = float(sum(1 for ts in arrs if ts >= now_min - 15.0))
            hub_15m = max(1.0, sum(c15_by_sid.values()))

            for idx, store in enumerate(stores):
                sid = int(_get_field(store, "store_id", idx) or 0)
                q_cnt = max(0, int(_get_field(store, "queue_count", 0) or 0))
                p_cnt = max(0, int(_get_field(store, "picking_count", 0) or 0))
                act_p = max(
                    1,
                    int(
                        _get_field(store, "active_pickers", None)
                        if _get_field(store, "active_pickers", None) is not None
                        else _get_field(store, "pickers_normal", 6)
                    ),
                )
                arrivals = [
                    float(ts)
                    for ts in recent_arrivals_by_store.get(sid, ())
                    if math.isfinite(float(ts)) and (now_min - 60.0) <= float(ts) <= now_min
                ]
                c5 = float(sum(1 for ts in arrivals if ts >= now_min - 5.0))
                c15 = c15_by_sid[sid]
                c30 = float(sum(1 for ts in arrivals if ts >= now_min - 30.0))
                c60 = float(len(arrivals))
                ewma_ratio = (c15 + 0.5) / (max(c60 / 4.0, 0.25) + 0.5)
                w_entry = weather_by_store.get(sid) if weather_by_store else None
                rain_prob = _extract_weather_rain_prob(w_entry) or 0.0

                hp = (
                    hawkes_params_by_store.get(sid)
                    if hawkes_params_by_store is not None
                    else None
                )
                h_mu = float(hp.get("mu", _MIN_BACKGROUND_RATE_PER_MIN)) if isinstance(hp, Mapping) else _MIN_BACKGROUND_RATE_PER_MIN
                h_alpha = float(hp.get("alpha", _HAWKES_ALPHA)) if isinstance(hp, Mapping) else _HAWKES_ALPHA
                h_beta = float(hp.get("beta", _HAWKES_BETA)) if isinstance(hp, Mapping) else _HAWKES_BETA
                if not (0.0 < h_alpha < h_beta):
                    h_alpha, h_beta = _HAWKES_ALPHA, _HAWKES_BETA
                try:
                    from engine.demand.hawkes_mle import hawkes_lambda_now

                    h_lam = hawkes_lambda_now(
                        arrivals, now_min, mu=max(0.01, h_mu), alpha=h_alpha, beta=h_beta
                    )
                except Exception:
                    h_lam = max(0.01, h_mu) + sum(
                        h_alpha * math.exp(-h_beta * (now_min - ts)) for ts in arrivals
                    )

                records.append(
                    {
                        "orders_last_5m": c5,
                        "orders_last_15m": c15,
                        "orders_last_30m": c30,
                        "orders_last_60m": c60,
                        "ewma_ratio_15m_vs_60m": ewma_ratio,
                        "same_hour_yesterday": max(c30, c60 * 0.5),
                        "h3_k1_neighbor_orders_15m": c15 * 0.65,
                        "dist_to_nearest_store_km": 0.18,
                        "store_relative_rank": float(rank_by_sid.get(sid, 0.5)),
                        "hub_norm_ratio_15m": c15 / hub_15m,
                        "sin_hour": math.sin(2.0 * math.pi * hour_of_day / 24.0),
                        "cos_hour": math.cos(2.0 * math.pi * hour_of_day / 24.0),
                        "is_weekend": 0.0,
                        "is_payday_window": 0.0,
                        "active_stockout_flag": 1.0 if bool(_get_field(store, "stockout_active", False)) else 0.0,
                        "picker_utilization": float(
                            _get_field(store, "picker_utilization", 0.0) or 0.0
                        ),
                        "is_raining": 1.0 if is_raining else 0.0,
                        "rain_forecast_next_30m": rain_prob,
                        "hawkes_lambda_now": float(max(0.0, h_lam)),
                    }
                )
                record_store_ids.append(sid)
            preds = demand_model.predict_records(records)
            if isinstance(preds, list) and len(preds) == len(record_store_ids):
                for sid, pred in zip(record_store_ids, preds):
                    ml_preds_by_store[sid] = _extract_ml_prediction(pred)
            if hasattr(demand_model, "get_top_features"):
                raw_feats = demand_model.get_top_features(limit=5)
                if isinstance(raw_feats, list):
                    top_features = [dict(f) for f in raw_feats if isinstance(f, Mapping)]
        except Exception:
            ml_loaded = False
            ml_preds_by_store = {}
            top_features = []

    advisories: List[ShiftForecastAdvisory] = []
    for idx, store in enumerate(stores):
        store_id = int(_get_field(store, "store_id", idx) or 0)
        store_code = str(_get_field(store, "code", f"DS-{store_id + 1}") or f"DS-{store_id + 1}")
        store_name = str(_get_field(store, "name", store_code) or store_code)
        current_pickers = max(
            0,
            int(
                _get_field(store, "active_pickers", None)
                if _get_field(store, "active_pickers", None) is not None
                else _get_field(store, "pickers_normal", 6)
            ),
        )
        queue_count = max(0, int(_get_field(store, "queue_count", 0) or 0))
        picking_count = max(0, int(_get_field(store, "picking_count", 0) or 0))
        backlog = float(queue_count) + 0.5 * float(picking_count)

        hp = (
            hawkes_params_by_store.get(store_id)
            if hawkes_params_by_store is not None
            else None
        )
        alpha = _HAWKES_ALPHA
        beta = _HAWKES_BETA
        mle_alpha: Optional[float] = None
        mle_beta: Optional[float] = None
        if isinstance(hp, Mapping):
            raw_a = hp.get("alpha")
            raw_b = hp.get("beta")
            if (
                isinstance(raw_a, (int, float))
                and isinstance(raw_b, (int, float))
                and math.isfinite(raw_a)
                and math.isfinite(raw_b)
                and 0.0 < float(raw_a) < float(raw_b)
            ):
                alpha = float(raw_a)
                beta = float(raw_b)
                mle_alpha = round(alpha, 4)
                mle_beta = round(beta, 4)

        arrivals = recent_arrivals_by_store.get(store_id, ())
        expected_horizon, peak_rate = _hawkes_forecast(
            arrivals,
            sim_min=now_min,
            horizon_min=horizon,
            backlog_orders=backlog,
            alpha=alpha,
            beta=beta,
        )
        expected_30m = expected_horizon * (30.0 / horizon)

        req_by_volume = math.ceil(
            (expected_horizon + backlog) / max(0.5, effective_capacity_per_picker_horizon)
        )
        req_by_peak = math.ceil(
            (peak_rate + (backlog / _BACKLOG_DRAIN_WINDOW_MIN)) / effective_throughput_per_min
        )
        required_pickers = max(1, req_by_volume, req_by_peak)
        recommended_flex = max(0, required_pickers - current_pickers)

        if recommended_flex >= 3:
            urgency: Literal["CALM", "WATCH", "SURGE", "CRITICAL"] = "CRITICAL"
            lead_time_min = 10
        elif recommended_flex == 2:
            urgency = "SURGE"
            lead_time_min = 15
        elif recommended_flex == 1:
            urgency = "WATCH"
            lead_time_min = 25
        else:
            urgency = "CALM"
            lead_time_min = int(round(horizon))

        if recommended_flex > 0:
            plural = "s" if recommended_flex != 1 else ""
            advisory = (
                f"Add +{recommended_flex} Flex Picker{plural} at {store_code} "
                f"in {lead_time_min} min"
            )
        else:
            advisory = (
                f"{store_code} staffed for next {int(round(horizon))} min "
                f"({expected_30m:.1f} expected orders/30m)"
            )

        ml_p50, ml_p90, surge_prob = ml_preds_by_store.get(store_id, (None, None, None))
        if surge_prob is None and ml_p90 is not None:
            cap_30m = max(1.0, float(current_pickers) * effective_throughput_per_min * 30.0)
            ratio = (ml_p90 + backlog) / cap_30m
            surge_prob = 1.0 / (1.0 + math.exp(-3.5 * (ratio - 0.85)))
        w_rain_prob = _extract_weather_rain_prob(
            weather_by_store.get(store_id) if weather_by_store else None
        )

        advisories.append(
            ShiftForecastAdvisory(
                store_id=store_id,
                store_code=store_code,
                store_name=store_name,
                horizon_min=round(horizon, 2),
                expected_orders_30m=round(expected_30m, 2),
                peak_arrival_rate_per_min=round(peak_rate, 4),
                current_pickers=current_pickers,
                required_pickers=required_pickers,
                recommended_flex_pickers=recommended_flex,
                lead_time_min=lead_time_min,
                urgency=urgency,
                advisory=advisory,
                ml_p50_orders_30m=round(ml_p50, 2) if ml_p50 is not None else None,
                ml_p90_orders_30m=round(ml_p90, 2) if ml_p90 is not None else None,
                surge_probability=round(surge_prob, 4) if surge_prob is not None else None,
                ml_model_loaded=ml_loaded and (ml_p50 is not None),
                weather_rain_prob_30m=(
                    round(w_rain_prob, 4) if w_rain_prob is not None else None
                ),
                hawkes_mle_alpha=mle_alpha,
                hawkes_mle_beta=mle_beta,
                top_features=list(top_features),
            )
        )

    advisories.sort(
        key=lambda item: (
            -item.recommended_flex_pickers,
            -item.peak_arrival_rate_per_min,
            item.store_id,
        )
    )
    return advisories
