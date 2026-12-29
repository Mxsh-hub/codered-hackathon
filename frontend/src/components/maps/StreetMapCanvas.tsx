"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Store } from "lucide-react";
import {
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  type GeoJSONSource,
  type LayerSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  buildStreetMapOverlay,
  geographicPosition,
  type StreetMapLayers,
} from "@/services/simulation/streetMapOverlay";
import type { PolicySnapshot, Vec2Km } from "@/services/simulation/types";
import type { ActiveObstacleItem, SelectedMapEntity } from "@/types";
import { loadStreetRoads, type StreetRoads } from "@/services/simulation/streetRoads";
import { StreetFleet } from "@/services/simulation/streetRiders";

const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const SOURCE = "rapid-flow-operations";
const POINTS = "rapid-flow-markers";
const ROUTES = "rapid-flow-routes";
const LABELS = "rapid-flow-labels";

const OVERLAY_LAYERS: LayerSpecification[] = [
  {
    id: "rapid-flow-zones",
    type: "fill",
    source: SOURCE,
    filter: ["==", ["geometry-type"], "Polygon"],
    paint: {
      "fill-color": ["get", "color"],
      "fill-outline-color": ["get", "color"],
      "fill-opacity": ["interpolate", ["linear"], ["get", "intensity"], 0, 0.12, 1, 0.46],
    },
  },
  {
    id: "rapid-flow-batches",
    type: "line",
    source: SOURCE,
    filter: ["==", ["get", "kind"], "batch"],
    paint: { "line-color": ["get", "color"], "line-width": 2.5, "line-dasharray": [2, 1.5] },
  },
  {
    id: ROUTES,
    type: "line",
    source: SOURCE,
    filter: ["==", ["get", "kind"], "route"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": ["case", ["get", "focused"], 5, 3],
      "line-opacity": 0.9,
    },
  },
  {
    id: POINTS,
    type: "circle",
    source: SOURCE,
    filter: ["==", ["geometry-type"], "Point"],
    layout: { "circle-sort-key": ["case", ["get", "focused"], 3, ["==", ["get", "kind"], "store"], 2, 1] },
    paint: {
      "circle-radius": ["case", ["==", ["get", "kind"], "store"], 4, ["get", "focused"], 9, 5],
      "circle-color": ["get", "color"],
      "circle-opacity": ["case", ["all", ["get", "dim"], ["!", ["get", "focused"]]], 0.38, 1],
      "circle-stroke-color": ["case", ["get", "focused"], "#f7bc51", "#ffffff"],
      "circle-stroke-width": ["case", ["get", "focused"], 3, 1.5],
    },
  },
  {
    id: LABELS,
    type: "symbol",
    source: SOURCE,
    filter: ["all", ["==", ["geometry-type"], "Point"], ["!=", ["get", "text"], ""]],
    layout: {
      "text-field": ["get", "text"],
      "text-font": ["Noto Sans Regular"],
      "text-size": 12,
      "text-anchor": "top",
      "text-offset": [0, 1.1],
      "text-optional": true,
    },
    paint: { "text-color": "#192c26", "text-halo-color": "#fff", "text-halo-width": 1.5 },
  },
];

function StorePin({ map, store, focused, showLabels, stockout, onSelect }: {
  map: MapLibreMap;
  store: PolicySnapshot["stores"][number];
  focused: boolean;
  showLabels: boolean;
  stockout: boolean;
  onSelect: StreetMapCanvasProps["onSelect"];
}) {
  const [host] = useState(() => document.createElement("div"));
  const { x, z } = store.pos;
  useEffect(() => {
    const pin = new Marker({ element: host, anchor: "bottom", offset: [0, -4] })
      .setLngLat(geographicPosition({ x, z })).addTo(map);
    return () => { pin.remove(); };
  }, [host, map, x, z]);

  return createPortal(
    <button type="button" aria-label={`Inspect ${store.code} ${store.name}`} aria-pressed={focused}
      title={store.name} data-stockout={stockout} className="rf-store-pin"
      onClick={(event) => {
        event.stopPropagation();
        onSelect({ type: "store", id: store.id });
      }}>
      <Store size={15} strokeWidth={2.25} />
      {showLabels && <span>{store.code}</span>}
    </button>,
    host,
  );
}

interface StreetMapCanvasProps {
  sessionId: string | null;
  snapshot: PolicySnapshot;
  obstacles: ActiveObstacleItem[];
  locality: string;
  layers: StreetMapLayers;
  selected: SelectedMapEntity | null;
  onSelect: (entity: SelectedMapEntity | null) => void;
  resetTrigger: number;
  zoomStep: { dir: "in" | "out"; seq: number } | null;
  reducedMotion: boolean;
  routeBounds?: Vec2Km[];
}

