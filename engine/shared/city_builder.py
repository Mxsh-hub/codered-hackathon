"""Multi-city preset registry, custom CSV/JSON store onboarding, and CityProfileProvider."""

from __future__ import annotations

import csv
import io
import json
import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

from pydantic import BaseModel, ConfigDict, Field

from engine.shared.config import DEFAULT_H3_RESOLUTION, ROAD_DETOUR_FACTOR, settings
from engine.shared.geo import (
    BENGALURU_DARK_STORES,
    CLUSTER_CENTER_LAT,
    CLUSTER_CENTER_LON,
    KM_PER_DEG_LAT,
    DarkStoreGeo,
    latlng_to_cell,
)
from engine.shared.ports import CityProfile, CityProfileProvider

_SUPPORTED_EXTENSIONS = (".csv", ".json")


class CityStoreSpec(BaseModel):
    """Store topology record inside a preset or tenant-custom CityConfig."""

    model_config = ConfigDict(from_attributes=True)

    store_id: int = Field(ge=0)
    code: str = Field(min_length=1)
    name: str = Field(min_length=1)
    zone: str = ""
    lat: float = Field(ge=-90.0, le=90.0)
    lon: float = Field(ge=-180.0, le=180.0)
    x_km: float = 0.0
    z_km: float = 0.0
    h3_cell: str = ""
    pickers_normal: int = Field(default=6, ge=1)
    pickers_peak: int = Field(default=9, ge=1)
    demand_weight: float = Field(default=0.2, gt=0.0)
    gated_society_share: float = Field(default=0.45, ge=0.0, le=1.0)


class CityConfig(BaseModel):
    """Serializable multi-city configuration supporting presets and custom uploads."""

    model_config = ConfigDict(from_attributes=True)

    city_id: str = Field(min_length=1)
    display_name: str = Field(min_length=1)
    center_lat: float = Field(ge=-90.0, le=90.0)
    center_lon: float = Field(ge=-180.0, le=180.0)
    circuity_factor: float = Field(default=ROAD_DETOUR_FACTOR, ge=1.0, le=3.0)
    timezone: str = "Asia/Kolkata"
    h3_resolution: int = Field(default=DEFAULT_H3_RESOLUTION, ge=4, le=12)
    is_preset: bool = False
    peak_windows: Tuple[Tuple[float, float], ...] = (
        (120.0, 240.0),
        (660.0, 840.0),
    )
    default_start_hour: float = Field(default=7.0, ge=0.0, lt=24.0)
    stores: List[CityStoreSpec] = Field(default_factory=list)


def _km_per_deg_lon(center_lat: float) -> float:
    """Return longitudinal km per degree at center_lat."""
    return KM_PER_DEG_LAT * math.cos(math.radians(center_lat))


def _local_to_latlon_for_city(
    center_lat: float, center_lon: float, x_km: float, z_km: float
) -> Tuple[float, float]:
    """Convert local (+x East, +z South) km coordinates to WGS84 (lat, lon)."""
    lat = center_lat - (z_km / KM_PER_DEG_LAT)
    lon = center_lon + (x_km / _km_per_deg_lon(center_lat))
    return (round(lat, 6), round(lon, 6))


def _latlon_to_local_for_city(
    center_lat: float, center_lon: float, lat: float, lon: float
) -> Tuple[float, float]:
    """Convert WGS84 (lat, lon) to local (+x East, +z South) km coordinates."""
    x_km = (lon - center_lon) * _km_per_deg_lon(center_lat)
    z_km = (center_lat - lat) * KM_PER_DEG_LAT
    return (round(x_km, 4), round(z_km, 4))


def _build_preset_store(
    *,
    center_lat: float,
    center_lon: float,
    store_id: int,
    code: str,
    name: str,
    zone: str,
    x_km: float,
    z_km: float,
    pickers_normal: int,
    pickers_peak: int,
    demand_weight: float,
    gated_society_share: float,
    h3_resolution: int = DEFAULT_H3_RESOLUTION,
) -> CityStoreSpec:
    """Construct a CityStoreSpec positioned relative to a preset city centroid."""
    lat, lon = _local_to_latlon_for_city(center_lat, center_lon, x_km, z_km)
    return CityStoreSpec(
        store_id=store_id,
        code=code,
        name=name,
        zone=zone,
        lat=lat,
        lon=lon,
        x_km=x_km,
        z_km=z_km,
        h3_cell=latlng_to_cell(lat, lon, resolution=h3_resolution),
        pickers_normal=pickers_normal,
        pickers_peak=pickers_peak,
        demand_weight=demand_weight,
        gated_society_share=gated_society_share,
    )


