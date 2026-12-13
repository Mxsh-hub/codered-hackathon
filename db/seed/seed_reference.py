"""Deterministic, idempotent reference seeder (SEED=2026).

Seeds:
- 5 Bengaluru dark stores (matching src/sim/scenarios.ts + plan §4.1 lat/lon)
- 118 riders across 4 overlapping shifts (matching src/sim/engine.ts createInitialFleet)
- 1,500 SKUs (Pareto ABC: 300 A / 450 B / 750 C) + top-4 similarity substitution graph
- 7,500 store_inventory_snapshot rows (5 stores x 1,500 SKUs)
"""

from __future__ import annotations

import argparse
import asyncio
import random
from decimal import Decimal

from db.pulse_db.config import get_settings, validate_schema_name
from db.pulse_db.geo import DARK_STORE_COORDS, make_point_wkt

SEED = 2026

DARK_STORES = [
    {
        "store_id": 0,
        "code": "DS-1",
        "name": "Koramangala 4th Block",
        "zone": "Koramangala",
        "picker_capacity": 8,
        "pickers_normal": 7,
        "pickers_peak": 11,
        "demand_weight": 0.28,
        "gated_society_share": 0.42,
        "sim_x_km": -0.65,
        "sim_z_km": -0.35,
    },
    {
        "store_id": 1,
        "code": "DS-2",
        "name": "HSR Layout Sector 2",
        "zone": "HSR Layout",
        "picker_capacity": 7,
        "pickers_normal": 6,
        "pickers_peak": 10,
        "demand_weight": 0.22,
        "gated_society_share": 0.55,
        "sim_x_km": 0.75,
        "sim_z_km": 0.95,
    },
    {
        "store_id": 2,
        "code": "DS-3",
        "name": "Indiranagar 100ft Rd",
        "zone": "Indiranagar",
        "picker_capacity": 7,
        "pickers_normal": 6,
        "pickers_peak": 9,
        "demand_weight": 0.18,
        "gated_society_share": 0.35,
        "sim_x_km": 0.85,
        "sim_z_km": -1.65,
    },
    {
        "store_id": 3,
        "code": "DS-4",
        "name": "BTM Layout 2nd Stage",
        "zone": "BTM Layout",
        "picker_capacity": 7,
        "pickers_normal": 5,
        "pickers_peak": 8,
        "demand_weight": 0.16,
        "gated_society_share": 0.38,
        "sim_x_km": -1.65,
        "sim_z_km": 1.15,
    },
    {
        "store_id": 4,
        "code": "DS-5",
        "name": "Bellandur Sarjapur Rd",
        "zone": "Bellandur",
        "picker_capacity": 7,
        "pickers_normal": 6,
        "pickers_peak": 9,
        "demand_weight": 0.16,
        "gated_society_share": 0.72,
        "sim_x_km": 2.05,
        "sim_z_km": 0.35,
    },
]

RIDER_FIRST_NAMES = [
    "Arjun", "Karthik", "Rohan", "Vikram", "Deepak", "Suresh", "Manoj", "Praveen",
    "Kiran", "Naveen", "Rahul", "Harish", "Ganesh", "Santhosh", "Rajesh", "Chetan",
    "Vinay", "Nithin", "Akash", "Darshan", "Mahesh", "Ramesh", "Lokesh", "Umesh",
]

# Matches src/sim/engine.ts createInitialFleet() (118 total riders across 4 overlapping shifts)
SHIFT_SPECS = [
    (1, 22, 0.0, 540.0),
    (2, 18, 60.0, 600.0),
    (3, 38, 420.0, 960.0),
    (4, 40, 570.0, 960.0),
]

