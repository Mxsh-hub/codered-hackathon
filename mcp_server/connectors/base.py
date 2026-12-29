"""Inbound schema mapping, PII stripping, H3 Res-8 binning, and snapshot building."""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass, field
from typing import Any, Dict, FrozenSet, List, Mapping, Optional, Sequence, Tuple

from engine.shared.city_builder import CITY_PRESETS, _latlon_to_local_for_city
from engine.shared.config import DEFAULT_H3_RESOLUTION, SLA_TARGET_MIN
from engine.shared.contracts import (
    DarkStoreState,
    OperationalRegime,
    OrderEvent,
    RuntimeMode,
    WorldSnapshot,
)
from engine.shared.geo import haversine_km, latlng_to_cell

PII_FIELD_NAMES: FrozenSet[str] = frozenset(
    {
        "phone",
        "phone_number",
        "mobile",
        "mobile_number",
        "email",
        "email_address",
        "customer_note",
        "address_landmark",
        "landmark",
        "street_address",
        "address",
        "address_line_1",
        "address_line_2",
        "apartment_number",
        "flat_no",
        "delivery_instructions",
        "customer_name",
        "buyer_name",
        "rider_name",
        "driver_name",
        "sku_name",
        "customer_label",
        "pan",
        "aadhaar",
        "upi_id",
        "card_last4",
    }
)

_CUSTOMER_ID_KEYS: FrozenSet[str] = frozenset({"customer_id", "user_id", "buyer_id", "cust_id"})
_INJECTION_TAG_RE = re.compile(
    r"</?(?:system_instruction|operator_question|telemetry_context_json|instructions|tool_call)(?:\s[^>]*)?>",
    flags=re.IGNORECASE,
)
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

DEFAULT_COLUMN_ALIASES: Dict[str, str] = {
    "id": "order_id",
    "order_num": "order_id",
    "store": "store_id",
    "dark_store_id": "store_id",
    "latitude": "lat",
    "order_lat": "lat",
    "drop_lat": "lat",
    "longitude": "lon",
    "lng": "lon",
    "order_lon": "lon",
    "drop_lon": "lon",
    "weight": "basket_weight_kg",
    "weight_kg": "basket_weight_kg",
    "aov_inr": "basket_value_inr",
    "order_value_inr": "basket_value_inr",
    "items": "item_count",
    "skus": "sku_ids",
    "cust_id": "customer_id",
    "user_id": "customer_id",
    "buyer_id": "customer_id",
}


class ConnectorSecurityError(ValueError):
    """Raised when an inbound connector query or payload violates security guardrails."""


class ConnectorDependencyError(RuntimeError):
    """Raised when an optional external warehouse SDK or credential is unavailable."""


def hash_customer_id(raw_id: Any, *, salt: str = "rapid-flow-anon-v1") -> str:
    """Return a deterministic irreversible SHA-256 customer pseudonym."""
    digest = hashlib.sha256(f"{salt}:{str(raw_id).strip()}".encode("utf-8")).hexdigest()
    return f"cust_{digest[:16]}"


def _sanitize_text(value: str, *, max_len: int = 256) -> str:
    """Strip prompt delimiter tags and control characters from untrusted strings."""
    cleaned = _INJECTION_TAG_RE.sub("", value)
    cleaned = _CONTROL_CHAR_RE.sub("", cleaned).strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip()
    return cleaned


