"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, useRef, type ReactNode } from "react";
import {
  ArrowRight, Bike, Check, ClipboardList, LayoutDashboard, PackageCheck,
  RefreshCw, ShoppingBag, TriangleAlert,
} from "lucide-react";
import { cn } from "@/lib";
import {
  act, getJourney, journeyLink, lastJourneyKey, rememberJourney,
  type Command, type Identity, type JourneyView, type Role, type Stage,
} from "@/services/api/journeys";

const roles = {
  customer: { label: "Customer", icon: ShoppingBag },
  picker: { label: "Picker", icon: ClipboardList },
  rider: { label: "Rider", icon: Bike },
  ops: { label: "Ops", icon: LayoutDashboard },
};

const stages: Record<Stage, { title: string; next: Role; step: number; hint: string }> = {
  queued: { title: "Reserved at store", next: "picker", step: 0, hint: "The store has received the basket. Start picking to check the shelves." },
  picking: { title: "Picking in progress", next: "picker", step: 1, hint: "Report a missing item below or confirm the basket is packed." },
  approval: { title: "Waiting for approval", next: "customer", step: 1, hint: "Picking is paused until the customer decides." },
  ready: { title: "Waiting for a rider", next: "ops", step: 2, hint: "No rider could be assigned. Retry dispatch when a rider becomes available." },
  assigned: { title: "Ready for pickup", next: "rider", step: 2, hint: "Collect the sealed basket from the store before confirming pickup." },
  transit: { title: "Out for delivery", next: "rider", step: 3, hint: "Confirm delivery only after handing over the order." },
  delivered: { title: "Delivered", next: "ops", step: 4, hint: "Delivery recorded. Review the outcome and the handoff history in Ops." },
  cancelled: { title: "Order cancelled", next: "ops", step: -1, hint: "The customer declined the substitution. Remaining inventory holds have been released." },
};