def _build_city_presets() -> Dict[str, CityConfig]:
    """Build the 4 canonical city presets matching the live Supabase seed."""
    blr_stores = [
        CityStoreSpec(
            store_id=s.store_id,
            code=s.code,
            name=s.name,
            zone=s.zone,
            lat=s.lat,
            lon=s.lon,
            x_km=s.x_km,
            z_km=s.z_km,
            h3_cell=s.h3_cell,
            pickers_normal=s.pickers_normal,
            pickers_peak=s.pickers_peak,
            demand_weight=s.demand_weight,
            gated_society_share=s.gated_society_share,
        )
        for s in BENGALURU_DARK_STORES
    ]

    bom_lat, bom_lon = 19.0330, 72.8355
    bom_stores = [
        _build_preset_store(
            center_lat=bom_lat, center_lon=bom_lon,
            store_id=0, code="DS-1", name="Bandra Reclamation", zone="Bandra",
            x_km=-0.60, z_km=-0.40, pickers_normal=8, pickers_peak=12,
            demand_weight=0.26, gated_society_share=0.58,
        ),
        _build_preset_store(
            center_lat=bom_lat, center_lon=bom_lon,
            store_id=1, code="DS-2", name="Mahim West Shivaji Park", zone="Mahim",
            x_km=0.70, z_km=0.85, pickers_normal=7, pickers_peak=10,
            demand_weight=0.21, gated_society_share=0.46,
        ),
        _build_preset_store(
            center_lat=bom_lat, center_lon=bom_lon,
            store_id=2, code="DS-3", name="BKC G-Block Hub", zone="BKC",
            x_km=1.35, z_km=-1.35, pickers_normal=7, pickers_peak=11,
            demand_weight=0.20, gated_society_share=0.64,
        ),
        _build_preset_store(
            center_lat=bom_lat, center_lon=bom_lon,
            store_id=3, code="DS-4", name="Dadar West Plaza", zone="Dadar",
            x_km=-1.25, z_km=1.25, pickers_normal=6, pickers_peak=9,
            demand_weight=0.17, gated_society_share=0.39,
        ),
        _build_preset_store(
            center_lat=bom_lat, center_lon=bom_lon,
            store_id=4, code="DS-5", name="Khar Pali Road", zone="Khar",
            x_km=-1.45, z_km=-1.55, pickers_normal=6, pickers_peak=9,
            demand_weight=0.16, gated_society_share=0.52,
        ),
    ]

    del_lat, del_lon = 28.4595, 77.0266
    del_stores = [
        _build_preset_store(
            center_lat=del_lat, center_lon=del_lon,
            store_id=0, code="DS-1", name="Sector 29 Galleria", zone="Sector 29",
            x_km=-0.55, z_km=-0.35, pickers_normal=7, pickers_peak=11,
            demand_weight=0.25, gated_society_share=0.60,
        ),
        _build_preset_store(
            center_lat=del_lat, center_lon=del_lon,
            store_id=1, code="DS-2", name="DLF Cyber City Phase 2", zone="Cyber City",
            x_km=0.85, z_km=-1.35, pickers_normal=7, pickers_peak=11,
            demand_weight=0.22, gated_society_share=0.68,
        ),
        _build_preset_store(
            center_lat=del_lat, center_lon=del_lon,
            store_id=2, code="DS-3", name="Sushant Lok Phase 1", zone="Sushant Lok",
            x_km=1.40, z_km=0.55, pickers_normal=6, pickers_peak=9,
            demand_weight=0.19, gated_society_share=0.55,
        ),
        _build_preset_store(
            center_lat=del_lat, center_lon=del_lon,
            store_id=3, code="DS-4", name="Sector 14 Old Delhi Rd", zone="Sector 14",
            x_km=-1.55, z_km=-0.95, pickers_normal=5, pickers_peak=8,
            demand_weight=0.17, gated_society_share=0.34,
        ),
        _build_preset_store(
            center_lat=del_lat, center_lon=del_lon,
            store_id=4, code="DS-5", name="Sohna Rd Sector 47", zone="Sector 47",
            x_km=-0.95, z_km=1.45, pickers_normal=6, pickers_peak=9,
            demand_weight=0.17, gated_society_share=0.62,
        ),
    ]

    hyd_lat, hyd_lon = 17.4435, 78.3772
    hyd_stores = [
        _build_preset_store(
            center_lat=hyd_lat, center_lon=hyd_lon,
            store_id=0, code="DS-1", name="Madhapur Ayyappa Society", zone="Madhapur",
            x_km=-0.55, z_km=-0.40, pickers_normal=7, pickers_peak=10,
            demand_weight=0.24, gated_society_share=0.50,
        ),
        _build_preset_store(
            center_lat=hyd_lat, center_lon=hyd_lon,
            store_id=1, code="DS-2", name="HITEC Cyber Towers", zone="HITEC City",
            x_km=0.65, z_km=-0.75, pickers_normal=7, pickers_peak=11,
            demand_weight=0.23, gated_society_share=0.66,
        ),
        _build_preset_store(
            center_lat=hyd_lat, center_lon=hyd_lon,
            store_id=2, code="DS-3", name="Kondapur Botanical Rd", zone="Kondapur",
            x_km=-1.45, z_km=-1.35, pickers_normal=6, pickers_peak=9,
            demand_weight=0.18, gated_society_share=0.56,
        ),
        _build_preset_store(
            center_lat=hyd_lat, center_lon=hyd_lon,
            store_id=3, code="DS-4", name="Gachibowli Mindspace", zone="Gachibowli",
            x_km=-1.15, z_km=1.25, pickers_normal=6, pickers_peak=9,
            demand_weight=0.19, gated_society_share=0.71,
        ),
        _build_preset_store(
            center_lat=hyd_lat, center_lon=hyd_lon,
            store_id=4, code="DS-5", name="Jubilee Hills Checkpost", zone="Jubilee Hills",
            x_km=1.65, z_km=0.90, pickers_normal=5, pickers_peak=8,
            demand_weight=0.16, gated_society_share=0.42,
        ),
    ]

    return {
        "blr-se": CityConfig(
            city_id="blr-se",
            display_name="SE Bengaluru",
            center_lat=CLUSTER_CENTER_LAT,
            center_lon=CLUSTER_CENTER_LON,
            circuity_factor=ROAD_DETOUR_FACTOR,
            timezone="Asia/Kolkata",
            h3_resolution=DEFAULT_H3_RESOLUTION,
            is_preset=True,
            peak_windows=((120.0, 240.0), (660.0, 840.0)),
            default_start_hour=7.0,
            stores=blr_stores,
        ),
        "bom-bandra": CityConfig(
            city_id="bom-bandra",
            display_name="Mumbai (Bandra)",
            center_lat=bom_lat,
            center_lon=bom_lon,
            circuity_factor=1.38,
            timezone="Asia/Kolkata",
            h3_resolution=DEFAULT_H3_RESOLUTION,
            is_preset=True,
            peak_windows=((120.0, 240.0), (690.0, 870.0)),
            default_start_hour=7.0,
            stores=bom_stores,
        ),
        "del-gurugram": CityConfig(
            city_id="del-gurugram",
            display_name="Gurugram (DLF)",
            center_lat=del_lat,
            center_lon=del_lon,
            circuity_factor=1.28,
            timezone="Asia/Kolkata",
            h3_resolution=DEFAULT_H3_RESOLUTION,
            is_preset=True,
            peak_windows=((150.0, 270.0), (660.0, 840.0)),
            default_start_hour=7.0,
            stores=del_stores,
        ),
        "hyd-hitec": CityConfig(
            city_id="hyd-hitec",
            display_name="Hyderabad (HITEC)",
            center_lat=hyd_lat,
            center_lon=hyd_lon,
            circuity_factor=1.30,
            timezone="Asia/Kolkata",
            h3_resolution=DEFAULT_H3_RESOLUTION,
            is_preset=True,
            peak_windows=((120.0, 240.0), (660.0, 840.0)),
            default_start_hour=7.0,
            stores=hyd_stores,
        ),
    }


