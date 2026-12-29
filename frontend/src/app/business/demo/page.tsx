"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Bike, ShoppingBag, Store } from "lucide-react";
import { categories, connectStore, profileKey } from "../shared";
import { CUSTOMER_PRESET_PINS } from "@/services/simulation/scenarios";
import { MAX_ITEM_QTY } from "@/components/order/catalog";
import { products, Products } from "../Products";
import { field, panel, primary, type Business } from "../shared";
import { Checkout } from "../Checkout";
import { Dispatch } from "../Dispatch";

function Setup({ onConnect }: { onConnect: (store: Business) => void }) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState(categories[0]);
  const [pin, setPin] = useState(CUSTOMER_PRESET_PINS[0].id);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const attempt = useRef<{ key: string; id: string } | null>(null);

  async function create(sample: boolean) {
    const setup = { name: sample ? "Mango Market" : name.trim(), category, destination: pin };
    if (setup.name.length < 2) return setError("Enter a business name with at least two characters.");
    const key = JSON.stringify(setup);
    setError("");
    setPending(true);
    try {
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
      onConnect(await connectStore(attempt.current.id, setup));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Store connection failed. Please retry.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className={panel}
      onSubmit={(event) => {
        event.preventDefault();
        void create(false);
      }}
    >
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-lg bg-mint text-teal-text">
          <Store size={21} />
        </span>
        <h2 className="text-xl">Demo store</h2>
      </div>
      <p className="mt-3 text-sm text-soft-dark">Use a sample company or name your own test store.</p>
      <fieldset disabled={pending} className="mt-5 min-w-0 space-y-4 text-sm font-semibold">
        <label className="block">
          Business name
          <input
            className={field}
            autoComplete="organization"
            required
            minLength={2}
            maxLength={60}
            placeholder="Your company name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="block">
          Business type
          <select className={field} value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="block">
          Default delivery area
          <select className={field} value={pin} onChange={(e) => setPin(e.target.value)}>
            {CUSTOMER_PRESET_PINS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.zone}
              </option>
            ))}
          </select>
        </label>
        {error && (
          <p role="alert" className="text-alarm-text">
            {error}
          </p>
        )}
        <button className={primary}>
          {pending ? "Connecting…" : "Create demo store"} <ArrowRight size={17} />
        </button>
        <button
          className="w-full text-center text-sm font-semibold text-teal-text hover:underline"
          type="button"
          onClick={() => void create(true)}
        >
          Use sample store
        </button>
      </fieldset>
      <p className="mt-4 border-t border-rule-dark pt-3 text-xs text-soft-dark">
        Demo profiles are saved on this gateway. Orders are simulated and no payment is taken.
      </p>
    </form>
  );
}

function remember(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("store", id);
  else url.searchParams.delete("store");
  window.history.replaceState(null, "", url);
  try {
    if (id) localStorage.setItem(profileKey, id);
    else localStorage.removeItem(profileKey);
  } catch {
    /* The store is usable without browser storage. */
  }
}

