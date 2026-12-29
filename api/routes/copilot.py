"""Async read-only Operations Copilot route with Gemini SDK + deterministic fallback."""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import datetime
from decimal import Decimal
from typing import Any, Dict, List, Optional
from uuid import UUID

import asyncpg
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from google import genai

from api.auth import TenantContext, get_tenant_context
from api.copilot_instructions import (
    COPILOT_TEMPERATURE,
    GEMINI_OPS_SYSTEM_INSTRUCTION,
    CitedMetric,
    CopilotInsight,
    build_copilot_user_prompt,
    build_genai_generate_config,
    build_gemini_config,
    parse_copilot_insight_json,
)
from api.decision_engine import (
    evaluate_incident_photo_async,
    evaluate_ops_decision_async,
    resolve_gemini_api_key,
    resolve_openrouter_decision_api_key,
    sanitize_telemetry_for_model,
    synthesize_copilot_insight_from_decision,
)
from api.routes import get_session_manager, run_gateway_call
from api.schemas import (
    CopilotQueryRequest,
    CopilotQueryResponse,
    IncidentEvaluateRequest,
    IncidentEvaluateResponse,
)
from api.session_manager import GatewaySessionManager
from db.pulse_db.config import get_settings as get_db_settings, validate_schema_name
from db.pulse_db.pool import _build_ssl_ctx
from engine.shared.config import MAX_CONTINUOUS_WORK_MIN, MAX_SPEED_DRY_KMH, MAX_SPEED_RAIN_KMH, settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/ops/copilot", tags=["copilot"])


_PLACEHOLDER_KEYS = {"", "MY_GEMINI_API_KEY", "YOUR_API_KEY", "REPLACE_ME"}


def _resolve_api_key() -> Optional[str]:
    """Return configured Gemini/OpenRouter Copilot API key from env or settings.

    Prefers native ``GEMINI_API_KEY`` (fast ``gemini-2.5-flash`` ~2.4s) when set,
    falling back seamlessly to ``COPILOT_LLM_API_KEY`` (OpenRouter Nemotron).
    """
    for env_key in ("GEMINI_API_KEY", "COPILOT_LLM_API_KEY"):
        if env_key in os.environ:
            candidate = os.environ.get(env_key)
        else:
            candidate = getattr(settings, env_key, None)
        if candidate:
            cleaned = str(candidate).strip()
            if cleaned and cleaned not in _PLACEHOLDER_KEYS:
                return cleaned
    return None


def _resolve_gemini_generative_key() -> Optional[str]:
    """Return a native Google Gemini API key (non-OpenRouter) if configured."""
    if "GEMINI_API_KEY" in os.environ:
        candidate = os.environ.get("GEMINI_API_KEY")
    else:
        candidate = getattr(settings, "GEMINI_API_KEY", None)
    if not candidate:
        return None
    cleaned = str(candidate).strip()
    if not cleaned or cleaned in _PLACEHOLDER_KEYS or cleaned.startswith("sk-or-v1-"):
        return None
    return cleaned


def _resolve_openrouter_key() -> Optional[str]:
    """Return configured OpenRouter ``sk-or-v1-*`` key if present."""
    for env_key in ("COPILOT_LLM_API_KEY", "GEMINI_API_KEY"):
        if env_key in os.environ:
            candidate = os.environ.get(env_key)
        else:
            candidate = getattr(settings, env_key, None)
        if candidate:
            cleaned = str(candidate).strip()
            if cleaned and cleaned not in _PLACEHOLDER_KEYS and cleaned.startswith("sk-or-v1-"):
                return cleaned
    return None


_GEMINI_FAST_FALLBACK_MODELS = (
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-2.5-flash",
)


def _resolve_openrouter_model(model_name: Optional[str]) -> str:
    """Resolve a strictly FREE model slug suitable for OpenRouter chat completions."""
    raw = (model_name or "").strip()
    if raw == "openrouter/free" or raw.endswith(":free"):
        return raw
    return "nvidia/nemotron-3.5-super-vl:free"


_OPENROUTER_FREE_FALLBACK_MODELS = (
    "nvidia/nemotron-3.5-super-vl:free",
    "nvidia/nemotron-3.5-lightning:free",
    "openrouter/free",
)
_COPILOT_TOTAL_LLM_BUDGET_SEC = 38.0
_COPILOT_ATTEMPT_TIMEOUT_SEC = 28.0


class _OpenRouterSimpleResponse:
    """Minimal response wrapper exposing `.text` for `_extract_insight_from_response`."""

    def __init__(self, text: str, used_model: str = "") -> None:
        """Store raw text payload and resolved model name for CopilotInsight parsing."""
        self.text = text
        self.parsed = None
        self.used_model = used_model