CITY_PRESETS: Dict[str, CityConfig] = _build_city_presets()


def list_city_presets() -> List[CityConfig]:
    """Return copies of all 4 built-in city presets in canonical order."""
    return [cfg.model_copy(deep=True) for cfg in CITY_PRESETS.values()]


def city_config_to_profile(
    cfg: CityConfig, *, routing_url: Optional[str] = None
) -> CityProfile:
    """Convert a CityConfig into an immutable engine CityProfile with DarkStoreGeo records."""
    dark_stores: Tuple[DarkStoreGeo, ...] = tuple(
        DarkStoreGeo(
            store_id=s.store_id,
            code=s.code,
            name=s.name,
            zone=s.zone or cfg.display_name,
            x_km=s.x_km,
            z_km=s.z_km,
            lat=s.lat,
            lon=s.lon,
            h3_cell=s.h3_cell or latlng_to_cell(s.lat, s.lon, resolution=cfg.h3_resolution),
            pickers_normal=s.pickers_normal,
            pickers_peak=s.pickers_peak,
            demand_weight=s.demand_weight,
            gated_society_share=s.gated_society_share,
        )
        for s in cfg.stores
    )
    resolved_url = (settings.OSRM_BASE_URL if routing_url is None else routing_url).rstrip("/")
    return CityProfile(
        city_id=cfg.city_id,
        name=cfg.display_name,
        center_lat=cfg.center_lat,
        center_lon=cfg.center_lon,
        km_per_deg_lat=KM_PER_DEG_LAT,
        detour_factor=cfg.circuity_factor,
        dark_stores=dark_stores,
        routing_url=resolved_url,
        timezone=cfg.timezone,
        h3_resolution=cfg.h3_resolution,
    )


