"""Deterministic 1,500-SKU catalog and O(1) substitution graph for PULSE."""

from __future__ import annotations

import json
import random
import zlib
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple, Union

from engine.shared.config import settings
from engine.shared.geo import BENGALURU_DARK_STORES

CATALOG_SIZE = 1500
BULKY_WEIGHT_THRESHOLD_KG = 8.0


@dataclass
class SKUInfo:
    """Metadata and substitution links for a single quick-commerce SKU."""

    sku_id: str
    name: str
    category: str
    abc_class: str  # "A", "B", or "C"
    price_inr: float
    weight_kg: float
    copurchase_group: str
    substitute_ids: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, object]:
        """Serialize SKUInfo to a JSON-compatible dictionary."""
        return asdict(self)


# 10 Flagship SKUs matching src/sim/scenarios.ts (exact IDs, names, categories, prices)
_FLAGSHIP_SPECS: Tuple[Dict[str, object], ...] = (
    {
        "sku_id": "sku-milk",
        "name": "Amul Taaza Toned Milk",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 74.0,
        "weight_kg": 1.0,
        "copurchase_group": "dairy_breakfast",
        "preferred_subs": ("sku-sub-milk-nandini", "sku-sub-milk-amul-gold"),
    },
    {
        "sku_id": "sku-eggs",
        "name": "Licious Classic Brown Eggs",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 138.0,
        "weight_kg": 0.72,
        "copurchase_group": "dairy_breakfast",
        "preferred_subs": ("sku-sub-eggs-eggoz", "sku-sub-eggs-farm"),
    },
    {
        "sku_id": "sku-bread",
        "name": "The Health Factory Sourdough",
        "category": "Bakery",
        "abc_class": "A",
        "price_inr": 95.0,
        "weight_kg": 0.4,
        "copurchase_group": "dairy_breakfast",
        "preferred_subs": ("sku-sub-bread-english-oven", "sku-sub-bread-britannia"),
    },
    {
        "sku_id": "sku-curd",
        "name": "Epigamia Greek Yogurt Natural",
        "category": "Dairy & Breakfast",
        "abc_class": "B",
        "price_inr": 165.0,
        "weight_kg": 0.4,
        "copurchase_group": "dairy_breakfast",
        "preferred_subs": ("sku-sub-curd-milky-mist", "sku-sub-curd-amul"),
    },
    {
        "sku_id": "sku-onions",
        "name": "Fresh Red Onions (Nashik)",
        "category": "Fruits & Veg",
        "abc_class": "A",
        "price_inr": 58.0,
        "weight_kg": 1.0,
        "copurchase_group": "fresh_produce",
        "preferred_subs": ("sku-sub-onions-shallots", "sku-sub-onions-white"),
    },
    {
        "sku_id": "sku-tomatoes",
        "name": "Hybrid Vine Tomatoes",
        "category": "Fruits & Veg",
        "abc_class": "B",
        "price_inr": 36.0,
        "weight_kg": 0.5,
        "copurchase_group": "fresh_produce",
        "preferred_subs": ("sku-sub-tomatoes-desi", "sku-sub-tomatoes-cherry"),
    },
    {
        "sku_id": "sku-coffee",
        "name": "Blue Tokai Cold Brew Pack",
        "category": "Beverages",
        "abc_class": "B",
        "price_inr": 220.0,
        "weight_kg": 0.55,
        "copurchase_group": "beverages_snacks",
        "preferred_subs": ("sku-sub-coffee-sleepy-owl", "sku-sub-coffee-nescafe"),
    },
    {
        "sku_id": "sku-paneer",
        "name": "Milky Mist Malai Paneer",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 112.0,
        "weight_kg": 0.2,
        "copurchase_group": "dairy_breakfast",
        "preferred_subs": ("sku-sub-paneer-id-fresh", "sku-sub-paneer-amul"),
    },
    {
        "sku_id": "sku-chips",
        "name": "Paper Boat Jaljeera & Makhana",
        "category": "Snacks",
        "abc_class": "B",
        "price_inr": 145.0,
        "weight_kg": 0.35,
        "copurchase_group": "beverages_snacks",
        "preferred_subs": ("sku-sub-chips-haldirams", "sku-sub-chips-lays"),
    },
    {
        "sku_id": "sku-rice",
        "name": "Daawat Rozana Basmati Rice",
        "category": "Staples",
        "abc_class": "B",
        "price_inr": 132.0,
        "weight_kg": 1.0,
        "copurchase_group": "staples_cooking",
        "preferred_subs": ("sku-sub-rice-india-gate", "sku-sub-rice-sona-masoori"),
    },
)

