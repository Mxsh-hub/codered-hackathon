"""Open-Meteo live weather client (zero API key) with 10-minute TTL cache and offline fallback."""

from __future__ import annotations

import threading
import time
from typing import Any, Dict, Mapping, Sequence, Tuple

import httpx

OPEN_METEO_FORECAST_URL: str = "https://api.open-meteo.com/v1/forecast"
WEATHER_CACHE_TTL_SEC: float = 600.0
WEATHER_TIMEOUT_SEC: float = 2.5

_CACHE_LOCK = threading.Lock()
_WEATHER_CACHE: Dict[Tuple[float, float], Tuple[float, Dict[str, Any]]] = {}


def clear_weather_cache() -> None:
    """Clear the in-memory Open-Meteo TTL cache."""
    with _CACHE_LOCK:
        _WEATHER_CACHE.clear()


def _offline_payload() -> Dict[str, Any]:
    """Return safe deterministic offline weather payload."""
    return {
        "is_raining": False,
        "rain_mm_hr": 0.0,
        "rain_prob_30m": 0.0,
        "source": "offline",
    }


def _extract_field(store: Any, key: str, default: Any = None) -> Any:
    """Extract a field from a mapping or store object."""
    if isinstance(store, Mapping):
        return store.get(key, default)
    return getattr(store, key, default)


def _parse_open_meteo(payload: Mapping[str, Any]) -> Dict[str, Any]:
    """Parse Open-Meteo current + minutely_15 JSON into normalized store weather dict."""
    current = payload.get("current") or {}
    interval_sec = float(current.get("interval") or 900.0)
    scale_to_hr = 3600.0 / interval_sec if interval_sec in (900.0, 1800.0, 3600.0) else 1.0

    cur_precip_mm = max(0.0, float(current.get("precipitation") or 0.0))
    cur_rain_mm = max(0.0, float(current.get("rain") or 0.0))
    # Open-Meteo current rain/precipitation is reported for the current interval (default 15m).
    rain_mm_hr = max(cur_precip_mm, cur_rain_mm) * scale_to_hr

    minutely = payload.get("minutely_15") or {}
    m_probs = minutely.get("precipitation_probability") or []
    m_precip = minutely.get("precipitation") or []

    next_probs = [
        float(p) for p in m_probs[:2] if p is not None
    ]
    next_precip_mm = [
        max(0.0, float(v)) for v in m_precip[:2] if v is not None
    ]
    if next_precip_mm:
        rain_mm_hr = max(rain_mm_hr, max(next_precip_mm) * 4.0)

    is_raining = bool(cur_rain_mm > 0.05 or cur_precip_mm > 0.05 or rain_mm_hr >= 0.25)

    if next_probs:
        rain_prob_30m = max(0.0, min(1.0, max(next_probs) / 100.0))
    elif next_precip_mm and max(next_precip_mm) > 0.05:
        rain_prob_30m = max(0.0, min(1.0, max(next_precip_mm) / 1.5))
    elif is_raining:
        rain_prob_30m = 0.85
    else:
        rain_prob_30m = 0.0

    return {
        "is_raining": is_raining,
        "rain_mm_hr": round(rain_mm_hr, 3),
        "rain_prob_30m": round(rain_prob_30m, 4),
        "source": "open-meteo",
    }


def _fetch_open_meteo(lat: float, lon: float, client: httpx.Client) -> Dict[str, Any]:
    """Fetch live weather forecast from Open-Meteo (no API key required)."""
    params = {
        "latitude": round(lat, 4),
        "longitude": round(lon, 4),
        "current": "precipitation,rain",
        "minutely_15": "precipitation,precipitation_probability",
        "forecast_minutely_15": 4,
        "timezone": "auto",
    }
    resp = client.get(OPEN_METEO_FORECAST_URL, params=params)
    resp.raise_for_status()
    return _parse_open_meteo(resp.json())


def get_weather_for_stores(
    stores: Sequence[Any],
    *,
    allow_network: bool = True,
) -> Dict[int, Dict[str, Any]]:
    """Fetch cached live Open-Meteo weather per dark store with graceful offline fallback.

    Caches responses for 10 minutes keyed by ``(round(lat, 2), round(lon, 2))`` and
    short-circuits remaining uncached network requests within the same call on failure
    so offline latency stays bounded by ``2.5s``.
    """
    results: Dict[int, Dict[str, Any]] = {}
    if not stores:
        return results

    now = time.monotonic()
    network_failed = False
    client: httpx.Client | None = None
    in_call_resolved: Dict[Tuple[float, float], Dict[str, Any]] = {}

    try:
        for idx, store in enumerate(stores):
            store_id = int(_extract_field(store, "store_id", idx) or idx)
            lat_raw = _extract_field(store, "lat", None)
            lon_raw = _extract_field(store, "lon", None)
            if lat_raw is None or lon_raw is None:
                results[store_id] = _offline_payload()
                continue

            lat = float(lat_raw)
            lon = float(lon_raw)
            cache_key = (round(lat, 2), round(lon, 2))

            if cache_key in in_call_resolved:
                results[store_id] = dict(in_call_resolved[cache_key])
                continue

            cached_hit: Dict[str, Any] | None = None
            with _CACHE_LOCK:
                entry = _WEATHER_CACHE.get(cache_key)
                if entry is not None:
                    ts_saved, saved_payload = entry
                    if (now - ts_saved) < WEATHER_CACHE_TTL_SEC:
                        cached_hit = dict(saved_payload)

            if cached_hit is not None:
                in_call_resolved[cache_key] = cached_hit
                results[store_id] = dict(cached_hit)
                continue

            if not allow_network or network_failed:
                fb = _offline_payload()
                in_call_resolved[cache_key] = fb
                results[store_id] = dict(fb)
                continue

            if client is None:
                client = httpx.Client(timeout=WEATHER_TIMEOUT_SEC)

            try:
                live = _fetch_open_meteo(lat, lon, client)
                with _CACHE_LOCK:
                    _WEATHER_CACHE[cache_key] = (time.monotonic(), dict(live))
                in_call_resolved[cache_key] = live
                results[store_id] = dict(live)
            except (httpx.HTTPError, OSError, ValueError, KeyError, TypeError):
                network_failed = True
                fb = _offline_payload()
                in_call_resolved[cache_key] = fb
                results[store_id] = dict(fb)
    finally:
        if client is not None:
            client.close()

    return results
