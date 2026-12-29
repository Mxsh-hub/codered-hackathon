"""Cold-chain thermal constraints, FEFO pick prioritization, and near-expiry bundling.

Pure domain module with zero simulator/world imports. Hard speed, work-hour,
and batch-size legal ceilings (``MAX_BATCH_DRY`` / ``MAX_BATCH_RAIN``) are never
relaxed by cold-chain overrides or insulated-bag flags.
"""

from __future__ import annotations

import re
from enum import Enum
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

from pydantic import BaseModel, ConfigDict, Field

from engine.shared.config import MAX_BATCH_DRY

FROZEN_MAX_TRANSIT_MIN: float = 8.0
CHILLED_MAX_TRANSIT_MIN: float = 14.0
NEAR_EXPIRY_HOURS_THRESHOLD: float = 12.0

_INSULATED_FROZEN_MAX_TRANSIT_MIN: float = 14.0
_INSULATED_CHILLED_MAX_TRANSIT_MIN: float = 22.0
_FROZEN_DEFAULT_SHELF_LIFE_HOURS: float = 168.0
_DAIRY_DEFAULT_SHELF_LIFE_HOURS: float = 48.0
_PRODUCE_DEFAULT_SHELF_LIFE_HOURS: float = 36.0
_BAKERY_DEFAULT_SHELF_LIFE_HOURS: float = 24.0
_AMBIENT_DEFAULT_SHELF_LIFE_HOURS: float = 720.0

_FROZEN_KEYWORD_RE = re.compile(
    r"(?:^|[^a-z0-9])(?:ice[\s_-]*cream|frozen|kulfi|gelato|peas|nuggets|fries)(?:$|[^a-z0-9])",
    re.IGNORECASE,
)

_FALLBACK_PAIR_BY_CATEGORY: Dict[str, str] = {
    "dairy & breakfast": "The Health Factory Sourdough 400g",
    "fruits & veg": "Fresh Coriander & Mint Combo",
    "bakery": "Amul Taaza Toned Milk 1L",
    "beverages": "Paper Boat Jaljeera & Makhana",
    "snacks": "Blue Tokai Cold Brew Pack",
}


class StorageClass(str, Enum):
    """Thermal storage classification for quick-commerce SKUs."""

    AMBIENT = "AMBIENT"
    CHILLED_4C = "CHILLED_4C"
    FROZEN_MINUS18C = "FROZEN_MINUS18C"


class ColdChainSkuMeta(BaseModel):
    """Thermal storage and remaining shelf-life metadata for a single SKU."""

    model_config = ConfigDict(from_attributes=True)

    sku_id: str
    name: str
    category: str = ""
    storage_class: StorageClass = StorageClass.AMBIENT
    shelf_life_hours_remaining: float = Field(
        default=_AMBIENT_DEFAULT_SHELF_LIFE_HOURS, ge=0.0
    )
    max_transit_min: Optional[float] = Field(default=None, ge=0.0)


class ThermalConstraintResult(BaseModel):
    """Feasibility and batching guidance for a basket's thermal exposure window."""

    model_config = ConfigDict(from_attributes=True)

    feasible: bool
    strictest_storage_class: StorageClass
    max_transit_min: Optional[float] = None
    estimated_transit_min: float = Field(ge=0.0)
    insulated_bag: bool = False
    recommended_max_batch: int = Field(
        default=MAX_BATCH_DRY, ge=1, le=MAX_BATCH_DRY
    )
    requires_insulated_bag: bool = False
    violation_reason: Optional[str] = None
    warning: Optional[str] = None


class FefoPickQueueItem(BaseModel):
    """Single item in a combined JIT-slack + FEFO prioritized dark-store pick queue."""

    model_config = ConfigDict(from_attributes=True)

    order_id: int = 0
    sku_id: str = ""
    sku_name: str = ""
    category: str = ""
    storage_class: StorageClass = StorageClass.AMBIENT
    shelf_life_hours_remaining: float = Field(
        default=_AMBIENT_DEFAULT_SHELF_LIFE_HOURS, ge=0.0
    )
    thermal_cap_min: Optional[float] = None
    jit_urgency_score: float = 0.0
    effective_slack_min: float = 0.0
    fefo_boost: float = Field(default=0.0, ge=0.0, le=12.0)
    combined_priority_score: float = 0.0
    swap_suggestion: Optional[str] = None


