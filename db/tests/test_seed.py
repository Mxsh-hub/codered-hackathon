"""Reference seeding tests (offline invariants + live DB round-trip)."""

from __future__ import annotations

import pytest

from db.pulse_db.config import get_settings
from db.seed.seed_reference import build_reference_dataset, seed_all


def test_offline_reference_dataset_invariants() -> None:
    ds = build_reference_dataset(2026)
    assert len(ds["stores"]) == 5
    assert len(ds["skus"]) == 1500
    assert len(ds["riders"]) == 118
    assert len(ds["inventory"]) == 5 * 1500
    for sku_id, sub_sku_id, sim in ds["substitutes"]:
        assert sku_id != sub_sku_id
        assert 0.0 <= sim <= 1.0


@pytest.mark.asyncio
async def test_seed_reference_idempotent(migrated_schema: str, db_conn) -> None:
    dsn = get_settings().db_url_session
    counts_first = await seed_all(schema=migrated_schema, dsn=dsn)
    counts_second = await seed_all(schema=migrated_schema, dsn=dsn)

    assert counts_first == counts_second
    assert counts_first["dark_stores"] == 5
    assert counts_first["skus"] == 1500
    assert counts_first["riders"] == 118
    assert counts_first["store_inventory_snapshot"] == 7500

    bad_subs = await db_conn.fetchval(
        f"""
        SELECT COUNT(*) FROM {migrated_schema}.sku_substitutes
        WHERE sku_id = sub_sku_id OR similarity < 0 OR similarity > 1
        """
    )
    assert bad_subs == 0