# Direct paired substitutes for the 10 flagship SKUs (part of the 1,500 catalog)
_FLAGSHIP_SUB_SPECS: Tuple[Dict[str, object], ...] = (
    {
        "sku_id": "sku-sub-milk-nandini",
        "name": "Nandini GoodLife Toned Milk 1L",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 70.0,
        "weight_kg": 1.0,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-milk-amul-gold",
        "name": "Amul Gold Full Cream Milk 1L",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 80.0,
        "weight_kg": 1.0,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-eggs-eggoz",
        "name": "Eggoz Farm Fresh White Eggs (12)",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 129.0,
        "weight_kg": 0.7,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-eggs-farm",
        "name": "Keggs Free Range Eggs (12)",
        "category": "Dairy & Breakfast",
        "abc_class": "B",
        "price_inr": 148.0,
        "weight_kg": 0.72,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-bread-english-oven",
        "name": "English Oven Multigrain Loaf 400g",
        "category": "Bakery",
        "abc_class": "A",
        "price_inr": 85.0,
        "weight_kg": 0.4,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-bread-britannia",
        "name": "Britannia 100% Whole Wheat Bread 400g",
        "category": "Bakery",
        "abc_class": "A",
        "price_inr": 60.0,
        "weight_kg": 0.4,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-curd-milky-mist",
        "name": "Milky Mist Farm Fresh Curd 400g",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 52.0,
        "weight_kg": 0.4,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-curd-amul",
        "name": "Amul Masti Dahi Cup 400g",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 45.0,
        "weight_kg": 0.4,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-onions-shallots",
        "name": "Organic Sambar Shallots 750g",
        "category": "Fruits & Veg",
        "abc_class": "B",
        "price_inr": 64.0,
        "weight_kg": 0.75,
        "copurchase_group": "fresh_produce",
    },
    {
        "sku_id": "sku-sub-onions-white",
        "name": "Fresh White Onions 1 kg",
        "category": "Fruits & Veg",
        "abc_class": "B",
        "price_inr": 62.0,
        "weight_kg": 1.0,
        "copurchase_group": "fresh_produce",
    },
    {
        "sku_id": "sku-sub-tomatoes-desi",
        "name": "Fresh Desi Nati Tomatoes 500g",
        "category": "Fruits & Veg",
        "abc_class": "A",
        "price_inr": 34.0,
        "weight_kg": 0.5,
        "copurchase_group": "fresh_produce",
    },
    {
        "sku_id": "sku-sub-tomatoes-cherry",
        "name": "Hydroponic Cherry Tomatoes 250g",
        "category": "Fruits & Veg",
        "abc_class": "C",
        "price_inr": 78.0,
        "weight_kg": 0.25,
        "copurchase_group": "fresh_produce",
    },
    {
        "sku_id": "sku-sub-coffee-sleepy-owl",
        "name": "Sleepy Owl Cold Brew Bottles (2x250ml)",
        "category": "Beverages",
        "abc_class": "B",
        "price_inr": 210.0,
        "weight_kg": 0.55,
        "copurchase_group": "beverages_snacks",
    },
    {
        "sku_id": "sku-sub-coffee-nescafe",
        "name": "Nescafe Iced Latte Tetra Pack (2x250ml)",
        "category": "Beverages",
        "abc_class": "B",
        "price_inr": 150.0,
        "weight_kg": 0.52,
        "copurchase_group": "beverages_snacks",
    },
    {
        "sku_id": "sku-sub-paneer-id-fresh",
        "name": "ID Fresh Natural Paneer 200g",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 118.0,
        "weight_kg": 0.2,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-paneer-amul",
        "name": "Amul Fresh Malai Paneer 200g",
        "category": "Dairy & Breakfast",
        "abc_class": "A",
        "price_inr": 95.0,
        "weight_kg": 0.2,
        "copurchase_group": "dairy_breakfast",
    },
    {
        "sku_id": "sku-sub-chips-haldirams",
        "name": "Haldiram's Roasted Makhana & Nimbu Combo",
        "category": "Snacks",
        "abc_class": "B",
        "price_inr": 130.0,
        "weight_kg": 0.3,
        "copurchase_group": "beverages_snacks",
    },
    {
        "sku_id": "sku-sub-chips-lays",
        "name": "Lay's Classic & Kettle Chips Party Pack",
        "category": "Snacks",
        "abc_class": "A",
        "price_inr": 120.0,
        "weight_kg": 0.32,
        "copurchase_group": "beverages_snacks",
    },
    {
        "sku_id": "sku-sub-rice-india-gate",
        "name": "India Gate Classic Basmati Rice 1 kg",
        "category": "Staples",
        "abc_class": "B",
        "price_inr": 149.0,
        "weight_kg": 1.0,
        "copurchase_group": "staples_cooking",
    },
    {
        "sku_id": "sku-sub-rice-sona-masoori",
        "name": "Royal Sona Masoori Raw Rice 1 kg",
        "category": "Staples",
        "abc_class": "A",
        "price_inr": 88.0,
        "weight_kg": 1.0,
        "copurchase_group": "staples_cooking",
    },
)