def sanitize_inbound_record(
    record: Mapping[str, Any],
    *,
    extra_pii_fields: Optional[FrozenSet[str]] = None,
) -> Tuple[Dict[str, Any], List[str]]:
    """Strip PII fields recursively and neutralize prompt-injection delimiter tags.

    Returns ``(sanitized_record, stripped_field_names)``.
    """
    pii_keys = PII_FIELD_NAMES | (extra_pii_fields or frozenset())
    sanitized: Dict[str, Any] = {}
    stripped: List[str] = []

    for raw_key, raw_val in record.items():
        key = str(raw_key).strip()
        low = key.lower()
        if low in pii_keys:
            stripped.append(key)
            continue
        if isinstance(raw_val, Mapping):
            nested, nested_stripped = sanitize_inbound_record(
                raw_val, extra_pii_fields=extra_pii_fields
            )
            sanitized[key] = nested
            stripped.extend(f"{key}.{name}" for name in nested_stripped)
        elif isinstance(raw_val, list):
            clean_list: List[Any] = []
            for item in raw_val:
                if isinstance(item, Mapping):
                    nested, nested_stripped = sanitize_inbound_record(
                        item, extra_pii_fields=extra_pii_fields
                    )
                    clean_list.append(nested)
                    stripped.extend(f"{key}.{name}" for name in nested_stripped)
                elif isinstance(item, str):
                    clean_list.append(_sanitize_text(item))
                else:
                    clean_list.append(item)
            sanitized[key] = clean_list
        elif isinstance(raw_val, str):
            sanitized[key] = _sanitize_text(raw_val)
        else:
            sanitized[key] = raw_val

    return sanitized, sorted(set(stripped))


def _coerce_float(value: Any, field_name: str) -> float:
    """Parse a finite float value or raise ValueError."""
    if isinstance(value, bool):
        raise ValueError(f"Invalid boolean for numeric field '{field_name}'")
    parsed = float(value)
    if not math.isfinite(parsed):
        raise ValueError(f"Field '{field_name}' must be finite, got {value!r}")
    return parsed


def _coerce_sku_ids(raw_skus: Any) -> List[str]:
    """Normalize SKU list from list/tuple/comma-separated string."""
    if raw_skus is None:
        return []
    if isinstance(raw_skus, str):
        return [_sanitize_text(s, max_len=64) for s in raw_skus.split(",") if s.strip()][:25]
    if isinstance(raw_skus, Sequence) and not isinstance(raw_skus, (bytes, bytearray)):
        return [_sanitize_text(str(s), max_len=64) for s in raw_skus if str(s).strip()][:25]
    return []


@dataclass(frozen=True)
class MappingConfig:
    """Configuration for mapping external records into Rapid Flow snapshots."""

    city_id: str = "blr-se"
    column_map: Dict[str, str] = field(default_factory=dict)
    h3_resolution: int = DEFAULT_H3_RESOLUTION
    hash_salt: str = "rapid-flow-anon-v1"
    max_records: int = 500