class ExpiryBundleSuggestion(BaseModel):
    """Markdown and complementary pairing nudge to clear near-expiry inventory."""

    model_config = ConfigDict(from_attributes=True)

    bundle_id: str
    primary_sku_id: str
    primary_sku_name: str
    pair_with_sku_id: Optional[str] = None
    pair_with_name: str
    storage_class: StorageClass = StorageClass.AMBIENT
    shelf_life_hours_remaining: float = Field(ge=0.0)
    stock_qty: int = Field(default=1, ge=0)
    markdown_pct: float = Field(ge=0.0, le=75.0)
    reason: str


def _coerce_storage_class(value: Union[StorageClass, str]) -> StorageClass:
    """Coerce string or StorageClass enum into canonical StorageClass."""
    if isinstance(value, StorageClass):
        return value
    normalized = str(value).strip().upper()
    return StorageClass(normalized)


def _get_field(item: Union[BaseModel, Dict[str, Any], Any], key: str, default: Any = None) -> Any:
    """Read an attribute or mapping key without mutating the source object."""
    if isinstance(item, dict):
        return item.get(key, default)
    return getattr(item, key, default)


def _thermal_cap_for_class(storage_class: StorageClass) -> Optional[float]:
    """Return uninsulated maximum transit duration in minutes for storage_class."""
    if storage_class == StorageClass.FROZEN_MINUS18C:
        return FROZEN_MAX_TRANSIT_MIN
    if storage_class == StorageClass.CHILLED_4C:
        return CHILLED_MAX_TRANSIT_MIN
    return None


def classify_sku_storage(name: str, category: str) -> Tuple[StorageClass, float]:
    """Classify a SKU into ``(StorageClass, default_shelf_life_hours)``.

    Matches the Phase 4 database backfill rules deterministically:
    - ``ice cream|frozen|kulfi|gelato|peas|nuggets|fries`` -> ``FROZEN_MINUS18C``, 168.0 h
    - ``Dairy & Breakfast`` -> ``CHILLED_4C``, 48.0 h
    - ``Fruits & Veg`` -> ``CHILLED_4C``, 36.0 h
    - ``Bakery`` -> ``AMBIENT``, 24.0 h
    - everything else -> ``AMBIENT``, 720.0 h
    """
    combined = f"{name or ''} {category or ''}"
    if _FROZEN_KEYWORD_RE.search(combined):
        return (StorageClass.FROZEN_MINUS18C, _FROZEN_DEFAULT_SHELF_LIFE_HOURS)

    cat_norm = (category or "").strip().lower()
    if cat_norm == "dairy & breakfast":
        return (StorageClass.CHILLED_4C, _DAIRY_DEFAULT_SHELF_LIFE_HOURS)
    if cat_norm == "fruits & veg":
        return (StorageClass.CHILLED_4C, _PRODUCE_DEFAULT_SHELF_LIFE_HOURS)
    if cat_norm == "bakery":
        return (StorageClass.AMBIENT, _BAKERY_DEFAULT_SHELF_LIFE_HOURS)
    return (StorageClass.AMBIENT, _AMBIENT_DEFAULT_SHELF_LIFE_HOURS)


def compute_fefo_pick_boost(
    storage_class: Union[StorageClass, str],
    shelf_life_hours_remaining: float,
) -> float:
    """Return a FEFO pick urgency boost bounded to ``[0.0, 12.0]``."""
    sc = _coerce_storage_class(storage_class)
    hrs = max(0.0, float(shelf_life_hours_remaining))

    if hrs <= 12.0:
        expiry_score = 4.0 + 6.0 * ((12.0 - hrs) / 12.0)
    elif hrs <= 48.0:
        expiry_score = 1.0 + 3.0 * ((48.0 - hrs) / 36.0)
    elif hrs <= 168.0:
        expiry_score = 0.25 + 0.75 * ((168.0 - hrs) / 120.0)
    else:
        expiry_score = 0.0

    if sc == StorageClass.FROZEN_MINUS18C:
        class_bonus = 2.0 if hrs <= 24.0 else (1.0 if hrs <= 168.0 else 0.5)
    elif sc == StorageClass.CHILLED_4C:
        class_bonus = 1.0 if hrs <= 24.0 else (0.5 if hrs <= 168.0 else 0.0)
    else:
        class_bonus = 0.0

    return round(min(12.0, max(0.0, expiry_score + class_bonus)), 3)


