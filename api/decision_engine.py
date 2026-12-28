"""Native Gemini Decision 2 adapter with REST, optional OpenRouter, and offline fallback."""

from __future__ import annotations

import asyncio
import base64
import binascii
import concurrent.futures
import hashlib
import json
import logging
import os
import re
import threading
import time
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable, Coroutine, Deque, Dict, Final, List, Literal, Optional, Tuple, TypeVar

import httpx
from google import genai
from pydantic import BaseModel, ConfigDict, Field

from engine.shared.config import (
    MAX_CONTINUOUS_WORK_MIN,
    MAX_SPEED_DRY_KMH,
    MAX_SPEED_RAIN_KMH,
    settings,
)

logger = logging.getLogger(__name__)

_T = TypeVar("_T")

DECISION_MODEL_NAME: Final[str] = "gemini-decision-2"
DECISION_API_VERSION: Final[str] = "v1beta"
NATIVE_DECISIONS_ENDPOINT_TEMPLATE: Final[str] = (
    "https://generativelanguage.googleapis.com/{api_version}/decisions"
)
OPENROUTER_DECISIONS_ENDPOINT: Final[str] = "https://openrouter.ai/api/v1/decisions"
OPENROUTER_DECISION_MODEL: Final[str] = "google/gemini-decision-2"

_PLACEHOLDER_KEYS: Final[frozenset[str]] = frozenset(
    {"", "MY_GEMINI_API_KEY", "YOUR_API_KEY", "REPLACE_ME"}
)

ALLOWED_INCIDENT_MIME_TYPES: Final[Tuple[str, ...]] = (
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/heic",
    "image/heif",
)
MAX_INCIDENT_IMAGE_BYTES: Final[int] = 5 * 1024 * 1024

_PII_STRIP_KEYS: Final[frozenset[str]] = frozenset(
    {
        "customer_note",
        "address_landmark",
        "sku_name",
        "customer_label",
        "phone",
        "email",
        "customer_name",
        "rider_name",
        "street_address",
        "delivery_instructions",
    }
)
_DELIMITER_TAG_RE: Final[re.Pattern[str]] = re.compile(
    r"</?(?:operator_question|telemetry_context_json|system_instruction)(?:\s[^>]*)?>",
    flags=re.IGNORECASE,
)

PRIMARY_BOTTLENECK_CHOICES: Final[Tuple[str, ...]] = (
    "RAIN_SPEED_CLAMP",
    "DS_STOCKOUT",
    "PICKER_SATURATION",
    "FLEET_SHORTAGE",
    "GATE_GRIDLOCK",
    "NOMINAL",
)

RECOMMENDED_PLAYBOOK_CHOICES: Final[Tuple[str, ...]] = (
    "ENABLE_FLEX_NUDGE",
    "TRIGGER_EMERGENCY_FAILOVER_4KM",
    "CAP_BATCH_K2",
    "REBALANCE_SURPLUS_RIDERS",
    "EXPEDITE_EXPRESS_REPICK",
    "MONITOR_ONLY",
)

SLA_RECOVERY_LEVELS: Final[Tuple[str, ...]] = (
    "Low",
    "Moderate",
    "High",
    "Very High",
)

INCIDENT_CATEGORY_CHOICES: Final[Tuple[str, ...]] = (
    "road_breakdown",
    "waterlogging",
    "damaged_parcel",
    "store_congestion",
    "nominal",
)

DAMAGE_SEVERITY_LEVELS: Final[Tuple[str, ...]] = (
    "None",
    "Minor",
    "Moderate",
    "Severe",
)

DECISION_ACTIONS: Final[Tuple[str, ...]] = RECOMMENDED_PLAYBOOK_CHOICES

TRIAGE_QUESTIONS: Final[Dict[str, Dict[str, Any]]] = {
    "primary_bottleneck": {
        "type": "choice",
        "instructions": (
            "Identify the single primary operational bottleneck driving Rapid Flow SLA "
            "or latency pressure in the provided telemetry snapshot."
        ),
        "criteria": {
            "RAIN_SPEED_CLAMP": "Active rainfall or storm enforcing <=18 km/h safety speed cap or waterlogging drag.",
            "DS_STOCKOUT": "Dark store SKU stockout or depleted inventory triggering substitutions or failover.",
            "PICKER_SATURATION": "Dark store picker utilization or picking queue congestion limiting pack throughput.",
            "FLEET_SHORTAGE": "Active fleet dropout, broken-down riders, or insufficient idle riders for backlog.",
            "GATE_GRIDLOCK": "Gated society handover delays, road obstructions, or localized H3 grid congestion.",
            "NOMINAL": "Operations are balanced within target parameters with no acute bottleneck.",
        },
    },
    "escalate_to_crisis_overload": {
        "type": "noul",
        "instructions": (
            "Should operators escalate this Rapid Flow session to CRISIS_OVERLOAD "
            "advisory monitoring based on observed SLA, backlog, disruption, or safety pressure?"
        ),
    },
    "recommended_playbook": {
        "type": "choice",
        "instructions": (
            "Select the highest-leverage advisory-only Rapid Flow playbook for a human operator "
            "without violating speed, fatigue, or batch safety caps."
        ),
        "criteria": {
            "ENABLE_FLEX_NUDGE": "Promote checkout flex-slot nudges to smooth arrival spikes safely.",
            "TRIGGER_EMERGENCY_FAILOVER_4KM": "Keep <=4.0 km emergency cross-store failover and O(1) substitutions active.",
            "CAP_BATCH_K2": "Hold rain-safe micro-batch cap at k<=2 and speed ceiling at <=18.0 km/h.",
            "REBALANCE_SURPLUS_RIDERS": "Issue advisory rider repositioning from surplus stores to stressed H3 cells.",
            "EXPEDITE_EXPRESS_REPICK": "Prioritize picker throughput and express repick/restock coordination.",
            "MONITOR_ONLY": "Maintain standard MILP dispatch and EWMA ETA monitoring with no intervention.",
        },
    },
    "sla_recovery_confidence": {
        "type": "score",
        "instructions": (
            "Rate expected confidence that Rapid Flow can recover or hold the 10-minute SLA "
            "over the next 15-30 minutes under existing safety constraints."
        ),
        "criteria": list(SLA_RECOVERY_LEVELS),
    },
}

INCIDENT_QUESTIONS: Final[Dict[str, Dict[str, Any]]] = {
    "incident_category": {
        "type": "choice",
        "instructions": (
            "Classify the rider, parcel, road, or dark-store incident shown in the attached "
            "photo and sanitized operator note."
        ),
        "criteria": {
            "road_breakdown": "Flat tyre, puncture, mechanical fault, crash, or stalled delivery vehicle.",
            "waterlogging": "Flooded road, deep puddle, standing monsoon water, or impassable wet lane.",
            "damaged_parcel": "Crushed, torn, leaking, spilled, or visibly damaged delivery items or bag.",
            "store_congestion": "Crowded dark-store dispatch zone, blocked racks, or heavy pickup queue.",
            "nominal": "No visible incident, damage, hazard, or congestion requiring escalation.",
        },
    },
    "waterlogging_verified": {
        "type": "noul",
        "instructions": "Does the evidence verify active road waterlogging or flooding hazard?",
    },
    "damage_severity": {
        "type": "score",
        "instructions": "Score the visible physical severity of parcel, vehicle, or road hazard damage.",
        "criteria": list(DAMAGE_SEVERITY_LEVELS),
    },
    "auto_approve_refund": {
        "type": "noul",
        "instructions": (
            "Does visible damage clearly warrant recommending an advisory refund review "
            "(without executing any refund automatically)?"
        ),
    },
    "trigger_rescue_dispatch": {
        "type": "noul",
        "instructions": (
            "Should operators consider triggering advisory mid-trip rescue dispatch "
            "to hand off active orders safely?"
        ),
    },
}

_PLAYBOOK_DESCRIPTIONS: Final[Dict[str, str]] = {
    "ENABLE_FLEX_NUDGE": (
        "Advise lifting checkout flex-slot nudges to smooth demand while keeping "
        "MILP dispatch and safety caps intact."
    ),
    "TRIGGER_EMERGENCY_FAILOVER_4KM": (
        "Advise keeping <=4.0 km emergency failover and O(1) SKU substitution active "
        "while prioritizing stockout replenishment."
    ),
    "CAP_BATCH_K2": (
        "Advise holding rain safety batch cap at k<=2 and speed ceiling at <=18.0 km/h "
        "(16.0 km/h operating) across affected H3 cells."
    ),
    "REBALANCE_SURPLUS_RIDERS": (
        "Advise repositioning surplus idle riders toward high-queue dark stores and "
        "stressed H3 Res-8 demand cells."
    ),
    "EXPEDITE_EXPRESS_REPICK": (
        "Advise expediting picker staging and express repick/restock coordination at "
        "saturated dark stores."
    ),
    "MONITOR_ONLY": (
        "Maintain standard Rapid Flow MILP dispatch, EWMA ETA correction, and "
        "2.5m/2.5km congestion hysteresis. No manual override advised."
    ),
}

EngineMode = Literal["gemini-decision-2", "offline-rubric-fallback"]


