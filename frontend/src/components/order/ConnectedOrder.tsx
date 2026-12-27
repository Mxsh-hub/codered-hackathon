"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Bike, Check, CloudRain, Home, PackageCheck, Store } from "lucide-react";
import { cn } from "@/lib";
import { getJourney, journeyLink, lastJourneyKey, type Identity, type Journey } from "@/services/api/journeys";

const panel = "rounded-2xl border border-rule-dark bg-panel-dark p-4 sm:p-5";
const heading = "font-display text-lg font-semibold";
const minutes = (n: number) => n < 1 ? `${Math.round(n * 60)} sec` : `${n.toFixed(1)} min`;
const opsLink = (id: string) => `/ops?tab=orders&session_id=${encodeURIComponent(id)}`;

export function JourneyRoute({ children }: { children: ReactNode }) {
  const params = useSearchParams();
  const session_id = params.get("session_id");
  const order_id = Number(params.get("order_id"));
  if (!params.has("order_id") || !session_id) return children;
  return <Tracker key={session_id + "/" + order_id} session_id={session_id} order_id={order_id} />;
}

export function ResumeJourney({ role, sessionId }: { role: "customer" | "ops"; sessionId?: string | null }) {
  const [last, setLast] = useState<Identity | null>(null);
  useEffect(() => {
    function read() {
      try {
        const value = JSON.parse(localStorage.getItem(lastJourneyKey) || "null");
        if (value?.session_id && value.order_id) setLast(value);
      } catch { /* Direct links also work without storage. */ }
    }
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, []);
  if (!last) return null;
  return <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rule-dark bg-mint px-4 py-3 text-sm font-semibold">
    <span className="flex items-center gap-2"><PackageCheck size={17} />Customer orders</span>
    {last && <Link href={journeyLink(last)} className="flex items-center gap-2 hover:underline">Track #{last.order_id} <ArrowRight size={15}/></Link>}
    {role === "ops" && (sessionId === last.session_id
      ? <span>Shared HYBRID session · {sessionId}</span>
      : <Link href={opsLink(last.session_id)} target="_blank">Open order’s simulation →</Link>)}
  </div>;
}

function DeliveryMap({ order: o }: { order: Journey }) {
  // Fit the local kilometre coordinate system with equal scale on both axes.
  type Point = Journey["origin"];
  const points = [o.origin, ...o.stops, o.target, ...(o.position ? [o.position] : [])];
  const xs = points.map(p => p[0]), zs = points.map(p => p[1]);
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...zs) - Math.min(...zs);
  const scale = Math.min(410 / Math.max(width, .45), 205 / Math.max(height, .35));
  const xy = ([x,z]: Point) => [260 + scale * (x - Math.min(...xs) - width/2), 135 + scale * (z - Math.min(...zs) - height/2)];
  const route = [o.origin, ...o.stops, o.target].map(p => xy(p).join(",")).join(" ");
  return <div className="overflow-hidden rounded-xl border border-rule-dark bg-[#e5ece3]">
    <svg viewBox="0 0 520 270" role="img" aria-label="Schematic delivery map with simulated locations" className="w-full">
      <defs>
        <pattern id="blocks" width="72" height="55" patternUnits="userSpaceOnUse" patternTransform="rotate(-16)">
          <rect width="67" height="50" rx="6" fill="#d1dfd5"/>
          <path d="M28 0V50M28 22H67" stroke="#e5ece3" strokeWidth="3"/>
        </pattern>
      </defs>
      <rect width="520" height="270" fill="url(#blocks)"/>
      <polyline points={route} stroke="#fff" strokeWidth="10" fill="none" strokeLinejoin="round"/>
      <polyline points={route} stroke="#326b58" strokeWidth="4" strokeDasharray="7 5" fill="none"/>
      {o.stops.map((stop,i) => <circle key={i} cx={xy(stop)[0]} cy={xy(stop)[1]} r="7" fill="#477d85" stroke="white" strokeWidth="3"/>)}
      {[o.origin,o.target].map((point,i) => {
        const Icon = i ? Home : Store;
        return <g key={i} transform={`translate(${xy(point).join(" ")})`}>
          <circle r="20" fill={i ? "#326b58" : "#202d29"} stroke="white" strokeWidth="3" />
          <Icon x={-10} y={-10} size={20} color="white"/>
        </g>;
      })}
      {o.position && o.delivered == null && <g style={{transform:`translate(${xy(o.position)[0]}px,${xy(o.position)[1]}px)`}} className="motion-safe:transition-transform motion-safe:duration-500">
        <circle r="24" fill="#e5ad48" opacity=".35"/><circle r="17" fill="#e5ad48" stroke="white" strokeWidth="2"/>
        <Bike x={-11} y={-11} size={22}/>
      </g>}
    </svg>
    <div className="flex flex-wrap justify-between gap-2 bg-panel-dark px-3 py-2 text-xs">
      <span className="flex gap-1"><Store size={14}/> DS-{o.store_id+1}</span>
      <span className="flex gap-1"><Bike size={14}/> {o.rider_name || "Awaiting dispatch"}</span>
      <span className="flex gap-1"><Home size={14}/> Destination</span>
    </div>
  </div>;
}

function Tracker({ session_id, order_id }: Identity) {
  const [order, setOrder] = useState<Journey>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function read() {
      try {
        const result = await getJourney({session_id, order_id}, controller.signal);
        if (controller.signal.aborted) return;
        setOrder(result);
        setError("");
        if (result.delivered !== null || result.status === "CANCELLED_STOCKOUT") return;
      } catch {
        if (controller.signal.aborted) return;
        setError("Tracking unavailable. The simulation may have ended. Retrying…");
      }
      timer = window.setTimeout(read, 750);
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [session_id, order_id]);

  if (!order) return <main className="mx-auto max-w-xl space-y-4 p-8"><p role="status">{error || "Locating your order…"}</p><Link href="/order">Back to checkout</Link></main>;
  const o = order;
  const milestones = [
    ["Reserved",o.placed], ["Picking",o.picked], ["Packed",o.packed],
    ["In transit",o.collected], ["Delivered",o.delivered],
  ] as const;
  const step = milestones.filter(([,at]) => at !== null).length - 1;
  const done = o.delivered !== null;
  const cancelled = o.status === "CANCELLED_STOCKOUT";
  const title = cancelled ? "Cancelled · out of stock" : ["Reserved at store","Picking your basket","Ready for pickup","On the way","Delivered"][step];
  const message = done ? (o.on_time ? "Delivered within the original promise." : `Delivered ${minutes(o.elapsed-o.promise)} after the promise.`)
    : cancelled ? "The store could not fulfil this basket."
    : o.collected !== null ? (o.stops.length ? `${o.stops.length} other stops before yours.` : "Your address is the next stop.")
    : o.rider_id !== null ? "A rider has been assigned and will collect your basket once it is ready."
    : o.packed !== null ? "PULSE is checking available riders and compatible batches."
    : o.picked !== null ? "The store is preparing your items." : `${o.queue} orders in the store queue.`;
  return <main className="mx-auto min-h-screen max-w-5xl space-y-4 px-3 py-5 text-sm sm:px-6 sm:py-8">
    <header className="space-y-5 rounded-2xl bg-forest p-5 text-sidebar-ink sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/" className="font-display text-xl font-bold">Rapid Flow<span className="text-pulse">.</span></Link>
        <span className="text-xs">Bengaluru simulation · {o.clock} · {o.active} active orders</span>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><span className="text-xs font-semibold text-pulse">Order #{o.order_id}</span>
          <h1 className="font-display text-3xl font-semibold" aria-live="polite">{title}</h1></div>
        <div className="flex gap-6 text-xs">
          <div>Original promise<p className="text-lg font-semibold">{o.promise} min</p></div>
          <div>{done ? "Delivered in" : "Remaining ETA"}<p className="text-lg font-semibold text-pulse">{done ? minutes(o.elapsed) : cancelled ? "—" : o.remaining ? minutes(o.remaining) : "Updating"}</p></div>
        </div>
      </div>
      <ol className="grid grid-cols-5 gap-1.5">{milestones.map(([label,at]) =>
        <li key={label} className={cn("border-t-4 pt-2 text-[10px] sm:text-xs",at !== null ? "border-pulse" : "border-white/15 text-white/60")}>{label}</li>)}</ol>
    </header>
    {(error || o.error || (!done && !o.playing)) && <p role="alert" className="rounded-xl bg-alarm-wash p-3 text-alarm-text">{error || o.error || "Simulation paused. Resume playback in Ops."}</p>}
    <div className="grid items-start gap-4 md:grid-cols-[1.35fr_1fr]">
      <section className={cn(panel,"space-y-4")}>
        <div className="flex items-center justify-between gap-2"><h2 className={heading}>Delivery route</h2><span className="text-xs text-soft-dark">Schematic · simulated GPS</span></div>
        <DeliveryMap order={o}/>
        <p className="font-semibold">{message}</p>
        {o.rain && !done && <p className="flex items-center gap-2 rounded-xl bg-rain-wash p-3 text-teal-text"><CloudRain size={18}/>Rain is limiting rider speeds. Your original promise stays fixed.</p>}
        <div className="space-y-2 rounded-xl bg-track-dark p-3">
          <p><strong>From</strong> · {o.store}{o.diverted && " · rerouted"}</p>
          <p><strong>To</strong> · {o.destination}</p>
          {o.rider_id !== null && <p><strong>{o.rider_name || `Rider #${o.rider_id}`}</strong> · {o.batch > 1 ? `${o.batch}-order batch` : "Single delivery"}{!done && ` · ${o.speed.toFixed(1)} km/h`}</p>}
        </div>
      </section>
      <div className="space-y-4">
        <section className={panel}>
          <h2 className={heading}>Delivery timeline</h2>
          <p className="mb-3 text-xs text-soft-dark">Checkout estimate {minutes(o.checkout_eta)} · {minutes(o.elapsed)} elapsed</p>
          {[...milestones, ["Rider assigned",o.assigned] as const].sort((a,b)=>(a[1] ?? Infinity)-(b[1] ?? Infinity)).map(([label,at]) =>
            <div key={label} className={cn("flex items-center gap-2 border-t border-rule-dark py-2",at === null && "text-soft-dark")}>
              {at !== null ? <Check size={16} className="text-ok-text"/> : <span className="mx-1 size-2 rounded-full bg-rule-dark"/>}
              {label}<span className="ml-auto text-xs tabular-nums">{at === null ? "—" : at === o.placed ? "Placed" : "+" + minutes(at-o.placed)}</span>
            </div>)}
        </section>
        <section className={cn(panel,"space-y-3")}>
          <h2 className={cn(heading,"flex justify-between")}>Your basket <span>₹{o.subtotal}</span></h2>
          {o.items.map(item => <p key={item.name} className="flex justify-between gap-3"><span>{item.quantity} × {item.name}</span><strong>₹{item.quantity*item.price}</strong></p>)}
          {o.replaced && <p className="text-xs text-ok-text">Includes approved replacements</p>}
        </section>
      </div>
    </div>
    <footer className="flex flex-wrap justify-between gap-3 text-xs font-semibold">
      <Link href={`/order?journey=1&session_id=${encodeURIComponent(session_id)}`}>Place another order</Link>
      <Link className="flex items-center gap-2" href={opsLink(session_id)} target="_blank">View this simulation in Ops <ArrowRight size={14}/></Link>
    </footer>
  </main>;
}