def check_thermal_constraint(
    basket_storage_classes: Sequence[Union[StorageClass, str]],
    estimated_transit_min: float,
    *,
    insulated_bag: bool = False,
) -> ThermalConstraintResult:
    """Evaluate thermal exposure limits for a basket without relaxing safety ceilings.

    Uninsulated ``FROZEN_MINUS18C`` baskets enforce a strict ``<= 8.0 min`` transit
    cap and recommend ``max_batch=1`` whenever transit is tight (>= 6.0 min) or
    exceeds the cap. ``insulated_bag=True`` only extends the thermal melt window;
    ``recommended_max_batch`` never exceeds ``MAX_BATCH_DRY`` (3).
    """
    classes = [_coerce_storage_class(sc) for sc in basket_storage_classes]
    if StorageClass.FROZEN_MINUS18C in classes:
        strictest = StorageClass.FROZEN_MINUS18C
    elif StorageClass.CHILLED_4C in classes:
        strictest = StorageClass.CHILLED_4C
    else:
        strictest = StorageClass.AMBIENT

    transit = max(0.0, float(estimated_transit_min))
    bag = bool(insulated_bag)

    feasible = True
    max_transit_min: Optional[float] = None
    recommended_max_batch = MAX_BATCH_DRY
    requires_bag = False
    violation_reason: Optional[str] = None
    warning: Optional[str] = None

    if strictest == StorageClass.FROZEN_MINUS18C:
        if not bag:
            max_transit_min = FROZEN_MAX_TRANSIT_MIN
            if transit > max_transit_min:
                feasible = False
                recommended_max_batch = 1
                requires_bag = True
                violation_reason = (
                    f"Uninsulated FROZEN_MINUS18C transit {transit:.1f} min exceeds "
                    f"{max_transit_min:.1f} min melt cap"
                )
                warning = "Dispatch solo with insulated tote or reassign closer store"
            elif transit >= FROZEN_MAX_TRANSIT_MIN - 2.0:
                recommended_max_batch = 1
                requires_bag = True
                warning = (
                    f"Tight uninsulated frozen window ({transit:.1f}/{max_transit_min:.1f} min): "
                    "hold max_batch=1"
                )
            else:
                recommended_max_batch = 2
        else:
            max_transit_min = _INSULATED_FROZEN_MAX_TRANSIT_MIN
            if transit > max_transit_min:
                feasible = False
                recommended_max_batch = 1
                requires_bag = True
                violation_reason = (
                    f"Insulated FROZEN_MINUS18C transit {transit:.1f} min exceeds "
                    f"{max_transit_min:.1f} min thermal cap"
                )
                warning = "Reassign closer dark store to protect cold chain"
            elif transit > FROZEN_MAX_TRANSIT_MIN:
                recommended_max_batch = 2
                requires_bag = True
                warning = (
                    f"Insulated bag required for frozen transit {transit:.1f} min "
                    f"(uninsulated cap {FROZEN_MAX_TRANSIT_MIN:.1f} min)"
                )
            else:
                recommended_max_batch = MAX_BATCH_DRY
    elif strictest == StorageClass.CHILLED_4C:
        max_transit_min = (
            _INSULATED_CHILLED_MAX_TRANSIT_MIN if bag else CHILLED_MAX_TRANSIT_MIN
        )
        if transit > max_transit_min:
            feasible = False
            recommended_max_batch = 1
            requires_bag = True
            label = "Insulated" if bag else "Uninsulated"
            violation_reason = (
                f"{label} CHILLED_4C transit {transit:.1f} min exceeds "
                f"{max_transit_min:.1f} min thermal cap"
            )
            warning = "Prioritize direct drop or insulated liner"
        elif not bag and transit >= CHILLED_MAX_TRANSIT_MIN - 3.0:
            recommended_max_batch = 2
            requires_bag = True
            warning = (
                f"Approaching uninsulated chilled cap ({transit:.1f}/{max_transit_min:.1f} min): "
                "limit batch to 2"
            )

    recommended_max_batch = max(1, min(MAX_BATCH_DRY, recommended_max_batch))
    return ThermalConstraintResult(
        feasible=feasible,
        strictest_storage_class=strictest,
        max_transit_min=max_transit_min,
        estimated_transit_min=round(transit, 3),
        insulated_bag=bag,
        recommended_max_batch=recommended_max_batch,
        requires_insulated_bag=requires_bag,
        violation_reason=violation_reason,
        warning=warning,
    )