class DecisionRubric(BaseModel):
    """Structured Decision 2 rubric probabilities across the 4 triage questions."""

    model_config = ConfigDict(from_attributes=True)

    primary_bottleneck: str = "NOMINAL"
    primary_bottleneck_probabilities: Dict[str, float] = Field(default_factory=dict)
    escalate_to_crisis_overload: float = Field(default=0.0, ge=0.0, le=1.0)
    recommended_playbook: str = "MONITOR_ONLY"
    recommended_playbook_probabilities: Dict[str, float] = Field(default_factory=dict)
    sla_recovery_confidence: float = Field(default=0.0, ge=0.0, le=3.0)
    sla_recovery_label: str = "Low"
    sla_recovery_probabilities: Dict[str, float] = Field(default_factory=dict)
    recommended_action: str = "MONITOR_ONLY"
    rationale: str = ""

    def to_api_payload(
        self,
        usage_output_tokens: Optional[int] = None,
        fallback_reason: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Serialize rubric fields into the API response dictionary contract."""
        prob_items: List[Dict[str, Any]] = []
        for label, prob in self.primary_bottleneck_probabilities.items():
            prob_items.append({"kind": "choice", "label": label, "probability": prob})
        prob_items.append(
            {
                "kind": "noul",
                "label": "escalate_to_crisis_overload",
                "probability": self.escalate_to_crisis_overload,
            }
        )
        for label, prob in self.sla_recovery_probabilities.items():
            prob_items.append({"kind": "score", "label": label, "probability": prob})

        normalized_score = round(
            max(0.0, min(1.0, float(self.sla_recovery_confidence) / 3.0)), 4
        )
        return {
            "choice": self.primary_bottleneck,
            "choice_probabilities": dict(self.primary_bottleneck_probabilities),
            "noul_probability": self.escalate_to_crisis_overload,
            "noul": self.escalate_to_crisis_overload,
            "escalation_noul": self.escalate_to_crisis_overload,
            "score": normalized_score,
            "score_raw": round(float(self.sla_recovery_confidence), 4),
            "score_label": self.sla_recovery_label,
            "score_probabilities": dict(self.sla_recovery_probabilities),
            "playbook_choice": self.recommended_playbook,
            "playbook_probabilities": dict(self.recommended_playbook_probabilities),
            "probabilities": prob_items,
            "usage_output_tokens": usage_output_tokens,
            "fallback_reason": fallback_reason,
        }


class MultimodalIncidentAssessment(BaseModel):
    """Structured evaluation of an attached rider, parcel, or store incident photo."""

    model_config = ConfigDict(from_attributes=True)

    engine_mode: EngineMode = "offline-rubric-fallback"
    model: str = DECISION_MODEL_NAME
    mime_type: str = "image/jpeg"
    payload_bytes: int = 0
    incident_category: str = "nominal"
    category_probabilities: Dict[str, float] = Field(default_factory=dict)
    waterlogging_verified: bool = False
    waterlogging_probability: float = Field(default=0.0, ge=0.0, le=1.0)
    damage_severity: float = Field(default=0.0, ge=0.0, le=3.0)
    damage_severity_label: str = "None"
    damage_severity_probabilities: Dict[str, float] = Field(default_factory=dict)
    auto_approve_refund: bool = False
    auto_approve_refund_probability: float = Field(default=0.0, ge=0.0, le=1.0)
    trigger_rescue_dispatch: bool = False
    trigger_rescue_dispatch_probability: float = Field(default=0.0, ge=0.0, le=1.0)
    requires_rescue: bool = False
    severity_score: float = Field(default=0.0, ge=0.0, le=1.0)
    summary: str = ""
    latency_ms: float = 0.0
    usage_output_tokens: Optional[int] = None
    fallback_reason: Optional[str] = None


class DecisionEvaluationResult(BaseModel):
    """Unified response payload returned by the Gemini Decision 2 adapter."""

    model_config = ConfigDict(from_attributes=True)

    engine_mode: EngineMode = "offline-rubric-fallback"
    model: str = DECISION_MODEL_NAME
    rubric: DecisionRubric
    playbook_summary: str
    cited_signals: List[str] = Field(default_factory=list)
    latency_ms: float = 0.0
    usage_output_tokens: Optional[int] = None
    fallback_reason: Optional[str] = None
    multimodal_incident: Optional[MultimodalIncidentAssessment] = None


def resolve_gemini_api_key() -> Optional[str]:
    """Return GEMINI_API_KEY if set to a non-placeholder, non-OpenRouter key."""
    if "GEMINI_API_KEY" in os.environ:
        raw = os.environ.get("GEMINI_API_KEY")
    else:
        raw = getattr(settings, "GEMINI_API_KEY", None)
    if not raw:
        return None
    cleaned = str(raw).strip()
    if not cleaned or cleaned in _PLACEHOLDER_KEYS:
        return None
    if cleaned.startswith("sk-or-v1-"):
        return None
    return cleaned


def resolve_openrouter_decision_api_key() -> Optional[str]:
    """Return OpenRouter key for Decision 2 only when feature flag is enabled."""
    if not bool(getattr(settings, "ENABLE_OPENROUTER_DECISION2", False)):
        return None
    if "COPILOT_LLM_API_KEY" in os.environ:
        raw = os.environ.get("COPILOT_LLM_API_KEY")
    else:
        raw = getattr(settings, "COPILOT_LLM_API_KEY", None)
    if not raw:
        return None
    cleaned = str(raw).strip()
    if not cleaned or cleaned in _PLACEHOLDER_KEYS:
        return None
    if not cleaned.startswith("sk-or-v1-"):
        return None
    return cleaned


def sanitize_untrusted_text(text: str, *, max_len: int = 2000) -> str:
    """Strip prompt delimiter tags and truncate untrusted user/note text safely."""
    cleaned = _DELIMITER_TAG_RE.sub("", str(text or ""))
    cleaned = cleaned.strip()
    if max_len > 0 and len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip()
    return cleaned


def _strip_pii_recursive(value: Any) -> Any:
    """Recursively drop PII-bearing keys from nested dict/list/tuple telemetry."""
    if isinstance(value, dict):
        return {
            str(k): _strip_pii_recursive(v)
            for k, v in value.items()
            if str(k).lower() not in _PII_STRIP_KEYS
        }
    if isinstance(value, list):
        return [_strip_pii_recursive(item) for item in value]
    if isinstance(value, tuple):
        return [_strip_pii_recursive(item) for item in value]
    return value


def sanitize_telemetry_for_model(context_bundle: Dict[str, Any]) -> Dict[str, Any]:
    """Return a deep-sanitized telemetry dictionary with PII fields removed."""
    if not isinstance(context_bundle, dict):
        return {}
    return _strip_pii_recursive(context_bundle)


def validate_incident_image(
    photo_base64: str,
    mime_type: str = "image/jpeg",
) -> Tuple[bytes, str]:
    """Validate MIME allow-list, strict base64 encoding, non-empty, and <=5MB limit."""
    normalized_mime = (mime_type or "").strip().lower()
    if normalized_mime not in ALLOWED_INCIDENT_MIME_TYPES:
        raise ValueError(
            f"Unsupported incident image MIME type '{normalized_mime}'. "
            f"Allowed: {', '.join(ALLOWED_INCIDENT_MIME_TYPES)}."
        )

    cleaned = str(photo_base64 or "").strip()
    if not cleaned:
        raise ValueError("Incident image payload is empty.")

    if cleaned.lower().startswith("data:"):
        if "," not in cleaned:
            raise ValueError("Malformed data URI for incident image.")
        header, cleaned = cleaned.split(",", 1)
        meta = header[5:]
        parts = [p.strip().lower() for p in meta.split(";") if p.strip()]
        if "base64" not in parts:
            raise ValueError("Incident image data URI must specify ';base64'.")
        uri_mime = next((p for p in parts if "/" in p), "")
        if uri_mime:
            if uri_mime not in ALLOWED_INCIDENT_MIME_TYPES:
                raise ValueError(
                    f"Unsupported incident image MIME type '{uri_mime}'. "
                    f"Allowed: {', '.join(ALLOWED_INCIDENT_MIME_TYPES)}."
                )
            normalized_mime = uri_mime

    compact = re.sub(r"\s+", "", cleaned)
    if not compact:
        raise ValueError("Incident image payload is empty.")

    max_b64_chars = ((MAX_INCIDENT_IMAGE_BYTES + 2) // 3) * 4
    if len(compact) > max_b64_chars + 4:
        raise ValueError(
            f"Incident image exceeds maximum allowed size of {MAX_INCIDENT_IMAGE_BYTES} bytes."
        )

    try:
        raw_bytes = base64.b64decode(compact, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"Invalid base64 encoding for incident image: {exc}") from exc

    if not raw_bytes:
        raise ValueError("Decoded incident image payload is empty.")
    if len(raw_bytes) > MAX_INCIDENT_IMAGE_BYTES:
        raise ValueError(
            f"Incident image size ({len(raw_bytes)} bytes) exceeds "
            f"{MAX_INCIDENT_IMAGE_BYTES} byte limit."
        )
    return raw_bytes, normalized_mime


def _effective_model_name() -> str:
    """Return configured Decision 2 model name with constant fallback."""
    return str(getattr(settings, "DECISION_MODEL_NAME", None) or DECISION_MODEL_NAME).strip()


def _effective_api_version() -> str:
    """Return configured Gemini Decisions API version with constant fallback."""
    return str(getattr(settings, "DECISION_API_VERSION", None) or DECISION_API_VERSION).strip()


def _effective_timeout_sec() -> float:
    """Return strictly bounded Decision 2 timeout in seconds."""
    raw = getattr(settings, "DECISION_TIMEOUT_SEC", 2.5)
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return 2.5
    return max(0.1, val)


def _redact_error(exc: Exception, secrets: Tuple[Optional[str], ...] = ()) -> str:
    """Format an exception message while redacting any configured API keys."""
    msg = str(exc) or type(exc).__name__
    for secret in secrets:
        if secret and len(secret) >= 6:
            msg = msg.replace(secret, "[REDACTED]")
    return msg[:300]


def _build_native_v1beta_client(api_key: str) -> Any:
    """Instantiate a google-genai client targeting the configured v1beta API version."""
    return genai.Client(
        api_key=api_key,
        http_options={"api_version": _effective_api_version()},
    )


def _opt_float(mapping: Any, *keys: str) -> Optional[float]:
    """Return first numeric float found in mapping, or None if missing/null."""
    if not isinstance(mapping, dict):
        return None
    for key in keys:
        val = mapping.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return float(val)
    return None


def _opt_int(mapping: Any, *keys: str) -> Optional[int]:
    """Return first integer value found in mapping, or None if missing/null."""
    val = _opt_float(mapping, *keys)
    return int(val) if val is not None else None


def _normalize_distribution(
    raw_weights: Dict[str, float],
    ordered_keys: Tuple[str, ...],
    *,
    floor: float = 0.0,
) -> Dict[str, float]:
    """Normalize weights across ordered keys so probabilities sum cleanly to 1.0."""
    cleaned = {k: max(floor, float(raw_weights.get(k, 0.0) or 0.0)) for k in ordered_keys}
    total = sum(cleaned.values())
    if total <= 0.0:
        uniform = round(1.0 / len(ordered_keys), 4)
        dist = {k: uniform for k in ordered_keys}
    else:
        dist = {k: round(v / total, 4) for k, v in cleaned.items()}
    drift = round(1.0 - sum(dist.values()), 4)
    if drift != 0.0 and dist:
        top_key = max(dist, key=lambda k: dist[k])
        dist[top_key] = round(max(0.0, min(1.0, dist[top_key] + drift)), 4)
    return dist


def _extract_telemetry_signals(context_bundle: Dict[str, Any]) -> Dict[str, Any]:
    """Extract observed-only normalized signals without inventing missing numbers."""
    bundle = context_bundle if isinstance(context_bundle, dict) else {}
    raw_regime = bundle.get("regime")
    regime = str(raw_regime).strip() if raw_regime not in (None, "") else None
    sim_time_min = _opt_float(bundle, "sim_time_min")
    raw_clock = bundle.get("clock")
    clock = str(raw_clock).strip() if raw_clock not in (None, "") else None

    is_raining = bool(bundle.get("is_raining", False))
    fleet_drop = bool(bundle.get("fleet_drop_active", False))

    kpis = bundle.get("kpis") if isinstance(bundle.get("kpis"), dict) else {}
    pulse_kpi = kpis.get("pulse") if isinstance(kpis.get("pulse"), dict) else {}
    baseline_kpi = kpis.get("baseline") if isinstance(kpis.get("baseline"), dict) else {}

    backlog = _opt_float(pulse_kpi, "active_backlog", "backlog")
    sla_pct = _opt_float(pulse_kpi, "within_sla_pct", "sla_pct")
    eta_mae = _opt_float(pulse_kpi, "eta_mae_min")
    avg_deliv = _opt_float(pulse_kpi, "avg_delivery_min", "avg_deliv_min")
    base_sla = _opt_float(baseline_kpi, "within_sla_pct", "sla_pct")
    base_deliv = _opt_float(baseline_kpi, "avg_delivery_min", "avg_deliv_min")
    base_mae = _opt_float(baseline_kpi, "eta_mae_min")
    max_speed_dry = _opt_float(pulse_kpi, "max_speed_dry_kmh")
    max_speed_rain = _opt_float(pulse_kpi, "max_speed_rain_kmh")
    safety_compliant = (
        bool(pulse_kpi["safety_compliant"])
        if isinstance(pulse_kpi.get("safety_compliant"), bool)
        else None
    )
    rain_speed_cap = _opt_float(bundle, "rain_speed_cap_kmh")
    substituted_count = _opt_int(pulse_kpi, "substituted_count")
    failover_count = _opt_int(pulse_kpi, "failover_count")
    flex_nudged_count = _opt_int(pulse_kpi, "flex_nudged_count")

    stores = bundle.get("stores") if isinstance(bundle.get("stores"), list) else []
    stockout_stores = [
        str(s.get("name", s.get("code", f"DS-{s.get('store_id', s.get('id', '?'))}")))
        for s in stores
        if isinstance(s, dict) and s.get("stockout_active")
    ]
    hot_stores = [
        str(s.get("name", s.get("code", f"DS-{s.get('store_id', s.get('id', '?'))}")))
        for s in stores
        if isinstance(s, dict)
        and (_opt_float(s, "picker_utilization", "picker_util") or 0.0) >= 0.85
    ]

    obstacles = (
        bundle.get("active_obstacles")
        if isinstance(bundle.get("active_obstacles"), list)
        else []
    )
    obstacle_types = {
        str(o.get("obstacle_type", "")).upper()
        for o in obstacles
        if isinstance(o, dict)
    }
    has_gate_gridlock = "GATE_GRIDLOCK" in obstacle_types or "ROAD_WATERLOGGING" in obstacle_types
    has_breakdown = "RIDER_BREAKDOWN" in obstacle_types

    rider_summary = (
        bundle.get("rider_summary")
        if isinstance(bundle.get("rider_summary"), dict)
        else (
            bundle.get("riders_summary")
            if isinstance(bundle.get("riders_summary"), dict)
            else {}
        )
    )
    status_counts = (
        rider_summary.get("status_counts")
        if isinstance(rider_summary.get("status_counts"), dict)
        else None
    )
    broken_count = (
        int(status_counts.get("BROKEN_DOWN", 0) or 0)
        if status_counts is not None
        else None
    )
    if broken_count is not None and broken_count > 0:
        has_breakdown = True
    max_consec_work_min = _opt_float(rider_summary, "max_consec_work_min")
    if max_consec_work_min is None:
        max_consec_work_min = _opt_float(pulse_kpi, "max_consec_work_min")

    return {
        "regime": regime,
        "sim_time_min": sim_time_min,
        "clock": clock,
        "is_raining": is_raining,
        "rain_speed_cap_kmh": rain_speed_cap,
        "fleet_drop": fleet_drop,
        "backlog": backlog,
        "sla_pct": sla_pct,
        "eta_mae": eta_mae,
        "avg_deliv": avg_deliv,
        "base_sla": base_sla,
        "base_deliv": base_deliv,
        "base_mae": base_mae,
        "max_speed_dry": max_speed_dry,
        "max_speed_rain": max_speed_rain,
        "max_consec_work_min": max_consec_work_min,
        "safety_compliant": safety_compliant,
        "substituted_count": substituted_count,
        "failover_count": failover_count,
        "flex_nudged_count": flex_nudged_count,
        "stockout_stores": stockout_stores,
        "hot_stores": hot_stores,
        "obstacles": obstacles,
        "obstacle_types": obstacle_types,
        "has_gate_gridlock": has_gate_gridlock,
        "has_breakdown": has_breakdown,
        "broken_count": broken_count,
        "has_stores": bool(stores),
        "has_pulse_kpi": bool(pulse_kpi),
        "has_baseline_kpi": bool(baseline_kpi),
    }


def _collect_cited_signals(sig: Dict[str, Any]) -> List[str]:
    """Build observed-only signal citation strings without inventing missing fields."""
    cited: List[str] = []
    if sig["regime"] is not None:
        cited.append(f"regime={sig['regime']}")
    if sig["sim_time_min"] is not None:
        cited.append(f"sim_time_min={sig['sim_time_min']:.2f}")
    if sig["sla_pct"] is not None:
        cited.append(f"pulse.within_sla_pct={sig['sla_pct']:.1f}%")
    if sig["backlog"] is not None:
        cited.append(f"pulse.active_backlog={int(sig['backlog'])}")
    if sig["avg_deliv"] is not None:
        cited.append(f"pulse.avg_delivery_min={sig['avg_deliv']:.2f}")
    if sig["eta_mae"] is not None:
        cited.append(f"pulse.eta_mae_min={sig['eta_mae']:.2f}")
    if sig["is_raining"]:
        cited.append("weather=RAIN_ACTIVE")
    if sig["fleet_drop"]:
        cited.append("fleet_drop_active=true")
    if sig["stockout_stores"]:
        cited.append(f"stockout_stores={', '.join(sig['stockout_stores'])}")
    if sig["hot_stores"]:
        cited.append(f"hot_stores={', '.join(sig['hot_stores'])}")
    if sig["has_gate_gridlock"]:
        cited.append("obstacle=GATE_GRIDLOCK")
    if sig["broken_count"] is not None and sig["broken_count"] > 0:
        cited.append(f"broken_down_riders={sig['broken_count']}")
    return cited


def _score_to_label(score_val: float, levels: Tuple[str, ...]) -> str:
    """Map a continuous score index in [0, len(levels)-1] to the nearest label."""
    idx = max(0, min(len(levels) - 1, int(round(score_val))))
    return levels[idx]


def _compute_offline_incident_assessment(
    *,
    mime_type: str,
    payload_bytes: int,
    note: str,
    context_bundle: Optional[Dict[str, Any]],
    latency_ms: float,
    fallback_reason: Optional[str],
) -> MultimodalIncidentAssessment:
    """Compute deterministic offline incident triage over sanitized note and context."""
    note_low = sanitize_untrusted_text(note, max_len=500).lower()
    ctx = sanitize_telemetry_for_model(context_bundle or {})
    is_raining = bool(ctx.get("is_raining", False))

    cat_weights: Dict[str, float] = {
        "road_breakdown": 0.12,
        "waterlogging": 0.12,
        "damaged_parcel": 0.12,
        "store_congestion": 0.12,
        "nominal": 0.52,
    }
    damage_weights: Dict[str, float] = {
        "None": 0.55,
        "Minor": 0.25,
        "Moderate": 0.13,
        "Severe": 0.07,
    }
    water_prob = 0.08
    refund_prob = 0.06
    rescue_prob = 0.08

    if any(
        tok in note_low
        for tok in ("flat", "tyre", "tire", "crash", "breakdown", "engine", "puncture", "stall")
    ):
        cat_weights["road_breakdown"] += 1.60
        cat_weights["nominal"] *= 0.20
        damage_weights = {"None": 0.06, "Minor": 0.18, "Moderate": 0.42, "Severe": 0.34}
        rescue_prob = 0.86
    if any(tok in note_low for tok in ("flood", "water", "waterlog", "submerge", "puddle", "monsoon")):
        cat_weights["waterlogging"] += 1.60
        cat_weights["nominal"] *= 0.20
        water_prob = 0.85
        rescue_prob = max(rescue_prob, 0.72)
        damage_weights["Moderate"] += 0.22
        damage_weights["None"] *= 0.35
    elif is_raining:
        cat_weights["waterlogging"] += 0.35
        water_prob = max(water_prob, 0.42)
    if any(tok in note_low for tok in ("spill", "broken", "damage", "leak", "crush", "torn", "cracked")):
        cat_weights["damaged_parcel"] += 1.65
        cat_weights["nominal"] *= 0.20
        damage_weights = {"None": 0.04, "Minor": 0.20, "Moderate": 0.44, "Severe": 0.32}
        refund_prob = 0.78
    if any(tok in note_low for tok in ("queue", "crowd", "rack", "store", "congestion", "gridlock", "gate")):
        cat_weights["store_congestion"] += 1.45
        cat_weights["nominal"] *= 0.25
        damage_weights["Minor"] += 0.18

    cat_probs = _normalize_distribution(cat_weights, INCIDENT_CATEGORY_CHOICES, floor=0.01)
    dmg_probs = _normalize_distribution(damage_weights, DAMAGE_SEVERITY_LEVELS, floor=0.01)
    category = max(cat_probs, key=lambda k: cat_probs[k])
    damage_sev = round(
        sum(idx * dmg_probs[lvl] for idx, lvl in enumerate(DAMAGE_SEVERITY_LEVELS)), 4
    )
    damage_label = _score_to_label(damage_sev, DAMAGE_SEVERITY_LEVELS)

    water_verified = water_prob >= 0.5
    auto_refund = refund_prob >= 0.5
    trigger_rescue = rescue_prob >= 0.5

    summary = (
        f"Offline rubric triage accepted {payload_bytes} bytes ({mime_type}); "
        f"tentative category='{category}', damage='{damage_label}', "
        f"rescue_prob={rescue_prob:.2f}. Pixel-level inspection unavailable without "
        "live Gemini Decision 2 access."
    )
    return MultimodalIncidentAssessment(
        engine_mode="offline-rubric-fallback",
        model=f"{_effective_model_name()}:offline-rubric",
        mime_type=mime_type,
        payload_bytes=payload_bytes,
        incident_category=category,
        category_probabilities=cat_probs,
        waterlogging_verified=water_verified,
        waterlogging_probability=round(water_prob, 4),
        damage_severity=damage_sev,
        damage_severity_label=damage_label,
        damage_severity_probabilities=dmg_probs,
        auto_approve_refund=auto_refund,
        auto_approve_refund_probability=round(refund_prob, 4),
        trigger_rescue_dispatch=trigger_rescue,
        trigger_rescue_dispatch_probability=round(rescue_prob, 4),
        requires_rescue=trigger_rescue,
        severity_score=round(max(0.0, min(1.0, damage_sev / 3.0)), 4),
        summary=summary,
        latency_ms=round(latency_ms, 2),
        usage_output_tokens=None,
        fallback_reason=fallback_reason,
    )


def _compute_offline_rubric(
    question: str,
    context_bundle: Dict[str, Any],
    *,
    incident_assessment: Optional[MultimodalIncidentAssessment] = None,
) -> Tuple[DecisionRubric, str, List[str]]:
    """Compute a deterministic, telemetry-grounded 4-question rubric offline."""
    sig = _extract_telemetry_signals(context_bundle)
    q_low = sanitize_untrusted_text(question, max_len=2000).lower()
    cited = _collect_cited_signals(sig)

    bottleneck_w: Dict[str, float] = {k: 0.08 for k in PRIMARY_BOTTLENECK_CHOICES}
    bottleneck_w["NOMINAL"] = 0.65

    playbook_w: Dict[str, float] = {k: 0.08 for k in RECOMMENDED_PLAYBOOK_CHOICES}
    playbook_w["MONITOR_ONLY"] = 0.65

    escalate = 0.08
    recovery_w: Dict[str, float] = {
        "Low": 0.08,
        "Moderate": 0.18,
        "High": 0.40,
        "Very High": 0.34,
    }

    regime_upper = (sig["regime"] or "").upper()
    if sig["is_raining"] or "RAIN" in regime_upper:
        bottleneck_w["RAIN_SPEED_CLAMP"] += 1.45
        bottleneck_w["NOMINAL"] *= 0.25
        playbook_w["CAP_BATCH_K2"] += 1.40
        playbook_w["MONITOR_ONLY"] *= 0.25
        escalate += 0.20
        recovery_w["Low"] += 0.12
        recovery_w["Moderate"] += 0.25
        recovery_w["Very High"] *= 0.45

    if sig["stockout_stores"] or "STOCKOUT" in regime_upper:
        bottleneck_w["DS_STOCKOUT"] += 1.55
        bottleneck_w["NOMINAL"] *= 0.25
        playbook_w["TRIGGER_EMERGENCY_FAILOVER_4KM"] += 1.50
        playbook_w["MONITOR_ONLY"] *= 0.25
        escalate += 0.22
        recovery_w["Low"] += 0.14
        recovery_w["Moderate"] += 0.20
        recovery_w["Very High"] *= 0.40

    if sig["hot_stores"]:
        bottleneck_w["PICKER_SATURATION"] += 1.35
        bottleneck_w["NOMINAL"] *= 0.30
        playbook_w["EXPEDITE_EXPRESS_REPICK"] += 1.25
        playbook_w["ENABLE_FLEX_NUDGE"] += 0.45
        playbook_w["MONITOR_ONLY"] *= 0.30
        escalate += 0.16
        recovery_w["Moderate"] += 0.20

    if sig["fleet_drop"] or sig["has_breakdown"] or (sig["backlog"] is not None and sig["backlog"] >= 12):
        bottleneck_w["FLEET_SHORTAGE"] += 1.40
        bottleneck_w["NOMINAL"] *= 0.28
        playbook_w["REBALANCE_SURPLUS_RIDERS"] += 1.35
        playbook_w["ENABLE_FLEX_NUDGE"] += 0.40
        playbook_w["MONITOR_ONLY"] *= 0.25
        escalate += 0.24
        recovery_w["Low"] += 0.18
        recovery_w["Moderate"] += 0.20
        recovery_w["Very High"] *= 0.40

    if sig["has_gate_gridlock"] or "gridlock" in q_low or "gate" in q_low:
        bottleneck_w["GATE_GRIDLOCK"] += 1.25
        bottleneck_w["NOMINAL"] *= 0.35
        playbook_w["ENABLE_FLEX_NUDGE"] += 0.90
        escalate += 0.12

    if "CRISIS" in regime_upper:
        escalate = max(escalate, 0.85)
        recovery_w["Low"] += 0.45
        recovery_w["High"] *= 0.35
        recovery_w["Very High"] *= 0.20

    if sig["sla_pct"] is not None:
        if sig["sla_pct"] < 65.0:
            escalate += 0.28
            recovery_w["Low"] += 0.50
            recovery_w["Very High"] *= 0.15
        elif sig["sla_pct"] < 80.0:
            escalate += 0.16
            recovery_w["Moderate"] += 0.30
            recovery_w["Very High"] *= 0.40

    if incident_assessment is not None:
        if incident_assessment.waterlogging_verified:
            bottleneck_w["RAIN_SPEED_CLAMP"] += 0.90
            playbook_w["CAP_BATCH_K2"] += 0.70
            cited.append("incident_photo=waterlogging")
        if incident_assessment.trigger_rescue_dispatch:
            bottleneck_w["FLEET_SHORTAGE"] += 0.90
            playbook_w["REBALANCE_SURPLUS_RIDERS"] += 0.85
            escalate += 0.22
            cited.append(f"incident_photo={incident_assessment.incident_category}")

    if "rain" in q_low or "monsoon" in q_low or "weather" in q_low:
        bottleneck_w["RAIN_SPEED_CLAMP"] += 0.25
        playbook_w["CAP_BATCH_K2"] += 0.25
    if "stock" in q_low or "sku" in q_low or "failover" in q_low:
        bottleneck_w["DS_STOCKOUT"] += 0.25
        playbook_w["TRIGGER_EMERGENCY_FAILOVER_4KM"] += 0.25
    if "nudge" in q_low or "flex" in q_low:
        playbook_w["ENABLE_FLEX_NUDGE"] += 0.35
    if "picker" in q_low or "repick" in q_low:
        bottleneck_w["PICKER_SATURATION"] += 0.25
        playbook_w["EXPEDITE_EXPRESS_REPICK"] += 0.25
    if "fleet" in q_low or "rider" in q_low or "rebalance" in q_low:
        bottleneck_w["FLEET_SHORTAGE"] += 0.25
        playbook_w["REBALANCE_SURPLUS_RIDERS"] += 0.25

    bottleneck_probs = _normalize_distribution(
        bottleneck_w, PRIMARY_BOTTLENECK_CHOICES, floor=0.01
    )
    playbook_probs = _normalize_distribution(
        playbook_w, RECOMMENDED_PLAYBOOK_CHOICES, floor=0.01
    )
    recovery_probs = _normalize_distribution(
        recovery_w, SLA_RECOVERY_LEVELS, floor=0.01
    )

    primary_bottleneck = max(bottleneck_probs, key=lambda k: bottleneck_probs[k])
    recommended_playbook = max(playbook_probs, key=lambda k: playbook_probs[k])
    sla_recovery_conf = round(
        sum(idx * recovery_probs[lvl] for idx, lvl in enumerate(SLA_RECOVERY_LEVELS)), 4
    )
    sla_recovery_label = _score_to_label(sla_recovery_conf, SLA_RECOVERY_LEVELS)
    escalate = round(max(0.01, min(0.99, escalate)), 4)

    sla_str = f"{sig['sla_pct']:.1f}%" if sig["sla_pct"] is not None else "insufficient telemetry"
    backlog_str = str(int(sig["backlog"])) if sig["backlog"] is not None else "insufficient telemetry"
    regime_str = sig["regime"] if sig["regime"] is not None else "insufficient telemetry"
    rationale = (
        f"Offline rubric evaluated regime={regime_str}, SLA={sla_str}, "
        f"backlog={backlog_str}, obstacles={len(sig['obstacles'])}."
    )
    playbook_text = _PLAYBOOK_DESCRIPTIONS.get(
        recommended_playbook, _PLAYBOOK_DESCRIPTIONS["MONITOR_ONLY"]
    )
    summary = (
        f"[{primary_bottleneck} -> {recommended_playbook} | "
        f"p={bottleneck_probs[primary_bottleneck]:.2f} | "
        f"escalate={escalate:.2f} | "
        f"recovery={sla_recovery_label}] {playbook_text}"
    )

    rubric = DecisionRubric(
        primary_bottleneck=primary_bottleneck,
        primary_bottleneck_probabilities=bottleneck_probs,
        escalate_to_crisis_overload=escalate,
        recommended_playbook=recommended_playbook,
        recommended_playbook_probabilities=playbook_probs,
        sla_recovery_confidence=sla_recovery_conf,
        sla_recovery_label=sla_recovery_label,
        sla_recovery_probabilities=recovery_probs,
        recommended_action=recommended_playbook,
        rationale=rationale,
    )
    return rubric, summary, cited


def _to_plain_dict(obj: Any) -> Dict[str, Any]:
    """Convert an SDK response or Pydantic object into a plain dictionary."""
    if isinstance(obj, dict):
        return obj
    if hasattr(obj, "model_dump"):
        dumped = obj.model_dump()
        if isinstance(dumped, dict):
            return dumped
    out: Dict[str, Any] = {}
    for attr in ("decisions", "answers", "usage"):
        val = getattr(obj, attr, None)
        if val is not None:
            out[attr] = val
    return out


def _extract_usage_output_tokens(data: Dict[str, Any]) -> Optional[int]:
    """Extract usage.total_output_tokens (preserving explicit 0) if present."""
    usage = data.get("usage")
    if usage is None:
        return None
    usage_dict: Dict[str, Any] = (
        usage
        if isinstance(usage, dict)
        else (
            usage.model_dump()
            if hasattr(usage, "model_dump")
            else {
                "total_output_tokens": getattr(usage, "total_output_tokens", None),
                "output_tokens": getattr(usage, "output_tokens", None),
            }
        )
    )
    for key in ("total_output_tokens", "output_tokens"):
        val = usage_dict.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return int(val)
    return None


def _answer_to_dict(ans: Any) -> Dict[str, Any]:
    """Convert an individual decision answer object into a plain dictionary."""
    if isinstance(ans, dict):
        return ans
    if hasattr(ans, "model_dump"):
        dumped = ans.model_dump()
        if isinstance(dumped, dict):
            return dumped
    out: Dict[str, Any] = {}
    for attr in ("choice", "probabilities", "noul", "score", "legend", "confidence"):
        val = getattr(ans, attr, None)
        if val is not None:
            out[attr] = val
    return out


def _extract_answers_map(data: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    """Extract the decisions/answers mapping from a Decisions API response."""
    raw_map = data.get("decisions")
    if not isinstance(raw_map, dict) or not raw_map:
        raw_map = data.get("answers")
    if not isinstance(raw_map, dict) or not raw_map:
        raise ValueError("Decisions API response missing 'decisions'/'answers' mapping.")
    return {str(k): _answer_to_dict(v) for k, v in raw_map.items()}


def _parse_choice_answer(
    ans: Optional[Dict[str, Any]],
    choices: Tuple[str, ...],
    fallback_probs: Dict[str, float],
) -> Tuple[str, Dict[str, float]]:
    """Parse a choice answer and normalized probability distribution."""
    if not ans:
        top = max(fallback_probs, key=lambda k: fallback_probs[k])
        return top, dict(fallback_probs)

    raw_probs = ans.get("probabilities")
    if isinstance(raw_probs, dict) and raw_probs:
        probs = _normalize_distribution(
            {str(k): float(v) for k, v in raw_probs.items() if isinstance(v, (int, float))},
            choices,
            floor=0.0,
        )
    else:
        probs = dict(fallback_probs)

    raw_choice = ans.get("choice")
    if isinstance(raw_choice, dict):
        raw_choice = raw_choice.get("selected_option") or raw_choice.get("choice")
    if isinstance(raw_choice, str) and raw_choice in choices:
        selected = raw_choice
    else:
        selected = max(probs, key=lambda k: probs[k])
    return selected, probs


def _parse_noul_answer(ans: Optional[Dict[str, Any]], fallback: float) -> float:
    """Parse a calibrated binary noul probability clamped to [0.0, 1.0]."""
    if not ans:
        return round(max(0.0, min(1.0, float(fallback))), 4)
    raw = ans.get("noul")
    if isinstance(raw, dict):
        raw = raw.get("probability", raw.get("yes", raw.get("value")))
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return round(max(0.0, min(1.0, float(raw))), 4)
    return round(max(0.0, min(1.0, float(fallback))), 4)


def _parse_score_answer(
    ans: Optional[Dict[str, Any]],
    levels: Tuple[str, ...],
    fallback_score: float,
    fallback_probs: Dict[str, float],
) -> Tuple[float, str, Dict[str, float]]:
    """Parse an ordered score answer using probabilities and legend mapping."""
    if not ans:
        score = round(max(0.0, min(float(len(levels) - 1), fallback_score)), 4)
        return score, _score_to_label(score, levels), dict(fallback_probs)

    raw_probs = ans.get("probabilities")
    raw_legend = ans.get("legend") if isinstance(ans.get("legend"), dict) else {}
    mapped: Dict[str, float] = {}
    if isinstance(raw_probs, dict) and raw_probs:
        for raw_key, raw_val in raw_probs.items():
            if not isinstance(raw_val, (int, float)) or isinstance(raw_val, bool):
                continue
            key_str = str(raw_key)
            label = str(raw_legend.get(key_str, key_str))
            if label in levels:
                mapped[label] = float(raw_val)
            elif key_str.isdigit() and 0 <= int(key_str) < len(levels):
                mapped[levels[int(key_str)]] = float(raw_val)

    probs = (
        _normalize_distribution(mapped, levels, floor=0.0)
        if mapped
        else dict(fallback_probs)
    )
    raw_score = ans.get("score")
    if isinstance(raw_score, (int, float)) and not isinstance(raw_score, bool):
        score = float(raw_score)
    else:
        score = sum(idx * probs[lvl] for idx, lvl in enumerate(levels))
    score = round(max(0.0, min(float(len(levels) - 1), score)), 4)
    return score, _score_to_label(score, levels), probs


def _parse_triage_response(
    response: Any,
    fallback_rubric: DecisionRubric,
    cited: List[str],
) -> Tuple[DecisionRubric, str, Optional[int]]:
    """Parse a 4-question Decisions API triage response into DecisionRubric."""
    data = _to_plain_dict(response)
    answers = _extract_answers_map(data)
    output_tokens = _extract_usage_output_tokens(data)

    primary_bottleneck, bottleneck_probs = _parse_choice_answer(
        answers.get("primary_bottleneck"),
        PRIMARY_BOTTLENECK_CHOICES,
        fallback_rubric.primary_bottleneck_probabilities,
    )
    escalate = _parse_noul_answer(
        answers.get("escalate_to_crisis_overload"),
        fallback_rubric.escalate_to_crisis_overload,
    )
    recommended_playbook, playbook_probs = _parse_choice_answer(
        answers.get("recommended_playbook"),
        RECOMMENDED_PLAYBOOK_CHOICES,
        fallback_rubric.recommended_playbook_probabilities,
    )
    sla_score, sla_label, sla_probs = _parse_score_answer(
        answers.get("sla_recovery_confidence"),
        SLA_RECOVERY_LEVELS,
        fallback_rubric.sla_recovery_confidence,
        fallback_rubric.sla_recovery_probabilities,
    )

    rationale = (
        f"Gemini Decision 2 evaluated {len(cited)} telemetry signals: "
        f"bottleneck={primary_bottleneck}, escalate={escalate:.2f}, "
        f"playbook={recommended_playbook}, sla_recovery={sla_label} ({sla_score:.2f}/3)."
    )
    playbook_text = _PLAYBOOK_DESCRIPTIONS.get(
        recommended_playbook, _PLAYBOOK_DESCRIPTIONS["MONITOR_ONLY"]
    )
    summary = (
        f"[{primary_bottleneck} -> {recommended_playbook} | "
        f"p={bottleneck_probs[primary_bottleneck]:.2f} | "
        f"escalate={escalate:.2f} | recovery={sla_label}] {playbook_text}"
    )
    rubric = DecisionRubric(
        primary_bottleneck=primary_bottleneck,
        primary_bottleneck_probabilities=bottleneck_probs,
        escalate_to_crisis_overload=escalate,
        recommended_playbook=recommended_playbook,
        recommended_playbook_probabilities=playbook_probs,
        sla_recovery_confidence=sla_score,
        sla_recovery_label=sla_label,
        sla_recovery_probabilities=sla_probs,
        recommended_action=recommended_playbook,
        rationale=rationale,
    )
    return rubric, summary, output_tokens


def _parse_incident_response(
    response: Any,
    fallback: MultimodalIncidentAssessment,
    *,
    model_used: str,
    mime_type: str,
    payload_bytes: int,
    latency_ms: float,
) -> MultimodalIncidentAssessment:
    """Parse a 5-question Decisions API incident response."""
    data = _to_plain_dict(response)
    answers = _extract_answers_map(data)
    output_tokens = _extract_usage_output_tokens(data)

    category, cat_probs = _parse_choice_answer(
        answers.get("incident_category"),
        INCIDENT_CATEGORY_CHOICES,
        fallback.category_probabilities,
    )
    water_prob = _parse_noul_answer(
        answers.get("waterlogging_verified"), fallback.waterlogging_probability
    )
    dmg_score, dmg_label, dmg_probs = _parse_score_answer(
        answers.get("damage_severity"),
        DAMAGE_SEVERITY_LEVELS,
        fallback.damage_severity,
        fallback.damage_severity_probabilities,
    )
    refund_prob = _parse_noul_answer(
        answers.get("auto_approve_refund"), fallback.auto_approve_refund_probability
    )
    rescue_prob = _parse_noul_answer(
        answers.get("trigger_rescue_dispatch"),
        fallback.trigger_rescue_dispatch_probability,
    )

    water_verified = water_prob >= 0.5
    auto_refund = refund_prob >= 0.5
    trigger_rescue = rescue_prob >= 0.5

    summary = (
        f"Gemini Decision 2 classified photo as '{category}' "
        f"(damage={dmg_label} {dmg_score:.2f}/3, waterlogging={water_prob:.2f}, "
        f"refund_review={refund_prob:.2f}, rescue={rescue_prob:.2f}). Advisory only."
    )
    return MultimodalIncidentAssessment(
        engine_mode="gemini-decision-2",
        model=model_used,
        mime_type=mime_type,
        payload_bytes=payload_bytes,
        incident_category=category,
        category_probabilities=cat_probs,
        waterlogging_verified=water_verified,
        waterlogging_probability=water_prob,
        damage_severity=dmg_score,
        damage_severity_label=dmg_label,
        damage_severity_probabilities=dmg_probs,
        auto_approve_refund=auto_refund,
        auto_approve_refund_probability=refund_prob,
        trigger_rescue_dispatch=trigger_rescue,
        trigger_rescue_dispatch_probability=rescue_prob,
        requires_rescue=trigger_rescue,
        severity_score=round(max(0.0, min(1.0, dmg_score / 3.0)), 4),
        summary=summary,
        latency_ms=round(latency_ms, 2),
        usage_output_tokens=output_tokens,
        fallback_reason=None,
    )


def _build_native_input_blocks(
    text: str,
    image_b64: Optional[str] = None,
    mime_type: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Build native Gemini Decisions API multimodal input blocks."""
    blocks: List[Dict[str, Any]] = [{"type": "text", "text": text}]
    if image_b64 and mime_type:
        blocks.append(
            {
                "type": "image",
                "data": image_b64,
                "mime_type": mime_type,
                "resolution": "low",
            }
        )
    return blocks


def _build_openrouter_input_blocks(
    text: str,
    image_b64: Optional[str] = None,
    mime_type: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Build OpenRouter Decisions API multimodal input blocks using image_url."""
    blocks: List[Dict[str, Any]] = [{"type": "text", "text": text}]
    if image_b64 and mime_type:
        blocks.append(
            {
                "type": "image_url",
                "image_url": {"url": f"data:{mime_type};base64,{image_b64}"},
            }
        )
    return blocks


async def _call_native_sdk_async(
    client: Any,
    *,
    model: str,
    input_blocks: List[Dict[str, Any]],
    questions: Dict[str, Dict[str, Any]],
    timeout_sec: float,
) -> Any:
    """Invoke native SDK client.decisions.create asynchronously with strict timeout."""
    aio_ns = getattr(client, "aio", None)
    aio_decisions = getattr(aio_ns, "decisions", None) if aio_ns is not None else None
    if aio_decisions is not None and callable(getattr(aio_decisions, "create", None)):
        coro = aio_decisions.create(
            model=model,
            input=input_blocks,
            questions=questions,
        )
        return await asyncio.wait_for(coro, timeout=timeout_sec)
    return await asyncio.wait_for(
        asyncio.to_thread(
            client.decisions.create,
            model=model,
            input=input_blocks,
            questions=questions,
        ),
        timeout=timeout_sec,
    )


async def _call_native_rest_async(
    api_key: str,
    *,
    model: str,
    api_version: str,
    input_blocks: List[Dict[str, Any]],
    questions: Dict[str, Dict[str, Any]],
    timeout_sec: float,
) -> Dict[str, Any]:
    """Invoke Gemini Decisions v1beta REST endpoint asynchronously via httpx."""
    endpoint = NATIVE_DECISIONS_ENDPOINT_TEMPLATE.format(api_version=api_version)
    headers = {
        "x-goog-api-key": api_key,
        "Content-Type": "application/json",
    }
    payload = {
        "model": model,
        "input": input_blocks,
        "questions": questions,
    }
    async with httpx.AsyncClient(timeout=timeout_sec) as http_client:
        resp = await asyncio.wait_for(
            http_client.post(endpoint, headers=headers, json=payload),
            timeout=timeout_sec,
        )
        resp.raise_for_status()
        body = resp.json()
    if not isinstance(body, dict):
        raise ValueError("Native Decisions REST response must be a JSON object.")
    return body


async def _call_openrouter_decisions_async(
    api_key: str,
    *,
    input_blocks: List[Dict[str, Any]],
    questions: Dict[str, Dict[str, Any]],
    timeout_sec: float,
) -> Dict[str, Any]:
    """Invoke optional OpenRouter Decisions endpoint asynchronously via httpx."""
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": OPENROUTER_DECISION_MODEL,
        "input": input_blocks,
        "questions": questions,
    }
    async with httpx.AsyncClient(timeout=timeout_sec) as http_client:
        resp = await asyncio.wait_for(
            http_client.post(
                OPENROUTER_DECISIONS_ENDPOINT, headers=headers, json=payload
            ),
            timeout=timeout_sec,
        )
        resp.raise_for_status()
        body = resp.json()
    if not isinstance(body, dict):
        raise ValueError("OpenRouter Decisions response must be a JSON object.")
    return body


# Conservative rate-limit guard kept ~25% below Gemini Decision 2 limits
# (200 RPM / 50K TPM / 10K RPD) so live demos never trip 429 exhaustion.
DECISION_MAX_RPM: Final[int] = 150
DECISION_MAX_TPM: Final[int] = 38_000
DECISION_MAX_RPD: Final[int] = 7_500
DECISION_CACHE_TTL_SEC: Final[float] = 45.0
DECISION_CACHE_MAX_ENTRIES: Final[int] = 128

_RATE_LOCK = threading.Lock()
_REQ_WINDOW: Deque[Tuple[float, int]] = deque()  # (monotonic_ts, tokens_charged)
_DAILY_DAY: str = ""
_DAILY_COUNT: int = 0
_RESPONSE_CACHE: Dict[str, Tuple[float, Any, str]] = {}  # hash -> (expires_mono, response, model)


def _estimate_request_tokens(
    input_blocks: List[Dict[str, Any]],
    questions: Dict[str, Dict[str, Any]],
) -> int:
    """Conservatively estimate total tokens (input + rubric output headroom)."""
    text_chars = len(json.dumps(questions, ensure_ascii=False))
    image_tokens = 0
    for block in input_blocks:
        btype = str(block.get("type", ""))
        if btype == "text":
            text_chars += len(str(block.get("text", "")))
        elif btype in ("image", "image_url"):
            image_tokens += 300
    # Conservative ~3 chars/token + 180 output token buffer for calibrated probs
    return max(64, (text_chars // 3) + image_tokens + 180)


def _decision_cache_key(
    input_blocks: List[Dict[str, Any]],
    questions: Dict[str, Dict[str, Any]],
    model_name: str,
) -> str:
    """Build deterministic SHA-256 cache key for deduplicating identical calls."""
    hasher = hashlib.sha256()
    hasher.update(model_name.encode("utf-8"))
    hasher.update(json.dumps(questions, sort_keys=True, ensure_ascii=False).encode("utf-8"))
    for block in input_blocks:
        btype = str(block.get("type", ""))
        hasher.update(btype.encode("utf-8"))
        if btype == "text":
            hasher.update(str(block.get("text", "")).encode("utf-8"))
        elif btype == "image":
            hasher.update(str(block.get("mime_type", "")).encode("utf-8"))
            hasher.update(hashlib.sha256(str(block.get("data", "")).encode("ascii")).digest())
        elif btype == "image_url":
            url = str((block.get("image_url") or {}).get("url", ""))
            hasher.update(hashlib.sha256(url.encode("utf-8")).digest())
    return hasher.hexdigest()


def _prune_rate_window(now_mono: float) -> Tuple[int, int, str]:
    """Prune expired 60s entries and reset UTC day bucket (caller holds _RATE_LOCK)."""
    global _DAILY_DAY, _DAILY_COUNT
    cutoff = now_mono - 60.0
    while _REQ_WINDOW and _REQ_WINDOW[0][0] <= cutoff:
        _REQ_WINDOW.popleft()
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if _DAILY_DAY != today:
        _DAILY_DAY = today
        _DAILY_COUNT = 0
    used_rpm = len(_REQ_WINDOW)
    used_tpm = sum(tok for _, tok in _REQ_WINDOW)
    return used_rpm, used_tpm, today


def _try_acquire_decision_budget(est_tokens: int) -> Tuple[bool, Optional[str]]:
    """Reserve budget if safely below RPM/TPM/RPD caps; otherwise return skip reason."""
    global _DAILY_COUNT
    now_mono = time.monotonic()
    with _RATE_LOCK:
        used_rpm, used_tpm, _ = _prune_rate_window(now_mono)
        if used_rpm + 1 > DECISION_MAX_RPM:
            return False, f"rate_guard: rpm {used_rpm}/{DECISION_MAX_RPM} (limit 200)"
        if used_tpm + est_tokens > DECISION_MAX_TPM:
            return False, f"rate_guard: tpm {used_tpm}+{est_tokens}/{DECISION_MAX_TPM} (limit 50k)"
        if _DAILY_COUNT + 1 > DECISION_MAX_RPD:
            return False, f"rate_guard: rpd {_DAILY_COUNT}/{DECISION_MAX_RPD} (limit 10k)"
        _REQ_WINDOW.append((now_mono, est_tokens))
        _DAILY_COUNT += 1
        return True, None


def _reconcile_decision_tokens(est_tokens: int, resp: Any) -> None:
    """Best-effort update with actual API total_output_tokens if reported."""
    data = _to_plain_dict(resp) if not isinstance(resp, dict) else resp
    usage = data.get("usage")
    if isinstance(usage, dict):
        actual_total = usage.get("total_tokens")
        if isinstance(actual_total, (int, float)) and not isinstance(actual_total, bool):
            actual = max(1, int(actual_total))
            with _RATE_LOCK:
                if _REQ_WINDOW:
                    ts, prev = _REQ_WINDOW[-1]
                    if prev == est_tokens:
                        _REQ_WINDOW[-1] = (ts, actual)


def _cache_get(key: str) -> Optional[Tuple[Any, str]]:
    """Return the cached decision and model if the entry is still fresh."""
    now_mono = time.monotonic()
    with _RATE_LOCK:
        entry = _RESPONSE_CACHE.get(key)
        if entry is None:
            return None
        expires, resp, model = entry
        if now_mono >= expires:
            _RESPONSE_CACHE.pop(key, None)
            return None
        return resp, model


def _cache_put(key: str, resp: Any, model: str) -> None:
    """Cache a decision, evicting expired entries first when capacity is reached."""
    now_mono = time.monotonic()
    with _RATE_LOCK:
        if len(_RESPONSE_CACHE) >= DECISION_CACHE_MAX_ENTRIES:
            expired = [k for k, (exp, _, _) in _RESPONSE_CACHE.items() if now_mono >= exp]
            for k in expired:
                _RESPONSE_CACHE.pop(k, None)
            if len(_RESPONSE_CACHE) >= DECISION_CACHE_MAX_ENTRIES:
                oldest = next(iter(_RESPONSE_CACHE))
                _RESPONSE_CACHE.pop(oldest, None)
        _RESPONSE_CACHE[key] = (now_mono + DECISION_CACHE_TTL_SEC, resp, model)


def get_decision_quota_status() -> Dict[str, Any]:
    """Return current process-local Decision 2 rate-guard usage and cache count."""
    now_mono = time.monotonic()
    with _RATE_LOCK:
        used_rpm, used_tpm, today = _prune_rate_window(now_mono)
        return {
            "utc_day": today,
            "rpm_used": used_rpm,
            "rpm_cap": DECISION_MAX_RPM,
            "rpm_provider_limit": 200,
            "tpm_used": used_tpm,
            "tpm_cap": DECISION_MAX_TPM,
            "tpm_provider_limit": 50_000,
            "rpd_used": _DAILY_COUNT,
            "rpd_cap": DECISION_MAX_RPD,
            "rpd_provider_limit": 10_000,
            "cache_entries": len(_RESPONSE_CACHE),
            "cache_ttl_sec": DECISION_CACHE_TTL_SEC,
        }


async def _dispatch_decisions_async(
    *,
    native_input_blocks: List[Dict[str, Any]],
    openrouter_input_blocks: List[Dict[str, Any]],
    questions: Dict[str, Dict[str, Any]],
    client: Optional[Any],
) -> Tuple[Optional[Any], str, Optional[str]]:
    """Execute Decision 2 transport chain: cache -> budget guard -> native SDK -> REST -> OpenRouter."""
    model_name = _effective_model_name()
    api_version = _effective_api_version()
    timeout_sec = _effective_timeout_sec()
    gemini_key = resolve_gemini_api_key()
    openrouter_key = resolve_openrouter_decision_api_key()
    errors: List[str] = []

    cache_key: Optional[str] = None
    est_tokens = 0
    if client is None and (gemini_key or openrouter_key):
        cache_key = _decision_cache_key(native_input_blocks, questions, model_name)
        cached = _cache_get(cache_key)
        if cached is not None:
            return cached[0], cached[1], None
        est_tokens = _estimate_request_tokens(native_input_blocks, questions)
        allowed, guard_reason = _try_acquire_decision_budget(est_tokens)
        if not allowed:
            logger.warning("Skipping Decision 2 outbound call (%s)", guard_reason)
            return None, model_name, guard_reason

    active_client = client
    if active_client is None and gemini_key:
        try:
            active_client = _build_native_v1beta_client(gemini_key)
        except Exception as exc:
            errors.append(f"sdk_init: {_redact_error(exc, (gemini_key, openrouter_key))}")

    if active_client is not None:
        if hasattr(active_client, "decisions"):
            try:
                resp = await _call_native_sdk_async(
                    active_client,
                    model=model_name,
                    input_blocks=native_input_blocks,
                    questions=questions,
                    timeout_sec=timeout_sec,
                )
                if cache_key is not None:
                    _reconcile_decision_tokens(est_tokens, resp)
                    _cache_put(cache_key, resp, model_name)
                return resp, model_name, None
            except Exception as exc:
                err_txt = _redact_error(exc, (gemini_key, openrouter_key))
                logger.warning("Gemini Decision 2 SDK call failed: %s", err_txt)
                errors.append(f"sdk: {err_txt}")
        else:
            errors.append(
                "installed google-genai SDK does not expose client.decisions"
            )

    if gemini_key:
        try:
            resp = await _call_native_rest_async(
                gemini_key,
                model=model_name,
                api_version=api_version,
                input_blocks=native_input_blocks,
                questions=questions,
                timeout_sec=timeout_sec,
            )
            if cache_key is not None:
                _reconcile_decision_tokens(est_tokens, resp)
                _cache_put(cache_key, resp, model_name)
            return resp, model_name, None
        except Exception as exc:
            err_txt = _redact_error(exc, (gemini_key, openrouter_key))
            logger.warning("Gemini Decision 2 REST call failed: %s", err_txt)
            errors.append(f"rest: {err_txt}")

    if openrouter_key:
        try:
            resp = await _call_openrouter_decisions_async(
                openrouter_key,
                input_blocks=openrouter_input_blocks,
                questions=questions,
                timeout_sec=timeout_sec,
            )
            if cache_key is not None:
                _reconcile_decision_tokens(est_tokens, resp)
                _cache_put(cache_key, resp, OPENROUTER_DECISION_MODEL)
            return resp, OPENROUTER_DECISION_MODEL, None
        except Exception as exc:
            err_txt = _redact_error(exc, (gemini_key, openrouter_key))
            logger.warning("OpenRouter Decision 2 call failed: %s", err_txt)
            errors.append(f"openrouter: {err_txt}")

    if not errors:
        return None, model_name, "GEMINI_API_KEY unset"
    return None, model_name, "; ".join(errors)


def _run_coro_sync(coro_factory: Callable[[], Coroutine[Any, Any, _T]]) -> _T:
    """Run an async coroutine safely from synchronous code, even inside a running loop."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro_factory())
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(lambda: asyncio.run(coro_factory())).result()


async def evaluate_incident_photo_async(
    photo_base64: str,
    *,
    mime_type: str = "image/jpeg",
    note: str = "",
    context_bundle: Optional[Dict[str, Any]] = None,
    client: Optional[Any] = None,
) -> MultimodalIncidentAssessment:
    """Evaluate a rider/store/parcel incident photo via Decision 2 or offline rubric.

    Raises ``ValueError`` when MIME type, base64 encoding, emptiness, or 5 MB size
    validation fails so API routes can return HTTP 400.
    """
    t0 = time.perf_counter()
    raw_bytes, normalized_mime = validate_incident_image(photo_base64, mime_type)
    clean_b64 = base64.b64encode(raw_bytes).decode("ascii")
    clean_note = sanitize_untrusted_text(note, max_len=500)
    sanitized_ctx = sanitize_telemetry_for_model(context_bundle or {})
    signals = _extract_telemetry_signals(sanitized_ctx)

    summary_ctx = {
        "regime": signals["regime"],
        "is_raining": signals["is_raining"],
        "fleet_drop_active": signals["fleet_drop"],
        "stockout_stores": signals["stockout_stores"],
    }
    text_prompt = (
        "Task: Rapid Flow incident photo triage (advisory only).\n"
        f"Operator note: {clean_note or 'none provided'}\n"
        f"Telemetry context JSON: {json.dumps(summary_ctx, ensure_ascii=False)}"
    )

    native_blocks = _build_native_input_blocks(text_prompt, clean_b64, normalized_mime)
    openrouter_blocks = _build_openrouter_input_blocks(
        text_prompt, clean_b64, normalized_mime
    )
    response, model_used, fallback_reason = await _dispatch_decisions_async(
        native_input_blocks=native_blocks,
        openrouter_input_blocks=openrouter_blocks,
        questions=INCIDENT_QUESTIONS,
        client=client,
    )

    fallback = _compute_offline_incident_assessment(
        mime_type=normalized_mime,
        payload_bytes=len(raw_bytes),
        note=clean_note,
        context_bundle=sanitized_ctx,
        latency_ms=(time.perf_counter() - t0) * 1000.0,
        fallback_reason=fallback_reason,
    )
    if response is not None:
        try:
            elapsed = (time.perf_counter() - t0) * 1000.0
            return _parse_incident_response(
                response,
                fallback,
                model_used=model_used,
                mime_type=normalized_mime,
                payload_bytes=len(raw_bytes),
                latency_ms=elapsed,
            )
        except Exception as exc:
            parse_err = _redact_error(exc)
            logger.warning("Decision 2 incident response parse failed: %s", parse_err)
            fallback.fallback_reason = f"parse: {parse_err}"
            fallback.latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return fallback


def evaluate_incident_photo(
    photo_base64: str,
    *,
    mime_type: str = "image/jpeg",
    note: str = "",
    context_bundle: Optional[Dict[str, Any]] = None,
    client: Optional[Any] = None,
) -> MultimodalIncidentAssessment:
    """Synchronous wrapper around ``evaluate_incident_photo_async``."""
    return _run_coro_sync(
        lambda: evaluate_incident_photo_async(
            photo_base64,
            mime_type=mime_type,
            note=note,
            context_bundle=context_bundle,
            client=client,
        )
    )


async def evaluate_ops_decision_async(
    question: str,
    context_bundle: Dict[str, Any],
    *,
    incident_photo_base64: Optional[str] = None,
    incident_photo_mime_type: str = "image/jpeg",
    client: Optional[Any] = None,
) -> DecisionEvaluationResult:
    """Run Gemini Decision 2 4-question ops triage with deterministic offline fallback.

    Validates any attached incident photo before dispatch (raising ``ValueError``
    on invalid MIME, corrupt base64, empty payload, or >5 MB). Never logs API keys.
    """
    t0 = time.perf_counter()
    clean_question = sanitize_untrusted_text(question, max_len=2000)
    sanitized_ctx = sanitize_telemetry_for_model(context_bundle or {})

    image_b64: Optional[str] = None
    normalized_mime: Optional[str] = None
    incident_assessment: Optional[MultimodalIncidentAssessment] = None
    if incident_photo_base64 is not None and str(incident_photo_base64).strip():
        raw_bytes, normalized_mime = validate_incident_image(
            incident_photo_base64, incident_photo_mime_type
        )
        image_b64 = base64.b64encode(raw_bytes).decode("ascii")
        incident_assessment = await evaluate_incident_photo_async(
            incident_photo_base64,
            mime_type=normalized_mime,
            note=clean_question,
            context_bundle=sanitized_ctx,
            client=client,
        )

    fb_rubric, fb_summary, cited = _compute_offline_rubric(
        clean_question,
        sanitized_ctx,
        incident_assessment=incident_assessment,
    )

    compact_signals = _extract_telemetry_signals(sanitized_ctx)
    model_payload = {
        "question": clean_question,
        "regime": compact_signals["regime"],
        "sim_time_min": compact_signals["sim_time_min"],
        "clock": compact_signals["clock"],
        "is_raining": compact_signals["is_raining"],
        "fleet_drop_active": compact_signals["fleet_drop"],
        "pulse_within_sla_pct": compact_signals["sla_pct"],
        "pulse_avg_delivery_min": compact_signals["avg_deliv"],
        "pulse_eta_mae_min": compact_signals["eta_mae"],
        "pulse_active_backlog": compact_signals["backlog"],
        "baseline_within_sla_pct": compact_signals["base_sla"],
        "baseline_avg_delivery_min": compact_signals["base_deliv"],
        "stockout_stores": compact_signals["stockout_stores"],
        "hot_stores": compact_signals["hot_stores"],
        "obstacle_types": sorted(compact_signals["obstacle_types"]),
        "broken_down_riders": compact_signals["broken_count"],
        "has_incident_photo": bool(image_b64),
    }
    text_prompt = (
        "Task: Rapid Flow read-only operations triage (advisory only).\n"
        f"Payload JSON: {json.dumps(model_payload, ensure_ascii=False)}"
    )

    native_blocks = _build_native_input_blocks(text_prompt, image_b64, normalized_mime)
    openrouter_blocks = _build_openrouter_input_blocks(
        text_prompt, image_b64, normalized_mime
    )
    response, model_used, fallback_reason = await _dispatch_decisions_async(
        native_input_blocks=native_blocks,
        openrouter_input_blocks=openrouter_blocks,
        questions=TRIAGE_QUESTIONS,
        client=client,
    )

    if response is not None:
        try:
            rubric, summary, output_tokens = _parse_triage_response(
                response, fb_rubric, cited
            )
            elapsed = (time.perf_counter() - t0) * 1000.0
            return DecisionEvaluationResult(
                engine_mode="gemini-decision-2",
                model=model_used,
                rubric=rubric,
                playbook_summary=summary,
                cited_signals=cited,
                latency_ms=round(elapsed, 2),
                usage_output_tokens=output_tokens,
                fallback_reason=None,
                multimodal_incident=incident_assessment,
            )
        except Exception as exc:
            parse_err = _redact_error(exc)
            logger.warning("Decision 2 triage response parse failed: %s", parse_err)
            fallback_reason = f"parse: {parse_err}"

    elapsed = (time.perf_counter() - t0) * 1000.0
    return DecisionEvaluationResult(
        engine_mode="offline-rubric-fallback",
        model=f"{model_used}:offline-rubric",
        rubric=fb_rubric,
        playbook_summary=fb_summary,
        cited_signals=cited,
        latency_ms=round(elapsed, 2),
        usage_output_tokens=None,
        fallback_reason=fallback_reason,
        multimodal_incident=incident_assessment,
    )


def evaluate_ops_decision(
    question: str,
    context_bundle: Dict[str, Any],
    *,
    incident_photo_base64: Optional[str] = None,
    incident_photo_mime_type: str = "image/jpeg",
    client: Optional[Any] = None,
) -> DecisionEvaluationResult:
    """Synchronous wrapper around ``evaluate_ops_decision_async``."""
    return _run_coro_sync(
        lambda: evaluate_ops_decision_async(
            question,
            context_bundle,
            incident_photo_base64=incident_photo_base64,
            incident_photo_mime_type=incident_photo_mime_type,
            client=client,
        )
    )


def synthesize_copilot_insight_from_decision(
    question: str,
    context_bundle: Dict[str, Any],
    result: DecisionEvaluationResult,
) -> Any:
    """Synthesize a grounded advisory-only CopilotInsight from a Decision 2 result.

    Uses only observed telemetry fields and calibrated rubric probabilities; states
    ``"insufficient telemetry"`` for missing or null fields and never fabricates
    metrics or claims executed mutations.
    """
    from api.copilot_instructions import CitedMetric, CopilotInsight

    clean_q = sanitize_untrusted_text(question, max_len=2000) or "Operational status review"
    sig = _extract_telemetry_signals(sanitize_telemetry_for_model(context_bundle or {}))
    rubric = result.rubric

    sim_str = f"{sig['sim_time_min']:.2f}" if sig["sim_time_min"] is not None else "insufficient telemetry"
    clock_str = sig["clock"] if sig["clock"] is not None else "insufficient telemetry"
    regime_str = sig["regime"] if sig["regime"] is not None else "insufficient telemetry"
    sla_str = f"{sig['sla_pct']:.2f}%" if sig["sla_pct"] is not None else "insufficient telemetry"
    deliv_str = f"{sig['avg_deliv']:.2f} min" if sig["avg_deliv"] is not None else "insufficient telemetry"
    mae_str = f"{sig['eta_mae']:.2f} min" if sig["eta_mae"] is not None else "insufficient telemetry"
    backlog_str = str(int(sig["backlog"])) if sig["backlog"] is not None else "insufficient telemetry"

    cited_metrics: List[CitedMetric] = []
    if sig["sim_time_min"] is not None:
        cited_metrics.append(
            CitedMetric(metric="sim_time_min", value=sim_str, unit="min", source="session")
        )
    if sig["regime"] is not None:
        cited_metrics.append(
            CitedMetric(metric="regime", value=regime_str, source="session")
        )
    if sig["sla_pct"] is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.within_sla_pct", value=f"{sig['sla_pct']:.2f}", unit="%", source="pulse")
        )
    if sig["avg_deliv"] is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.avg_delivery_min", value=f"{sig['avg_deliv']:.2f}", unit="min", source="pulse")
        )
    if sig["eta_mae"] is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.eta_mae_min", value=f"{sig['eta_mae']:.2f}", unit="min", source="pulse")
        )
    if sig["backlog"] is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.active_backlog", value=backlog_str, unit="orders", source="pulse")
        )
    if sig["base_sla"] is not None:
        cited_metrics.append(
            CitedMetric(metric="baseline.within_sla_pct", value=f"{sig['base_sla']:.2f}", unit="%", source="baseline")
        )
    if sig["base_deliv"] is not None:
        cited_metrics.append(
            CitedMetric(metric="baseline.avg_delivery_min", value=f"{sig['base_deliv']:.2f}", unit="min", source="baseline")
        )

    regime_analysis = (
        f"Regime={regime_str} at sim_time_min={sim_str} ({clock_str}). "
        f"Rapid Flow SLA={sla_str}, avg_delivery={deliv_str}, ETA MAE={mae_str}, "
        f"backlog={backlog_str}."
    )
    if (
        sig["base_sla"] is not None
        and sig["sla_pct"] is not None
        and sig["base_deliv"] is not None
        and sig["avg_deliv"] is not None
    ):
        sla_delta = sig["sla_pct"] - sig["base_sla"]
        deliv_delta = sig["avg_deliv"] - sig["base_deliv"]
        mae_delta_part = (
            f", ETA MAE delta={sig['eta_mae'] - sig['base_mae']:+.2f} min"
            if (sig["eta_mae"] is not None and sig["base_mae"] is not None)
            else ""
        )
        regime_analysis += (
            f" vs Baseline (SLA={sig['base_sla']:.2f}%, avg_delivery={sig['base_deliv']:.2f} min): "
            f"SLA delta={sla_delta:+.2f} pp, delivery delta={deliv_delta:+.2f} min{mae_delta_part}."
        )
    else:
        regime_analysis += " Baseline comparison: insufficient telemetry."

    obstacle_impacts: List[str] = []
    for obs in sig["obstacles"]:
        if isinstance(obs, dict):
            obstacle_impacts.append(
                f"{obs.get('obstacle_type', 'UNKNOWN')} ({obs.get('obstacle_id', 'unknown')})"
            )
    if sig["is_raining"]:
        cap_txt = (
            f"{sig['rain_speed_cap_kmh']:.1f} km/h"
            if sig["rain_speed_cap_kmh"] is not None
            else f"{MAX_SPEED_RAIN_KMH:.1f} km/h"
        )
        obstacle_impacts.append(f"Rain protocol active (speed cap {cap_txt}).")
    if sig["fleet_drop"]:
        obstacle_impacts.append("Fleet dropout active.")
    if sig["stockout_stores"]:
        obstacle_impacts.append(f"Stockout active at {', '.join(sig['stockout_stores'])}.")
    if sig["hot_stores"]:
        obstacle_impacts.append(f"Picker saturation observed at {', '.join(sig['hot_stores'])}.")
    if sig["broken_count"] is not None and sig["broken_count"] > 0:
        obstacle_impacts.append(f"Broken-down riders observed: {sig['broken_count']}.")
    if result.multimodal_incident is not None:
        obstacle_impacts.append(result.multimodal_incident.summary)

    mitigations: List[str] = []
    if sig["substituted_count"] is not None and sig["substituted_count"] > 0:
        mitigations.append(
            f"O(1) SKU substitution active ({sig['substituted_count']} orders)."
        )
    if sig["failover_count"] is not None and sig["failover_count"] > 0:
        mitigations.append(
            f"Cross-store failover routing active ({sig['failover_count']} orders)."
        )
    if sig["flex_nudged_count"] is not None and sig["flex_nudged_count"] > 0:
        mitigations.append(
            f"Checkout flex-slot nudges accepted ({sig['flex_nudged_count']} orders)."
        )
    if sig["is_raining"]:
        mitigations.append("Rain safety caps (<=18.0 km/h, batch k<=2) active.")
    if not mitigations:
        mitigations.append(
            "No mitigation counters observed (insufficient telemetry for active recovery counts)."
        )

    playbook_desc = _PLAYBOOK_DESCRIPTIONS.get(
        rubric.recommended_playbook, _PLAYBOOK_DESCRIPTIONS["MONITOR_ONLY"]
    )
    recommendations: List[str] = [
        f"P1 (Advisory): [{rubric.recommended_playbook}] {playbook_desc}"
    ]
    if rubric.escalate_to_crisis_overload >= 0.5:
        recommendations.append(
            "P2 (Advisory): Review CRISIS_OVERLOAD readiness and rider break compliance; "
            "no automated override has been applied."
        )
    if result.multimodal_incident is not None and result.multimodal_incident.trigger_rescue_dispatch:
        recommendations.append(
            "P2 (Advisory): Inspect attached incident photo and confirm whether mid-trip "
            "rescue dispatch should be initiated manually."
        )

    safety_parts: List[str] = [
        f"safety_compliant={sig['safety_compliant']}"
        if sig["safety_compliant"] is not None
        else "safety_compliant=insufficient telemetry",
        f"max_consec_work_min={sig['max_consec_work_min']:.1f} (cap {MAX_CONTINUOUS_WORK_MIN:.1f})"
        if sig["max_consec_work_min"] is not None
        else "max_consec_work_min=insufficient telemetry",
    ]
    if sig["max_speed_dry"] is not None:
        safety_parts.append(
            f"max_speed_dry_kmh={sig['max_speed_dry']:.1f} (cap {MAX_SPEED_DRY_KMH:.1f})"
        )
    if sig["max_speed_rain"] is not None:
        safety_parts.append(
            f"max_speed_rain_kmh={sig['max_speed_rain']:.1f} (cap {MAX_SPEED_RAIN_KMH:.1f})"
        )
    safety_status = "; ".join(safety_parts)

    top_prob = rubric.primary_bottleneck_probabilities.get(rubric.primary_bottleneck, 0.0)
    q_low = clean_q.lower()
    if any(k in q_low for k in ("obstacle", "safety", "invariant", "cap", "limit", "break", "work")):
        lead_detail = (
            f"Safety & obstacles for '{clean_q}': "
            f"{len(obstacle_impacts)} active signal(s)"
            + (f" ({'; '.join(obstacle_impacts[:2])})" if obstacle_impacts else "")
            + f". {safety_status}."
        )
    elif any(k in q_low for k in ("compare", "baseline", "a/b", "delta", "vs")):
        lead_detail = f"A/B comparison for '{clean_q}': {regime_analysis}"
    elif any(k in q_low for k in ("rider", "fleet", "breakdown", "rescue")):
        broken_txt = str(sig["broken_count"]) if sig["broken_count"] is not None else "0"
        lead_detail = (
            f"Fleet & rider check for '{clean_q}': fleet_drop_active={sig['fleet_drop']}, "
            f"broken_down_riders={broken_txt}, backlog={backlog_str}. "
            f"Primary bottleneck: {rubric.primary_bottleneck} (p={top_prob:.2f})."
        )
    elif any(k in q_low for k in ("stockout", "stock-out", "sku", "swap", "failover")):
        stores_txt = ", ".join(sig["stockout_stores"]) if sig["stockout_stores"] else "none flagged"
        lead_detail = (
            f"Stock-out & failover check for '{clean_q}': active_stores=[{stores_txt}]. "
            f"Mitigations: {' '.join(mitigations)}"
        )
    else:
        lead_detail = (
            f"Primary bottleneck for '{clean_q}': {rubric.primary_bottleneck} "
            f"(p={top_prob:.2f}, escalate={rubric.escalate_to_crisis_overload:.2f}, "
            f"SLA recovery={rubric.sla_recovery_label}). "
            f"Rapid Flow SLA={sla_str}, backlog={backlog_str}."
        )
    root_summary = (
        f"[Advisory {result.engine_mode} @ {clock_str}, sim_time_min={sim_str}] {lead_detail}"
    )

    gaps: List[str] = []
    if not sig["has_pulse_kpi"]:
        gaps.append("pulse KPIs")
    if not sig["has_baseline_kpi"]:
        gaps.append("baseline KPIs")
    if not sig["has_stores"]:
        gaps.append("store states")
    gap_note = (
        f" Missing fields marked insufficient telemetry: {', '.join(gaps)}."
        if gaps
        else ""
    )
    fallback_note = (
        f" Fallback reason: {result.fallback_reason}."
        if result.fallback_reason
        else ""
    )
    conf_note = (
        f"Grounded strictly in sanitized read-only snapshot at sim_time_min={sim_str} "
        f"via {result.model}.{gap_note}{fallback_note} Advisory only; no mutations performed."
    )

    return CopilotInsight(
        root_cause_summary=root_summary,
        regime_analysis=regime_analysis,
        active_obstacle_impacts=obstacle_impacts,
        pulse_mitigations_active=mitigations,
        recommended_operator_actions=recommendations,
        cited_metrics=cited_metrics,
        safety_status=safety_status,
        confidence_note=conf_note,
    )