class _OpenRouterAsyncModels:
    """Async `.aio.models` adapter posting to OpenRouter Chat Completions."""

    def __init__(self, api_key: str, base_url: str = "https://openrouter.ai/api/v1") -> None:
        """Configure OpenRouter bearer credentials and base endpoint."""
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")

    async def generate_content(
        self,
        *,
        model: str,
        contents: str,
        config: Any = None,
    ) -> _OpenRouterSimpleResponse:
        """Invoke OpenRouter chat completions with automatic free-tier fallback on HTTP 402."""
        or_model = _resolve_openrouter_model(model)
        schema_hint = (
            "\n\nKeep every string concise (1-2 short sentences, <=280 chars) so JSON never truncates.\n"
            "Return ONLY a single valid JSON object matching this JSON Schema:\n"
            + str(CopilotInsight.model_json_schema())
        )
        sys_prompt = getattr(config, "system_instruction", None) or GEMINI_OPS_SYSTEM_INSTRUCTION
        temp = getattr(config, "temperature", None)
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "https://pulse-qcommerce.local",
            "X-Title": "Rapid Flow Operations Copilot",
        }
        candidates = [or_model]
        for fb_model in _OPENROUTER_FREE_FALLBACK_MODELS:
            if fb_model not in candidates:
                candidates.append(fb_model)

        last_exc: Optional[Exception] = None
        data: Dict[str, Any] = {}
        used_model = or_model
        deadline = time.monotonic() + _COPILOT_TOTAL_LLM_BUDGET_SEC
        timeout_exc_type = getattr(httpx, "TimeoutException", TimeoutError)
        async with httpx.AsyncClient(timeout=_COPILOT_ATTEMPT_TIMEOUT_SEC) as client:
            for candidate_model in candidates:
                # Hard safety guard: only free OpenRouter models are permitted.
                if not (candidate_model == "openrouter/free" or candidate_model.endswith(":free")):
                    continue
                remaining = deadline - time.monotonic()
                if remaining <= 1.0:
                    break
                attempt_timeout = min(_COPILOT_ATTEMPT_TIMEOUT_SEC, remaining)
                payload: Dict[str, Any] = {
                    "model": candidate_model,
                    "temperature": COPILOT_TEMPERATURE if temp is None else float(temp),
                    "response_format": {"type": "json_object"},
                    "max_tokens": 4096,
                    "messages": [
                        {"role": "system", "content": f"{sys_prompt}{schema_hint}"},
                        {"role": "user", "content": contents},
                    ],
                }
                if "nemotron" in candidate_model.lower() or candidate_model.endswith(":free"):
                    payload["reasoning"] = {"effort": "none"}
                try:
                    resp = await asyncio.wait_for(
                        client.post(
                            f"{self._base_url}/chat/completions",
                            headers=headers,
                            json=payload,
                        ),
                        timeout=attempt_timeout,
                    )
                    if resp.status_code == 400:
                        rem_retry = deadline - time.monotonic()
                        if rem_retry > 1.0:
                            payload.pop("response_format", None)
                            payload.pop("reasoning", None)
                            resp = await asyncio.wait_for(
                                client.post(
                                    f"{self._base_url}/chat/completions",
                                    headers=headers,
                                    json=payload,
                                ),
                                timeout=min(_COPILOT_ATTEMPT_TIMEOUT_SEC, rem_retry),
                            )
                except (asyncio.TimeoutError, timeout_exc_type) as exc:
                    last_exc = exc
                    if candidate_model != candidates[-1] and (deadline - time.monotonic()) > 2.0:
                        continue
                    raise
                if resp.status_code in (402, 429) and candidate_model != candidates[-1]:
                    continue
                try:
                    resp.raise_for_status()
                except httpx.HTTPStatusError as exc:
                    last_exc = exc
                    if resp.status_code in (400, 404) and candidate_model != candidates[-1]:
                        continue
                    raise
                data = resp.json()
                choices = data.get("choices") or []
                if not choices:
                    if candidate_model != candidates[-1]:
                        continue
                    raise ValueError(f"OpenRouter returned empty choices: {data}")
                msg_content = choices[0].get("message", {}).get("content") or ""
                if isinstance(msg_content, list):
                    msg_content = "".join(
                        str(part.get("text", ""))
                        for part in msg_content
                        if isinstance(part, dict)
                    )
                text_out = str(msg_content).strip()
                if not text_out:
                    reasoning_txt = choices[0].get("message", {}).get("reasoning") or ""
                    if reasoning_txt and "{" in str(reasoning_txt) and "}" in str(reasoning_txt):
                        text_out = str(reasoning_txt).strip()
                if not text_out:
                    if candidate_model != candidates[-1]:
                        continue
                    raise ValueError(f"OpenRouter returned blank content for {candidate_model}")
                used_model = str(data.get("model") or candidate_model)
                return _OpenRouterSimpleResponse(text_out, used_model=used_model)
        if last_exc is not None:  # pragma: no cover
            raise last_exc
        raise ValueError("OpenRouter failed to return a valid completion")


