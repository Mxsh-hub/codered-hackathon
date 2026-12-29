const reasons: Record<string, string> = {
  nearest_home_store: "Nearest store",
  immediate_failover_store_picker_outage: "Usual store cannot pack orders",
  immediate_failover_sku_stockout: "An item is out of stock",
  congestion_hysteresis_diversion: "Another store is faster",
  home_store_sku_substitution: "Usual store has a replacement item",
  home_store_crisis_bulky_throttled: "Large items limited during high demand",
  no_stores_available: "No stores available",
  store_outage_no_failover_in_4km: "No backup store within 4 km",
  cancelled_stockout_no_failover: "Cancelled because no store has stock",
  store_outage: "Store unavailable",
  picker_outage: "No one available to pack orders",
  sku_stockout: "Item out of stock",
  stockout_active: "Out of stock",
  exceeds_radius_cap: "Outside delivery area",
  congestion_overflow: "Store too busy",
};

export function formatReasonLabel(raw: string) {
  if (Object.hasOwn(reasons, raw)) return reasons[raw];
  return raw
    .replace(/^outside_([0-9.]+)km_radius$/, "More than $1 km away")
    .replace(/^within_([0-9.]+)m_hysteresis$/, "Saves at most $1 min")
    .replaceAll("_", " ") || "Selected";
}