def prioritize_fefo_pick_queue(
    items: Sequence[Union[BaseModel, Dict[str, Any]]],
    *,
    sim_min: float = 0.0,
) -> List[FefoPickQueueItem]:
    """Sort pending pick items descending by combined JIT urgency (slack) + FEFO boost.

    Accepts dicts or Pydantic/dataclass models without mutating the input sequence.
    """
    results: List[FefoPickQueueItem] = []
    now_min = float(sim_min)

    for idx, raw in enumerate(items):
        order_id = int(_get_field(raw, "order_id", idx) or 0)
        sku_id = str(_get_field(raw, "sku_id", "") or "")
        sku_name = str(
            _get_field(raw, "sku_name", None) or _get_field(raw, "name", "") or ""
        )
        category = str(_get_field(raw, "category", "") or "")
        raw_sc = _get_field(raw, "storage_class", None)
        raw_shelf = _get_field(raw, "shelf_life_hours_remaining", None)

        inferred_sc, inferred_shelf = classify_sku_storage(sku_name, category)
        storage_class = _coerce_storage_class(raw_sc) if raw_sc is not None else inferred_sc
        shelf_life = max(
            0.0, float(raw_shelf) if raw_shelf is not None else inferred_shelf
        )

        raw_slack = _get_field(raw, "effective_slack_min", None)
        if raw_slack is not None:
            effective_slack_min = float(raw_slack)
        else:
            placed = _get_field(raw, "placed_min", None)
            sla = _get_field(raw, "promised_sla_min", None)
            base_pick = float(_get_field(raw, "base_pick_min", 1.8) or 1.8)
            if placed is not None and sla is not None:
                effective_slack_min = (float(placed) + float(sla)) - now_min - base_pick
            else:
                effective_slack_min = 5.0

        raw_jit = _get_field(raw, "jit_urgency_score", None)
        priority_boost = float(_get_field(raw, "priority_boost", 0.0) or 0.0)
        jit_urgency = (
            float(raw_jit)
            if raw_jit is not None
            else (-effective_slack_min + priority_boost)
        )

        fefo_boost = compute_fefo_pick_boost(storage_class, shelf_life)
        combined = round(jit_urgency + fefo_boost, 3)
        swap_raw = _get_field(raw, "swap_suggestion", None)
        swap_suggestion = str(swap_raw) if swap_raw else None

        results.append(
            FefoPickQueueItem(
                order_id=order_id,
                sku_id=sku_id,
                sku_name=sku_name,
                category=category,
                storage_class=storage_class,
                shelf_life_hours_remaining=round(shelf_life, 2),
                thermal_cap_min=_thermal_cap_for_class(storage_class),
                jit_urgency_score=round(jit_urgency, 3),
                effective_slack_min=round(effective_slack_min, 3),
                fefo_boost=fefo_boost,
                combined_priority_score=combined,
                swap_suggestion=swap_suggestion,
            )
        )

    results.sort(
        key=lambda item: (
            -item.combined_priority_score,
            -item.fefo_boost,
            item.shelf_life_hours_remaining,
            item.order_id,
        )
    )
    return results


def _markdown_pct_for_shelf_life(hours_remaining: float) -> float:
    """Compute markdown percentage tier for a near-expiry SKU."""
    if hours_remaining <= 2.0:
        return 40.0
    if hours_remaining <= 4.0:
        return 30.0
    if hours_remaining <= 8.0:
        return 20.0
    return 15.0