class _OpenRouterAioNamespace:
    """Expose `.models` under `.aio` matching google-genai async interface."""

    def __init__(self, api_key: str) -> None:
        """Bind `.models` async adapter."""
        self.models = _OpenRouterAsyncModels(api_key=api_key)


class OpenRouterGenAIClient:
    """Adapter allowing OpenRouter `sk-or-v1-*` keys to power Gemini Copilot."""

    def __init__(self, api_key: str) -> None:
        """Expose `.aio.models` namespace backed by OpenRouter."""
        self.aio = _OpenRouterAioNamespace(api_key=api_key)


def get_genai_client(request: Request) -> Optional[Any]:
    """FastAPI dependency returning a Gemini or OpenRouter client, or None.

    Tests can override this dependency via ``app.dependency_overrides[get_genai_client]``,
    set ``app.state.copilot_genai_client``, or monkeypatch ``google.genai.Client``.
    """
    override = getattr(request.app.state, "copilot_genai_client", None)
    if override is not None:
        return override
    api_key = _resolve_api_key()
    if not api_key:
        return None
    if api_key.startswith("sk-or-v1-"):
        return OpenRouterGenAIClient(api_key=api_key)
    return genai.Client(api_key=api_key)


def get_decision_client(request: Request) -> Optional[Any]:
    """FastAPI dependency returning an optional injected Decision 2 client override.

    Checks ``request.app.state.copilot_decision_client`` and returns ``None`` by
    default so ``api.decision_engine`` resolves real environment/REST/offline
    logic without colliding with mocked generative ``get_genai_client`` overrides.
    """
    return getattr(request.app.state, "copilot_decision_client", None)


def _kpi_value(kpi_dict: Optional[Dict[str, Any]], *keys: str) -> Optional[float]:
    """Extract the first numeric value matching any candidate KPI field name."""
    if not isinstance(kpi_dict, dict):
        return None
    for key in keys:
        val = kpi_dict.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return float(val)
    return None


def _extract_insight_from_response(response: Any) -> CopilotInsight:
    """Parse structured CopilotInsight from a google-genai GenerateContentResponse."""
    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, CopilotInsight):
        return parsed
    if isinstance(parsed, dict):
        return CopilotInsight.model_validate(parsed)
    raw_text = getattr(response, "text", None) or ""
    return parse_copilot_insight_json(raw_text)


def _insight_to_response(
    *,
    session_id: str,
    question: str,
    mode: str,
    model: str,
    insight: CopilotInsight,
    context_bundle: Dict[str, Any],
    engine_mode: Optional[str] = None,
    decision_rubric: Optional[Dict[str, Any]] = None,
    playbook_summary: Optional[str] = None,
    latency_ms: Optional[float] = None,
    multimodal_incident: Optional[Dict[str, Any]] = None,
) -> CopilotQueryResponse:
    """Map a CopilotInsight and grounded context into CopilotQueryResponse."""
    root_causes: List[str] = []
    if insight.regime_analysis:
        root_causes.append(insight.regime_analysis)
    root_causes.extend(item for item in insight.active_obstacle_impacts if item)
    if not root_causes and insight.root_cause_summary:
        root_causes.append(insight.root_cause_summary)

    cited: Dict[str, Any] = {
        "sim_time_min": context_bundle.get("sim_time_min"),
        "clock": context_bundle.get("clock"),
        "regime": context_bundle.get("regime"),
    }
    for item in insight.cited_metrics:
        cited[item.metric] = {
            "value": item.value,
            "unit": item.unit,
            "source": item.source,
        }

    return CopilotQueryResponse(
        session_id=session_id,
        question=question,
        mode=mode,  # type: ignore[arg-type]
        model=model,
        summary=insight.root_cause_summary,
        root_causes=root_causes,
        recommended_actions=list(insight.recommended_operator_actions),
        cited_metrics=cited,
        advisory_only=True,
        raw_insight=insight.model_dump(mode="json"),
        engine_mode=engine_mode,  # type: ignore[arg-type]
        decision_rubric=decision_rubric,
        playbook_summary=playbook_summary,
        latency_ms=latency_ms,
        multimodal_incident=multimodal_incident,
    )


