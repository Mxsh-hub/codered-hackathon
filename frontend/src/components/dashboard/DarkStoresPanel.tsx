import { TONE_BADGE_CLASSES, TONE_DOT_CLASSES } from "@/constants";
import { cn } from "@/lib";
import type { DarkStoreNode } from "@/types";

interface DarkStoresPanelProps {
  stores: DarkStoreNode[];
  searchQuery?: string;
}

export function DarkStoresPanel({
  stores,
  searchQuery = "",
}: DarkStoresPanelProps) {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const visibleStores = stores.filter((store) => {
    if (!normalizedQuery) return true;
    return (
      store.code.toLowerCase().includes(normalizedQuery) ||
      store.name.toLowerCase().includes(normalizedQuery) ||
      store.zone.toLowerCase().includes(normalizedQuery)
    );
  });

  return (
    <section
      aria-label="Dark stores capacity overview"
      className="rounded-[6px] border border-rule-dark bg-panel-dark p-4 sm:p-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-[15px] font-semibold text-surface">
              Dark stores network
            </h2>
            <span className="rounded-full bg-base-wash px-2.5 py-0.5 text-[11px] font-medium text-ink">
              5 South-East Bengaluru nodes (simulated)
            </span>
          </div>
          <p className="mt-1 text-xs text-soft-dark">
            Micro-fulfillment bay capacity, SKU buffer health, relative grid
            coordinates, and active dispatchers.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {visibleStores.length === 0 ? (
          <div className="col-span-full rounded-[6px] border border-rule-dark bg-graphite p-6 text-center text-xs text-soft-dark">
            No dark stores match your current search filter.
          </div>
        ) : (
          visibleStores.map((store) => (
            <article
              key={store.id}
              className="rounded-[6px] border border-rule-dark bg-graphite p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="font-mono text-xs font-medium text-pulse">
                    {store.code}
                  </span>
                  <h3 className="font-display text-sm font-semibold text-surface">
                    {store.name}
                  </h3>
                  <p className="text-xs text-soft-dark">
                    {store.zone}
                    {store.simCoordsLabel ? ` · ${store.simCoordsLabel}` : ""}
                  </p>
                </div>

                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                    TONE_BADGE_CLASSES[store.status],
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      TONE_DOT_CLASSES[store.status],
                    )}
                  />
                  {store.statusLabel}
                </span>
              </div>

              <div className="mt-4 space-y-2.5 text-xs">
                <div>
                  <div className="mb-1 flex justify-between text-soft-dark">
                    <span>Bay utilization</span>
                    <span className="font-medium text-surface">
                      {store.capacityPercent}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                    <div
                      style={{ width: `${store.capacityPercent}%` }}
                      className={cn(
                        "h-full rounded-full transition-[width] duration-500 ease-out",
                        store.capacityPercent >= 80 ? "bg-pulse" : "bg-ok",
                      )}
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex justify-between text-soft-dark">
                    <span>SKU stock health</span>
                    <span className="font-medium text-surface">
                      {store.stockHealthPercent}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-track-dark">
                    <div
                      style={{ width: `${store.stockHealthPercent}%` }}
                      className={cn(
                        "h-full rounded-full transition-[width] duration-500 ease-out",
                        store.stockHealthPercent < 70 ? "bg-alarm" : "bg-ok",
                      )}
                    />
                  </div>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-rule-dark pt-3 text-[11px] text-soft-dark">
                <span>{store.activeOrders} active orders</span>
                <span>{store.dispatchersOnline} pickers online</span>
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