def _parse_float(value: Any, field_name: str, row_idx: int) -> float:
    """Parse a finite float value from a store upload row or raise ValueError."""
    if value is None or (isinstance(value, str) and not value.strip()):
        raise ValueError(f"Row {row_idx}: missing required numeric field '{field_name}'")
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Row {row_idx}: invalid '{field_name}' value {value!r}") from exc
    if not math.isfinite(parsed):
        raise ValueError(f"Row {row_idx}: '{field_name}' must be finite, got {value!r}")
    return parsed


def _parse_int(value: Any, field_name: str, row_idx: int) -> int:
    """Parse an integer value from a store upload row or raise ValueError."""
    if isinstance(value, bool):
        raise ValueError(f"Row {row_idx}: invalid integer '{field_name}' value {value!r}")
    if isinstance(value, int):
        return value
    raw_str = str(value).strip()
    if not raw_str:
        raise ValueError(f"Row {row_idx}: empty integer field '{field_name}'")
    try:
        as_float = float(raw_str)
    except ValueError as exc:
        raise ValueError(f"Row {row_idx}: invalid '{field_name}' value {value!r}") from exc
    if not as_float.is_integer():
        raise ValueError(f"Row {row_idx}: '{field_name}' must be an integer, got {value!r}")
    return int(as_float)


def _decode_raw_rows(content: bytes, filename: str) -> List[Dict[str, Any]]:
    """Decode uploaded CSV or JSON bytes into a non-empty list of row dicts."""
    if not content or not content.strip():
        raise ValueError("Uploaded store file is empty")

    lower_name = (filename or "").strip().lower()
    if lower_name and not lower_name.endswith(_SUPPORTED_EXTENSIONS):
        raise ValueError(
            f"Unsupported file format for {filename!r}; expected .csv or .json"
        )

    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError("Uploaded file must be valid UTF-8 text") from exc

    stripped = text.strip()
    is_json = lower_name.endswith(".json") or (
        not lower_name.endswith(".csv") and stripped.startswith(("[", "{"))
    )

    if is_json:
        try:
            payload = json.loads(stripped)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid JSON payload: {exc.msg}") from exc
        if isinstance(payload, dict):
            rows = payload.get("stores")
            if not isinstance(rows, list):
                raise ValueError("JSON object must contain a 'stores' array")
        elif isinstance(payload, list):
            rows = payload
        else:
            raise ValueError("JSON store upload must be an array or {'stores': [...]} object")
        if not rows:
            raise ValueError("Store list must contain at least 1 store")
        normalized_rows: List[Dict[str, Any]] = []
        for idx, row in enumerate(rows):
            if not isinstance(row, dict):
                raise ValueError(f"Row {idx}: expected JSON object for store entry")
            normalized_rows.append(
                {str(k).strip().lower(): v for k, v in row.items()}
            )
        return normalized_rows

    reader = csv.DictReader(io.StringIO(stripped))
    if not reader.fieldnames:
        raise ValueError("CSV upload is missing a header row")
    csv_rows: List[Dict[str, Any]] = []
    for row in reader:
        if row is None or not any(str(v or "").strip() for v in row.values()):
            continue
        csv_rows.append(
            {str(k).strip().lower(): v for k, v in row.items() if k is not None}
        )
    if not csv_rows:
        raise ValueError("CSV upload must contain at least 1 store row")
    return csv_rows


