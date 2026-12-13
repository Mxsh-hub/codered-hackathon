"""JIT pick-dispatch queue prioritization for PULSE dark stores."""

from __future__ import annotations

from typing import List, Optional, Sequence, Tuple

from engine.shared.contracts import DarkStoreState, OrderEvent, OrderStatus


class JitPicker:
    """Prioritizes dark-store pick queues for JIT pick-dispatch synchronization."""

    def __init__(
        self,
        age_weight: float = 0.35,
        failover_urgency_min: float = 2.0,
        customer_injected_urgency_min: float = 3.0,
        substitution_urgency_min: float = 0.5,
    ) -> None:
        self.age_weight = age_weight
        self.failover_urgency_min = failover_urgency_min
        self.customer_injected_urgency_min = customer_injected_urgency_min
        self.substitution_urgency_min = substitution_urgency_min

    def compute_effective_slack(
        self,
        order: OrderEvent,
        sim_min: float,
        store_state: Optional[DarkStoreState] = None,
    ) -> float:
        """Compute effective deadline slack in minutes (lower means pick sooner)."""
        deadline_min = order.placed_min + order.promised_sla_min
        raw_slack_min = deadline_min - sim_min - order.base_pick_min
        order_age_min = max(0.0, sim_min - order.placed_min)

        urgency_credit = order.priority_boost + self.age_weight * order_age_min
        if order.was_failover_store:
            urgency_credit += self.failover_urgency_min
        if order.is_customer_injected:
            urgency_credit += self.customer_injected_urgency_min
        if order.was_substituted:
            urgency_credit += self.substitution_urgency_min

        # JIT staging sync: if packed-wait shelf is saturated relative to pickers,
        # mildly penalize slow heavy picks so fast orders synchronize with arriving riders.
        staging_penalty = 0.0
        if store_state is not None and store_state.active_pickers > 0:
            staging_ratio = store_state.packed_wait_count / store_state.active_pickers
            if staging_ratio > 1.0:
                staging_penalty = 0.25 * min(2.0, staging_ratio - 1.0) * order.base_pick_min

        return raw_slack_min - urgency_credit + staging_penalty

    def compute_pick_urgency(
        self,
        order: OrderEvent,
        sim_min: float,
        store_state: Optional[DarkStoreState] = None,
    ) -> float:
        """Return scalar pick urgency score (higher means pick sooner)."""
        return -self.compute_effective_slack(order, sim_min, store_state)

    def _sort_key(
        self,
        order: OrderEvent,
        sim_min: float,
        store_state: Optional[DarkStoreState],
    ) -> Tuple[float, float, int]:
        return (
            self.compute_effective_slack(order, sim_min, store_state),
            order.placed_min,
            order.order_id,
        )

    def prioritize_pick_queue(
        self,
        store_id: int,
        orders: Sequence[OrderEvent],
        sim_min: float,
        store_state: Optional[DarkStoreState] = None,
    ) -> List[OrderEvent]:
        """Return QUEUED_PICK orders for store_id sorted by JIT urgency."""
        queued = [
            order
            for order in orders
            if order.status == OrderStatus.QUEUED_PICK
            and (
                order.assigned_store_id
                if order.assigned_store_id is not None
                else order.nearest_store_id
            )
            == store_id
        ]
        queued.sort(key=lambda order: self._sort_key(order, sim_min, store_state))
        return queued

    def prioritize_pick_queue_ids(
        self,
        store_id: int,
        orders: Sequence[OrderEvent],
        sim_min: float,
        store_state: Optional[DarkStoreState] = None,
    ) -> List[int]:
        """Return prioritized order_ids for DispatchPlan.pick_priorities."""
        return [
            order.order_id
            for order in self.prioritize_pick_queue(store_id, orders, sim_min, store_state)
        ]