def suggest_near_expiry_bundles(
    inventory_items: Sequence[Union[BaseModel, Dict[str, Any]]],
    *,
    horizon_hours: float = NEAR_EXPIRY_HOURS_THRESHOLD,
    max_bundles: int = 5,
) -> List[ExpiryBundleSuggestion]:
    """Build markdown and pairing bundle nudges for near-expiry stock without mutating input."""
    if max_bundles <= 0 or horizon_hours <= 0.0:
        return []

    parsed: List[Dict[str, Any]] = []
    for idx, raw in enumerate(inventory_items):
        sku_id = str(_get_field(raw, "sku_id", f"sku-{idx}") or f"sku-{idx}")
        name = str(
            _get_field(raw, "sku_name", None)
            or _get_field(raw, "name", sku_id)
            or sku_id
        )
        category = str(_get_field(raw, "category", "") or "")
        raw_sc = _get_field(raw, "storage_class", None)
        raw_shelf = _get_field(raw, "shelf_life_hours_remaining", None)
        raw_qty = _get_field(raw, "stock_qty", None)
        if raw_qty is None:
            raw_qty = _get_field(raw, "stock", 1)
        qty = int(raw_qty) if raw_qty is not None else 1

        inferred_sc, inferred_shelf = classify_sku_storage(name, category)
        sc = _coerce_storage_class(raw_sc) if raw_sc is not None else inferred_sc
        shelf_hours = max(
            0.0, float(raw_shelf) if raw_shelf is not None else inferred_shelf
        )
        if qty <= 0:
            continue
        parsed.append(
            {
                "sku_id": sku_id,
                "name": name,
                "category": category,
                "storage_class": sc,
                "shelf_life_hours_remaining": shelf_hours,
                "stock_qty": qty,
            }
        )

    expiring = [
        item
        for item in parsed
        if item["shelf_life_hours_remaining"] <= float(horizon_hours)
    ]
    expiring.sort(
        key=lambda item: (
            item["shelf_life_hours_remaining"],
            -item["stock_qty"],
            item["sku_id"],
        )
    )

    stable_partners = sorted(
        (
            item
            for item in parsed
            if item["shelf_life_hours_remaining"] > float(horizon_hours)
        ),
        key=lambda item: (-item["shelf_life_hours_remaining"], -item["stock_qty"], item["sku_id"]),
    )

    suggestions: List[ExpiryBundleSuggestion] = []
    for item in expiring[:max_bundles]:
        partner = next(
            (p for p in stable_partners if p["sku_id"] != item["sku_id"]),
            None,
        )
        if partner is not None:
            pair_sku_id: Optional[str] = partner["sku_id"]
            pair_name = partner["name"]
        else:
            fallback_partner = next(
                (p for p in parsed if p["sku_id"] != item["sku_id"]),
                None,
            )
            if fallback_partner is not None:
                pair_sku_id = fallback_partner["sku_id"]
                pair_name = fallback_partner["name"]
            else:
                pair_sku_id = None
                pair_name = _FALLBACK_PAIR_BY_CATEGORY.get(
                    item["category"].strip().lower(),
                    "Daawat Rozana Basmati Rice 1kg",
                )

        hrs = item["shelf_life_hours_remaining"]
        markdown = _markdown_pct_for_shelf_life(hrs)
        suggestions.append(
            ExpiryBundleSuggestion(
                bundle_id=f"bundle-{item['sku_id']}",
                primary_sku_id=item["sku_id"],
                primary_sku_name=item["name"],
                pair_with_sku_id=pair_sku_id,
                pair_with_name=pair_name,
                storage_class=item["storage_class"],
                shelf_life_hours_remaining=round(hrs, 2),
                stock_qty=item["stock_qty"],
                markdown_pct=markdown,
                reason=(
                    f"{hrs:.1f}h shelf life left ({item['stock_qty']} units): "
                    f"bundle with {pair_name} at {markdown:.0f}% off to cut shrink"
                ),
            )
        )
    return suggestions