def parse_custom_stores_csv_or_json(
    content: bytes,
    filename: str,
    *,
    city_id: str,
    display_name: str,
    circuity_factor: float = ROAD_DETOUR_FACTOR,
    timezone: str = "Asia/Kolkata",
    h3_resolution: int = DEFAULT_H3_RESOLUTION,
) -> CityConfig:
    """Validate custom dark-store CSV/JSON bytes and compute centroid, local km, and H3 cells.

    Raises ``ValueError`` on empty uploads, unsupported formats, missing required
    fields, out-of-bounds coordinates, or duplicate store IDs/codes.
    """
    clean_city_id = (city_id or "").strip()
    clean_display_name = (display_name or "").strip()
    if not clean_city_id:
        raise ValueError("city_id must be non-empty")
    if not clean_display_name:
        raise ValueError("display_name must be non-empty")
    circuity = float(circuity_factor)
    if not math.isfinite(circuity) or not (1.0 <= circuity <= 3.0):
        raise ValueError(
            f"circuity_factor must be within [1.0, 3.0], got {circuity_factor!r}"
        )

    rows = _decode_raw_rows(content, filename)

    seen_ids: set[int] = set()
    seen_codes: set[str] = set()
    staged: List[Dict[str, Any]] = []

    for idx, row in enumerate(rows):
        raw_store_id = row.get("store_id")
        if raw_store_id is None or (isinstance(raw_store_id, str) and not raw_store_id.strip()):
            store_id = idx
        else:
            store_id = _parse_int(raw_store_id, "store_id", idx)
        if store_id < 0:
            raise ValueError(f"Row {idx}: store_id must be >= 0, got {store_id}")
        if store_id in seen_ids:
            raise ValueError(f"Duplicate store_id={store_id} found at row {idx}")
        seen_ids.add(store_id)

        raw_code = row.get("code")
        code = (
            str(raw_code).strip()
            if raw_code is not None and str(raw_code).strip()
            else f"DS-{store_id + 1}"
        )
        code_key = code.lower()
        if code_key in seen_codes:
            raise ValueError(f"Duplicate store code={code!r} found at row {idx}")
        seen_codes.add(code_key)

        raw_name = row.get("name") or row.get("store_name")
        name = str(raw_name).strip() if raw_name is not None else ""
        if not name:
            raise ValueError(f"Row {idx}: missing required store 'name'")

        raw_zone = row.get("zone")
        zone = (
            str(raw_zone).strip()
            if raw_zone is not None and str(raw_zone).strip()
            else clean_display_name
        )

        lat = _parse_float(row.get("lat", row.get("latitude")), "lat", idx)
        lon = _parse_float(
            row.get("lon", row.get("longitude", row.get("lng"))), "lon", idx
        )
        if not (-90.0 <= lat <= 90.0):
            raise ValueError(f"Row {idx}: lat={lat} out of bounds [-90, 90]")
        if not (-180.0 <= lon <= 180.0):
            raise ValueError(f"Row {idx}: lon={lon} out of bounds [-180, 180]")

        raw_pn = row.get("pickers_normal")
        pickers_normal = (
            _parse_int(raw_pn, "pickers_normal", idx)
            if raw_pn is not None and str(raw_pn).strip() != ""
            else 6
        )
        if pickers_normal < 1:
            raise ValueError(f"Row {idx}: pickers_normal must be >= 1")

        raw_pp = row.get("pickers_peak")
        pickers_peak = (
            _parse_int(raw_pp, "pickers_peak", idx)
            if raw_pp is not None and str(raw_pp).strip() != ""
            else max(pickers_normal, 9)
        )
        if pickers_peak < pickers_normal:
            pickers_peak = pickers_normal

        raw_dw = row.get("demand_weight")
        if raw_dw is not None and str(raw_dw).strip() != "":
            demand_weight = _parse_float(raw_dw, "demand_weight", idx)
            if demand_weight <= 0.0:
                raise ValueError(f"Row {idx}: demand_weight must be > 0")
        else:
            demand_weight = round(1.0 / len(rows), 4)

        raw_gs = row.get("gated_society_share")
        if raw_gs is not None and str(raw_gs).strip() != "":
            gated_share = _parse_float(raw_gs, "gated_society_share", idx)
            if not (0.0 <= gated_share <= 1.0):
                raise ValueError(f"Row {idx}: gated_society_share must be in [0, 1]")
        else:
            gated_share = 0.45

        staged.append(
            {
                "store_id": store_id,
                "code": code,
                "name": name,
                "zone": zone,
                "lat": round(lat, 6),
                "lon": round(lon, 6),
                "pickers_normal": pickers_normal,
                "pickers_peak": pickers_peak,
                "demand_weight": demand_weight,
                "gated_society_share": gated_share,
            }
        )

    center_lat = round(sum(s["lat"] for s in staged) / len(staged), 6)
    center_lon = round(sum(s["lon"] for s in staged) / len(staged), 6)

    specs: List[CityStoreSpec] = []
    for s in staged:
        x_km, z_km = _latlon_to_local_for_city(
            center_lat, center_lon, s["lat"], s["lon"]
        )
        specs.append(
            CityStoreSpec(
                store_id=s["store_id"],
                code=s["code"],
                name=s["name"],
                zone=s["zone"],
                lat=s["lat"],
                lon=s["lon"],
                x_km=x_km,
                z_km=z_km,
                h3_cell=latlng_to_cell(s["lat"], s["lon"], resolution=h3_resolution),
                pickers_normal=s["pickers_normal"],
                pickers_peak=s["pickers_peak"],
                demand_weight=s["demand_weight"],
                gated_society_share=s["gated_society_share"],
            )
        )

    return CityConfig(
        city_id=clean_city_id,
        display_name=clean_display_name,
        center_lat=center_lat,
        center_lon=center_lon,
        circuity_factor=circuity,
        timezone=(timezone or "Asia/Kolkata").strip() or "Asia/Kolkata",
        h3_resolution=h3_resolution,
        is_preset=False,
        stores=specs,
    )


