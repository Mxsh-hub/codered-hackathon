"""Read-only MCP resources and allow-listed view metadata for Rapid Flow.

Guarantees:
  - Zero imports of ``engine.simulator``, ``engine.world``, or ``FastMCP``.
  - Strict exact-match allow-list across the 5 ``pulse.v_*`` analytical views.
  - Exposes the CSP-safe ``ui://rapidflow/roi-scorecard.html`` MCP App resource.
"""

from __future__ import annotations

import json
from typing import Any, Callable, Dict, FrozenSet, List, Tuple

from engine.core.sku_graph import BULKY_WEIGHT_THRESHOLD_KG
from engine.shared.city_builder import list_city_presets
from engine.shared.config import (
    CONGESTION_HYSTERESIS_MIN,
    DEFAULT_H3_RESOLUTION,
    EMERGENCY_STORE_RADIUS_KM,
    MANDATORY_BREAK_MIN,
    MANDATORY_BREAK_TRIGGER_MIN,
    MAX_BATCH_DRY,
    MAX_BATCH_RAIN,
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    MAX_STORE_RADIUS_KM,
    OPERATING_SPEED_DRY_KMH,
    OPERATING_SPEED_RAIN_KMH,
    ROAD_DETOUR_FACTOR,
    SLA_TARGET_MIN,
    TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
)
from engine.shared.geo import BENGALURU_DARK_STORES
from mcp_server.ui_app import (
    ROI_SCORECARD_MIME,
    ROI_SCORECARD_URI,
    render_roi_scorecard_html,
)

ALLOWED_VIEWS: Tuple[str, ...] = (
    "v_run_scorecard",
    "v_ab_comparison",
    "v_chaos_timeline",
    "v_incident_summary",
    "v_rider_safety",
)
_ALLOWED_VIEWS_SET: FrozenSet[str] = frozenset(ALLOWED_VIEWS)

_VIEW_METADATA: Dict[str, Dict[str, Any]] = {
    "v_run_scorecard": {
        "description": "Per-run SLA, ETA MAE, delivery time, dead-km, safety audit, and SHA-256 digest summary.",
        "grain": "one row per simulation run",
        "key_columns": ["run_id", "session_id", "tenant_id", "policy_name", "within_sla_pct", "eta_mae_min", "safety_passed"],
    },
    "v_ab_comparison": {
        "description": "Side-by-side Baseline vs. Rapid Flow A/B KPI deltas per dual-lockstep session.",
        "grain": "one row per session / policy comparison pair",
        "key_columns": ["session_id", "tenant_id", "baseline_sla_pct", "rapid_flow_sla_pct", "sla_delta_pct", "dead_km_delta"],
    },
    "v_chaos_timeline": {
        "description": "Chronological timeline of active and historical chaos obstacle events per session.",
        "grain": "one row per obstacle event",
        "key_columns": ["session_id", "tenant_id", "obstacle_id", "obstacle_type", "severity", "sim_min"],
    },
    "v_incident_summary": {
        "description": "Aggregated rider breakdowns, waterlogging checks, and mid-trip rescue recovery summaries.",
        "grain": "one row per run / incident category",
        "key_columns": ["run_id", "tenant_id", "incident_type", "incident_count", "avg_rescue_min"],
    },
    "v_rider_safety": {
        "description": "Rider fatigue, continuous work peaks, mandatory breaks, speed ceiling, and Gini fairness audit view.",
        "grain": "one row per run / rider safety summary",
        "key_columns": ["run_id", "tenant_id", "max_consec_work_min", "max_speed_dry_kmh", "max_speed_rain_kmh", "gini_fairness"],
    },
}