class InboundSchemaMapper:
    """Maps heterogeneous external ERP/warehouse order rows into safe WorldSnapshots.

    Security & Privacy Guarantees:
      - Strips all PII fields (phone, email, notes, addresses, names, etc.).
      - Irreversibly hashes raw customer identifiers with SHA-256.
      - Neutralizes prompt-injection delimiter tags in string columns.
      - Bins coordinates into H3 Res-8 cells and projects to city-local km.
    """

    def __init__(self, config: Optional[MappingConfig] = None) -> None:
        """Initialize mapper with optional city, column alias map, and H3 resolution."""
        self.config = config or MappingConfig()
        self._effective_map: Dict[str, str] = dict(DEFAULT_COLUMN_ALIASES)
        for src_col, dst_col in self.config.column_map.items():
            self._effective_map[str(src_col).strip().lower()] = str(dst_col).strip().lower()

    def _normalize_row(self, raw_row: Mapping[str, Any]) -> Tuple[Dict[str, Any], List[str]]:
        """Strip PII, sanitize text, rename mapped columns, and hash customer IDs."""
        clean_row, stripped_pii = sanitize_inbound_record(raw_row)
        normalized: Dict[str, Any] = {}
        for key, value in clean_row.items():
            low = key.lower()
            if low in _CUSTOMER_ID_KEYS and value not in (None, ""):
                normalized["customer_hash"] = hash_customer_id(value, salt=self.config.hash_salt)
                continue
            target = self._effective_map.get(low, low)
            if target == "customer_id" and value not in (None, ""):
                normalized["customer_hash"] = hash_customer_id(value, salt=self.config.hash_salt)
                continue
            normalized[target] = value
        return normalized, stripped_pii

    def map_record(self, raw_row: Mapping[str, Any], *, index: int = 0) -> Tuple[OrderEvent, Dict[str, Any], List[str]]:
        """Map one external record into ``(OrderEvent, sanitized_summary, stripped_fields)``."""
        norm, stripped_pii = self._normalize_row(raw_row)
        city_cfg = CITY_PRESETS.get(self.config.city_id) or CITY_PRESETS["blr-se"]

        raw_lat = norm.get("lat")
        raw_lon = norm.get("lon")
        if raw_lat is None or raw_lon is None:
            raise ValueError(f"Record {index} is missing required coordinates 'lat'/'lon'")
        lat = _coerce_float(raw_lat, "lat")
        lon = _coerce_float(raw_lon, "lon")
        if not (-90.0 <= lat <= 90.0) or not (-180.0 <= lon <= 180.0):
            raise ValueError(f"Record {index} has out-of-bounds coordinates ({lat}, {lon})")

        x_km, z_km = _latlon_to_local_for_city(city_cfg.center_lat, city_cfg.center_lon, lat, lon)
        h3_cell = latlng_to_cell(lat, lon, resolution=self.config.h3_resolution)

        # Resolve store_id from row or nearest dark store in the selected city preset
        raw_store = norm.get("store_id")
        if raw_store is not None and str(raw_store).strip() != "":
            nearest_store_id = max(0, int(_coerce_float(raw_store, "store_id")))
        else:
            nearest = min(
                city_cfg.stores,
                key=lambda s: haversine_km(lat, lon, s.lat, s.lon),
            )
            nearest_store_id = nearest.store_id

        raw_order_id = norm.get("order_id")
        if raw_order_id is not None and str(raw_order_id).strip().isdigit():
            order_id = int(str(raw_order_id).strip())
        elif isinstance(raw_order_id, int) and raw_order_id >= 0:
            order_id = raw_order_id
        else:
            order_id = 100000 + index

        placed_min = max(0.0, _coerce_float(norm.get("placed_min", 0.0), "placed_min"))
        sku_ids = _coerce_sku_ids(norm.get("sku_ids"))
        item_count = max(1, int(_coerce_float(norm.get("item_count", len(sku_ids) or 1), "item_count")))
        basket_weight_kg = max(0.0, _coerce_float(norm.get("basket_weight_kg", 1.5), "basket_weight_kg"))
        basket_value_inr = max(0.0, _coerce_float(norm.get("basket_value_inr", 350.0), "basket_value_inr"))
        promised_sla_min = max(1.0, _coerce_float(norm.get("promised_sla_min", SLA_TARGET_MIN), "promised_sla_min"))
        customer_hash = norm.get("customer_hash")

        order = OrderEvent(
            order_id=order_id,
            city_id=self.config.city_id,
            placed_min=placed_min,
            x_km=x_km,
            z_km=z_km,
            lat=round(lat, 6),
            lon=round(lon, 6),
            h3_cell=h3_cell,
            nearest_store_id=nearest_store_id,
            assigned_store_id=nearest_store_id,
            item_count=item_count,
            basket_value_inr=basket_value_inr,
            basket_weight_kg=basket_weight_kg,
            is_gated_society=bool(norm.get("is_gated_society", False)),
            sku_ids=sku_ids,
            promised_sla_min=promised_sla_min,
            customer_label=str(customer_hash) if customer_hash else None,
        )
        summary = {
            "order_id": order.order_id,
            "store_id": order.nearest_store_id,
            "h3_cell": h3_cell,
            "h3_resolution": self.config.h3_resolution,
            "customer_hash": customer_hash,
            "item_count": order.item_count,
            "basket_weight_kg": order.basket_weight_kg,
            "basket_value_inr": order.basket_value_inr,
            "sku_ids": sku_ids,
        }
        return order, summary, stripped_pii

    def map_to_world_snapshot(
        self,
        records: Sequence[Mapping[str, Any]],
        *,
        session_id: str = "inbound-connector-snapshot",
        is_raining: bool = False,
    ) -> Dict[str, Any]:
        """Convert external order records into a validated, PII-stripped WorldSnapshot payload."""
        if len(records) > self.config.max_records:
            raise ValueError(
                f"Inbound batch size {len(records)} exceeds max_records={self.config.max_records}"
            )
        city_cfg = CITY_PRESETS.get(self.config.city_id) or CITY_PRESETS["blr-se"]

        orders: List[OrderEvent] = []
        sanitized_summaries: List[Dict[str, Any]] = []
        h3_demand_counts: Dict[str, int] = {}
        store_queue_counts: Dict[int, int] = {s.store_id: 0 for s in city_cfg.stores}
        stripped_fields: set[str] = set()

        for idx, raw_row in enumerate(records):
            order, summary, row_stripped = self.map_record(raw_row, index=idx)
            orders.append(order)
            sanitized_summaries.append(summary)
            stripped_fields.update(row_stripped)
            if order.h3_cell:
                h3_demand_counts[order.h3_cell] = h3_demand_counts.get(order.h3_cell, 0) + 1
            store_queue_counts[order.nearest_store_id] = (
                store_queue_counts.get(order.nearest_store_id, 0) + 1
            )

        stores = [
            DarkStoreState(
                store_id=s.store_id,
                code=s.code,
                name=s.name,
                zone=s.zone or city_cfg.display_name,
                x_km=s.x_km,
                z_km=s.z_km,
                lat=s.lat,
                lon=s.lon,
                h3_cell=s.h3_cell,
                active_pickers=s.pickers_normal,
                pickers_normal=s.pickers_normal,
                pickers_peak=s.pickers_peak,
                queue_count=store_queue_counts.get(s.store_id, 0),
                picker_utilization=min(
                    1.0, store_queue_counts.get(s.store_id, 0) / max(1.0, float(s.pickers_normal))
                ),
            )
            for s in city_cfg.stores
        ]

        snapshot = WorldSnapshot(
            session_id=session_id,
            city_id=self.config.city_id,
            runtime_mode=RuntimeMode.HYBRID,
            sim_min=max((o.placed_min for o in orders), default=0.0),
            regime=OperationalRegime.RAIN_SURGE if is_raining else OperationalRegime.NORMAL,
            is_raining=is_raining,
            stores=stores,
            active_orders=orders,
            metadata={
                "source": "inbound_schema_mapper",
                "h3_resolution": self.config.h3_resolution,
                "pii_stripped": True,
                "stripped_field_count": len(stripped_fields),
            },
        )
        return {
            "city_id": self.config.city_id,
            "record_count": len(orders),
            "h3_resolution": self.config.h3_resolution,
            "h3_demand_counts": dict(sorted(h3_demand_counts.items())),
            "orders": sanitized_summaries,
            "stripped_pii_fields": sorted(stripped_fields),
            "snapshot": snapshot.model_dump(mode="json"),
        }


def map_records_to_world_snapshot(
    records: Sequence[Mapping[str, Any]],
    *,
    column_map: Optional[Mapping[str, str]] = None,
    city_id: str = "blr-se",
    session_id: str = "inbound-connector-snapshot",
    is_raining: bool = False,
) -> Dict[str, Any]:
    """Convenience helper mapping external records into a PII-stripped WorldSnapshot."""
    mapper = InboundSchemaMapper(
        MappingConfig(
            city_id=city_id,
            column_map={str(k): str(v) for k, v in (column_map or {}).items()},
        )
    )
    return mapper.map_to_world_snapshot(
        records,
        session_id=session_id,
        is_raining=is_raining,
    )


__all__ = [
    "ConnectorDependencyError",
    "ConnectorSecurityError",
    "DEFAULT_COLUMN_ALIASES",
    "InboundSchemaMapper",
    "MappingConfig",
    "PII_FIELD_NAMES",
    "hash_customer_id",
    "map_records_to_world_snapshot",
    "sanitize_inbound_record",
]