class MultiCityProfileProvider(CityProfileProvider):
    """CityProfileProvider serving built-in presets and tenant-registered custom cities."""

    def __init__(
        self,
        cities: Optional[Sequence[CityConfig]] = None,
        *,
        default_city_id: str = "blr-se",
        routing_url: Optional[str] = None,
        routing_urls: Optional[Dict[str, str]] = None,
    ) -> None:
        self._configs: Dict[str, CityConfig] = {
            cid: cfg.model_copy(deep=True) for cid, cfg in CITY_PRESETS.items()
        }
        if cities:
            for cfg in cities:
                self._configs[cfg.city_id] = cfg.model_copy(deep=True)
        if default_city_id not in self._configs:
            raise KeyError(
                f"default_city_id={default_city_id!r} not found in MultiCityProfileProvider"
            )
        self._default_city_id = default_city_id
        self._default_routing_url = (
            settings.OSRM_BASE_URL if routing_url is None else routing_url
        ).rstrip("/")
        self._routing_urls: Dict[str, str] = {
            str(k): str(v).rstrip("/") for k, v in (routing_urls or {}).items()
        }

    def register_city(self, cfg: CityConfig, *, routing_url: Optional[str] = None) -> None:
        """Register or replace a CityConfig in this provider."""
        self._configs[cfg.city_id] = cfg.model_copy(deep=True)
        if routing_url is not None:
            self._routing_urls[cfg.city_id] = routing_url.rstrip("/")

    def list_cities(self) -> List[CityConfig]:
        """Return copies of all registered city configurations (presets first)."""
        ordered = sorted(
            self._configs.values(),
            key=lambda c: (0 if c.is_preset else 1, c.city_id),
        )
        return [cfg.model_copy(deep=True) for cfg in ordered]

    def _resolve_config(self, city_id: Optional[str] = None) -> CityConfig:
        target = self._default_city_id if city_id is None else city_id
        cfg = self._configs.get(target)
        if cfg is None:
            raise KeyError(f"Unknown city_id={target!r} for MultiCityProfileProvider")
        return cfg

    def get_profile(self, city_id: Optional[str] = None) -> CityProfile:
        """Return CityProfile for city_id (or default city)."""
        cfg = self._resolve_config(city_id)
        return city_config_to_profile(cfg, routing_url=self.get_routing_url(cfg.city_id))

    def get_dark_stores(self, city_id: Optional[str] = None) -> Tuple[Any, ...]:
        """Return canonical DarkStoreGeo metadata records for city_id."""
        return self.get_profile(city_id).dark_stores

    def get_routing_url(self, city_id: Optional[str] = None) -> str:
        """Return routing engine base URL for city_id."""
        target = self._default_city_id if city_id is None else city_id
        if target not in self._configs:
            raise KeyError(f"Unknown city_id={target!r} for MultiCityProfileProvider")
        return self._routing_urls.get(target, self._default_routing_url)