const clock = (value: string) => new Date(value).toLocaleTimeString("en-GB", {
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const panel = "rounded-2xl border border-rule-dark bg-panel-dark p-4 sm:p-5";
const cta = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-pulse px-4 py-2 font-semibold text-ink transition-colors hover:bg-pulse-deep disabled:opacity-50";
const sub = "text-xs font-medium text-soft-dark";
const heading = "font-display text-lg font-semibold";

export function JourneyRoute({ role, children }: { role: Role; children: ReactNode }) {
  const params = useSearchParams();
  const session_id = params.get("session_id");
  const order_id = Number(params.get("order_id"));
  if (params.get("journey") !== "1" || !params.has("order_id")) return children;
  if (!session_id || !Number.isSafeInteger(order_id) || order_id < 1) {
    return <p className="p-8">Incomplete order link. <Link href="/order">Return to checkout</Link></p>;
  }
  return <ConnectedOrder key={`${session_id}/${order_id}`} role={role} session_id={session_id} order_id={order_id} />;
}

export function ResumeJourney({ role }: { role: Role }) {
  const [last, setLast] = useState<Identity | null>(null);
  useEffect(() => {
    function read() {
      try {
        const value = JSON.parse(localStorage.getItem(lastJourneyKey) || "null");
        if (value?.session_id && value.order_id) setLast(value);
      } catch { /* Deep links work without local history. */ }
    }
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, []);
  if (!last && role !== "ops") return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rule-dark bg-mint px-4 py-3 text-sm">
      <span className="inline-flex items-center gap-2 font-semibold"><PackageCheck size={17} />Connected orders</span>
      <div className="flex flex-wrap gap-4">
        {last && <Link href={journeyLink(role, last)} className="inline-flex items-center gap-1 font-semibold hover:underline">
          Resume #{last.order_id} · {last.session_id.slice(0, 8)} <ArrowRight size={15} />
        </Link>}
        {role === "ops" && <Link href="/order?journey=1" className="font-semibold hover:underline">New connected order</Link>}
      </div>
    </div>
  );
}

function ConnectedOrder({ role, session_id, order_id }: Identity & { role: Role }) {
  const [data, setData] = useState<JourneyView | null>(null);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const lock = useRef(false);
  const order = data?.order;

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function read() {
      try {
        const result = await getJourney({ session_id, order_id }, controller.signal);
        if (controller.signal.aborted) return;
        setData(old => old && old.order.version > result.order.version ? old : result);
        setFailure("");
      } catch (err) {
        if (!controller.signal.aborted) setFailure(err instanceof Error ? err.message : "Connection lost.");
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(read, 2000);
      }
    }
    void read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [session_id, order_id, refresh]);

  const loaded = Boolean(order);
  useEffect(() => {
    if (loaded) rememberJourney({ session_id, order_id });
  }, [session_id, order_id, loaded]); // Remember once, never on polling ticks.

  async function send(action: Command, sku?: string) {
    if (!order || lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    try {
      const result = await act(order, role, action, sku);
      setData(old => old && old.order.version > result.order.version ? old : result);
      setFailure("");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Check the latest status before retrying.");
      setRefresh(n => n + 1);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const reconnect = <button className={cta} onClick={() => setRefresh(n => n + 1)}><RefreshCw size={16} /> Refresh</button>;
  if (!data || !order) return (
    <main className="mx-auto max-w-xl space-y-4 p-8" role="status">
      <p>{failure || "Loading connected order…"}</p>
      {failure && <div className="flex items-center gap-4">{reconnect}<Link href="/order">Return to checkout</Link></div>}
    </main>
  );
  const { stage, shortage } = order;
  const { next, step, title, hint } = stages[stage];
  const terminal = stage === "cancelled" || stage === "delivered";
  const offer = shortage?.offer;
  const instructions = next === role || terminal
    ? hint
    : {
        queued: "The store received the basket. The picker can now start checking the shelves.",
        picking: "The picker is checking the approved items before packing.",
        ready: "Dispatch is waiting for a rider. Ops can retry the assignment.",
        assigned: `Rider ${order.rider_id} has been assigned to collect the basket.`,
        transit: `Rider ${order.rider_id} has collected the order and will confirm the handoff.`,
        approval: hint,
      }[stage];
  const seconds = Math.round(order.elapsed_seconds ?? 0);
  const disabled = busy || !!failure;
  const delivered = data.orders.filter(item => item.stage === "delivered");
  const button = (cmd: Command, label: string) => (
    <button className={cta} disabled={disabled} onClick={() => void send(cmd)}>
      {busy ? <RefreshCw className="animate-spin" size={16} /> : <Check size={16} />} {label}
    </button>
  );

  return (
    <main className="min-h-screen bg-graphite px-3 py-4 text-sm text-surface sm:px-6 sm:py-8">
      <div className="mx-auto max-w-5xl space-y-4">
        <header className="rounded-[18px] bg-forest p-4 text-sidebar-ink sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link href="/" className="font-display text-xl font-bold">Rapid Flow<span className="text-pulse">.</span></Link>
            <span className="text-xs text-sidebar-ink/85">Connected demo · Session <span className="font-mono">{session_id.slice(0, 8)}</span></span>
          </div>
          <nav aria-label="Order roles" className="mt-5 grid grid-cols-4 gap-1 rounded-xl bg-black/20 p-1">
            {(Object.keys(roles) as Role[]).map(key => {
              const { icon: Icon, label } = roles[key];
              return <Link key={key} href={journeyLink(key, order)} aria-current={role === key ? "page" : undefined}
                className={cn("flex flex-col items-center justify-center gap-1.5 rounded-lg px-1 py-2.5 text-xs font-semibold sm:flex-row sm:text-sm",
                  role === key ? "bg-mint text-forest" : "hover:bg-white/10")}>
                <Icon size={16} />{label}
              </Link>;
            })}
          </nav>
          <div className="mt-6 flex flex-wrap items-end justify-between gap-4" aria-live="polite">
            <div>
              <p className="text-xs font-semibold text-pulse">{roles[role].label} · Order #{order.order_id}</p>
              <h1 className="mt-1 font-display text-2xl font-semibold sm:text-3xl">{title}</h1>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-sidebar-ink/80">
              <div>Original promise<p className="text-base font-semibold tabular-nums text-sidebar-ink">{clock(order.promised_at)}</p></div>
              {stage !== "cancelled" && <div>{order.delivered_at ? "Delivered at" : "Estimated arrival"}<p className="text-base font-semibold tabular-nums text-sidebar-ink">{clock(order.delivered_at || order.eta_at)}</p></div>}
            </div>
          </div>
          {step >= 0 && <ol className="mt-5 grid grid-cols-5 gap-1.5">
            {["Reserved", "Picking", "Packed", "In transit", "Delivered"].map((s, i) => (
              <li key={s} className={cn("border-t-4 pt-2 text-[10px] sm:text-xs", i <= step ? "border-pulse text-sidebar-ink" : "border-white/15 text-sidebar-ink/60")}>{s}</li>
            ))}
          </ol>}
        </header>
        {(failure || notice) && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-alarm-wash p-3 text-alarm-text">
          <span>{failure ? "Last known status · " + failure : notice}</span>{reconnect}
        </div>}
        <div className="grid items-start gap-4 md:grid-cols-[1.25fr_1fr]">
          <div className="min-w-0 space-y-4">
            <section className={cn(panel, "space-y-3", shortage && "border-pulse bg-pulse-wash")}>
              <h2 className={cn(heading, "flex items-center gap-2")}>{shortage && <TriangleAlert size={19} />}
                {shortage ? "Shelf shortage" : terminal ? "Order outcome" : next === role ? "Your next step" : "Next handoff"}
              </h2>
              {order.elapsed_seconds !== null && <p className="font-semibold">{Math.floor(seconds / 60)}m {seconds % 60}s elapsed · {order.on_time ? "Within promise" : "Late"}</p>}
              {shortage && <div className="space-y-2">
                <p>{shortage.missing.quantity} × {shortage.missing.name} unavailable</p>
                {offer ? <div className="rounded-xl bg-panel-dark p-3">
                  <p className="font-semibold">{offer.quantity} × {offer.name}</p>
                  <p>₹{shortage.missing.price} → ₹{offer.price} each · New total ₹{order.subtotal + offer.quantity * (offer.price - shortage.missing.price)}</p>
                </div> : <p>No suitable replacement in stock.</p>}
              </div>}
              <p className="text-[13px]">{terminal && role === "ops" && order.delivered_at
                ? "Measured from placement to rider confirmation. The original promise includes time spent awaiting approval."
                : instructions}</p>
              <div className="flex flex-wrap items-center gap-3 empty:hidden">
                {next !== role && <Link className={cta} href={journeyLink(next, order)}>Open {roles[next].label} <ArrowRight size={16} /></Link>}
                {role === "picker" && stage === "queued" && button("start", "Start picking")}
                {role === "picker" && stage === "picking" && button("pack", "Confirm packed")}
                {role === "customer" && shortage && <>
                  {offer && button("approve", "Approve replacement")}
                  <button className="min-h-11 font-semibold text-alarm-text underline" disabled={disabled} onClick={() => void send("decline")}>
                    {offer ? "Decline & cancel order" : "Cancel order"}
                  </button>
                </>}
                {role === "rider" && stage === "assigned" && button("pickup", "Confirm pickup")}
                {role === "rider" && stage === "transit" && button("deliver", "Confirm delivery")}
                {role === "ops" && stage === "ready" && button("retry", "Retry dispatch")}
              </div>
            </section>
            <section className={panel}>
              <div className="flex items-center justify-between gap-2">
                <h2 className={heading}>{role === "picker" ? "Pick list" : "Order details"}</h2>
                <span className="font-display text-lg font-semibold">₹{order.subtotal}</span>
              </div>
              <ul className="mt-2 divide-y divide-rule-dark">
                {order.items.map(item => (
                  <li key={item.sku_id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div>
                      <p className="font-semibold">{item.quantity} × {item.name}</p>
                      <p className={sub}>₹{item.price} each · {shortage?.missing.sku_id === item.sku_id ? "Missing" : stage === "cancelled" ? "Cancelled" : stage === "delivered" ? "Delivered" : stage === "transit" ? "Collected" : "Reserved"}
                        {["picker", "ops"].includes(role) && ` · ${data.available[item.sku_id]} available`}</p>
                    </div>
                    {role === "picker" && stage === "picking" &&
                      <button disabled={disabled} aria-label={`Report shortage for ${item.name}`}
                        className="min-h-10 rounded-lg border border-rule-dark px-3 text-xs font-semibold text-alarm-text hover:bg-alarm-wash"
                        onClick={() => void send("shortage", item.sku_id)}>Report shortage</button>}
                  </li>
                ))}
              </ul>
              <dl className="mt-2 space-y-3 rounded-xl bg-track-dark p-4">
                <div><dt className={sub}>Pickup · DS-{order.store_id + 1}</dt><dd>{order.store_name}</dd></div>
                <div><dt className={sub}>Deliver to</dt><dd>{order.destination}</dd></div>
                <div><dt className={sub}>Dispatch</dt><dd>{order.rider_id ? `Rider ${order.rider_id}` : terminal ? "Closed" : "Awaiting assignment"}{order.solver && ` · ${order.solver}`}</dd></div>
              </dl>
            </section>
          </div>
          <div className="min-w-0 space-y-4">
            {role === "ops" && <section className={panel}>
              <h2 className={heading}>Session outcomes</h2>
              <p className="my-2 text-sm">{delivered.length} of {data.orders.length} delivered · {delivered.length ? `${delivered.filter(o => o.on_time).length} on time` : "No completed orders yet"}</p>
              {data.orders.map(item => <Link key={item.order_id} className="flex flex-wrap justify-between gap-2 border-t border-rule-dark py-2 text-xs hover:underline"
                href={journeyLink("ops", { session_id, order_id: item.order_id })}>
                <span>#{item.order_id} · {item.store_name}</span><strong>{stages[item.stage].title}</strong>
              </Link>)}
            </section>}
            <section className={panel}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className={heading}>Order history</h2><span className={sub}>Revision {order.version}</span>
              </div>
              <p className={cn(sub, "mt-1")}>Checkout estimate {order.checkout_eta_min.toFixed(1)} min · Clock starts at placement</p>
              <ol className="mt-5 ml-1 border-l border-rule-dark">
                {[...order.events].reverse().map((event, i) => (
                  <li key={order.events.length - i} className="relative pb-4 pl-5 last:pb-0">
                    <span className={cn("absolute top-1 -left-[5px] size-[9px] rounded-full", i ? "bg-rule-dark" : "bg-forest ring-4 ring-mint")} />
                    <div className="flex justify-between gap-2 text-xs"><strong>{event.actor}</strong><time className="tabular-nums text-soft-dark">{clock(event.at)}</time></div>
                    <p className="mt-1 text-[13px]">{event.message}</p>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </div>
        <footer className="flex flex-wrap justify-between gap-3 px-1 text-xs">
          <p className="text-soft-dark">Demo inventory &amp; fleet · Human confirmations · Updates every 2 seconds</p>
          <div className="flex gap-4 font-semibold">
            <Link href={`/order?journey=1&session_id=${session_id}`}>New order in session</Link>
            <Link href="/ops?tab=orders">Control tower</Link>
          </div>
        </footer>
      </div>
    </main>
  );
}
