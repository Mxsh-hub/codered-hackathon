"""Orders, items, stage timeline, and substitution repository."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional
from uuid import UUID

import asyncpg

from db.pulse_db.geo import make_point_wkt
from db.pulse_db.models import (
    OrderCreate,
    OrderItemInput,
    OrderStageEventRow,
    OrderTrackResponse,
)
from db.pulse_db.pool import get_active_schema, get_pool, qualify_table, set_tenant_context


async def create_order(
    order: OrderCreate,
    items: list[OrderItemInput] | None = None,
    *,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> None:
    """Idempotently insert/upsert an order, optional line items, and initial stage event."""
    target_schema = schema or get_active_schema()
    t_orders = qualify_table("orders", target_schema)
    wkt = make_point_wkt(order.lon, order.lat)
    effective_tenant = tenant_id if tenant_id is not None else order.tenant_id

    async def _run(c: asyncpg.Connection) -> None:
        async with c.transaction():
            active_tenant = (
                await set_tenant_context(c, effective_tenant)
                if effective_tenant is not None
                else None
            )
            if active_tenant is not None:
                await c.execute(
                    f"""
                    INSERT INTO {t_orders} (
                        order_id, run_id, placed_at_min, customer_loc, is_gated,
                        assigned_store, sla_target_min, eta_pred_min, eta_low_min,
                        eta_high_min, batch_size, substituted, nudge_credit_inr,
                        status, session_id, source, rider_id, cancel_reason, tenant_id
                    )
                    VALUES (
                        $1, $2, $3, ST_GeogFromText($4), $5,
                        $6, $7, $8, $9,
                        $10, $11, $12, $13,
                        $14, $15, $16, $17, $18, $19
                    )
                    ON CONFLICT (run_id, order_id) DO UPDATE SET
                        assigned_store = COALESCE(EXCLUDED.assigned_store, {t_orders}.assigned_store),
                        eta_pred_min   = EXCLUDED.eta_pred_min,
                        eta_low_min    = COALESCE(EXCLUDED.eta_low_min, {t_orders}.eta_low_min),
                        eta_high_min   = COALESCE(EXCLUDED.eta_high_min, {t_orders}.eta_high_min),
                        batch_size     = EXCLUDED.batch_size,
                        substituted    = ({t_orders}.substituted OR EXCLUDED.substituted),
                        status         = EXCLUDED.status,
                        rider_id       = COALESCE(EXCLUDED.rider_id, {t_orders}.rider_id),
                        cancel_reason  = COALESCE(EXCLUDED.cancel_reason, {t_orders}.cancel_reason)
                    """,
                    order.order_id,
                    order.run_id,
                    order.placed_at_min,
                    wkt,
                    order.is_gated,
                    order.assigned_store,
                    order.sla_target_min,
                    order.eta_pred_min,
                    order.eta_low_min,
                    order.eta_high_min,
                    order.batch_size,
                    order.substituted,
                    order.nudge_credit_inr,
                    order.status,
                    order.session_id,
                    order.source,
                    order.rider_id,
                    order.cancel_reason,
                    active_tenant,
                )
            else:
                await c.execute(
                    f"""
                    INSERT INTO {t_orders} (
                        order_id, run_id, placed_at_min, customer_loc, is_gated,
                        assigned_store, sla_target_min, eta_pred_min, eta_low_min,
                        eta_high_min, batch_size, substituted, nudge_credit_inr,
                        status, session_id, source, rider_id, cancel_reason
                    )
                    VALUES (
                        $1, $2, $3, ST_GeogFromText($4), $5,
                        $6, $7, $8, $9,
                        $10, $11, $12, $13,
                        $14, $15, $16, $17, $18
                    )
                    ON CONFLICT (run_id, order_id) DO UPDATE SET
                        assigned_store = COALESCE(EXCLUDED.assigned_store, {t_orders}.assigned_store),
                        eta_pred_min   = EXCLUDED.eta_pred_min,
                        eta_low_min    = COALESCE(EXCLUDED.eta_low_min, {t_orders}.eta_low_min),
                        eta_high_min   = COALESCE(EXCLUDED.eta_high_min, {t_orders}.eta_high_min),
                        batch_size     = EXCLUDED.batch_size,
                        substituted    = ({t_orders}.substituted OR EXCLUDED.substituted),
                        status         = EXCLUDED.status,
                        rider_id       = COALESCE(EXCLUDED.rider_id, {t_orders}.rider_id),
                        cancel_reason  = COALESCE(EXCLUDED.cancel_reason, {t_orders}.cancel_reason)
                    """,
                    order.order_id,
                    order.run_id,
                    order.placed_at_min,
                    wkt,
                    order.is_gated,
                    order.assigned_store,
                    order.sla_target_min,
                    order.eta_pred_min,
                    order.eta_low_min,
                    order.eta_high_min,
                    order.batch_size,
                    order.substituted,
                    order.nudge_credit_inr,
                    order.status,
                    order.session_id,
                    order.source,
                    order.rider_id,
                    order.cancel_reason,
                )
            if items:
                await add_items(
                    order.run_id,
                    order.order_id,
                    items,
                    tenant_id=active_tenant,
                    conn=c,
                    schema=target_schema,
                )
            await record_stage(
                run_id=order.run_id,
                order_id=order.order_id,
                stage=order.status,
                sim_min=order.placed_at_min,
                store_id=order.assigned_store,
                rider_id=order.rider_id,
                tenant_id=active_tenant,
                conn=c,
                schema=target_schema,
            )

    if conn is not None:
        await _run(conn)
    else:
        async with get_pool().acquire() as c:
            await _run(c)


async def add_items(
    run_id: UUID,
    order_id: int,
    items: list[OrderItemInput],
    *,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> None:
    t_items = qualify_table("order_items", schema or get_active_schema())
    if tenant_id is not None:
        sql = f"""
            INSERT INTO {t_items} (
                run_id, order_id, line_no, sku_id, qty, unit_price_inr, original_sku_id, tenant_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            ON CONFLICT (run_id, order_id, line_no) DO UPDATE SET
                sku_id          = EXCLUDED.sku_id,
                qty             = EXCLUDED.qty,
                unit_price_inr  = EXCLUDED.unit_price_inr,
                original_sku_id = COALESCE(EXCLUDED.original_sku_id, {t_items}.original_sku_id)
        """
        async def _run(c: asyncpg.Connection) -> None:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                records = [
                    (
                        run_id,
                        order_id,
                        it.line_no,
                        it.sku_id,
                        it.qty,
                        it.unit_price_inr,
                        it.original_sku_id,
                        active_tenant,
                    )
                    for it in items
                ]
                await c.executemany(sql, records)
    else:
        sql = f"""
            INSERT INTO {t_items} (run_id, order_id, line_no, sku_id, qty, unit_price_inr, original_sku_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (run_id, order_id, line_no) DO UPDATE SET
                sku_id          = EXCLUDED.sku_id,
                qty             = EXCLUDED.qty,
                unit_price_inr  = EXCLUDED.unit_price_inr,
                original_sku_id = COALESCE(EXCLUDED.original_sku_id, {t_items}.original_sku_id)
        """
        records = [
            (run_id, order_id, it.line_no, it.sku_id, it.qty, it.unit_price_inr, it.original_sku_id)
            for it in items
        ]
        async def _run(c: asyncpg.Connection) -> None:
            await c.executemany(sql, records)

    if conn is not None:
        await _run(conn)
    else:
        async with get_pool().acquire() as c:
            await _run(c)


async def record_stage(
    *,
    run_id: UUID,
    order_id: int,
    stage: str,
    sim_min: float,
    store_id: Optional[int] = None,
    rider_id: Optional[int] = None,
    actual_deliv_min: Optional[float] = None,
    cancel_reason: Optional[str] = None,
    ts: Optional[datetime] = None,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> None:
    target_schema = schema or get_active_schema()
    t_orders = qualify_table("orders", target_schema)
    t_stages = qualify_table("order_stage_events", target_schema)
    event_ts = ts or datetime.now(timezone.utc)

    async def _run(c: asyncpg.Connection) -> None:
        if tenant_id is not None:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                await c.execute(
                    f"""
                    INSERT INTO {t_stages} (run_id, order_id, stage, ts, sim_min, store_id, rider_id, tenant_id)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                    ON CONFLICT (run_id, order_id, stage, ts) DO NOTHING
                    """,
                    run_id,
                    order_id,
                    stage,
                    event_ts,
                    sim_min,
                    store_id,
                    rider_id,
                    active_tenant,
                )
                await c.execute(
                    f"""
                    UPDATE {t_orders}
                    SET status           = $3,
                        assigned_store   = COALESCE($4, assigned_store),
                        rider_id         = COALESCE($5, rider_id),
                        actual_deliv_min = COALESCE($6, actual_deliv_min),
                        cancel_reason    = COALESCE($7, cancel_reason)
                    WHERE run_id = $1 AND order_id = $2 AND tenant_id = $8
                    """,
                    run_id,
                    order_id,
                    stage,
                    store_id,
                    rider_id,
                    actual_deliv_min,
                    cancel_reason,
                    active_tenant,
                )
        else:
            await c.execute(
                f"""
                INSERT INTO {t_stages} (run_id, order_id, stage, ts, sim_min, store_id, rider_id)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                ON CONFLICT (run_id, order_id, stage, ts) DO NOTHING
                """,
                run_id,
                order_id,
                stage,
                event_ts,
                sim_min,
                store_id,
                rider_id,
            )
            await c.execute(
                f"""
                UPDATE {t_orders}
                SET status           = $3,
                    assigned_store   = COALESCE($4, assigned_store),
                    rider_id         = COALESCE($5, rider_id),
                    actual_deliv_min = COALESCE($6, actual_deliv_min),
                    cancel_reason    = COALESCE($7, cancel_reason)
                WHERE run_id = $1 AND order_id = $2
                """,
                run_id,
                order_id,
                stage,
                store_id,
                rider_id,
                actual_deliv_min,
                cancel_reason,
            )

    if conn is not None:
        await _run(conn)
    else:
        async with get_pool().acquire() as c:
            await _run(c)


async def mark_substituted(
    *,
    run_id: UUID,
    order_id: int,
    from_sku_id: int,
    to_sku_id: Optional[int],
    kind: str = "SKU_SWAP",
    accepted: bool = True,
    line_no: Optional[int] = None,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> None:
    target_schema = schema or get_active_schema()
    t_orders = qualify_table("orders", target_schema)
    t_subs = qualify_table("order_substitutions", target_schema)
    t_items = qualify_table("order_items", target_schema)

    async def _run(c: asyncpg.Connection) -> None:
        async with c.transaction():
            if tenant_id is not None:
                active_tenant = await set_tenant_context(c, tenant_id)
                await c.execute(
                    f"""
                    INSERT INTO {t_subs} (run_id, order_id, from_sku_id, to_sku_id, kind, accepted, tenant_id)
                    VALUES ($1, $2, $3, $4, $5, $6, $7)
                    """,
                    run_id,
                    order_id,
                    from_sku_id,
                    to_sku_id,
                    kind,
                    accepted,
                    active_tenant,
                )
                if accepted:
                    await c.execute(
                        f"UPDATE {t_orders} SET substituted = TRUE WHERE run_id = $1 AND order_id = $2 AND tenant_id = $3",
                        run_id,
                        order_id,
                        active_tenant,
                    )
                    if line_no is not None and to_sku_id is not None:
                        await c.execute(
                            f"""
                            UPDATE {t_items}
                            SET original_sku_id = COALESCE(original_sku_id, sku_id),
                                sku_id = $4
                            WHERE run_id = $1 AND order_id = $2 AND line_no = $3 AND tenant_id = $5
                            """,
                            run_id,
                            order_id,
                            line_no,
                            to_sku_id,
                            active_tenant,
                        )
            else:
                await c.execute(
                    f"""
                    INSERT INTO {t_subs} (run_id, order_id, from_sku_id, to_sku_id, kind, accepted)
                    VALUES ($1, $2, $3, $4, $5, $6)
                    """,
                    run_id,
                    order_id,
                    from_sku_id,
                    to_sku_id,
                    kind,
                    accepted,
                )
                if accepted:
                    await c.execute(
                        f"UPDATE {t_orders} SET substituted = TRUE WHERE run_id = $1 AND order_id = $2",
                        run_id,
                        order_id,
                    )
                    if line_no is not None and to_sku_id is not None:
                        await c.execute(
                            f"""
                            UPDATE {t_items}
                            SET original_sku_id = COALESCE(original_sku_id, sku_id),
                                sku_id = $4
                            WHERE run_id = $1 AND order_id = $2 AND line_no = $3
                            """,
                            run_id,
                            order_id,
                            line_no,
                            to_sku_id,
                        )

    if conn is not None:
        await _run(conn)
    else:
        async with get_pool().acquire() as c:
            await _run(c)


async def get_track(
    *,
    run_id: UUID,
    order_id: int,
    tenant_id: str | None = None,
    conn: asyncpg.Connection | None = None,
    schema: str | None = None,
) -> Optional[OrderTrackResponse]:
    target_schema = schema or get_active_schema()
    t_orders = qualify_table("orders", target_schema)
    t_stages = qualify_table("order_stage_events", target_schema)

    async def _run(c: asyncpg.Connection) -> Optional[OrderTrackResponse]:
        if tenant_id is not None:
            async with c.transaction():
                active_tenant = await set_tenant_context(c, tenant_id)
                order_sql = f"""
                    SELECT run_id, order_id, status, assigned_store, rider_id,
                           eta_pred_min, eta_low_min, eta_high_min, actual_deliv_min,
                           substituted,
                           ST_Y(customer_loc::geometry) AS lat,
                           ST_X(customer_loc::geometry) AS lon,
                           tenant_id, city_id
                    FROM {t_orders}
                    WHERE run_id = $1 AND order_id = $2 AND tenant_id = $3
                """
                stage_sql = f"""
                    SELECT run_id, order_id, stage, ts, sim_min, store_id, rider_id, tenant_id
                    FROM {t_stages}
                    WHERE run_id = $1 AND order_id = $2 AND tenant_id = $3
                    ORDER BY sim_min ASC, ts ASC
                """
                row = await c.fetchrow(order_sql, run_id, order_id, active_tenant)
                if not row:
                    return None
                stage_rows = await c.fetch(stage_sql, run_id, order_id, active_tenant)
                return OrderTrackResponse(
                    **dict(row),
                    stages=[OrderStageEventRow(**dict(sr)) for sr in stage_rows],
                )

        order_sql = f"""
            SELECT run_id, order_id, status, assigned_store, rider_id,
                   eta_pred_min, eta_low_min, eta_high_min, actual_deliv_min,
                   substituted,
                   ST_Y(customer_loc::geometry) AS lat,
                   ST_X(customer_loc::geometry) AS lon
            FROM {t_orders}
            WHERE run_id = $1 AND order_id = $2
        """
        stage_sql = f"""
            SELECT run_id, order_id, stage, ts, sim_min, store_id, rider_id
            FROM {t_stages}
            WHERE run_id = $1 AND order_id = $2
            ORDER BY sim_min ASC, ts ASC
        """
        row = await c.fetchrow(order_sql, run_id, order_id)
        if not row:
            return None
        stage_rows = await c.fetch(stage_sql, run_id, order_id)
        return OrderTrackResponse(
            **dict(row),
            stages=[OrderStageEventRow(**dict(sr)) for sr in stage_rows],
        )

    if conn is not None:
        return await _run(conn)
    async with get_pool().acquire() as c:
        return await _run(c)