# Realistic Indian Q-commerce categories: (category, copurchase_group, brands, items, pack_weights_kg, price_range)
_CATEGORY_TEMPLATES: Tuple[
    Tuple[str, str, Tuple[str, ...], Tuple[str, ...], Tuple[float, ...], Tuple[float, float]], ...
] = (
    (
        "Dairy & Breakfast",
        "dairy_breakfast",
        ("Amul", "Nandini", "Milky Mist", "Epigamia", "Kellogg's", "ID Fresh", "MTR"),
        ("Butter", "Cheese Slices", "Oats", "Idli Dosa Batter", "Buttermilk", "Lassi", "Paneer Cubes", "Muesli"),
        (0.2, 0.4, 0.5, 0.8, 1.0),
        (35.0, 320.0),
    ),
    (
        "Fruits & Veg",
        "fresh_produce",
        ("Fresh Harvest", "Organica Bengaluru", "FarmDirect", "Nilgiri Greens"),
        ("Coriander Bunch", "Baby Spinach", "Ooty Carrots", "Green Capsicum", "Yelakki Bananas", "Alphonso Mangoes", "Avocado", "Sweet Corn"),
        (0.25, 0.5, 1.0, 1.5, 2.0),
        (25.0, 260.0),
    ),
    (
        "Bakery",
        "dairy_breakfast",
        ("The Health Factory", "English Oven", "Britannia", "Baker's Dozen", "Glen's Bakehouse"),
        ("Pav Buns", "Multigrain Bread", "Croissant Pack", "Garlic Toast", "Rusk", "Brownie Bites", "Pizza Base"),
        (0.2, 0.3, 0.4, 0.5),
        (40.0, 210.0),
    ),
    (
        "Beverages",
        "beverages_snacks",
        ("Paper Boat", "Blue Tokai", "Raw Pressery", "Tropicana", "Tata Tea", "Bisleri", "Red Bull"),
        ("Coconut Water", "Filter Coffee", "Green Tea", "Masala Chai", "Cold Coffee", "Valencia Orange Juice", "Sparkling Water"),
        (0.25, 0.5, 1.0, 2.0),
        (30.0, 420.0),
    ),
    (
        "Snacks",
        "beverages_snacks",
        ("Haldiram's", "Bikaji", "Lay's", "Yoga Bar", "Happilo", "Too Yumm!"),
        ("Aloo Bhujia", "Roasted Almonds", "Foxnuts", "Protein Bar", "Banana Chips", "Trail Mix", "Nachos"),
        (0.12, 0.2, 0.35, 0.5),
        (30.0, 380.0),
    ),
    (
        "Staples",
        "staples_cooking",
        ("Aashirvaad", "Tata Sampann", "Daawat", "India Gate", "24 Mantra", "Fortune"),
        ("Toor Dal", "Moong Dal", "Chakki Atta", "Besan", "Poha", "Sooji", "Organic Brown Rice", "Kabuli Chana"),
        (0.5, 1.0, 2.0, 5.0),
        (55.0, 490.0),
    ),
    (
        "Cooking Essentials",
        "staples_cooking",
        ("Fortune", "Saffola", "Tata Salt", "Everest", "MDH", "Catch"),
        ("Cold Pressed Mustard Oil", "Sunflower Oil", "Garam Masala", "Turmeric Powder", "Rock Salt", "Cow Ghee", "Tamarind Paste"),
        (0.1, 0.25, 0.5, 1.0, 2.0),
        (28.0, 650.0),
    ),
    (
        "Instant Meals",
        "ready_to_eat",
        ("MTR", "iD Fresh", "Maggi", "Gits", "Nissin", "Saffola"),
        ("Rava Idli Mix", "Cup Noodles", "Masala Oats", "Palak Paneer Ready Meal", "Frozen Parathas", "Momos Pack"),
        (0.18, 0.3, 0.45, 0.6),
        (35.0, 240.0),
    ),
    (
        "Personal Care",
        "home_personal",
        ("Himalaya", "Nivea", "Mamaearth", "Dove", "Colgate", "Dettol"),
        ("Face Wash", "Handwash Refill", "Shampoo", "Toothpaste", "Moisturizer", "Body Wash", "Sunscreen"),
        (0.15, 0.25, 0.4, 0.75),
        (65.0, 480.0),
    ),
    (
        "Home Care",
        "home_personal",
        ("Surf Excel", "Vim", "Lizol", "Harpic", "Ariel", "Comfort"),
        ("Liquid Detergent", "Dishwash Gel", "Floor Cleaner", "Fabric Conditioner", "Garbage Bags", "Kitchen Towels"),
        (0.5, 1.0, 2.0, 4.0),
        (75.0, 620.0),
    ),
)

