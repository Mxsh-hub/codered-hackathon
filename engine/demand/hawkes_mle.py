"""Univariate exponential Hawkes process MLE fitting and real-time intensity evaluation."""

from __future__ import annotations

import math
from typing import Dict, Optional, Sequence

import numpy as np
from scipy.optimize import minimize

DEFAULT_HAWKES_MU: float = 0.08
DEFAULT_HAWKES_ALPHA: float = 0.14
DEFAULT_HAWKES_BETA: float = 0.18
MIN_EVENTS_FOR_MLE: int = 8
MAX_BRANCHING_RATIO: float = 0.95
_DECAY_CUTOFF_EXPONENT: float = 35.0


def _clean_sorted_arrivals(arrivals_min: Sequence[float]) -> np.ndarray:
    """Extract finite timestamps sorted ascending as float64 ndarray."""
    if len(arrivals_min) == 0:
        return np.empty(0, dtype=np.float64)
    arr = np.asarray(arrivals_min, dtype=np.float64)
    arr = arr[np.isfinite(arr)]
    if arr.size == 0:
        return arr
    return np.sort(arr)


def _neg_log_likelihood_reparam(
    params: np.ndarray,
    dt: np.ndarray,
    tail_gaps: np.ndarray,
    duration: float,
) -> float:
    """Exact O(N) Ozaki negative log-likelihood parameterized by (mu, branching_ratio, beta)."""
    mu = float(params[0])
    branching_ratio = float(params[1])
    beta = float(params[2])
    if mu <= 1e-8 or branching_ratio <= 0.0 or branching_ratio >= 1.0 or beta <= 1e-6:
        return 1e18

    alpha = branching_ratio * beta
    n = dt.size + 1

    # Recursive self-excitation term A(i) = sum_{j < i} exp(-beta * (t_i - t_j))
    decay = np.exp(-np.minimum(beta * dt, _DECAY_CUTOFF_EXPONENT))
    sum_log = math.log(mu)
    a_prev = 0.0
    for i in range(n - 1):
        a_curr = decay[i] * (1.0 + a_prev)
        lam_i = mu + alpha * a_curr
        if lam_i <= 1e-12:
            return 1e18
        sum_log += math.log(lam_i)
        a_prev = a_curr

    # Exact compensator integral over [t_0, T]
    tail_decay = np.exp(-np.minimum(beta * tail_gaps, _DECAY_CUTOFF_EXPONENT))
    integral = mu * duration + branching_ratio * float(np.sum(1.0 - tail_decay))
    nll = integral - sum_log
    if not math.isfinite(nll):
        return 1e18
    return nll


def fit_hawkes_mle(
    arrivals_min: Sequence[float],
    horizon_end_min: Optional[float] = None,
) -> Dict[str, float | int | bool]:
    """Fit stationary univariate exponential Hawkes parameters (mu, alpha, beta) via MLE.

    Enforces strict sub-critical stationarity ``0 < alpha < beta`` using bounded
    ``scipy.optimize.minimize`` (L-BFGS-B) in ``(mu, alpha/beta, beta)`` coordinates.
    Falls back gracefully to ``alpha=0.14, beta=0.18`` when fewer than 8 events exist.
    """
    ts = _clean_sorted_arrivals(arrivals_min)
    n_events = int(ts.size)

    if n_events < MIN_EVENTS_FOR_MLE:
        if n_events >= 2:
            t_end = float(horizon_end_min) if horizon_end_min is not None else float(ts[-1])
            span = max(1.0, max(t_end, float(ts[-1])) - float(ts[0]))
            est_rate = n_events / span
            mu_fb = max(0.01, est_rate * (1.0 - DEFAULT_HAWKES_ALPHA / DEFAULT_HAWKES_BETA))
        else:
            mu_fb = DEFAULT_HAWKES_MU
        return {
            "mu": round(float(mu_fb), 6),
            "alpha": DEFAULT_HAWKES_ALPHA,
            "beta": DEFAULT_HAWKES_BETA,
            "branching_ratio": round(DEFAULT_HAWKES_ALPHA / DEFAULT_HAWKES_BETA, 6),
            "events": n_events,
            "fitted": False,
        }

    t_start = float(ts[0])
    t_end = float(ts[-1])
    if horizon_end_min is not None and math.isfinite(float(horizon_end_min)):
        t_end = max(t_end, float(horizon_end_min))
    duration = max(1e-3, t_end - t_start)

    dt = np.diff(ts)
    tail_gaps = np.maximum(0.0, t_end - ts)
    avg_rate = max(1e-3, n_events / duration)

    # Cap large datasets only? No, keep up to 4000 recent events for sub-50ms CPU speed.
    if n_events > 4000:
        ts_fit = ts[-4000:]
        t_start = float(ts_fit[0])
        duration = max(1e-3, t_end - t_start)
        dt = np.diff(ts_fit)
        tail_gaps = np.maximum(0.0, t_end - ts_fit)
        avg_rate = max(1e-3, float(ts_fit.size) / duration)

    mu_upper = max(25.0, avg_rate * 4.0)
    bounds = [
        (1e-4, mu_upper),
        (1e-4, MAX_BRANCHING_RATIO),
        (0.02, 2.5),
    ]

    initial_candidates = (
        np.array([max(1e-3, avg_rate * 0.72), 0.25, 0.20], dtype=np.float64),
        np.array([max(1e-3, avg_rate * 0.45), 0.55, 0.40], dtype=np.float64),
    )

    best_nll = float("inf")
    best_params: Optional[np.ndarray] = None
    for x0 in initial_candidates:
        x0_clipped = np.array(
            [
                np.clip(x0[0], bounds[0][0], bounds[0][1]),
                np.clip(x0[1], bounds[1][0], bounds[1][1]),
                np.clip(x0[2], bounds[2][0], bounds[2][1]),
            ],
            dtype=np.float64,
        )
        res = minimize(
            _neg_log_likelihood_reparam,
            x0_clipped,
            args=(dt, tail_gaps, duration),
            method="L-BFGS-B",
            bounds=bounds,
            options={"maxiter": 120, "ftol": 1e-8},
        )
        if math.isfinite(float(res.fun)) and float(res.fun) < best_nll:
            best_nll = float(res.fun)
            best_params = np.asarray(res.x, dtype=np.float64)

    if best_params is None:
        mu_fb = max(0.01, avg_rate * (1.0 - DEFAULT_HAWKES_ALPHA / DEFAULT_HAWKES_BETA))
        return {
            "mu": round(float(mu_fb), 6),
            "alpha": DEFAULT_HAWKES_ALPHA,
            "beta": DEFAULT_HAWKES_BETA,
            "branching_ratio": round(DEFAULT_HAWKES_ALPHA / DEFAULT_HAWKES_BETA, 6),
            "events": n_events,
            "fitted": False,
        }

    mu_hat = float(best_params[0])
    n_hat = float(np.clip(best_params[1], 1e-4, MAX_BRANCHING_RATIO))
    beta_hat = float(np.clip(best_params[2], 0.02, 2.5))
    alpha_hat = float(n_hat * beta_hat)
    # Strict guard against rounding pushing alpha >= beta
    if alpha_hat >= beta_hat:
        alpha_hat = beta_hat * MAX_BRANCHING_RATIO
        n_hat = alpha_hat / beta_hat

    return {
        "mu": round(mu_hat, 6),
        "alpha": round(alpha_hat, 6),
        "beta": round(beta_hat, 6),
        "branching_ratio": round(n_hat, 6),
        "events": n_events,
        "fitted": True,
    }