__all__ = [
    "ALLOWED_INCIDENT_MIME_TYPES",
    "DAMAGE_SEVERITY_LEVELS",
    "DECISION_ACTIONS",
    "DECISION_API_VERSION",
    "DECISION_CACHE_TTL_SEC",
    "DECISION_MAX_RPD",
    "DECISION_MAX_RPM",
    "DECISION_MAX_TPM",
    "DECISION_MODEL_NAME",
    "DecisionEvaluationResult",
    "DecisionRubric",
    "EngineMode",
    "INCIDENT_CATEGORY_CHOICES",
    "INCIDENT_QUESTIONS",
    "MAX_INCIDENT_IMAGE_BYTES",
    "MultimodalIncidentAssessment",
    "PRIMARY_BOTTLENECK_CHOICES",
    "RECOMMENDED_PLAYBOOK_CHOICES",
    "SLA_RECOVERY_LEVELS",
    "TRIAGE_QUESTIONS",
    "evaluate_incident_photo",
    "evaluate_incident_photo_async",
    "evaluate_ops_decision",
    "evaluate_ops_decision_async",
    "get_decision_quota_status",
    "resolve_gemini_api_key",
    "resolve_openrouter_decision_api_key",
    "sanitize_telemetry_for_model",
    "sanitize_untrusted_text",
    "synthesize_copilot_insight_from_decision",
    "validate_incident_image",
]
