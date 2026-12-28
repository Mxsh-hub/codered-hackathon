"use client";

import { Bike, Check, Home, Store } from "lucide-react";
import type { Journey } from "@/services/api/journeys";
import { ARTERIAL_X_ROADS, ARTERIAL_Z_ROADS, buildRoadPolyline } from "@/services/simulation/cityGraph";
import type { Vec2Km } from "@/services/simulation/types";

type Point = Journey["origin"];
const vector = ([x, z]: Point): Vec2Km => ({ x, z });

// Match the simulator's road legs, including its final snap to each drop.
function roadPath(points: Point[]) {
  const path = [vector(points[0])];
  for (let i = 1; i < points.length; i++) {
    const end = vector(points[i]);
    const leg = buildRoadPolyline(vector(points[i - 1]), end);
    path.push(...leg.slice(1));
    const last = path[path.length - 1];
    if (last.x !== end.x || last.z !== end.z) path.push(end);
  }
  return path;
}

export function DeliveryMap({ order, stops, approach }: {
  order: Journey;
  stops: Point[];
  approach: Point | null;
}) {
  const done = order.delivered !== null;
  const cancelled = order.status === "CANCELLED_STOCKOUT";
  const rider = done || cancelled || !order.position ? null : vector(order.position);
  const route = roadPath([order.origin, ...stops, order.target]);
  const pickup = approach && order.collected === null && rider ? roadPath([approach, order.origin]) : [];
  const bounds = [...route, ...pickup, ...(rider ? [rider] : [])];
  const xs = bounds.map(p => p.x), zs = bounds.map(p => p.z);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...zs), bottom = Math.max(...zs);
  const scale = Math.min(408 / Math.max(right - left, 0.35), 188 / Math.max(bottom - top, 0.28));
  const x = (km: number) => 260 + scale * (km - (left + right) / 2);
  const y = (km: number) => 135 + scale * (km - (top + bottom) / 2);
  const project = (p: Vec2Km) => `${x(p.x)},${y(p.z)}`;
  const line = route.map(project).join(" ");
  const store = vector(order.origin), home = vector(order.target);
  const near = (p: Vec2Km) => rider && Math.hypot(p.x - rider.x, p.z - rider.z) * scale < 41;
  const offset = rider && (near(store) || near(home)) ? (x(rider.x) > 260 ? -40 : 40) : 0;
  const spacing = Math.max(32, scale * 0.1);
  const status = cancelled ? "Cancelled" : done ? "Delivered" : order.collected !== null
    ? "In transit" : rider ? "Pickup pending" : "Awaiting dispatch";

  return (
    <div className="overflow-hidden rounded-xl border border-rule-dark bg-[#e6ede6]">
      <svg viewBox="0 0 520 270" role="img" aria-label={`Simulated route from ${order.store} to ${order.destination}. ${status}.`} className="block w-full">
        <defs>
          <pattern id="delivery-blocks" x={x(0) % spacing} y={y(0) % spacing} width={spacing} height={spacing} patternUnits="userSpaceOnUse">
            <rect width={spacing - 4} height={spacing - 4} rx="6" fill="#d4e2d8" />
            <rect x="5" y="5" width={spacing * 0.38} height={spacing * 0.55} rx="3" fill="#c9dace" />
          </pattern>
        </defs>
        <rect width="520" height="270" fill="url(#delivery-blocks)" />
        <g stroke="#fafaf5" strokeWidth="12">
          {ARTERIAL_X_ROADS.map(v => <path key={'x'+v} d={`M${x(v)} 0v270`} />)}
          {ARTERIAL_Z_ROADS.map(v => <path key={'z'+v} d={`M0 ${y(v)}h520`} />)}
        </g>
        <g fill="none" strokeLinejoin="round" strokeLinecap="round">
          {pickup.length > 0 && <polyline points={pickup.map(project).join(" ")} stroke="#97640e" strokeWidth="4" strokeDasharray="5 6"/>}
          <polyline points={line} stroke="#fff" strokeWidth="11"/>
          <polyline points={line} stroke="#286451" strokeWidth="5" strokeDasharray={order.collected === null && !done ? "8 7" : undefined}/>
        </g>
        {/* The nearest arterial can require a U-turn on the same street. */}
        {route.map((point, i) => {
          const a = route[i - 1], b = route[i + 1];
          if (!a || !b) return null;
          const incoming = Math.atan2(point.z - a.z, point.x - a.x);
          const outgoing = Math.atan2(b.z - point.z, b.x - point.x);
          if (Math.cos(outgoing - incoming) > -0.98) return null;
          return (
            <g key={i} transform={`translate(${project(point)}) rotate(${incoming * 180 / Math.PI})`}>
              <title>Turn back at the junction</title>
              <circle r="13" fill="#286451" stroke="white" strokeWidth="2"/>
              <path d="M-6 -5H1a5 5 0 0 1 0 10H-5m3 -3 -3 3 3 3" stroke="white" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
            </g>
          );
        })}
        {stops.map(([sx, sz], i) => (
          <g key={i} transform={`translate(${x(sx)} ${y(sz)})`}>
            <circle r="11" fill="#477d85" stroke="white" strokeWidth="2"/>
            <text y="4" textAnchor="middle" fontSize="12" fill="white">{i + 1}</text>
          </g>
        ))}
        {[store, home].map((point, i) => {
          const Icon = i ? Home : Store;
          return (
            <g key={i} transform={`translate(${project(point)})`}>
              <circle r="19" fill={i ? "#326b58" : "#202d29"} stroke="white" strokeWidth="3" />
              <Icon x={-10} y={-10} size={20} color="white"/>
              {done && i === 1 && <g transform="translate(15 -14)">
                <circle r="11" fill="#e5ad48" stroke="white" strokeWidth="2"/>
                <Check x={-7} y={-7} size={14} strokeWidth={3}/>
              </g>}
            </g>
          );
        })}
        {rider && <g style={{ transform: `translate(${x(rider.x)}px, ${y(rider.z)}px)` }}
          className="motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-linear">
          <title>{order.rider_name} · {order.speed.toFixed(1)} km/h</title>
          {offset !== 0 && <line x2={offset} stroke="#202d29" strokeWidth="2"/>}
          <circle r="5" fill="#e5ad48" stroke="#202d29" strokeWidth="2"/>
          <g transform={`translate(${offset} 0)`}>
            <circle r="19" fill="#e5ad48" stroke="white" strokeWidth="3"/>
            <Bike x={-11} y={-11} size={22}/>
          </g>
        </g>}
      </svg>
      <div className="flex flex-wrap justify-between gap-2 border-t border-rule-dark bg-panel-dark px-3 py-2 text-xs">
        <span className="flex items-center gap-1"><Store size={14}/> DS-{order.store_id + 1}</span>
        <span className="flex items-center gap-1"><Bike size={14}/> {order.rider_name || status}</span>
        <span className="flex items-center gap-1"><Home size={14}/> {done ? "Delivered" : "Destination"}</span>
      </div>
    </div>
  );
}