export default function StoreDemo() {
  const [store, setStore] = useState<Business | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState(false);
  const [order, setOrder] = useState<number | null>(null);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [placing, setPlacing] = useState(false);
  const side = useRef<HTMLElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    let id = new URLSearchParams(window.location.search).get("store");
    try {
      id ??= localStorage.getItem(profileKey);
    } catch {
      /* Start without a saved profile. */
    }
    if (!id) {
      setRestoring(false);
      return;
    }
    connectStore(id, undefined, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        remember(result.id);
        setStore(result);
        setOrder(result.orders[0] ?? null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setRestoreError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setRestoring(false);
      });
    return () => controller.abort();
  }, []);

  function change(id: string, delta: number) {
    setCart((prev) => ({ ...prev, [id]: Math.min(MAX_ITEM_QTY, Math.max(0, (prev[id] || 0) + delta)) }));
  }
  function place(id: number) {
    setStore((prev) => prev && { ...prev, orders: [id, ...prev.orders.filter((n) => n !== id)] });
    setOrder(id);
    setCart({});
    window.scrollTo(0, 0);
  }
  const count = products.reduce((n, p) => n + (cart[p.id] || 0), 0);
  const total = products.reduce((n, p) => n + (cart[p.id] || 0) * p.priceInr, 0);
  const ops = store ? "/ops?tab=street-map&session_id=" + encodeURIComponent(store.session_id) : "/ops";
  return (
    <main className={"biz-wrap pb-24 sm:pb-12" + (!store ? " mt-5" : "")}>
      {!store && <h1 className="sr-only">Store demo</h1>}
      {store && (
        <div className="biz-heading">
          <div className="min-w-0">
            <p className="biz-eyebrow">Order simulator / Bengaluru</p>
            <h1 className="break-words">{store.name}</h1>
            <p className="biz-subtitle">{store.category} · 5 dark stores · Simulated delivery</p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              className="biz-quiet"
              disabled={placing}
              onClick={() => {
                remember(null);
                setStore(null);
                setCart({});
                setOrder(null);
              }}
            >
              New store
            </button>
            <Link href={ops} className="biz-action">
              View session <ArrowUpRight size={16} />
            </Link>
          </div>
        </div>
      )}
      {restoring ? (
        <p role="status">Opening storefront…</p>
      ) : restoreError ? (
        <div className={panel}>
          <p role="alert">Couldn’t reconnect to this demo store.</p>
          <button className="mt-3 mr-5 underline" onClick={() => location.reload()}>
            Retry connection
          </button>
          <button
            className="underline"
            onClick={() => {
              remember(null);
              setRestoreError(false);
            }}
          >
            Set up another store
          </button>
        </div>
      ) : store && order !== null ? (
        <Dispatch
          key={order}
          store={store}
          id={order}
          onOrder={setOrder}
          onShop={() => {
            setOrder(null);
            window.scrollTo(0, 0);
          }}
        />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_350px] xl:grid-cols-[minmax(0,1fr)_375px]">
          <section className="min-w-0 overflow-hidden rounded-xl border border-rule-dark bg-panel-dark">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-dark px-5 py-4">
              <h2 className="text-lg">Product catalog</h2>
              {store?.orders.length ? (
                <button
                  disabled={placing}
                  className="flex items-center gap-1.5 text-sm font-semibold text-teal-text"
                  onClick={() => setOrder(store.orders[0])}
                >
                  <Bike size={17} /> View order #{store.orders[0]}
                </button>
              ) : (
                <span className="flex items-center gap-1.5 text-sm text-soft-dark">
                  {products.length} products
                </span>
              )}
            </div>
            <Products cart={cart} change={change} disabled={placing} />
          </section>
          <aside
            ref={side}
            className={store ? "min-w-0 lg:sticky lg:top-3" : "order-first min-w-0 lg:order-last"}
          >
            {store ? (
              <Checkout
                store={store}
                cart={cart}
                change={change}
                placing={placing}
                setPlacing={setPlacing}
                onPlace={place}
              />
            ) : (
              <Setup
                onConnect={(result) => {
                  remember(result.id);
                  setStore(result);
                  window.scrollTo(0, 0);
                }}
              />
            )}
          </aside>
          {count > 0 && (
            <button
              type="button"
              className="fixed inset-x-3 bottom-3 z-20 flex items-center justify-between rounded-xl bg-forest px-4 py-3 font-semibold text-sidebar-ink shadow-lg lg:hidden"
              onClick={() => side.current?.scrollIntoView({ block: "start" })}
            >
              <span className="flex items-center gap-2">
                <ShoppingBag size={17} /> {count} · ₹{total}
              </span>
              <span>{store ? "Review basket" : "Create demo store"} →</span>
            </button>
          )}
        </div>
      )}
    </main>
  );
}
