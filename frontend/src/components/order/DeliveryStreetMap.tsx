"use client";

import { useEffect, useState, useRef } from "react";
import { LngLatBounds, Map as MapLibreMap, Marker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Journey } from "@/services/api/journeys";
import { geographicPosition, STREET_MAP_STYLE_URL } from "@/services/simulation/streetMapOverlay";
import { loadStreetRoads, type StreetRoads } from "@/services/simulation/streetRoads";

type Point = Journey["origin"];
const lngLat = ([x, z]: Point) => geographicPosition({ x, z });

export default function DeliveryStreetMap({
  order,
  stops,
  approach,
}: {
  order: Journey;
  stops: Point[];
  approach: Point | null;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [roads, setRoads] = useState<StreetRoads | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const rider = useRef<Marker | null>(null);
  const finished = order.delivered !== null || order.status === "CANCELLED_STOCKOUT";
  const waypoints = JSON.stringify([order.origin, ...stops, order.target]);
  const pickup = !finished && order.collected === null && approach ? JSON.stringify(approach) : "";
  const [riderX, riderZ] = !finished && order.position ? order.position : [];

  useEffect(() => {
    let disposed = false;
    void loadStreetRoads()
      .then((network) => {
        if (!disposed) setRoads(network);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    try {
      const instance = new MapLibreMap({
        container: element,
        style: STREET_MAP_STYLE_URL,
        center: geographicPosition({ x: 0, z: 0 }),
        zoom: 12,
        scrollZoom: false,
      });
      instance.once("load", () => {
        setUnavailable(false);
        setMap(instance);
      });
      const timeout = window.setTimeout(() => setUnavailable(true), 12000);
      instance.once("load", () => window.clearTimeout(timeout));
      return () => {
        window.clearTimeout(timeout);
        instance.remove();
      };
    } catch {
      setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    if (!map) return;
    const points: Point[] = JSON.parse(waypoints);
    const bounds = new LngLatBounds();
    const pins = [
      new Marker({ color: "#282222" }).setLngLat(lngLat(points[0])).addTo(map),
      new Marker({ color: "#167453" }).setLngLat(lngLat(points[points.length - 1])).addTo(map),
    ];
    points.forEach((point) => bounds.extend(lngLat(point)));
    const legs = (waypoints: Point[]) =>
      waypoints.slice(1).flatMap((end, i) => {
        const [x, z] = waypoints[i];
        const path = roads?.route({ x, z }, { x: end[0], z: end[1] });
        if (!path || path.points.length < 2) return [];
        const line = path.points.map(geographicPosition);
        line.forEach((position) => bounds.extend(position));
        return [line];
      });
    const delivery = legs(points);
    const approach = pickup ? legs([JSON.parse(pickup), points[0]]) : [];

    for (const [id, coordinates, color] of [
      ["delivery-route", delivery, "#167453"],
      ["pickup-route", approach, "#b84c22"],
    ] as const) {
      map.addSource(id, { type: "geojson", data: { type: "MultiLineString", coordinates } });
      map.addLayer({
        id,
        type: "line",
        source: id,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": color,
          "line-width": 4,
          ...(id === "pickup-route" ? { "line-dasharray": [2, 2] } : {}),
        },
      });
    }
    map.fitBounds(bounds, { padding: 48, maxZoom: 16, duration: 0 });
    return () => {
      pins.forEach((pin) => pin.remove());
      if (!map.getStyle()) return;
      for (const id of ["delivery-route", "pickup-route"]) {
        if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(id)) map.removeSource(id);
      }
    };
  }, [map, waypoints, pickup, roads]);

  useEffect(() => {
    if (!map || riderX === undefined || riderZ === undefined) {
      rider.current?.remove();
      rider.current = null;
      return;
    }
    const position = lngLat([riderX, riderZ]);
    if (!rider.current)
      rider.current = new Marker({ color: "#bd4d22", scale: 0.75 }).setLngLat(position).addTo(map);
    else rider.current.setLngLat(position);
  }, [map, riderX, riderZ]);

  useEffect(
    () => () => {
      rider.current?.remove();
      rider.current = null;
    },
    [],
  );

  return (
    <div className="overflow-hidden rounded-xl border border-rule-dark">
      <div className="relative h-80 bg-track-dark">
        <div
          ref={container}
          role="region"
          aria-label="Street map of your delivery"
          className="h-full w-full"
        />
        {!map && (
          <p
            role="status"
            className="pointer-events-none absolute inset-0 grid place-items-center px-4 text-center text-sm"
          >
            {unavailable
              ? "Street Map unavailable. Delivery updates are shown below."
              : "Loading Street Map..."}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-rule-dark px-3 py-2 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-forest" /> Store
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-[#167453]" /> Destination
        </span>
        {riderX !== undefined && (
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-[#bd4d22]" /> Rider
          </span>
        )}
      </div>
    </div>
  );
}