_BULKY_SPECS: Tuple[Tuple[str, str, str, float, float], ...] = (
    ("Aashirvaad Shudh Chakki Atta Bulk Bag", "Staples", "staples_cooking", 520.0, 10.0),
    ("Fortune Chakki Fresh Atta Mega Pack", "Staples", "staples_cooking", 495.0, 10.0),
    ("Daawat Super Basmati Rice Family Sack", "Staples", "staples_cooking", 1180.0, 10.0),
    ("India Gate Feast Rozzana Rice Sack", "Staples", "staples_cooking", 1890.0, 20.0),
    ("Royal Sona Masoori Raw Rice Mega Sack", "Staples", "staples_cooking", 1420.0, 25.0),
    ("Bisleri Mineral Water Jar", "Beverages", "beverages_snacks", 95.0, 20.0),
    ("Kinley Packaged Drinking Water Can", "Beverages", "beverages_snacks", 90.0, 20.0),
    ("Bailley Drinking Water Dispenser Jar", "Beverages", "beverages_snacks", 85.0, 20.0),
    ("Fortune Sunlite Refined Oil Tin", "Cooking Essentials", "staples_cooking", 2150.0, 15.0),
    ("Saffola Gold Blended Oil Bulk Jar", "Cooking Essentials", "staples_cooking", 2480.0, 15.0),
    ("Surf Excel Matic Top Load Bulk Pack", "Home Care", "home_personal", 1680.0, 10.0),
    ("Ariel Matic Front Load Mega Pack", "Home Care", "home_personal", 1790.0, 10.0),
    ("Pedigree Adult Dog Food Chicken & Veg", "Home Care", "home_personal", 2350.0, 12.0),
    ("Drools Focus Puppy Dry Food Sack", "Home Care", "home_personal", 2650.0, 12.0),
    ("Fresh Nashik Onion Bulk Kitchen Crate", "Fruits & Veg", "fresh_produce", 460.0, 10.0),
    ("Indore Potato Kitchen Bulk Sack", "Fruits & Veg", "fresh_produce", 380.0, 10.0),
)