export default function StreetMapCanvas({
  snapshot, sessionId, obstacles, locality, layers, selected, onSelect, resetTrigger, zoomStep, reducedMotion, routeBounds,
}: StreetMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const snapshotRef = useRef(snapshot);
  const selectRef = useRef(onSelect);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [roads, setRoads] = useState<StreetRoads | null>(null);
  const fleetRef = useRef<StreetFleet | null>(null);
  const markersRef = useRef(new Map<number, Marker>());
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const selectedType = selected?.type;
  const selectedId = selected?.id;

  useEffect(() => {
    snapshotRef.current = snapshot;
    selectRef.current = onSelect;
  }, [snapshot, onSelect]);

  useEffect(() => {
    let cancelled = false;
    loadStreetRoads().then((network) => {
      if (cancelled) return;
      setRoads(network);
    }).catch(() => {
      if (!cancelled) setStatus("error");
    });
    return () => { cancelled = true; };
  }, [attempt]);

  useEffect(() => {
    if (!containerRef.current) return;
    let instance: MapLibreMap;
    try {
      instance = new MapLibreMap({
        container: containerRef.current,
        style: STYLE_URL,
        center: geographicPosition({ x: 0, z: 0 }),
        zoom: 12,
        maxZoom: 19,
        minZoom: 3,
        renderWorldCopies: false,
        attributionControl: { compact: true },
      });
    } catch {
      setStatus("error");
      return;
    }
    instance.getCanvas().setAttribute("aria-label", "OpenFreeMap street map of Bengaluru operations");

    instance.once("style.load", () => {
      // Keep water distinct from the warm road network and delivery routes.
      for (const layer of instance.getStyle().layers) {
        if (layer.type === "fill" && layer["source-layer"] === "water") {
          instance.setPaintProperty(layer.id, "fill-color", "#a2cabb");
        }
      }
      instance.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      for (const layer of OVERLAY_LAYERS) instance.addLayer(layer);
      setMap(instance);
      setStatus((previous) => previous === "error" ? previous : "ready");
    });

    instance.on("error", () => {
      if (!instance.getSource(SOURCE)) setStatus("error");
    });

    function pick(point: Parameters<MapLibreMap["queryRenderedFeatures"]>[0]) {
      if (!instance.getLayer(POINTS)) return;
      return instance.queryRenderedFeatures(point, { layers: [POINTS, LABELS, ROUTES] })[0];
    }

    instance.on("mousemove", (event) => {
      const hit = pick(event.point);
      instance.getCanvas().style.cursor = hit ? "pointer" : "";
      instance.getCanvas().title = hit?.properties.label ?? "";
    });
    instance.on("click", (event) => {
      const hit = pick(event.point);
      if (!hit) {
        selectRef.current(null);
        return;
      }
      const { entity, id } = hit.properties;
      if ((entity === "store" || entity === "rider" || entity === "order") && typeof id === "number") {
        selectRef.current({ type: entity, id });
      }
    });

    const resize = new ResizeObserver(() => instance.resize());
    const markers = markersRef.current;
    resize.observe(containerRef.current);
    return () => {
      resize.disconnect();
      for (const marker of markers.values()) marker.remove();
      markers.clear();
      instance.remove();
    };
  }, [attempt]);

  useEffect(() => {
    fleetRef.current = roads ? new StreetFleet(roads) : null;
  }, [roads, sessionId]);

  useEffect(() => {
    const fleet = fleetRef.current;
    if (!map || !roads || !fleet) return;
    const now = performance.now();
    fleet.update(snapshot, now);
    const { overlay, markers: riderMarkers } = buildStreetMapOverlay(snapshot, locality, selected, layers, obstacles, roads, fleet);
    const markers = markersRef.current;
    const visible = new Set<number>();
    const moving = new Map<number, Marker>();
    // Only rider markers change between simulation ticks. Keep their movement
    // independent of MapLibre's asynchronous tile and GeoJSON worker updates.
    for (const { id, label, color, focused } of riderMarkers) {
      const pos = fleet.position(id, now);
      if (!pos) continue;
      visible.add(id);
      let marker = markers.get(id);
      if (!marker) {
        const button = document.createElement("button");
        button.type = "button";
        const caption = document.createElement("span");
        caption.className = "pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded bg-white px-1 text-xs font-semibold text-black shadow";
        button.appendChild(caption);
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          selectRef.current({ type: "rider", id });
        });
        marker = new Marker({ element: button, subpixelPositioning: true })
          .setLngLat(geographicPosition(pos)).addTo(map);
        markers.set(id, marker);
      } else {
        marker.setLngLat(geographicPosition(pos));
      }
      if (fleet.moving(id, now)) moving.set(id, marker);
      const element = marker.getElement();
      const caption = element.firstElementChild as HTMLSpanElement;
      caption.hidden = !focused || !layers.showLabels;
      caption.textContent = label;
      element.setAttribute("aria-label", "Inspect rider " + label);
      element.title = label;
      element.className = "maplibregl-marker cursor-pointer rounded-full border-2 border-white shadow-md " +
        (focused ? "size-5 ring-2 ring-forest z-10" : "size-4 hover:ring-2 hover:ring-forest");
      element.style.backgroundColor = color;
    }
    for (const [id, marker] of markers) {
      if (visible.has(id)) continue;
      marker.remove();
      markers.delete(id);
    }
    (map.getSource(SOURCE) as GeoJSONSource).setData(overlay);
    let frame = 0;
    const draw = (time: number) => {
      for (const [id, marker] of moving) {
        const pos = fleet.position(id, time);
        if (pos) marker.setLngLat(geographicPosition(pos));
        if (!fleet.moving(id, time)) moving.delete(id);
      }
      if (moving.size) frame = requestAnimationFrame(draw);
    };
    draw(now);
    return () => cancelAnimationFrame(frame);
  }, [map, roads, sessionId, snapshot, locality, selected, layers, obstacles]);

  useEffect(() => {
    if (!map) return;
    const stores = snapshotRef.current.stores;
    const scoped = stores.filter((store) => store.zone === locality);
    const visible = scoped.length > 0 ? scoped : stores;
    const bounds = new LngLatBounds();
    for (const store of visible) bounds.extend(geographicPosition(store.pos));
    if (selectedId !== undefined && !routeBounds) return;
    if (routeBounds) {
      // Include detours beyond the pickup and drop-off bounding box.
      for (const [index, point] of routeBounds.entries()) {
        bounds.extend(geographicPosition(point));
        if (!roads || index === 0) continue;
        const path = roads.route(routeBounds[index - 1], point);
        path?.points.forEach(p => bounds.extend(geographicPosition(p)));
      }
    }
    if (!bounds.isEmpty()) {
      const fit = () => {
        const padding = map.getContainer().clientWidth < 480 ? 54 : 84;
        map.fitBounds(bounds, {
          padding: routeBounds ? 58 : { top: 100, bottom: 70, left: padding, right: padding },
          maxZoom: routeBounds ? 15.3 : visible.length === 1 ? 14.5 : 13.7,
          duration: 0,
        });
      };
      fit();
      map.on("resize", fit);
      return () => { map.off("resize", fit); };
    } else {
      map.jumpTo({ center: geographicPosition({ x: 0, z: 0 }), zoom: 12 });
    }
  }, [map, locality, resetTrigger, selectedId, routeBounds, roads]);

  useEffect(() => {
    if (!map || selectedId === undefined || routeBounds) return;
    const { stores, riders, activeOrders, recentDelivered } = snapshotRef.current;
    const entities = selectedType === "store" ? stores : selectedType === "rider" ? riders : [...activeOrders, ...recentDelivered];
    const entity = entities.find((item) => item.id === selectedId);
    if (entity) {
      const streetPos = selectedType === "rider" ? fleetRef.current?.position(selectedId, performance.now()) : null;
      map.easeTo({
        center: geographicPosition(streetPos ?? entity.pos),
        zoom: Math.max(map.getZoom(), 14.2),
        duration: reducedMotion ? 0 : 480,
      });
    }
  }, [map, roads, selectedType, selectedId, reducedMotion, routeBounds]);

  const handledZoom = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!map || !zoomStep || handledZoom.current === zoomStep.seq) return;
    handledZoom.current = zoomStep.seq;
    const options = { duration: reducedMotion ? 0 : 200 };
    if (zoomStep.dir === "in") map.zoomIn(options);
    else map.zoomOut(options);
  }, [map, zoomStep, reducedMotion]);

  return (
    <>
      <div className="absolute inset-0 bg-track-dark">
        <div className="h-full w-full" ref={containerRef} />
      </div>
      {map && layers.showStores && snapshot.stores.map((store) => (
        <StorePin key={store.id} map={map} store={store} showLabels={layers.showLabels}
          focused={selectedType === "store" && selectedId === store.id}
          stockout={layers.showDisruptions && Boolean(store.stockoutActive)} onSelect={onSelect} />
      ))}
      {(status !== "ready" || !roads) && (
        <div role="status" className="absolute inset-0 z-10 grid place-content-center bg-track-dark/95 px-6 text-center text-sm text-surface">
          {status !== "error" ? <p>Loading streets and rider routes…</p> : (
            <>
              <p className="font-semibold">OpenFreeMap could not load</p>
              <p className="mt-1 text-soft-dark">Check your connection and WebGL support.</p>
              <button
                type="button"
                onClick={() => {
                  setMap(null);
                  setStatus("loading");
                  setAttempt((value) => value + 1);
                }}
                className="mx-auto mt-3 rounded-control bg-forest px-3 py-1.5 text-sidebar-ink"
              >
                Retry map
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