# Static canonical mirror of engine.world.obstacles.CHAOS_PRESETS (avoids importing engine.world)
_CANONICAL_CHAOS_PRESETS: List[Dict[str, Any]] = [
    {
        "preset_id": "PRESET_CASCADING_STOCKOUT",
        "name": "Cascading Multi-Store Stockout + Van Delay",
        "description": "DS-1 loses 60% A-SKUs and DS-2 loses 40% A-SKUs with a 90-minute restock van delay.",
        "default_start_min": 690.0,
        "default_duration_min": 90.0,
        "obstacle_types": ["SKU_STOCKOUT", "SKU_STOCKOUT", "RESTOCK_VAN_DELAY"],
        "affected_store_ids": [0, 1],
    },
    {
        "preset_id": "PRESET_FLEET_STRIKE_40",
        "name": "40% City-Wide Fleet Strike",
        "description": "Sudden -40% city-wide driver drop during evening peak (18:15-19:45).",
        "default_start_min": 675.0,
        "default_duration_min": 90.0,
        "obstacle_types": ["FLEET_SHORTAGE"],
        "affected_store_ids": [0, 1, 2, 3, 4],
    },
    {
        "preset_id": "PRESET_BLACK_SWAN_MONSOON",
        "name": "Black Swan Monsoon + Fleet Drop + Waterlogging + DS-1 Outage",
        "description": (
            "45 mm/hr storm (14 km/h cap) + -30% fleet drop + Bellandur ORR waterlogging "
            "(7 km/h) + DS-1 50% picker outage simultaneously."
        ),
        "default_start_min": 690.0,
        "default_duration_min": 90.0,
        "obstacle_types": ["WEATHER_STORM", "FLEET_SHORTAGE", "ROAD_WATERLOGGING", "STORE_PICKER_OUTAGE"],
        "affected_store_ids": [0, 4],
    },
    {
        "preset_id": "PRESET_DS1_TOTAL_SHUTDOWN",
        "name": "DS-1 Koramangala Total Shutdown (60m)",
        "description": "DS-1 Koramangala 100% closed for 60 minutes during evening peak, forcing full multi-store failover.",
        "default_start_min": 690.0,
        "default_duration_min": 60.0,
        "obstacle_types": ["STORE_PICKER_OUTAGE"],
        "affected_store_ids": [0],
    },
]


def read_safety_guardrails() -> str:
    """Return immutable Rapid Flow safety guardrails and MCP policy caps as JSON."""
    payload = {
        "schema_version": "2026-07-28",
        "read_only": True,
        "physics_and_safety": {
            "max_speed_dry_kmh": MAX_SPEED_DRY_KMH,
            "max_speed_rain_kmh": MAX_SPEED_RAIN_KMH,
            "operating_speed_dry_kmh": OPERATING_SPEED_DRY_KMH,
            "operating_speed_rain_kmh": OPERATING_SPEED_RAIN_KMH,
            "max_continuous_work_min": MAX_CONTINUOUS_WORK_MIN,
            "mandatory_break_trigger_min": MANDATORY_BREAK_TRIGGER_MIN,
            "trip_safety_lookahead_cap_min": TRIP_SAFETY_LOOKAHEAD_CAP_MIN,
            "mandatory_break_min": MANDATORY_BREAK_MIN,
            "max_batch_dry": MAX_BATCH_DRY,
            "max_batch_rain": MAX_BATCH_RAIN,
            "bulky_weight_threshold_kg": BULKY_WEIGHT_THRESHOLD_KG,
            "max_gini_fairness": 0.25,
            "sla_target_min": SLA_TARGET_MIN,
        },
        "routing_and_geo": {
            "road_detour_factor": ROAD_DETOUR_FACTOR,
            "congestion_hysteresis_min": CONGESTION_HYSTERESIS_MIN,
            "max_store_radius_km": MAX_STORE_RADIUS_KM,
            "emergency_store_radius_km": EMERGENCY_STORE_RADIUS_KM,
            "h3_resolution": DEFAULT_H3_RESOLUTION,
        },
        "mcp_enterprise_guardrails": {
            "token_passthrough_allowed": False,
            "tenant_id_source": "verified_jwt_or_api_key_only",
            "max_rows_per_read": 25,
            "max_summary_bytes": 2048,
            "postgres_statement_timeout_ms": 3000,
            "mrtr_required_for_writes": True,
            "deprecated_primitives_enabled": False,
        },
    }
    return json.dumps(payload, indent=2, sort_keys=True)


def read_city_presets() -> str:
    """Return all 4 built-in multi-city presets as compact JSON."""
    presets = [cfg.model_dump(mode="json") for cfg in list_city_presets()]
    return json.dumps({"count": len(presets), "presets": presets}, indent=2)


def read_dark_stores_catalog() -> str:
    """Return the canonical 5 SE Bengaluru dark stores with H3 Res-8 metadata."""
    stores = [
        {
            "store_id": s.store_id,
            "code": s.code,
            "name": s.name,
            "zone": s.zone,
            "lat": round(s.lat, 6),
            "lon": round(s.lon, 6),
            "h3_cell": s.h3_cell,
            "pickers_normal": s.pickers_normal,
            "pickers_peak": s.pickers_peak,
            "demand_weight": s.demand_weight,
            "gated_society_share": s.gated_society_share,
        }
        for s in BENGALURU_DARK_STORES
    ]
    return json.dumps({"city_id": "blr-se", "count": len(stores), "stores": stores}, indent=2)