def analyze_offline_telemetry(
    question: str,
    context_bundle: Dict[str, Any],
    *,
    fallback_reason: Optional[str] = None,
) -> CopilotInsight:
    """Deterministic evidence-grounded root-cause analyzer used when no LLM is available."""
    sim_min = context_bundle.get("sim_time_min", "insufficient telemetry")
    clock = context_bundle.get("clock", "insufficient telemetry")
    regime = str(context_bundle.get("regime", "UNKNOWN"))
    is_raining = bool(context_bundle.get("is_raining", False))
    rain_cap = context_bundle.get("rain_speed_cap_kmh")
    fleet_drop = bool(context_bundle.get("fleet_drop_active", False))

    kpis = context_bundle.get("kpis") or {}
    pulse_kpi = kpis.get("pulse") if isinstance(kpis, dict) else None
    baseline_kpi = kpis.get("baseline") if isinstance(kpis, dict) else None

    pulse_sla = _kpi_value(pulse_kpi, "within_sla_pct", "sla_pct")
    pulse_deliv = _kpi_value(pulse_kpi, "avg_delivery_min", "avg_deliv_min")
    pulse_mae = _kpi_value(pulse_kpi, "eta_mae_min")
    pulse_backlog = _kpi_value(pulse_kpi, "active_backlog", "backlog")
    pulse_cost = _kpi_value(pulse_kpi, "cost_per_order_inr", "cost_inr")
    pulse_subs = _kpi_value(pulse_kpi, "substituted_count") or 0.0
    pulse_failovers = _kpi_value(pulse_kpi, "failover_count") or 0.0
    pulse_nudges = _kpi_value(pulse_kpi, "flex_nudged_count") or 0.0

    base_sla = _kpi_value(baseline_kpi, "within_sla_pct", "sla_pct")
    base_deliv = _kpi_value(baseline_kpi, "avg_delivery_min", "avg_deliv_min")
    base_mae = _kpi_value(baseline_kpi, "eta_mae_min")

    stores: List[Dict[str, Any]] = list(context_bundle.get("stores") or [])
    obstacles: List[Dict[str, Any]] = list(context_bundle.get("active_obstacles") or [])
    alerts: List[Dict[str, Any]] = list(context_bundle.get("alerts") or [])
    rider_summary: Dict[str, Any] = dict(context_bundle.get("rider_summary") or {})

    cited_metrics: List[CitedMetric] = [
        CitedMetric(metric="sim_time_min", value=str(sim_min), unit="min", source="session"),
        CitedMetric(metric="regime", value=regime, source="session"),
    ]
    if pulse_sla is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.within_sla_pct", value=f"{pulse_sla:.2f}", unit="%", source="pulse")
        )
    if pulse_deliv is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.avg_delivery_min", value=f"{pulse_deliv:.2f}", unit="min", source="pulse")
        )
    if pulse_mae is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.eta_mae_min", value=f"{pulse_mae:.2f}", unit="min", source="pulse")
        )
    if pulse_backlog is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.active_backlog", value=str(int(pulse_backlog)), unit="orders", source="pulse")
        )
    if pulse_cost is not None:
        cited_metrics.append(
            CitedMetric(metric="pulse.cost_per_order_inr", value=f"{pulse_cost:.2f}", unit="INR", source="pulse")
        )
    if base_sla is not None:
        cited_metrics.append(
            CitedMetric(metric="baseline.within_sla_pct", value=f"{base_sla:.2f}", unit="%", source="baseline")
        )
    if base_deliv is not None:
        cited_metrics.append(
            CitedMetric(metric="baseline.avg_delivery_min", value=f"{base_deliv:.2f}", unit="min", source="baseline")
        )

    # Identify store bottlenecks
    hot_stores: List[str] = []
    stockout_stores: List[str] = []
    for st in stores:
        name = str(st.get("name", f"store-{st.get('store_id', '?')}"))
        util = float(st.get("picker_utilization", 0.0) or 0.0)
        q_cnt = int(st.get("queue_count", 0) or 0)
        if st.get("stockout_active"):
            stockout_stores.append(name)
        if util >= 0.85 or q_cnt >= 5 or st.get("shutdown_active"):
            hot_stores.append(f"{name} (util={util:.2f}, queue={q_cnt})")
            cited_metrics.append(
                CitedMetric(
                    metric=f"store[{st.get('store_id')}].picker_utilization",
                    value=f"{util:.3f}",
                    source=name,
                )
            )

    # Obstacle impacts
    obstacle_impacts: List[str] = []
    for obs in obstacles:
        oid = obs.get("obstacle_id", "unknown")
        otype = obs.get("obstacle_type", "UNKNOWN")
        sev = obs.get("severity", 1.0)
        obstacle_impacts.append(
            f"{otype} ({oid}, severity={sev}, start={obs.get('start_min')}, end={obs.get('end_min')})"
        )
    if is_raining:
        obstacle_impacts.append(
            f"Weather rain active: speed cap={rain_cap if rain_cap is not None else MAX_SPEED_RAIN_KMH} km/h."
        )
    if fleet_drop:
        obstacle_impacts.append("Fleet dropout active: reduced available rider capacity.")
    if stockout_stores:
        obstacle_impacts.append(
            f"Stockout active at {', '.join(stockout_stores)}."
        )
    if hot_stores:
        obstacle_impacts.append(f"Store picker pressure: {'; '.join(hot_stores)}.")
    if not obstacle_impacts and alerts:
        obstacle_impacts.extend(
            f"[{a.get('severity', 'MEDIUM')}] {a.get('code')}: {a.get('msg')}"
            for a in alerts[-3:]
        )

    # Active PULSE mitigations
    mitigations: List[str] = []
    if pulse_subs > 0:
        mitigations.append(f"O(1) SKU substitution recovery active ({int(pulse_subs)} substituted orders).")
    if pulse_failovers > 0:
        mitigations.append(f"Cross-store failover routing active ({int(pulse_failovers)} diverted orders).")
    if pulse_nudges > 0:
        mitigations.append(f"Checkout flex-slot nudges accepted ({int(pulse_nudges)} orders).")
    if is_raining or regime in ("RAIN_SURGE", "RAIN_AND_STOCKOUT", "CRISIS_OVERLOAD"):
        mitigations.append("Rain safety batching cap (k<=2) and speed cap (<=18.0 km/h) active.")
    if not mitigations:
        mitigations.append("OR-Tools Set-Partitioning MILP dispatch, EWMA ETA correction, and 2.5m/2.5km hysteresis active.")

    # Regime & A/B comparison summary
    sla_text = f"{pulse_sla:.2f}%" if pulse_sla is not None else "insufficient telemetry"
    deliv_text = f"{pulse_deliv:.2f} min" if pulse_deliv is not None else "insufficient telemetry"
    mae_text = f"{pulse_mae:.2f} min" if pulse_mae is not None else "insufficient telemetry"
    regime_analysis = (
        f"Regime is {regime} at sim_time_min={sim_min} ({clock}). "
        f"Rapid Flow SLA={sla_text}, avg_delivery={deliv_text}, ETA MAE={mae_text}."
    )
    if base_sla is not None and pulse_sla is not None and base_deliv is not None and pulse_deliv is not None:
        sla_delta = pulse_sla - base_sla
        deliv_delta = pulse_deliv - base_deliv
        mae_delta_str = (
            f", ETA MAE delta={pulse_mae - base_mae:+.2f} min"
            if (pulse_mae is not None and base_mae is not None)
            else ""
        )
        regime_analysis += (
            f" vs Baseline (SLA={base_sla:.2f}%, avg_delivery={base_deliv:.2f} min): "
            f"SLA delta={sla_delta:+.2f} pp, delivery delta={deliv_delta:+.2f} min{mae_delta_str}."
        )
    elif baseline_kpi is None:
        regime_analysis += " Baseline comparison: insufficient telemetry (not enabled or unavailable)."

    # Ranked advisory-only recommendations
    recommendations: List[str] = []
    if stockout_stores:
        recommendations.append(
            f"P1 (Advisory): Trigger restock replenishment for {', '.join(stockout_stores)} while keeping O(1) substitution and <=4.0 km failover enabled."
        )
    if fleet_drop or (pulse_backlog is not None and pulse_backlog >= 15):
        recommendations.append(
            "P2 (Advisory): Consider issuing a force_rebalance or increasing nudge_credit_inr (e.g. Rs 10-15) to smooth surge backlog without relaxing safety caps."
        )
    if is_raining:
        recommendations.append(
            "P3 (Advisory): Maintain rain speed cap (<=18.0 km/h) and k<=2 micro-batching; monitor H3 waterlogged cells for ETA drift."
        )
    if not recommendations:
        recommendations.append(
            "P1 (Advisory): No critical anomaly detected; continue monitoring store picker utilization and H3 speed telemetry."
        )

    # Safety compliance summary
    max_consec = rider_summary.get("max_consec_work_min")
    safety_flag = pulse_kpi.get("safety_compliant") if isinstance(pulse_kpi, dict) else None
    max_speed_dry = _kpi_value(pulse_kpi, "max_speed_dry_kmh")
    max_speed_rain = _kpi_value(pulse_kpi, "max_speed_rain_kmh")
    safety_parts = [
        f"safety_compliant={safety_flag}" if safety_flag is not None else "safety_compliant=insufficient telemetry",
        f"max_consec_work_min={max_consec} (cap {MAX_CONTINUOUS_WORK_MIN})"
        if max_consec is not None
        else "max_consec_work_min=insufficient telemetry",
    ]
    if max_speed_dry is not None:
        safety_parts.append(f"max_speed_dry={max_speed_dry:.1f} km/h (cap {MAX_SPEED_DRY_KMH})")
    if max_speed_rain is not None:
        safety_parts.append(f"max_speed_rain={max_speed_rain:.1f} km/h (cap {MAX_SPEED_RAIN_KMH})")
    safety_status = "; ".join(safety_parts)

    lead_cause = obstacle_impacts[0] if obstacle_impacts else f"Nominal operations in regime {regime}"
    root_summary = (
        f"[Advisory Offline Analysis @ {clock}, sim_time_min={sim_min}] "
        f"Primary driver for '{question.strip()}': {lead_cause}. "
        f"Rapid Flow SLA={sla_text}, avg_delivery={deliv_text}, backlog={int(pulse_backlog) if pulse_backlog is not None else 'insufficient telemetry'}."
    )
    conf_note = (
        f"Grounded strictly in read-only snapshot at sim_time_min={sim_min} ({clock}). "
        + (
            f"Gemini fallback triggered ({fallback_reason})."
            if fallback_reason
            else "No Gemini API key configured; deterministic offline analyzer used."
        )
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


_COPILOT_READONLY_VIEWS = (
    "v_run_scorecard",
    "v_ab_comparison",
    "v_rider_safety",
    "v_chaos_timeline",
    "v_incident_summary",
)


def _json_safe_value(val: Any) -> Any:
    """Convert asyncpg row values (UUID, Decimal, datetime) into JSON-safe types."""
    if isinstance(val, UUID):
        return str(val)
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, datetime):
        return val.isoformat()
    return val