# UI anchor SKUs from src/sim/scenarios.ts SKU_CATALOG
UI_ANCHOR_SKUS = [
    ("sku-milk", "Amul Taaza Toned Milk", "Dairy & Breakfast", "A", Decimal("74.00"), Decimal("1.02"), "CHILLED", "1 L Tetra", True),
    ("sku-eggs", "Licious Classic Brown Eggs", "Dairy & Breakfast", "A", Decimal("138.00"), Decimal("0.72"), "CHILLED", "Pack of 12", True),
    ("sku-bread", "The Health Factory Sourdough", "Bakery", "A", Decimal("95.00"), Decimal("0.40"), "AMBIENT", "400 g", True),
    ("sku-curd", "Epigamia Greek Yogurt Natural", "Dairy & Breakfast", "B", Decimal("165.00"), Decimal("0.42"), "CHILLED", "400 g Tub", False),
    ("sku-onions", "Fresh Red Onions (Nashik)", "Fruits & Veg", "A", Decimal("58.00"), Decimal("1.00"), "PRODUCE", "1 kg", True),
    ("sku-tomatoes", "Hybrid Vine Tomatoes", "Fruits & Veg", "B", Decimal("36.00"), Decimal("0.50"), "PRODUCE", "500 g", False),
    ("sku-coffee", "Blue Tokai Cold Brew Pack", "Beverages", "B", Decimal("220.00"), Decimal("0.55"), "CHILLED", "250 ml x 2", False),
    ("sku-paneer", "Milky Mist Malai Paneer", "Dairy & Breakfast", "A", Decimal("112.00"), Decimal("0.20"), "CHILLED", "200 g", True),
    ("sku-chips", "Paper Boat Jaljeera & Makhana", "Snacks", "B", Decimal("145.00"), Decimal("0.25"), "AMBIENT", "Combo Pack", False),
    ("sku-rice", "Daawat Rozana Basmati Rice", "Staples", "B", Decimal("132.00"), Decimal("1.00"), "HEAVY", "1 kg", False),
    # Direct UI substitute partners (IDs 11..15)
    ("sku-milk-sub", "Nandini GoodLife Toned Milk 1L", "Dairy & Breakfast", "A", Decimal("70.00"), Decimal("1.02"), "CHILLED", "1 L Tetra", True),
    ("sku-eggs-sub", "Eggoz Farm Fresh White Eggs (12)", "Dairy & Breakfast", "A", Decimal("129.00"), Decimal("0.72"), "CHILLED", "Pack of 12", True),
    ("sku-bread-sub", "English Oven Multigrain Loaf 400g", "Bakery", "A", Decimal("85.00"), Decimal("0.40"), "AMBIENT", "400 g", True),
    ("sku-onions-sub", "Organic Sambar Shallots 750g", "Fruits & Veg", "A", Decimal("64.00"), Decimal("0.75"), "PRODUCE", "750 g", True),
    ("sku-paneer-sub", "ID Fresh Natural Paneer 200g", "Dairy & Breakfast", "A", Decimal("118.00"), Decimal("0.20"), "CHILLED", "200 g", True),
]

CATEGORIES = [
    ("Dairy & Breakfast", "CHILLED", (35, 240), (0.15, 1.2)),
    ("Bakery", "AMBIENT", (40, 220), (0.15, 0.8)),
    ("Fruits & Veg", "PRODUCE", (24, 180), (0.25, 2.0)),
    ("Beverages", "CHILLED", (30, 320), (0.25, 2.5)),
    ("Snacks", "AMBIENT", (20, 260), (0.08, 0.6)),
    ("Staples", "HEAVY", (55, 650), (0.50, 5.0)),
    ("Personal Care", "AMBIENT", (65, 550), (0.10, 1.0)),
    ("Household", "HEAVY", (45, 480), (0.30, 3.0)),
]

BRANDS = [
    "Nandini", "Amul", "ID Fresh", "MTR", "Britannia", "ITC", "Tata",
    "Paper Boat", "Epigamia", "Milky Mist", "Aashirvaad", "Fortune",
    "Organic Tattva", "Wingreens", "Sleepy Owl", "Raw Pressery",
]


