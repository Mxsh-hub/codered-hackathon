import Link from "next/link";
import { ArrowUpRight, Bike, Check, Clock3, Cpu, Map, Package, Plus, Store } from "lucide-react";
import { useJourneyTracking } from "@/components/order/ConnectedOrder";
import { OrderMap } from "./OrderMap";
import { journeyLink } from "@/services/api/journeys";
import { caption, panel, type Business } from "./shared";

const duration = (n: number) => (n < 1 ? Math.round(n * 60) + " sec" : n.toFixed(1) + " min");

export function Dispatch({
  store,
  id,
  onShop,
  onOrder,
}: {
  store: Business;
  id: number;
  onShop: () => void;
  onOrder: (id: number) => void;
}) {
  const identity = { session_id: store.session_id, order_id: id };
  const { tracking, error } = useJourneyTracking(identity);
  const ops = (tab: string) => "/ops?tab=" + tab + "&session_id=" + encodeURIComponent(store.session_id);
  if (!tracking)
    return (
      <div className={panel}>
        <p role="status">{error || "Connecting to dispatch…"}</p>
        {error && (
          <button className="mt-2 underline" onClick={() => location.reload()}>
            Reconnect store
          </button>
        )}
      </div>
    );
  const o = tracking.order;
  const done = o.delivered !== null;
  const cancelled = o.status === "CANCELLED_STOCKOUT";
  const assigned = o.rider_id !== null;
  const status = cancelled
    ? "Cancelled · out of stock"
    : done
      ? "Delivered"
      : o.collected !== null
        ? "Out for delivery"
        : assigned
          ? "Rider assigned"
          : o.packed !== null
            ? "Finding a rider"
            : o.picked !== null
              ? "Picking items"
              : "Stock reserved";
  const events = [
    { label: "Order placed", time: o.placed },
    { label: "Picking started", time: o.picked },
    { label: "Basket packed", time: o.packed },
    { label: "Rider assigned", time: o.assigned },
    { label: "Picked up", time: o.collected },
    { label: "Delivered", time: o.delivered },
  ].sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
  const metrics = [
    ["Time to assign", o.assigned === null ? "—" : duration(o.assigned - o.placed)],
    ["Pick & pack", o.packed === null || o.picked === null ? "—" : duration(o.packed - o.picked)],
    ["Trip size", assigned ? (o.batch > 1 ? o.batch + " orders" : "Single order") : "—"],
    [
      done ? (o.on_time ? "Time to spare" : "Over promise") : "Elapsed",
      duration(done ? Math.abs(o.promise - o.elapsed) : o.elapsed),
    ],
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {store.orders.length > 1 ? (
            <select
              className="rounded-lg border border-rule-dark bg-panel-dark p-2 text-lg font-bold"
              value={id}
              aria-label="Store order"
              onChange={(e) => onOrder(Number(e.target.value))}
            >
              {store.orders.map((n) => (
                <option key={n} value={n}>
                  Order #{n}
                </option>
              ))}
            </select>
          ) : (
            <h2 className="text-2xl">Order #{id}</h2>
          )}
          <span
            role="status"
            className={
              "rounded-lg px-3 py-1 text-sm font-bold " +
              (cancelled ? "bg-alarm-wash text-alarm-text" : "bg-ok-wash text-ok-text")
            }
          >
            {status}
          </span>
          <span className="text-sm text-soft-dark">Simulation · {o.clock}</span>
        </div>
        <button
          onClick={onShop}
          className="flex items-center gap-2 rounded-lg bg-forest px-4 py-2 font-semibold text-white"
        >
          <Plus size={16} /> New order
        </button>
      </div>
      {(error || o.error || (!done && !cancelled && !o.playing)) && (
        <p role="alert" className="rounded-lg bg-alarm-wash p-3 text-alarm-text">
          {error || o.error || "Playback paused. Resume in Control Tower."}
        </p>
      )}
      <section
        aria-label="Dispatch efficiency"
        className="grid grid-cols-2 divide-x divide-white/15 overflow-hidden rounded-xl bg-forest text-sidebar-ink sm:grid-cols-4"
      >
        {metrics.map(([label, value]) => (
          <div key={label} className="px-4 py-3 sm:px-5">
            <p className="text-sm text-white/80">{label}</p>
            <strong className="font-display text-xl text-pulse sm:text-2xl">{value}</strong>
          </div>
        ))}
      </section>
      <div className="grid items-start gap-4 lg:grid-cols-[1.5fr_1fr]">
        <section className={panel + " space-y-4"}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl">Delivery route</h2>
            <Link
              target="_blank"
              className="flex items-center gap-1 text-sm font-bold text-teal-text hover:underline"
              href={ops("street-map")}
            >
              <Map size={15} /> Open Street Map <ArrowUpRight size={15} />
            </Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex gap-2">
              <Store size={19} className="shrink-0 text-teal-text" />
              <div>
                <p className={caption}>{o.diverted ? "Alternate store" : "Selected store"}</p>
                <strong>{o.store}</strong>
                <p className="text-xs text-soft-dark">
                  {o.queue} in queue · {o.active} active orders across network
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <Bike size={20} className="shrink-0 text-teal-text" />
              <div>
                <p className={caption}>Rider assignment</p>
                <strong>
                  {assigned
                    ? o.rider_name || "Rider #" + o.rider_id
                    : cancelled
                      ? "Unassigned"
                      : "Awaiting dispatch"}
                </strong>
                <p className="text-xs text-soft-dark">
                  {assigned
                    ? done
                      ? "Trip completed"
                      : o.speed.toFixed(1) + " km/h · " + o.stops.length + " preceding stops"
                    : cancelled
                      ? "Stock unavailable"
                      : "Checking capacity and compatible trips"}
                </p>
              </div>
            </div>
          </div>
          <OrderMap order={o} stops={tracking.stops} approach={tracking.approach} />
          <p className="text-sm">
            <strong>Drop-off</strong> · {o.destination}
          </p>
          {o.rain && !done && <p className="text-sm text-teal-text">Rain safety limits are active.</p>}
          <div className="flex flex-wrap gap-4 border-t border-rule-dark pt-3 text-sm font-bold">
            <Link
              href={ops("engine-xray")}
              target="_blank"
              className="flex items-center gap-1 hover:underline"
            >
              <Cpu size={16} /> Engine X-Ray <ArrowUpRight size={14} />
            </Link>
            <Link href={ops("orders")} target="_blank" className="flex items-center gap-1 hover:underline">
              <Package size={16} /> All orders <ArrowUpRight size={14} />
            </Link>
            <Link href={journeyLink(o)} target="_blank" className="flex items-center gap-1 hover:underline">
              Customer view <ArrowUpRight size={14} />
            </Link>
          </div>
        </section>
        <div className="space-y-4">
          <section className={panel}>
            <div className="flex items-center gap-2">
              <Clock3 size={18} />
              <h2 className="text-xl">Delivery performance</h2>
            </div>
            <p className="mt-2 text-sm text-soft-dark">
              Estimated {duration(o.checkout_eta)} · Promised {duration(o.promise)}
            </p>
            {!cancelled && (
              <>
                <p className="mt-3 font-bold">
                  {done
                    ? (o.on_time ? "On time" : "Late") + " · " + duration(o.elapsed) + " total"
                    : o.remaining !== null
                      ? duration(o.remaining) + " remaining"
                      : "Updating ETA…"}
                </p>
                <div className="my-3 h-2 overflow-hidden rounded-full bg-void">
                  <div
                    className={"h-full rounded-full " + (o.elapsed > o.promise ? "bg-alarm" : "bg-ok")}
                    style={{ width: Math.min(100, (o.elapsed / o.promise) * 100) + "%" }}
                  />
                </div>
              </>
            )}
            <ol className="mt-3 divide-y divide-rule-dark text-sm">
              {events.map(({ label, time }) => (
                <li key={label} className="flex items-center gap-2 py-2">
                  {time !== null ? (
                    <Check size={16} className="text-ok-text" />
                  ) : (
                    <span className="mx-1 size-2 rounded-full bg-rule-dark" />
                  )}
                  {label}
                  <span className="ml-auto text-soft-dark">
                    {time === null ? "—" : "+" + duration(time - o.placed)}
                  </span>
                </li>
              ))}
            </ol>
          </section>
          <section className={panel}>
            <h2 className="mb-2 flex justify-between text-lg">
              Order summary <span>₹{o.subtotal}</span>
            </h2>
            {o.items.map((p) => (
              <div key={p.name} className="flex justify-between gap-3 py-1 text-sm">
                <span>
                  {p.quantity} × {p.name}
                </span>
                <strong>₹{p.quantity * p.price}</strong>
              </div>
            ))}
            {o.replaced && <p className="mt-2 text-xs text-ok-text">Includes approved substitutions</p>}
          </section>
        </div>
      </div>
    </div>
  );
}