async def _enrich_context_from_readonly_db(
    context_bundle: Dict[str, Any],
) -> Dict[str, Any]:
    """Enrich Copilot context_bundle from read-only pulse.v_* views when configured."""
    dsn = os.environ.get("COPILOT_DB_URL_READONLY") or get_db_settings().copilot_db_url_readonly
    if not dsn or not str(dsn).strip():
        return context_bundle

    schema = validate_schema_name(get_db_settings().db_schema or "pulse")
    conn: Optional[asyncpg.Connection] = None
    try:
        conn = await asyncpg.connect(
            dsn=str(dsn).strip(),
            timeout=3.0,
            statement_cache_size=0,
            ssl=_build_ssl_ctx(str(dsn)),
        )
        views_payload: Dict[str, List[Dict[str, Any]]] = {}
        for view_name in _COPILOT_READONLY_VIEWS:
            try:
                rows = await conn.fetch(f"SELECT * FROM {schema}.{view_name} LIMIT 10")
                views_payload[view_name] = [
                    {k: _json_safe_value(v) for k, v in dict(r).items()} for r in rows
                ]
            except Exception as view_exc:
                logger.debug("Copilot read-only view %s.%s skipped: %s", schema, view_name, view_exc)
                views_payload[view_name] = []
        context_bundle["db_views"] = views_payload
    except Exception as exc:
        logger.warning("Copilot read-only DB enrichment failed; using live snapshot only: %s", exc)
    finally:
        if conn is not None:
            try:
                await conn.close()
            except Exception:
                pass
    return context_bundle