def read_chaos_presets() -> str:
    """Return canonical Rapid Flow chaos preset definitions (read-only metadata)."""
    return json.dumps(
        {
            "count": len(_CANONICAL_CHAOS_PRESETS),
            "presets": _CANONICAL_CHAOS_PRESETS,
            "safety_note": "Presets never relax hard speed, fatigue, or micro-batch caps.",
        },
        indent=2,
    )


def read_allowlisted_view(view_name: str) -> str:
    """Return read-only contract metadata for an allow-listed ``pulse.v_*`` view.

    Raises ``ValueError`` for any view name outside the 5-view allow-list.
    """
    cleaned = str(view_name or "").strip()
    if cleaned not in _ALLOWED_VIEWS_SET:
        raise ValueError(
            f"Disallowed view '{cleaned}'. Allowed views: {', '.join(ALLOWED_VIEWS)}."
        )
    meta = _VIEW_METADATA[cleaned]
    payload = {
        "view_name": cleaned,
        "qualified_name": f"pulse.{cleaned}",
        "read_only": True,
        "security_invoker": True,
        "allowed_role": "pulse_copilot_ro",
        "statement_timeout_ms": 3000,
        "row_cap": 25,
        "tenant_rls_context": "app.tenant_id",
        "description": meta["description"],
        "grain": meta["grain"],
        "key_columns": meta["key_columns"],
    }
    return json.dumps(payload, indent=2, sort_keys=True)


RESOURCE_DEFINITIONS: List[Dict[str, Any]] = [
    {
        "uri": "pulse://config/safety-guardrails",
        "name": "safety-guardrails",
        "title": "Rapid Flow Safety Guardrails",
        "description": "Immutable speed, fatigue, micro-batch, weight, Gini, and MCP security caps.",
        "mime_type": "application/json",
        "cache_ttl_ms": 300000,
        "cache_scope": "public",
        "fn": read_safety_guardrails,
    },
    {
        "uri": "pulse://cities/presets",
        "name": "city-presets",
        "title": "Built-In Multi-City Presets",
        "description": "Canonical city presets (blr-se, bom-bandra, del-gurugram, hyd-hitec) with dark stores.",
        "mime_type": "application/json",
        "cache_ttl_ms": 300000,
        "cache_scope": "public",
        "fn": read_city_presets,
    },
    {
        "uri": "pulse://catalog/dark-stores",
        "name": "dark-stores-catalog",
        "title": "SE Bengaluru Dark Store Catalog",
        "description": "Canonical 5 dark stores with WGS84 coordinates, H3 Res-8 cells, and picker capacity.",
        "mime_type": "application/json",
        "cache_ttl_ms": 300000,
        "cache_scope": "public",
        "fn": read_dark_stores_catalog,
    },
    {
        "uri": "pulse://chaos/presets",
        "name": "chaos-presets",
        "title": "Chaos Stress-Test Presets",
        "description": "Canonical 4 multi-obstacle chaos presets preserving all hard safety ceilings.",
        "mime_type": "application/json",
        "cache_ttl_ms": 300000,
        "cache_scope": "public",
        "fn": read_chaos_presets,
    },
    {
        "uri": "pulse://views/{view_name}",
        "name": "allowlisted-analytics-view",
        "title": "Allow-Listed Pulse Analytics View",
        "description": (
            "Read-only schema contract for the 5 allow-listed security_invoker views: "
            + ", ".join(ALLOWED_VIEWS)
            + "."
        ),
        "mime_type": "application/json",
        "cache_ttl_ms": 60000,
        "cache_scope": "tenant",
        "fn": read_allowlisted_view,
    },
    {
        "uri": ROI_SCORECARD_URI,
        "name": "roi-scorecard-app",
        "title": "Rapid Flow ROI Scorecard Widget",
        "description": (
            "Zero-dependency, CSP-safe MCP App HTML widget comparing Baseline vs. Rapid Flow "
            "SLA, INR/order lift, CO2 avoided, and interactive store-count scaling."
        ),
        "mime_type": ROI_SCORECARD_MIME,
        "cache_ttl_ms": 600000,
        "cache_scope": "public",
        "fn": render_roi_scorecard_html,
    },
]

RESOURCE_REGISTRY: Dict[str, Callable[..., str]] = {
    entry["uri"]: entry["fn"] for entry in RESOURCE_DEFINITIONS
}

__all__ = [
    "ALLOWED_VIEWS",
    "RESOURCE_DEFINITIONS",
    "RESOURCE_REGISTRY",
    "read_allowlisted_view",
    "read_chaos_presets",
    "read_city_presets",
    "read_dark_stores_catalog",
    "read_safety_guardrails",
]