def hawkes_lambda_now(
    arrivals_min: Sequence[float],
    sim_min: float,
    *,
    mu: float,
    alpha: float,
    beta: float,
) -> float:
    """Evaluate conditional exponential Hawkes intensity lambda(sim_min)."""
    now = float(sim_min)
    base_mu = max(0.0, float(mu))
    a = max(0.0, float(alpha))
    b = max(1e-6, float(beta))
    if not arrivals_min or a <= 0.0:
        return base_mu

    max_gap = _DECAY_CUTOFF_EXPONENT / b
    excitation = 0.0
    for ts in arrivals_min:
        t = float(ts)
        if not math.isfinite(t) or t > now:
            continue
        gap = now - t
        if gap <= max_gap:
            excitation += a * math.exp(-b * gap)
    return float(base_mu + excitation)


def hawkes_intensity_at_queries(
    arrivals_min: Sequence[float],
    query_times_min: Sequence[float],
    *,
    mu: float,
    alpha: float,
    beta: float,
) -> np.ndarray:
    """Compute lambda(t) causally in O(N + M) for sorted arrival and query timestamps."""
    arr = _clean_sorted_arrivals(arrivals_min)
    queries = np.asarray(query_times_min, dtype=np.float64)
    out = np.full(queries.shape[0], max(0.0, float(mu)), dtype=np.float64)
    if arr.size == 0 or queries.size == 0 or alpha <= 0.0 or beta <= 0.0:
        return out

    order = np.argsort(queries, kind="mergesort")
    sorted_q = queries[order]
    base_mu = max(0.0, float(mu))
    a = float(alpha)
    b = float(beta)

    exc = 0.0
    prev_t = float(sorted_q[0])
    j = 0
    n_arr = int(arr.size)

    # Accumulate arrivals <= first query time
    while j < n_arr and arr[j] <= prev_t:
        gap = prev_t - float(arr[j])
        if gap * b <= _DECAY_CUTOFF_EXPONENT:
            exc += a * math.exp(-b * gap)
        j += 1

    sorted_out = np.empty(sorted_q.shape[0], dtype=np.float64)
    sorted_out[0] = base_mu + exc

    for i in range(1, sorted_q.size):
        q = float(sorted_q[i])
        dt_q = q - prev_t
        if dt_q > 0.0:
            exc = exc * math.exp(-min(b * dt_q, _DECAY_CUTOFF_EXPONENT))
        while j < n_arr and arr[j] <= q:
            gap = q - float(arr[j])
            if gap * b <= _DECAY_CUTOFF_EXPONENT:
                exc += a * math.exp(-b * gap)
            j += 1
        sorted_out[i] = base_mu + exc
        prev_t = q

    out[order] = sorted_out
    return out


def hawkes_expected_count(
    lambda_now: float,
    horizon_min: float,
    *,
    mu: float,
    alpha: float,
    beta: float,
) -> float:
    """Closed-form expected Hawkes event count over [t, t + horizon_min]."""
    h = max(0.0, float(horizon_min))
    base_mu = max(0.0, float(mu))
    a = max(0.0, float(alpha))
    b = max(1e-6, float(beta))
    if h == 0.0:
        return 0.0
    if a >= b * 0.999:
        return float(max(0.0, lambda_now) * h)
    br = a / b
    lam_inf = base_mu / (1.0 - br)
    decay_rate = b - a
    exc_now = max(0.0, float(lambda_now) - base_mu)
    transient_coeff = exc_now - (base_mu * br / (1.0 - br))
    expected = lam_inf * h + (transient_coeff / decay_rate) * (
        1.0 - math.exp(-min(decay_rate * h, _DECAY_CUTOFF_EXPONENT))
    )
    return float(max(0.0, expected))
