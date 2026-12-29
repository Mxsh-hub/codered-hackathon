"""Configuration settings and hard safety guardrails for PULSE."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Final, Optional

from pydantic_settings import BaseSettings, SettingsConfigDict

_REPO_ROOT: Final[Path] = Path(__file__).resolve().parents[2]

# ---------------------------------------------------------------------------
# Hard Physics & Safety Guardrails (enforced below policy layer)
# ---------------------------------------------------------------------------
MAX_SPEED_DRY_KMH: Final[float] = 28.0
MAX_SPEED_RAIN_KMH: Final[float] = 18.0
OPERATING_SPEED_DRY_KMH: Final[float] = 25.5
OPERATING_SPEED_RAIN_KMH: Final[float] = 16.0

MAX_CONTINUOUS_WORK_MIN: Final[float] = 120.0
MANDATORY_BREAK_TRIGGER_MIN: Final[float] = 90.0
TRIP_SAFETY_LOOKAHEAD_CAP_MIN: Final[float] = 118.0
MANDATORY_BREAK_MIN: Final[float] = 15.0

MAX_BATCH_DRY: Final[int] = 3
MAX_BATCH_RAIN: Final[int] = 2

ROAD_DETOUR_FACTOR: Final[float] = 1.32
DEFAULT_TICK_SEC: Final[int] = 15
SLA_TARGET_MIN: Final[float] = 10.0

CONGESTION_HYSTERESIS_MIN: Final[float] = 2.5
MAX_STORE_RADIUS_KM: Final[float] = 2.5
EMERGENCY_STORE_RADIUS_KM: Final[float] = 4.0
DEFAULT_H3_RESOLUTION: Final[int] = 8
DEFAULT_SOLVER_WALL_CLOCK_CAP_MS: Final[int] = 400


@dataclass(frozen=True)
class SafetyConstants:
    """Immutable bundle of hard rider safety and operational constants."""

    max_speed_dry_kmh: float = MAX_SPEED_DRY_KMH
    max_speed_rain_kmh: float = MAX_SPEED_RAIN_KMH
    operating_speed_dry_kmh: float = OPERATING_SPEED_DRY_KMH
    operating_speed_rain_kmh: float = OPERATING_SPEED_RAIN_KMH
    max_continuous_work_min: float = MAX_CONTINUOUS_WORK_MIN
    mandatory_break_trigger_min: float = MANDATORY_BREAK_TRIGGER_MIN
    trip_safety_lookahead_cap_min: float = TRIP_SAFETY_LOOKAHEAD_CAP_MIN
    mandatory_break_min: float = MANDATORY_BREAK_MIN
    max_batch_dry: int = MAX_BATCH_DRY
    max_batch_rain: int = MAX_BATCH_RAIN
    road_detour_factor: float = ROAD_DETOUR_FACTOR


SAFETY_CONSTANTS: Final[SafetyConstants] = SafetyConstants()


class Settings(BaseSettings):
    """Application and PULSE engine runtime settings loaded from environment."""

    APP_ENV: str = "development"
    RUNTIME_MODE: str = "HYBRID"

    API_HOST: str = "0.0.0.0"
    API_PORT: int = 8000
    CORE_ENGINE_HOST: str = "127.0.0.1"
    CORE_ENGINE_PORT: int = 8001
    CORE_ENGINE_URL: str = "http://127.0.0.1:8001"
    CORS_ORIGINS: str = "http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001,http://localhost:5173"

    REDIS_URL: str = "redis://127.0.0.1:6379/0"
    OSRM_BASE_URL: str = "http://127.0.0.1:5000"
    ONNX_ETA_MODEL_PATH: str = "data/models/eta_model.onnx"

    GEMINI_API_KEY: Optional[str] = None
    COPILOT_LLM_API_KEY: Optional[str] = None
    COPILOT_LLM_MODEL: str = "gemini-4-hydrogen"
    DECISION_MODEL_NAME: str = "gemini-decision-2"
    DECISION_API_VERSION: str = "v1beta"
    DECISION_TIMEOUT_SEC: float = 2.5
    ENABLE_OPENROUTER_DECISION2: bool = False

    DATABASE_URL: Optional[str] = None
    SUPABASE_URL: Optional[str] = None
    SUPABASE_SERVICE_ROLE_KEY: Optional[str] = None
    SUPABASE_ANON_KEY: Optional[str] = None
    SUPABASE_DB_URL_POOLED: Optional[str] = None
    SUPABASE_DB_URL_SESSION: Optional[str] = None
    SUPABASE_DB_SCHEMA: str = "pulse"
    COPILOT_DB_URL_READONLY: Optional[str] = None

    AUTH_REQUIRED: bool = False
    SUPABASE_JWT_SECRET: Optional[str] = None
    TENANT_API_KEYS_JSON: Optional[str] = None
    DEFAULT_TENANT_ID: str = "default"
    DEFAULT_CITY_ID: str = "blr-se"

    SOLVER_WALL_CLOCK_CAP_MS: int = DEFAULT_SOLVER_WALL_CLOCK_CAP_MS
    DEFAULT_SCENARIO_SEED: int = 2026
    PARQUET_OUTPUT_DIR: str = "results/parquet"
    TICK_SEC: int = DEFAULT_TICK_SEC
    ROAD_DETOUR_FACTOR: float = ROAD_DETOUR_FACTOR

    model_config = SettingsConfigDict(
        env_file=(str(_REPO_ROOT / ".env"), ".env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()


settings: Settings = get_settings()