class SKUGraph:
    """Deterministic 1,500-SKU catalog with O(1) lookup, substitution, and store stock generation."""

    def __init__(self, seed: int = settings.DEFAULT_SCENARIO_SEED) -> None:
        self.seed = seed
        self._skus: Dict[str, SKUInfo] = {}
        self._by_category: Dict[str, List[str]] = {}
        self._bulky_ids: set[str] = set()
        self._build_catalog()
        self._sku_id_order: List[str] = list(self._skus.keys())
        self._sku_code_to_index: Dict[str, int] = {
            sid: idx + 1 for idx, sid in enumerate(self._sku_id_order)
        }

    def _register_sku(self, info: SKUInfo) -> None:
        self._skus[info.sku_id] = info
        self._by_category.setdefault(info.category, []).append(info.sku_id)
        if info.weight_kg > BULKY_WEIGHT_THRESHOLD_KG:
            self._bulky_ids.add(info.sku_id)

    def _build_catalog(self) -> None:
        rng = random.Random(self.seed + 4242)

        # 1. Add the 10 flagship SKUs from src/sim/scenarios.ts
        preferred_subs_map: Dict[str, Tuple[str, ...]] = {}
        for spec in _FLAGSHIP_SPECS:
            sku_id = str(spec["sku_id"])
            preferred_subs_map[sku_id] = tuple(spec["preferred_subs"])  # type: ignore[arg-type]
            self._register_sku(
                SKUInfo(
                    sku_id=sku_id,
                    name=str(spec["name"]),
                    category=str(spec["category"]),
                    abc_class=str(spec["abc_class"]),
                    price_inr=float(spec["price_inr"]),  # type: ignore[arg-type]
                    weight_kg=float(spec["weight_kg"]),  # type: ignore[arg-type]
                    copurchase_group=str(spec["copurchase_group"]),
                )
            )

        # 2. Add the 20 paired flagship substitute SKUs
        for spec in _FLAGSHIP_SUB_SPECS:
            self._register_sku(
                SKUInfo(
                    sku_id=str(spec["sku_id"]),
                    name=str(spec["name"]),
                    category=str(spec["category"]),
                    abc_class=str(spec["abc_class"]),
                    price_inr=float(spec["price_inr"]),  # type: ignore[arg-type]
                    weight_kg=float(spec["weight_kg"]),  # type: ignore[arg-type]
                    copurchase_group=str(spec["copurchase_group"]),
                )
            )

        # 3. Add bulky SKUs (> 8.0 kg) for CRISIS_OVERLOAD throttling
        bulky_target = 48
        for idx in range(bulky_target):
            base_name, cat, copurchase, base_price, weight_kg = _BULKY_SPECS[idx % len(_BULKY_SPECS)]
            variant_num = idx // len(_BULKY_SPECS) + 1
            suffix = "" if variant_num == 1 else f" (Pack {variant_num})"
            price_inr = round(base_price * rng.uniform(0.95, 1.08), 2)
            self._register_sku(
                SKUInfo(
                    sku_id=f"sku-bulky-{idx + 1:04d}",
                    name=f"{base_name}{suffix}",
                    category=cat,
                    abc_class="B" if idx < 16 else "C",
                    price_inr=price_inr,
                    weight_kg=round(weight_kg + (variant_num - 1) * 0.5, 2),
                    copurchase_group=copurchase,
                )
            )

        # 4. Fill remaining SKUs up to exactly 1,500 across A/B/C velocity classes
        # Target overall split: ~20% A (300), ~30% B (450), ~50% C (750)
        remaining = CATALOG_SIZE - len(self._skus)
        existing_a = sum(1 for s in self._skus.values() if s.abc_class == "A")
        existing_b = sum(1 for s in self._skus.values() if s.abc_class == "B")
        target_a_rem = max(0, 300 - existing_a)
        target_b_rem = max(0, 450 - existing_b)

        for idx in range(remaining):
            cat, copurchase, brands, items, weights, price_bounds = _CATEGORY_TEMPLATES[
                idx % len(_CATEGORY_TEMPLATES)
            ]
            brand = brands[(idx // len(_CATEGORY_TEMPLATES)) % len(brands)]
            item = items[(idx // (len(_CATEGORY_TEMPLATES) * 2)) % len(items)]
            weight_kg = weights[(idx + rng.randint(0, 3)) % len(weights)]
            variant_code = idx // (len(_CATEGORY_TEMPLATES) * len(brands)) + 1

            if idx < target_a_rem:
                abc_class = "A"
            elif idx < target_a_rem + target_b_rem:
                abc_class = "B"
            else:
                abc_class = "C"

            lo_p, hi_p = price_bounds
            scale = 0.7 + 0.35 * min(weight_kg, 3.0)
            price_inr = round(min(hi_p * 1.5, max(lo_p, rng.uniform(lo_p, hi_p) * scale * 0.75)), 2)

            weight_label = (
                f"{int(round(weight_kg * 1000))}g" if weight_kg < 1.0 else f"{weight_kg:g}kg"
            )
            self._register_sku(
                SKUInfo(
                    sku_id=f"sku-{idx + 1:04d}",
                    name=f"{brand} {item} {weight_label} #{variant_code}",
                    category=cat,
                    abc_class=abc_class,
                    price_inr=price_inr,
                    weight_kg=round(weight_kg, 2),
                    copurchase_group=copurchase,
                )
            )

        self._wire_substitutes(preferred_subs_map)

    def _wire_substitutes(self, preferred_subs_map: Dict[str, Tuple[str, ...]]) -> None:
        """Populate O(1)-resolvable same-category substitutes for every SKU."""
        for sku_id, sku in self._skus.items():
            subs: List[str] = []
            for pref_id in preferred_subs_map.get(sku_id, ()):
                if pref_id != sku_id and pref_id in self._skus:
                    subs.append(pref_id)

            cat_pool = self._by_category.get(sku.category, [])
            if cat_pool:
                # Prefer non-bulky substitutes when original is non-bulky
                candidates = [
                    cid
                    for cid in cat_pool
                    if cid != sku_id
                    and cid not in subs
                    and (sku.weight_kg > BULKY_WEIGHT_THRESHOLD_KG or cid not in self._bulky_ids)
                ]
                if not candidates:
                    candidates = [cid for cid in cat_pool if cid != sku_id and cid not in subs]

                # Deterministic nearest-price / same-copurchase ordering from a local window
                start_pos = zlib.crc32(sku_id.encode("utf-8")) % max(1, len(candidates))
                sample_window = (
                    candidates[start_pos : start_pos + 12]
                    + candidates[: max(0, 12 - (len(candidates) - start_pos))]
                )
                sample_window.sort(
                    key=lambda cid: (
                        0 if self._skus[cid].copurchase_group == sku.copurchase_group else 1,
                        abs(self._skus[cid].price_inr - sku.price_inr),
                        abs(self._skus[cid].weight_kg - sku.weight_kg),
                    )
                )
                for cid in sample_window:
                    if len(subs) >= 3:
                        break
                    subs.append(cid)

            sku.substitute_ids = subs[:4]

    def __len__(self) -> int:
        return len(self._skus)

    @staticmethod
    def storefront_replacements() -> Dict[str, Tuple[str, ...]]:
        """Return only the explicitly paired storefront products, excluding fuzzy matches."""
        return {
            str(spec["sku_id"]): tuple(spec["preferred_subs"])
            for spec in _FLAGSHIP_SPECS
        }

    def all_skus(self) -> List[SKUInfo]:
        """Return all SKUs in deterministic catalog order."""
        return list(self._skus.values())

    def get_sku(self, sku_id: str) -> Optional[SKUInfo]:
        """O(1) lookup for a SKU by ID."""
        return self._skus.get(sku_id)

    def resolve_sku_code(self, sku_id_or_code: Union[int, str]) -> Optional[str]:
        """Map an engine sku_code or 1-based catalog integer sku_id to canonical sku_code."""
        if isinstance(sku_id_or_code, bool):
            return None
        if isinstance(sku_id_or_code, int):
            if 1 <= sku_id_or_code <= len(self._sku_id_order):
                return self._sku_id_order[sku_id_or_code - 1]
            return None
        code = str(sku_id_or_code).strip()
        if code in self._skus:
            return code
        return None

    def sku_index_for_code(self, sku_code: str) -> Optional[int]:
        """Return deterministic 1-based integer index for a canonical sku_code."""
        return self._sku_code_to_index.get(sku_code)

    def get_substitutes(self, sku_id: str) -> List[SKUInfo]:
        """O(1) lookup returning ordered substitute SKUInfo entries."""
        sku = self._skus.get(sku_id)
        if sku is None:
            return []
        return [self._skus[sid] for sid in sku.substitute_ids if sid in self._skus]

    def find_best_substitute(
        self,
        sku_id: str,
        stock_map: Dict[str, int],
        max_weight_kg: Optional[float] = None,
    ) -> Optional[SKUInfo]:
        """O(1) lookup for the highest-priority in-stock substitute respecting max_weight_kg."""
        sku = self._skus.get(sku_id)
        if sku is None:
            return None

        for sub_id in sku.substitute_ids:
            if stock_map.get(sub_id, 0) <= 0:
                continue
            sub = self._skus.get(sub_id)
            if sub is None:
                continue
            if max_weight_kg is not None and sub.weight_kg > max_weight_kg:
                continue
            return sub
        return None

    def is_bulky(self, sku_id: str) -> bool:
        """O(1) check whether a SKU exceeds the 8.0 kg CRISIS_OVERLOAD threshold."""
        return sku_id in self._bulky_ids

    def default_store_stock(self, store_id: int) -> Dict[str, int]:
        """Generate deterministic initial inventory counts for all 1,500 SKUs at a store."""
        rng = random.Random(self.seed + 1009 * (store_id + 1))
        demand_scale = 1.0
        if 0 <= store_id < len(BENGALURU_DARK_STORES):
            # Scale inventory relative to store demand weight around mean 0.20
            demand_scale = BENGALURU_DARK_STORES[store_id].demand_weight / 0.20

        stock: Dict[str, int] = {}
        for sku_id, sku in self._skus.items():
            if sku.abc_class == "A":
                base_qty = rng.randint(90, 175)
            elif sku.abc_class == "B":
                base_qty = rng.randint(40, 95)
            else:
                base_qty = rng.randint(15, 45)
            stock[sku_id] = max(5, int(round(base_qty * demand_scale)))
        return stock

    def bulky_sku_ids(self) -> List[str]:
        """Return deterministic list of all bulky SKU IDs (> 8.0 kg)."""
        return sorted(self._bulky_ids)

    def count_by_abc(self) -> Dict[str, int]:
        """Return SKU counts broken down by ABC velocity class."""
        counts = {"A": 0, "B": 0, "C": 0}
        for sku in self._skus.values():
            counts[sku.abc_class] = counts.get(sku.abc_class, 0) + 1
        return counts

    def export_json(self, path: Union[str, Path]) -> Path:
        """Export the full deterministic 1,500-SKU catalog and graph to JSON."""
        out_path = Path(path)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "seed": self.seed,
            "total_skus": len(self._skus),
            "abc_counts": self.count_by_abc(),
            "bulky_threshold_kg": BULKY_WEIGHT_THRESHOLD_KG,
            "bulky_count": len(self._bulky_ids),
            "skus": [sku.to_dict() for sku in self._skus.values()],
        }
        out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        return out_path

    def filter_skus(self, sku_ids: Iterable[str]) -> List[SKUInfo]:
        """Resolve an iterable of SKU IDs into existing SKUInfo objects."""
        return [self._skus[sid] for sid in sku_ids if sid in self._skus]