async def _run_decision2_query(
    *,
    req: CopilotQueryRequest,
    resolved_session_id: str,
    context_bundle: Dict[str, Any],
    decision_client: Optional[Any],
) -> CopilotQueryResponse:
    """Execute the Decision 2 structured triage path and map to CopilotQueryResponse."""
    try:
        result = await evaluate_ops_decision_async(
            req.question,
            context_bundle,
            incident_photo_base64=req.incident_photo_base64,
            incident_photo_mime_type=req.incident_photo_mime_type,
            client=decision_client,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    insight = synthesize_copilot_insight_from_decision(req.question, context_bundle, result)
    response_mode = "decision-2" if result.engine_mode == "gemini-decision-2" else "offline_fallback"
    rubric_payload = result.rubric.to_api_payload(
        usage_output_tokens=result.usage_output_tokens,
        fallback_reason=result.fallback_reason,
    )
    incident_payload = (
        result.multimodal_incident.model_dump(mode="json")
        if result.multimodal_incident is not None
        else None
    )
    return _insight_to_response(
        session_id=resolved_session_id,
        question=req.question,
        mode=response_mode,
        model=result.model,
        insight=insight,
        context_bundle=context_bundle,
        engine_mode=result.engine_mode,
        decision_rubric=rubric_payload,
        playbook_summary=result.playbook_summary,
        latency_ms=result.latency_ms,
        multimodal_incident=incident_payload,
    )


async def _run_generative_query(
    *,
    req: CopilotQueryRequest,
    resolved_session_id: str,
    context_bundle: Dict[str, Any],
    genai_client: Optional[Any],
    success_mode: str,
) -> CopilotQueryResponse:
    """Execute generative narrative with OpenRouter -> Gemini fallback chain."""
    t0 = time.perf_counter()
    errors: List[str] = []
    generate_config = build_genai_generate_config()
    user_prompt = build_copilot_user_prompt(req.question, context_bundle)

    # Build ordered provider attempts: keep injected test mocks isolated first.
    attempts: List[tuple[Any, str]] = []
    if genai_client is not None:
        gemini_cfg = build_gemini_config(settings.COPILOT_LLM_MODEL)
        native_model = str(gemini_cfg["model"])
        if "/" in native_model or native_model.endswith(":free"):
            native_model = build_gemini_config()["model"]
        effective_model = (
            _resolve_openrouter_model(settings.COPILOT_LLM_MODEL)
            if isinstance(genai_client, OpenRouterGenAIClient)
            else native_model
        )
        attempts.append((genai_client, effective_model))

        # Only add cross-provider real-key fallbacks when not using a unit-test mock.
        if isinstance(genai_client, (OpenRouterGenAIClient, genai.Client)):
            if isinstance(genai_client, OpenRouterGenAIClient):
                g_key = _resolve_gemini_generative_key()
                if g_key:
                    g_client = genai.Client(api_key=g_key)
                    for gm in _GEMINI_FAST_FALLBACK_MODELS:
                        attempts.append((g_client, gm))
            else:
                # Prefer ultra-fast healthy Flash-Lite models ahead of overloaded previews.
                attempts = [(genai_client, gm) for gm in _GEMINI_FAST_FALLBACK_MODELS]
                or_key = _resolve_openrouter_key()
                if or_key:
                    attempts.append(
                        (
                            OpenRouterGenAIClient(api_key=or_key),
                            _resolve_openrouter_model(settings.COPILOT_LLM_MODEL),
                        )
                    )

    for attempt_client, attempt_model in attempts:
        try:
            call_config = generate_config
            if (
                isinstance(attempt_client, genai.Client)
                and "flash" in attempt_model
            ):
                try:
                    from google.genai import types as genai_types

                    call_config = build_genai_generate_config()
                    if "2.5" in attempt_model:
                        call_config.thinking_config = genai_types.ThinkingConfig(
                            thinking_budget=0
                        )
                except Exception:
                    call_config = generate_config
            response = await asyncio.wait_for(
                attempt_client.aio.models.generate_content(
                    model=attempt_model,
                    contents=user_prompt,
                    config=call_config,
                ),
                timeout=(
                    _COPILOT_TOTAL_LLM_BUDGET_SEC + 2.0
                    if isinstance(attempt_client, OpenRouterGenAIClient)
                    else 9.0
                ),
            )
            insight = _extract_insight_from_response(response)
            raw_used_model = getattr(response, "used_model", None)
            actual_model = (
                raw_used_model
                if isinstance(raw_used_model, str) and raw_used_model
                else attempt_model
            )
            latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            return _insight_to_response(
                session_id=resolved_session_id,
                question=req.question,
                mode=success_mode,
                model=actual_model,
                insight=insight,
                context_bundle=context_bundle,
                latency_ms=latency_ms,
            )
        except Exception as exc:
            err_msg = str(exc) or type(exc).__name__
            logger.warning(
                "Copilot narrative attempt (%s) failed: %s", attempt_model, err_msg
            )
            errors.append(f"{attempt_model}: {err_msg}")

    fallback_reason = "; ".join(errors) if errors else None
    offline_insight = analyze_offline_telemetry(
        req.question,
        context_bundle,
        fallback_reason=fallback_reason,
    )
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return _insight_to_response(
        session_id=resolved_session_id,
        question=req.question,
        mode="offline_fallback",
        model="deterministic-offline-analyzer",
        insight=offline_insight,
        context_bundle=context_bundle,
        latency_ms=latency_ms,
    )


@router.post("/query", response_model=CopilotQueryResponse)
async def query_ops_copilot(
    req: CopilotQueryRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    genai_client: Optional[Any] = Depends(get_genai_client),
    decision_client: Optional[Any] = Depends(get_decision_client),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> CopilotQueryResponse:
    """Run an async, strictly read-only root-cause query against live telemetry.

    Routes between Gemini Decision 2 structured triage and the deep-explain
    generative narrative path (OpenRouter/Gemini 4) while staying backward
    compatible with legacy callers that omit ``mode`` and ``deep_explain``.
    """
    context_bundle = await run_gateway_call(
        manager.build_copilot_context(
            session_id=req.session_id,
            include_baseline_comparison=req.include_baseline_comparison,
            tenant_id=tenant_ctx.tenant_id,
        )
    )
    if context_bundle.get("telemetry_available") is not False:
        context_bundle = await _enrich_context_from_readonly_db(context_bundle)
    context_bundle = sanitize_telemetry_for_model(context_bundle)
    resolved_session_id = str(context_bundle.get("session_id") or req.session_id or "default")

    # 1. Explicit deep-explain request -> generative narrative path only.
    if req.deep_explain is True or req.mode == "deep-explain":
        return await _run_generative_query(
            req=req,
            resolved_session_id=resolved_session_id,
            context_bundle=context_bundle,
            genai_client=genai_client,
            success_mode="deep-explain",
        )

    # 2. Explicit Decision 2 request -> Decision 2 structured triage pipeline.
    if req.mode == "decision-2" or req.deep_explain is False:
        return await _run_decision2_query(
            req=req,
            resolved_session_id=resolved_session_id,
            context_bundle=context_bundle,
            decision_client=decision_client,
        )

    # 3. Legacy callers (mode=None and deep_explain=None): prefer Decision 2 when
    #    configured, otherwise honor an injected/configured generative client,
    #    falling back to deterministic Decision 2 offline rubric.
    decision_configured = (
        decision_client is not None
        or resolve_gemini_api_key() is not None
        or resolve_openrouter_decision_api_key() is not None
    )
    if decision_configured:
        return await _run_decision2_query(
            req=req,
            resolved_session_id=resolved_session_id,
            context_bundle=context_bundle,
            decision_client=decision_client,
        )

    if genai_client is not None:
        return await _run_generative_query(
            req=req,
            resolved_session_id=resolved_session_id,
            context_bundle=context_bundle,
            genai_client=genai_client,
            success_mode="gemini",
        )

    return await _run_decision2_query(
        req=req,
        resolved_session_id=resolved_session_id,
        context_bundle=context_bundle,
        decision_client=None,
    )


@router.post("/evaluate-incident", response_model=IncidentEvaluateResponse)
async def evaluate_incident_photo_route(
    req: IncidentEvaluateRequest,
    manager: GatewaySessionManager = Depends(get_session_manager),
    decision_client: Optional[Any] = Depends(get_decision_client),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
) -> IncidentEvaluateResponse:
    """Evaluate a field incident photo via Decision 2 in strictly advisory-only mode.

    Performs a read-only session context lookup only when ``session_id`` is
    supplied (never creating a session), validates the uploaded image payload,
    and returns calibrated probabilities without issuing any dispatch or refund.
    """
    context_bundle: Optional[Dict[str, Any]] = None
    resolved_session_id = req.session_id or "none"
    if req.session_id:
        raw_context = await run_gateway_call(
            manager.build_copilot_context(
                session_id=req.session_id,
                include_baseline_comparison=False,
                tenant_id=tenant_ctx.tenant_id,
            )
        )
        context_bundle = sanitize_telemetry_for_model(raw_context)
        resolved_session_id = str(context_bundle.get("session_id") or req.session_id)

    try:
        assessment = await evaluate_incident_photo_async(
            req.incident_photo_base64,
            mime_type=req.incident_photo_mime_type,
            note=req.note,
            context_bundle=context_bundle,
            client=decision_client,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return IncidentEvaluateResponse(
        session_id=resolved_session_id,
        engine_mode=assessment.engine_mode,
        model=assessment.model,
        incident_category=assessment.incident_category,
        category_probabilities=dict(assessment.category_probabilities),
        waterlogging_verified=assessment.waterlogging_verified,
        waterlogging_probability=assessment.waterlogging_probability,
        damage_severity=assessment.damage_severity,
        damage_severity_label=assessment.damage_severity_label,
        damage_severity_probabilities=dict(assessment.damage_severity_probabilities),
        auto_approve_refund=assessment.auto_approve_refund,
        auto_approve_refund_probability=assessment.auto_approve_refund_probability,
        trigger_rescue_dispatch=assessment.trigger_rescue_dispatch,
        trigger_rescue_dispatch_probability=assessment.trigger_rescue_dispatch_probability,
        requires_rescue=assessment.requires_rescue,
        severity_score=assessment.severity_score,
        payload_bytes=assessment.payload_bytes,
        mime_type=assessment.mime_type,
        summary=assessment.summary,
        latency_ms=assessment.latency_ms,
        usage_output_tokens=assessment.usage_output_tokens,
        fallback_reason=assessment.fallback_reason,
        advisory_only=True,
    )
