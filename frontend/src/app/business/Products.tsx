import { Minus, Plus } from "lucide-react";
import { MAX_ITEM_QTY } from "@/components/order/catalog";
import { SKU_CATALOG } from "@/services/simulation/scenarios";

const ids = ["sku-milk", "sku-tomatoes", "sku-bread", "sku-eggs", "sku-coffee", "sku-rice"];
export const products = ids.map((id) => SKU_CATALOG.find((p) => p.id === id)!);

export function Products({
  cart,
  change,
  disabled,
}: {
  cart: Record<string, number>;
  change: (id: string, delta: number) => void;
  disabled: boolean;
}) {
  return (
    <div className="divide-y divide-rule-dark">
      {products.map((p) => {
        const count = cart[p.id] || 0;
        return (
          <article key={p.id} className={"biz-item " + (count ? "chosen" : "")}>
            <div className="min-w-0">
              <p className="biz-sku">
                {p.id} · {p.category}
              </p>
              <h3 className="font-semibold">{p.name}</h3>
              <p className="text-xs text-soft-dark">{p.weightLabel}</p>
            </div>
            <strong className="tabular-nums">₹{p.priceInr}</strong>
            <div className="flex justify-end">
              {count ? (
                <div className="flex items-center rounded-lg bg-forest text-sidebar-ink">
                  <button
                    className="grid size-8 place-items-center"
                    aria-label={"Remove one " + p.name}
                    disabled={disabled}
                    onClick={() => change(p.id, -1)}
                  >
                    <Minus size={14} />
                  </button>
                  <span className="min-w-4 text-center text-sm">{count}</span>
                  <button
                    className="grid size-8 place-items-center disabled:opacity-40"
                    aria-label={"Add one " + p.name}
                    disabled={disabled || count >= MAX_ITEM_QTY}
                    onClick={() => change(p.id, 1)}
                  >
                    <Plus size={14} />
                  </button>
                </div>
              ) : (
                <button
                  className="flex h-8 items-center gap-1 rounded-lg border border-forest px-3 text-sm font-bold hover:bg-mint"
                  disabled={disabled}
                  aria-label={"Add " + p.name}
                  onClick={() => change(p.id, 1)}
                >
                  <Plus size={14} /> Add
                </button>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