def build_reference_dataset(seed: int = SEED) -> dict:
    """Build deterministic reference data structures (usable by tests and seeder)."""
    rng = random.Random(seed)

    # 1. SKUs (1..1500)
    skus: list[tuple] = []
    by_category: dict[str, list[int]] = {c[0]: [] for c in CATEGORIES}

    for idx, item in enumerate(UI_ANCHOR_SKUS, start=1):
        code, name, cat, abc, price, weight, zone, wlabel, high_vel = item
        skus.append((idx, name, cat, abc, price, weight, zone, code, wlabel, high_vel))
        by_category[cat].append(idx)

    for sku_id in range(len(UI_ANCHOR_SKUS) + 1, 1501):
        cat, zone, price_rng, wt_rng = CATEGORIES[(sku_id - 1) % len(CATEGORIES)]
        if sku_id <= 300:
            abc = "A"
            high_vel = True
        elif sku_id <= 750:
            abc = "B"
            high_vel = False
        else:
            abc = "C"
            high_vel = False

        brand = BRANDS[(sku_id * 7 + rng.randint(0, 10)) % len(BRANDS)]
        price = Decimal(f"{rng.uniform(*price_rng):.2f}")
        weight = Decimal(f"{rng.uniform(*wt_rng):.2f}")
        wlabel = f"{int(float(weight) * 1000)} g" if float(weight) < 1.0 else f"{float(weight):.1f} kg"
        name = f"{brand} {cat.split('&')[0].strip()} Item #{sku_id:04d}"
        code = f"sku-{sku_id:04d}"
        skus.append((sku_id, name, cat, abc, price, weight, zone, code, wlabel, high_vel))
        by_category[cat].append(sku_id)

    # 2. Substitution graph (top-4 within category, explicit pairs for UI anchors)
    subs_map: dict[tuple[int, int], float] = {
        (1, 11): 0.96,
        (2, 12): 0.95,
        (3, 13): 0.93,
        (5, 14): 0.91,
        (8, 15): 0.95,
    }
    for sku_id, _name, cat, *_rest in skus:
        peers = [p for p in by_category[cat] if p != sku_id]
        chosen = rng.sample(peers, k=min(4, len(peers)))
        for rank, peer_id in enumerate(chosen):
            if (sku_id, peer_id) not in subs_map:
                sim = round(max(0.60, 0.92 - rank * 0.06 - rng.uniform(0.0, 0.04)), 3)
                subs_map[(sku_id, peer_id)] = sim
    substitutes = [(k[0], k[1], v) for k, v in subs_map.items()]

    # 3. Riders (1..118 across 4 shifts)
    riders: list[tuple] = []
    store_weights = [ds["demand_weight"] for ds in DARK_STORES]
    store_ids = [ds["store_id"] for ds in DARK_STORES]
    rider_id = 1
    for shift_id, count, start_min, end_min in SHIFT_SPECS:
        for _ in range(count):
            home_store = rng.choices(store_ids, weights=store_weights, k=1)[0]
            first = RIDER_FIRST_NAMES[(rider_id - 1) % len(RIDER_FIRST_NAMES)]
            riders.append(
                (
                    rider_id,
                    f"{first} #{rider_id:02d}",
                    shift_id,
                    start_min,
                    end_min,
                    home_store,
                    "2W",
                    True,
                )
            )
            rider_id += 1

    # 4. Inventory snapshot (5 stores x 1500 SKUs)
    inventory: list[tuple] = []
    for ds in DARK_STORES:
        sid = ds["store_id"]
        mult = 0.8 + ds["demand_weight"] * 2.0
        for sku_id, _n, _c, abc, *_r in skus:
            base = 85 if abc == "A" else 42 if abc == "B" else 18
            units = max(5, int(base * mult + rng.randint(-4, 10)))
            inventory.append((sid, sku_id, units))

    return {
        "stores": DARK_STORES,
        "skus": skus,
        "substitutes": substitutes,
        "riders": riders,
        "inventory": inventory,
    }


async def seed_all(*, schema: str | None = None, dsn: str | None = None) -> dict[str, int]:
    import asyncpg

    cfg = get_settings(schema_override=schema)
    target_schema = validate_schema_name(cfg.db_schema)
    target_dsn = dsn or cfg.db_url_session
    if not target_dsn:
        raise RuntimeError("SUPABASE_DB_URL_SESSION is required for seeding.")

    data = build_reference_dataset(SEED)
    conn = await asyncpg.connect(dsn=target_dsn, statement_cache_size=100)
    try:
        async with conn.transaction():
            # Stores
            for ds in data["stores"]:
                lat, lon = DARK_STORE_COORDS[ds["store_id"]]
                wkt = make_point_wkt(lon, lat)
                await conn.execute(
                    f"""
                    INSERT INTO {target_schema}.dark_stores (
                        store_id, name, location, picker_capacity,
                        code, zone, pickers_normal, pickers_peak,
                        demand_weight, gated_society_share, sim_x_km, sim_z_km
                    )
                    VALUES ($1, $2, ST_GeogFromText($3), $4, $5, $6, $7, $8, $9, $10, $11, $12)
                    ON CONFLICT (store_id) DO UPDATE SET
                        name = EXCLUDED.name,
                        location = EXCLUDED.location,
                        picker_capacity = EXCLUDED.picker_capacity,
                        code = EXCLUDED.code,
                        zone = EXCLUDED.zone,
                        pickers_normal = EXCLUDED.pickers_normal,
                        pickers_peak = EXCLUDED.pickers_peak,
                        demand_weight = EXCLUDED.demand_weight,
                        gated_society_share = EXCLUDED.gated_society_share,
                        sim_x_km = EXCLUDED.sim_x_km,
                        sim_z_km = EXCLUDED.sim_z_km
                    """,
                    ds["store_id"],
                    ds["name"],
                    wkt,
                    ds["picker_capacity"],
                    ds["code"],
                    ds["zone"],
                    ds["pickers_normal"],
                    ds["pickers_peak"],
                    ds["demand_weight"],
                    ds["gated_society_share"],
                    ds["sim_x_km"],
                    ds["sim_z_km"],
                )

            # SKUs
            await conn.executemany(
                f"""
                INSERT INTO {target_schema}.skus (
                    sku_id, name, category, abc_class, price_inr, weight_kg, zone,
                    sku_code, weight_label, is_high_velocity
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (sku_id) DO UPDATE SET
                    name = EXCLUDED.name,
                    category = EXCLUDED.category,
                    abc_class = EXCLUDED.abc_class,
                    price_inr = EXCLUDED.price_inr,
                    weight_kg = EXCLUDED.weight_kg,
                    zone = EXCLUDED.zone,
                    sku_code = EXCLUDED.sku_code,
                    weight_label = EXCLUDED.weight_label,
                    is_high_velocity = EXCLUDED.is_high_velocity
                """,
                data["skus"],
            )

            # Substitutes
            await conn.executemany(
                f"""
                INSERT INTO {target_schema}.sku_substitutes (sku_id, sub_sku_id, similarity)
                VALUES ($1, $2, $3)
                ON CONFLICT (sku_id, sub_sku_id) DO UPDATE SET
                    similarity = EXCLUDED.similarity
                """,
                data["substitutes"],
            )

            # Riders
            await conn.executemany(
                f"""
                INSERT INTO {target_schema}.riders (
                    rider_id, name, shift_id, shift_start_min, shift_end_min,
                    home_store, vehicle, active
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (rider_id) DO UPDATE SET
                    name = EXCLUDED.name,
                    shift_id = EXCLUDED.shift_id,
                    shift_start_min = EXCLUDED.shift_start_min,
                    shift_end_min = EXCLUDED.shift_end_min,
                    home_store = EXCLUDED.home_store,
                    vehicle = EXCLUDED.vehicle,
                    active = EXCLUDED.active
                """,
                data["riders"],
            )

            # Inventory snapshot
            await conn.executemany(
                f"""
                INSERT INTO {target_schema}.store_inventory_snapshot (store_id, sku_id, units)
                VALUES ($1, $2, $3)
                ON CONFLICT (store_id, sku_id) DO UPDATE SET
                    units = EXCLUDED.units,
                    updated_at = now()
                """,
                data["inventory"],
            )

        counts = {
            "dark_stores": await conn.fetchval(f"SELECT COUNT(*) FROM {target_schema}.dark_stores"),
            "skus": await conn.fetchval(f"SELECT COUNT(*) FROM {target_schema}.skus"),
            "sku_substitutes": await conn.fetchval(
                f"SELECT COUNT(*) FROM {target_schema}.sku_substitutes"
            ),
            "riders": await conn.fetchval(f"SELECT COUNT(*) FROM {target_schema}.riders"),
            "store_inventory_snapshot": await conn.fetchval(
                f"SELECT COUNT(*) FROM {target_schema}.store_inventory_snapshot"
            ),
        }
        return {k: int(v) for k, v in counts.items()}
    finally:
        await conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed PULSE reference data into Supabase.")
    parser.add_argument("--schema", default=None, help="Target schema (default: SUPABASE_DB_SCHEMA)")
    args = parser.parse_args()
    counts = asyncio.run(seed_all(schema=args.schema))
    for table, count in counts.items():
        print(f"{table}: {count}")


if __name__ == "__main__":
    main()
