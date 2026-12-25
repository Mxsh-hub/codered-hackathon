"use client";

import { motion, useReducedMotion } from "framer-motion";
import { CloudRain, Compass, MapPin, Store, Sun, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import styles from "./Landing.module.css";

export type DioramaScenario = "normal" | "monsoon" | "stockout";

interface StoreSpec {
  id: string;
  code: string;
  name: string;
  area: string;
  x: number;
  z: number;
  loadText: string;
  isPrimary?: boolean;
}

const STORES: StoreSpec[] = [
  { id: "ds-1", code: "DS-1", name: "Koramangala", area: "4th Block", x: -1.55, z: -0.35, loadText: "8 pickers · 92% cap", isPrimary: true },
  { id: "ds-2", code: "DS-2", name: "HSR Layout", area: "Sector 2", x: 0.72, z: 2.15, loadText: "7 pickers · 74% cap" },
  { id: "ds-3", code: "DS-3", name: "Indiranagar", area: "100ft Rd", x: 0.42, z: -2.52, loadText: "6 pickers · 81% cap" },
  { id: "ds-4", code: "DS-4", name: "BTM Layout", area: "2nd Stage", x: -3.28, z: 1.72, loadText: "5 pickers · 68% cap" },
  { id: "ds-5", code: "DS-5", name: "Bellandur", area: "Sarjapur Rd", x: 3.18, z: 0.85, loadText: "7 pickers · 77% cap" },
];

const CUSTOMER_POS = new THREE.Vector3(2.45, 0.25, -1.78);
const DROP_TWO_POS = new THREE.Vector3(-2.15, 0.25, -2.38);

const SCENARIO_META: Record<
  DioramaScenario,
  { label: string; riderTitle: string; riderSub: string; customerSub: string; badge: string }
> = {
  normal: {
    label: "Normal flow",
    riderTitle: "Rider assigned · 4.2m",
    riderSub: "EV-14 · DS-1 → Customer",
    customerSub: "Est. 80% CI [3.8 – 4.9m]",
    badge: "Clear daylight · 5/5 hubs online",
  },
  monsoon: {
    label: "Monsoon rain",
    riderTitle: "Rain cap · 6.4m",
    riderSub: "16 km/h weather routing",
    customerSub: "Adjusted CI [5.9 – 7.4m]",
    badge: "Monsoon active · Speed cap 16 km/h",
  },
  stockout: {
    label: "DS-1 Stock-out",
    riderTitle: "Failover · DS-2 active",
    riderSub: "O(1) swap · +1.1m delta",
    customerSub: "Order protected · No cancel",
    badge: "DS-1 alert · Rerouted via DS-2 HSR",
  },
};

function createRoundedRectShape(width: number, height: number, radius: number): THREE.Shape {
  const s = new THREE.Shape();
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(radius, hw, hh);
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return s;
}

function createLakeShape(): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(1.75, -1.5);
  s.bezierCurveTo(2.9, -1.9, 4.15, -1.4, 4.35, -0.45);
  s.bezierCurveTo(4.45, 0.25, 3.65, 0.65, 2.85, 0.35);
  s.bezierCurveTo(2.0, 0.05, 1.35, -0.9, 1.75, -1.5);
  return s;
}

function createDropShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(256, 256, 40, 256, 256, 236);
    grad.addColorStop(0, "rgba(25, 44, 38, 0.22)");
    grad.addColorStop(0.55, "rgba(25, 44, 38, 0.11)");
    grad.addColorStop(0.82, "rgba(25, 44, 38, 0.03)");
    grad.addColorStop(1, "rgba(25, 44, 38, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createGridTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#f2f3ec";
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = "rgba(190, 203, 195, 0.36)";
    ctx.lineWidth = 1.5;
    for (let i = 0; i <= 512; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.5, 1.3);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildScooterPod(accentHex: number, trackGeo: THREE.BufferGeometry[], trackMat: THREE.Material[]) {
  const pod = new THREE.Group();

  const chassisGeo = new THREE.BoxGeometry(0.24, 0.09, 0.42);
  const chassisMat = new THREE.MeshStandardMaterial({ color: 0x202d29, roughness: 0.42, metalness: 0.25 });
  const chassis = new THREE.Mesh(chassisGeo, chassisMat);
  chassis.position.y = 0.08;
  chassis.castShadow = true;
  pod.add(chassis);

  const cargoGeo = new THREE.BoxGeometry(0.22, 0.19, 0.22);
  const cargoMat = new THREE.MeshStandardMaterial({ color: 0xfaf9f4, roughness: 0.55 });
  const cargo = new THREE.Mesh(cargoGeo, cargoMat);
  cargo.position.set(0, 0.21, -0.06);
  cargo.castShadow = true;
  pod.add(cargo);

  const bandGeo = new THREE.BoxGeometry(0.235, 0.055, 0.235);
  const bandMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: 0.35,
    roughness: 0.35,
  });
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.position.set(0, 0.23, -0.06);
  pod.add(band);

  const headGeo = new THREE.SphereGeometry(0.055, 10, 10);
  const headMat = new THREE.MeshBasicMaterial({ color: 0xfff5d6 });
  const headlamp = new THREE.Mesh(headGeo, headMat);
  headlamp.position.set(0, 0.14, 0.22);
  pod.add(headlamp);

  const haloGeo = new THREE.RingGeometry(0.2, 0.32, 24);
  const haloMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.48,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const halo = new THREE.Mesh(haloGeo, haloMat);
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = -0.01;
  pod.add(halo);

  trackGeo.push(chassisGeo, cargoGeo, bandGeo, headGeo, haloGeo);
  trackMat.push(chassisMat, cargoMat, bandMat, headMat, haloMat);

  return { pod, bandMat, haloMat };
}

function DioramaSvgFallback({
  scenario,
  selectedStoreId,
  onSelectStore,
}: {
  scenario: DioramaScenario;
  selectedStoreId: string;
  onSelectStore: (id: string) => void;
}) {
  const isMonsoon = scenario === "monsoon";
  const isStockout = scenario === "stockout";
  const meta = SCENARIO_META[scenario];
  const activeStore = STORES.find((s) => s.id === selectedStoreId) ?? STORES[0];

  const toSvg = (x: number, z: number): [number, number] => [
    300 + x * 48 + z * 18,
    240 + z * 42 - x * 12,
  ];

  const [ds1x, ds1y] = toSvg(STORES[0].x, STORES[0].z);
  const [ds2x, ds2y] = toSvg(STORES[1].x, STORES[1].z);
  const [ds3x, ds3y] = toSvg(STORES[2].x, STORES[2].z);
  const [custx, custy] = toSvg(CUSTOMER_POS.x, CUSTOMER_POS.z);

  return (
    <div className={styles.dioramaFallback} aria-label="Interactive Bengaluru logistics network diagram">
      <svg viewBox="0 0 600 460" className={styles.dioramaFallbackSvg} role="img" aria-label="SE Bengaluru isometric logistics diorama">
        <defs>
          <linearGradient id="slabGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={isMonsoon ? "#dfecec" : "#f4f5ee"} />
            <stop offset="100%" stopColor={isMonsoon ? "#c7dbdd" : "#e1e8e2"} />
          </linearGradient>
        </defs>

        {/* Ground shadow */}
        <ellipse cx="300" cy="304" rx="248" ry="122" fill="#192c26" fillOpacity="0.1" />

        {/* Extruded isometric slab */}
        <polygon points="62,256 300,378 538,256 538,280 300,404 62,280" fill="#c7d3cb" />
        <polygon points="62,256 300,132 538,256 300,378" fill="url(#slabGrad)" stroke="#ffffff" strokeWidth="2" />

        {/* Lake patch */}
        <ellipse cx="426" cy="222" rx="48" ry="24" fill={isMonsoon ? "#3a737d" : "#56959c"} fillOpacity="0.88" />
        {/* Green parks */}
        <ellipse cx="192" cy="272" rx="34" ry="16" fill="#c3d9c3" />
        <ellipse cx="305" cy="196" rx="28" ry="13" fill="#c8dec8" />

        {/* Standby mesh routes */}
        <path
          d={`M${ds1x} ${ds1y} Q${(ds1x + ds3x) / 2} ${(ds1y + ds3y) / 2 - 42} ${ds3x} ${ds3y}`}
          fill="none"
          stroke="#477d85"
          strokeOpacity="0.35"
          strokeWidth="2"
          strokeDasharray="5 6"
        />

        {/* Direct route */}
        <path
          d={`M${ds1x} ${ds1y} Q${(ds1x + custx) / 2} ${(ds1y + custy) / 2 - 78} ${custx} ${custy}`}
          fill="none"
          stroke={isStockout ? "#bf6852" : isMonsoon ? "#477d85" : "#e5ad48"}
          strokeOpacity={isStockout ? 0.55 : 0.95}
          strokeWidth={isStockout ? 2.5 : 4.5}
          strokeDasharray={isStockout ? "7 7" : undefined}
          strokeLinecap="round"
        />

        {/* Failover route */}
        {isStockout ? (
          <path
            d={`M${ds1x} ${ds1y} Q${(ds1x + ds2x) / 2} ${(ds1y + ds2y) / 2 - 36} ${ds2x} ${ds2y} Q${(ds2x + custx) / 2 + 12} ${(ds2y + custy) / 2 - 76} ${custx} ${custy}`}
            fill="none"
            stroke="#439784"
            strokeWidth="4.5"
            strokeLinecap="round"
          />
        ) : null}

        {/* Architectural blocks */}
        {[
          [220, 210, 22, 34],
          [258, 226, 20, 26],
          [340, 240, 24, 38],
          [372, 266, 22, 28],
          [282, 294, 20, 30],
        ].map(([bx, by, bw, bh], i) => (
          <g key={i}>
            <rect x={bx} y={by - bh} width={bw} height={bh} rx="3" fill={i % 2 === 0 ? "#ffffff" : "#dce4de"} stroke="#becbc3" strokeWidth="1" />
            <rect x={bx} y={by - bh} width={bw} height="5" rx="2" fill="#c9d5ce" />
          </g>
        ))}

        {/* Store pins */}
        {STORES.map((store) => {
          const [sx, sy] = toSvg(store.x, store.z);
          const selected = store.id === selectedStoreId;
          const color =
            store.id === "ds-1"
              ? isStockout
                ? "#bf6852"
                : "#e5ad48"
              : store.id === "ds-2" && isStockout
                ? "#439784"
                : "#202d29";
          return (
            <g
              key={store.id}
              onClick={() => onSelectStore(store.id)}
              style={{ cursor: "pointer" }}
            >
              <circle cx={sx} cy={sy} r={selected ? 18 : 13} fill={color} fillOpacity="0.18" />
              <circle cx={sx} cy={sy} r={selected ? 10 : 8} fill={color} stroke="#ffffff" strokeWidth="2.5" />
              <text x={sx} y={sy + 23} fontSize="10" fontWeight="700" textAnchor="middle" fill="#192c26">
                {store.code}
              </text>
            </g>
          );
        })}

        {/* Customer node */}
        <circle cx={custx} cy={custy} r="10" fill="#202d29" stroke="#ffffff" strokeWidth="2.5" />
        <circle cx={custx} cy={custy} r="3.5" fill="#e5ad48" />
      </svg>

      {/* Static glassmorphic summary chips */}
      <div className={styles.dioramaPinFallbackTop}>
        <MapPin size={13} aria-hidden="true" />
        <span>
          <b>Customer destination</b>
          <small>{meta.customerSub}</small>
        </span>
      </div>
      <div className={styles.dioramaPinFallbackBottom}>
        <Store size={14} aria-hidden="true" />
        <span>
          <b>
            {activeStore.code} {activeStore.name}
          </b>
          <small>{isStockout && activeStore.id === "ds-1" ? "Stock-out · Rerouting" : activeStore.loadText}</small>
        </span>
      </div>
    </div>
  );
}

export function HeroCityDiorama3D() {
  const reduced = Boolean(useReducedMotion());
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);

  const [scenario, setScenario] = useState<DioramaScenario>("normal");
  const [selectedStoreId, setSelectedStoreId] = useState<string>("ds-1");
  const [webglReady, setWebglReady] = useState(true);
  const [hoveredStoreId, setHoveredStoreId] = useState<string | null>(null);

  const scenarioRef = useRef<DioramaScenario>("normal");
  const selectedStoreRef = useRef<string>("ds-1");
  const hoveredStoreRef = useRef<string | null>(null);

  const pinStoreRef = useRef<HTMLDivElement>(null);
  const pinRiderRef = useRef<HTMLDivElement>(null);
  const pinCustomerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scenarioRef.current = scenario;
  }, [scenario]);

  useEffect(() => {
    selectedStoreRef.current = selectedStoreId;
  }, [selectedStoreId]);

  useEffect(() => {
    hoveredStoreRef.current = hoveredStoreId;
  }, [hoveredStoreId]);

  const activeStore =
    STORES.find((s) => s.id === (hoveredStoreId ?? selectedStoreId)) ?? STORES[0];
  const meta = SCENARIO_META[scenario];

  const handleSelectScenario = useCallback((next: DioramaScenario) => {
    setScenario(next);
  }, []);

  useEffect(() => {
    if (reduced) return;
    const host = canvasHostRef.current;
    const container = containerRef.current;
    if (!host || !container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglReady(false);
      return;
    }

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textures: THREE.Texture[] = [];

    const trackG = <T extends THREE.BufferGeometry>(g: T): T => {
      geometries.push(g);
      return g;
    };
    const trackM = <T extends THREE.Material>(m: T): T => {
      materials.push(m);
      return m;
    };
    const trackT = <T extends THREE.Texture>(t: T): T => {
      textures.push(t);
      return t;
    };

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.07;

    const canvas = renderer.domElement;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.touchAction = "pan-y";
    host.appendChild(canvas);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglReady(false);
    };
    canvas.addEventListener("webglcontextlost", onContextLost);

    const scene = new THREE.Scene();

    const width = Math.max(host.clientWidth, 320);
    const height = Math.max(host.clientHeight, 300);
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.5, 100);
    const computeCameraDist = (aspect: number) => {
      const tanHalfV = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
      const tanHalfH = tanHalfV * Math.max(aspect, 0.72);
      // Fit full rotated slab diagonal (radius ~7.08) with generous edge breathing room
      const distW = 6.95 / Math.sin(Math.atan(tanHalfH * 0.9));
      // Keep top arc peaks + beacons clear of status chip and scenario switcher
      const distH = 5.35 / Math.sin(Math.atan(tanHalfV * 0.85));
      return Math.max(distW, distH, 23.6);
    };
    let baseDist = computeCameraDist(width / height);
    const baseYaw = Math.PI * 0.21;
    const basePitch = 0.62;
    const lookTarget = new THREE.Vector3(0, 0.32, 0.05);

    renderer.setSize(width, height, false);

    // Lights (Daylight architectural studio)
    const hemiLight = new THREE.HemisphereLight(0xf6faf7, 0xbfd1c6, 0.95);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff6e7, 1.52);
    keyLight.position.set(-7.5, 13.5, 8.5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.camera.near = 3;
    keyLight.shadow.camera.far = 36;
    const d = 8.4;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.00045;
    keyLight.shadow.normalBias = 0.03;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x9bd0c2, 0.58);
    rimLight.position.set(9.5, 6.2, -9.0);
    scene.add(rimLight);

    const ds1Point = new THREE.PointLight(0xe5ad48, 0.85, 8.5);
    ds1Point.position.set(STORES[0].x, 1.45, STORES[0].z);
    scene.add(ds1Point);

    const world = new THREE.Group();
    scene.add(world);

    // Soft floating drop shadow plane underneath slab
    const shadowTex = trackT(createDropShadowTexture());
    const shadowGeo = trackG(new THREE.PlaneGeometry(14.8, 12.6));
    const shadowMat = trackM(
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })
    );
    const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = -0.96;
    world.add(shadowPlane);

    // Diorama Slab — rounded architectural maquette plinth
    const slabShape = createRoundedRectShape(10.8, 8.8, 1.0);
    const slabGeo = trackG(
      new THREE.ExtrudeGeometry(slabShape, {
        depth: 0.44,
        bevelEnabled: true,
        bevelThickness: 0.08,
        bevelSize: 0.08,
        bevelSegments: 4,
      })
    );
    slabGeo.rotateX(Math.PI / 2);

    const slabBaseMat = trackM(
      new THREE.MeshStandardMaterial({ color: 0xd0dcd5, roughness: 0.82, metalness: 0.03 })
    );
    const slab = new THREE.Mesh(slabGeo, slabBaseMat);
    slab.position.y = -0.08;
    slab.receiveShadow = true;
    slab.castShadow = true;
    world.add(slab);

    // Forest rim skirt underneath
    const skirtShape = createRoundedRectShape(10.55, 8.55, 0.96);
    const skirtGeo = trackG(
      new THREE.ExtrudeGeometry(skirtShape, {
        depth: 0.14,
        bevelEnabled: true,
        bevelThickness: 0.03,
        bevelSize: 0.03,
        bevelSegments: 2,
      })
    );
    skirtGeo.rotateX(Math.PI / 2);
    const skirtMat = trackM(new THREE.MeshStandardMaterial({ color: 0x202d29, roughness: 0.72 }));
    const skirt = new THREE.Mesh(skirtGeo, skirtMat);
    skirt.position.y = -0.62;
    world.add(skirt);

    // Top deck plate with crisp architectural grid texture
    const gridTex = trackT(createGridTexture());
    const deckShape = createRoundedRectShape(10.45, 8.45, 0.88);
    const deckGeo = trackG(new THREE.ShapeGeometry(deckShape, 24));
    deckGeo.rotateX(-Math.PI / 2);
    const deckMat = trackM(
      new THREE.MeshStandardMaterial({
        map: gridTex,
        color: 0xf4f5ef,
        roughness: 0.86,
        metalness: 0.02,
      })
    );
    const deck = new THREE.Mesh(deckGeo, deckMat);
    deck.position.y = 0.005;
    deck.receiveShadow = true;
    world.add(deck);

    // Arterial road ribbons
    const roadMat = trackM(
      new THREE.MeshStandardMaterial({ color: 0xfdfcf8, roughness: 0.78 })
    );
    const roadEdgeMat = trackM(
      new THREE.MeshStandardMaterial({ color: 0xdce4de, roughness: 0.88 })
    );
    const addRoad = (w: number, len: number, x: number, z: number, rotY: number) => {
      const baseG = trackG(new THREE.BoxGeometry(w + 0.12, 0.012, len));
      const baseM = new THREE.Mesh(baseG, roadEdgeMat);
      baseM.position.set(x, 0.01, z);
      baseM.rotation.y = rotY;
      baseM.receiveShadow = true;
      world.add(baseM);

      const g = trackG(new THREE.BoxGeometry(w, 0.018, len));
      const m = new THREE.Mesh(g, roadMat);
      m.position.set(x, 0.014, z);
      m.rotation.y = rotY;
      m.receiveShadow = true;
      world.add(m);
    };

    addRoad(0.46, 8.3, -1.55, 0, 0.02); // Koramangala 80ft corridor
    addRoad(0.42, 8.2, 0.55, 0, -0.04); // 100ft Indiranagar-HSR axis
    addRoad(0.5, 10.2, 0, 0.65, Math.PI / 2 - 0.14); // Outer Ring Rd diagonal
    addRoad(0.36, 9.8, 0, -1.75, Math.PI / 2 + 0.09); // North-East arterial
    addRoad(0.32, 7.6, 2.75, 0.3, 0.36); // Sarjapur branch

    // Serene Ulsoor/Bellandur-inspired lake
    const lakeShape = createLakeShape();
    const lakeGeo = trackG(new THREE.ShapeGeometry(lakeShape, 32));
    lakeGeo.rotateX(-Math.PI / 2);
    const lakeMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x529299,
        roughness: 0.18,
        metalness: 0.22,
        transparent: true,
        opacity: 0.92,
      })
    );
    const lake = new THREE.Mesh(lakeGeo, lakeMat);
    lake.position.set(0.05, 0.022, 0.0);
    lake.receiveShadow = true;
    world.add(lake);

    // Animated water shimmer ripple rings
    const rippleRings: THREE.Mesh[] = [];
    const rippleGeo = trackG(new THREE.RingGeometry(0.16, 0.21, 28));
    rippleGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 3; i++) {
      const rMat = trackM(
        new THREE.MeshBasicMaterial({
          color: 0xd9f1f0,
          transparent: true,
          opacity: 0.4,
          depthWrite: false,
        })
      );
      const mesh = new THREE.Mesh(rippleGeo, rMat);
      mesh.position.set(2.9 + (i - 1) * 0.56, 0.028, 0.55 + (i % 2 === 0 ? -0.22 : 0.28));
      world.add(mesh);
      rippleRings.push(mesh);
    }

    // Green Park Patches + Stylized Low-Poly Trees
    const parkMat = trackM(new THREE.MeshStandardMaterial({ color: 0xc2d8c2, roughness: 0.92 }));
    const parkDarkMat = trackM(new THREE.MeshStandardMaterial({ color: 0xb1ccb2, roughness: 0.92 }));
    const trunkMat = trackM(new THREE.MeshStandardMaterial({ color: 0x4b5e54, roughness: 0.85 }));
    const canopyLightMat = trackM(new THREE.MeshStandardMaterial({ color: 0x739c76, roughness: 0.84 }));
    const canopyDeepMat = trackM(new THREE.MeshStandardMaterial({ color: 0x4e7c5a, roughness: 0.84 }));
    const trunkGeo = trackG(new THREE.CylinderGeometry(0.032, 0.046, 0.22, 6));
    const canopyGeo = trackG(new THREE.IcosahedronGeometry(0.18, 1));

    const addTree = (x: number, z: number, scale: number, dark: boolean) => {
      const g = new THREE.Group();
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.y = 0.11 * scale;
      trunk.scale.set(scale, scale, scale);
      trunk.castShadow = true;
      g.add(trunk);

      const canopy = new THREE.Mesh(canopyGeo, dark ? canopyDeepMat : canopyLightMat);
      canopy.position.y = 0.31 * scale;
      canopy.scale.set(scale, scale * 1.15, scale);
      canopy.castShadow = true;
      g.add(canopy);

      g.position.set(x, 0.02, z);
      world.add(g);
    };

    const parkSpecs = [
      { x: -3.25, z: -1.4, rx: 1.05, rz: 0.72, dark: false },
      { x: -0.65, z: 2.35, rx: 0.85, rz: 0.65, dark: true },
      { x: 1.55, z: -2.4, rx: 0.75, rz: 0.55, dark: false },
      { x: -4.1, z: 0.5, rx: 0.55, rz: 0.78, dark: true },
    ];
    for (const p of parkSpecs) {
      const pg = trackG(new THREE.CylinderGeometry(p.rx, p.rx, 0.032, 24));
      pg.scale(1, 1, p.rz / p.rx);
      const pm = new THREE.Mesh(pg, p.dark ? parkDarkMat : parkMat);
      pm.position.set(p.x, 0.02, p.z);
      pm.receiveShadow = true;
      world.add(pm);
    }

    const trees: Array<[number, number, number, boolean]> = [
      [-3.55, -1.6, 0.95, true],
      [-3.05, -1.15, 1.15, false],
      [-2.85, -1.65, 0.82, false],
      [-3.6, -1.1, 0.78, true],
      [-0.85, 2.25, 0.92, true],
      [-0.45, 2.55, 1.06, false],
      [-0.5, 2.08, 0.76, false],
      [1.35, -2.5, 0.9, false],
      [1.82, -2.25, 1.0, true],
      [-4.15, 0.25, 0.86, true],
      [-4.0, 0.78, 0.78, false],
      [2.15, 2.4, 0.94, false],
      [-2.15, 2.85, 0.85, true],
    ];
    for (const [tx, tz, sc, dark] of trees) addTree(tx, tz, sc, dark);

    // Procedural architectural city blocks (carefully avoiding roads, lake, parks, stores)
    const blockMats = [
      trackM(new THREE.MeshStandardMaterial({ color: 0xfaf9f3, roughness: 0.82 })),
      trackM(new THREE.MeshStandardMaterial({ color: 0xe3e8e1, roughness: 0.84 })),
      trackM(new THREE.MeshStandardMaterial({ color: 0xd0dcd4, roughness: 0.82 })),
      trackM(new THREE.MeshStandardMaterial({ color: 0xeceae0, roughness: 0.86 })),
      trackM(new THREE.MeshStandardMaterial({ color: 0xc2d4ca, roughness: 0.8 })),
    ];
    const roofCapMat = trackM(new THREE.MeshStandardMaterial({ color: 0x3a5249, roughness: 0.76 }));
    const warmTrimMat = trackM(new THREE.MeshStandardMaterial({ color: 0xe5ad48, roughness: 0.6 }));

    // Deterministic seeded PRNG so scene layout is stable on every render
    let seed = 202607;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const isClearSpot = (x: number, z: number): boolean => {
      if (Math.abs(x) > 4.45 || Math.abs(z) > 3.55) return false;
      // Avoid dark store hubs
      for (const s of STORES) {
        if (Math.hypot(x - s.x, z - s.z) < 0.88) return false;
      }
      if (Math.hypot(x - CUSTOMER_POS.x, z - CUSTOMER_POS.z) < 0.72) return false;
      if (Math.hypot(x - DROP_TWO_POS.x, z - DROP_TWO_POS.z) < 0.68) return false;
      // Avoid main roads
      if (Math.abs(x + 1.55) < 0.48) return false;
      if (Math.abs(x - 0.55) < 0.46) return false;
      if (Math.abs(z - 0.65) < 0.52) return false;
      if (Math.abs(z + 1.75) < 0.44) return false;
      // Avoid lake region
      if (x > 1.45 && x < 4.5 && z > -0.82 && z < 1.85) return false;
      // Avoid park ovals
      for (const p of parkSpecs) {
        const dx = (x - p.x) / (p.rx + 0.25);
        const dz = (z - p.z) / (p.rz + 0.25);
        if (dx * dx + dz * dz < 1.0) return false;
      }
      return true;
    };

    const unitBox = trackG(new THREE.BoxGeometry(1, 1, 1));
    const placedBuildings: Array<{ x: number; z: number; r: number }> = [];

    for (let attempt = 0; attempt < 240 && placedBuildings.length < 56; attempt++) {
      const bx = -4.25 + rand() * 8.5;
      const bz = -3.35 + rand() * 6.7;
      if (!isClearSpot(bx, bz)) continue;
      const w = 0.34 + rand() * 0.44;
      const dp = 0.34 + rand() * 0.42;
      const rad = Math.max(w, dp) * 0.64;
      if (placedBuildings.some((b) => Math.hypot(bx - b.x, bz - b.z) < b.r + rad + 0.08)) {
        continue;
      }
      placedBuildings.push({ x: bx, z: bz, r: rad });

      // Taller sleek towers on east tech corridor / center, lower residential elsewhere
      const districtBoost = bx > 0.8 ? 1.25 : bz < -0.5 ? 1.05 : 0.78;
      const h = (0.24 + Math.pow(rand(), 1.65) * 1.15) * districtBoost;
      const mat = blockMats[Math.floor(rand() * blockMats.length)];
      const mesh = new THREE.Mesh(unitBox, mat);
      mesh.scale.set(w, h, dp);
      mesh.position.set(bx, h / 2 + 0.02, bz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      world.add(mesh);

      // Subtle architectural roof cap / stepped penthouse on taller buildings
      if (h > 0.58) {
        const cap = new THREE.Mesh(unitBox, rand() > 0.86 ? warmTrimMat : roofCapMat);
        cap.scale.set(w * 0.82, 0.045, dp * 0.82);
        cap.position.set(bx, h + 0.042, bz);
        world.add(cap);
      }
      if (h > 0.92 && rand() > 0.42) {
        const top = new THREE.Mesh(unitBox, blockMats[0]);
        top.scale.set(w * 0.54, 0.22, dp * 0.54);
        top.position.set(bx + (rand() - 0.5) * 0.08, h + 0.14, bz + (rand() - 0.5) * 0.08);
        top.castShadow = true;
        world.add(top);
      }
    }

    // Store hub beacons (DS-1 .. DS-5)
    interface HubVisual {
      spec: StoreSpec;
      group: THREE.Group;
      orb: THREE.Mesh;
      beaconMat: THREE.MeshStandardMaterial;
      stripMat: THREE.MeshStandardMaterial;
      ringA: THREE.Mesh;
      ringB: THREE.Mesh;
      ringAMat: THREE.MeshBasicMaterial;
      ringBMat: THREE.MeshBasicMaterial;
      hitMesh: THREE.Mesh;
      anchor: THREE.Vector3;
    }

    const hubs: HubVisual[] = [];
    const hitMeshes: THREE.Mesh[] = [];
    const baseHubGeo = trackG(new THREE.CylinderGeometry(0.42, 0.48, 0.22, 8));
    const roofHubGeo = trackG(new THREE.CylinderGeometry(0.36, 0.42, 0.09, 8));
    const stripGeo = trackG(new THREE.CylinderGeometry(0.44, 0.44, 0.04, 16));
    const stemGeo = trackG(new THREE.CylinderGeometry(0.028, 0.028, 0.56, 8));
    const orbGeo = trackG(new THREE.OctahedronGeometry(0.14, 1));
    const pulseRingGeo = trackG(new THREE.RingGeometry(0.42, 0.5, 32));
    pulseRingGeo.rotateX(-Math.PI / 2);
    const hitGeo = trackG(new THREE.CylinderGeometry(0.62, 0.62, 1.35, 12));

    const hubBaseMat = trackM(new THREE.MeshStandardMaterial({ color: 0x202d29, roughness: 0.52, metalness: 0.14 }));
    const hubRoofMat = trackM(new THREE.MeshStandardMaterial({ color: 0xfaf9f4, roughness: 0.6 }));
    const hitMat = trackM(new THREE.MeshBasicMaterial({ visible: false }));

    for (const spec of STORES) {
      const group = new THREE.Group();
      group.position.set(spec.x, 0.02, spec.z);

      const base = new THREE.Mesh(baseHubGeo, hubBaseMat);
      base.position.y = 0.11;
      base.castShadow = true;
      base.receiveShadow = true;
      group.add(base);

      const roof = new THREE.Mesh(roofHubGeo, hubRoofMat);
      roof.position.y = 0.265;
      roof.castShadow = true;
      group.add(roof);

      const initHex = spec.isPrimary ? 0xe5ad48 : 0x439784;
      const stripMat = trackM(
        new THREE.MeshStandardMaterial({
          color: initHex,
          emissive: initHex,
          emissiveIntensity: spec.isPrimary ? 0.65 : 0.38,
          roughness: 0.3,
        })
      );
      const strip = new THREE.Mesh(stripGeo, stripMat);
      strip.position.y = 0.21;
      group.add(strip);

      const stem = new THREE.Mesh(stemGeo, hubBaseMat);
      stem.position.y = 0.58;
      group.add(stem);

      const beaconMat = trackM(
        new THREE.MeshStandardMaterial({
          color: initHex,
          emissive: initHex,
          emissiveIntensity: spec.isPrimary ? 0.85 : 0.45,
          roughness: 0.25,
          metalness: 0.2,
        })
      );
      const orb = new THREE.Mesh(orbGeo, beaconMat);
      orb.position.y = 0.9;
      orb.castShadow = true;
      group.add(orb);

      const ringAMat = trackM(
        new THREE.MeshBasicMaterial({
          color: initHex,
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const ringA = new THREE.Mesh(pulseRingGeo, ringAMat);
      ringA.position.y = 0.025;
      group.add(ringA);

      const ringBMat = trackM(
        new THREE.MeshBasicMaterial({
          color: initHex,
          transparent: true,
          opacity: 0.45,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const ringB = new THREE.Mesh(pulseRingGeo, ringBMat);
      ringB.position.y = 0.025;
      group.add(ringB);

      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.position.y = 0.55;
      hitMesh.userData.storeId = spec.id;
      group.add(hitMesh);
      hitMeshes.push(hitMesh);

      world.add(group);
      hubs.push({
        spec,
        group,
        orb,
        beaconMat,
        stripMat,
        ringA,
        ringB,
        ringAMat,
        ringBMat,
        hitMesh,
        anchor: new THREE.Vector3(spec.x, 1.38, spec.z),
      });
    }

    // Customer Destination marker
    const custGroup = new THREE.Group();
    custGroup.position.set(CUSTOMER_POS.x, 0.02, CUSTOMER_POS.z);
    const custBaseG = trackG(new THREE.CylinderGeometry(0.28, 0.34, 0.26, 6));
    const custBase = new THREE.Mesh(custBaseG, hubBaseMat);
    custBase.position.y = 0.13;
    custBase.castShadow = true;
    custGroup.add(custBase);

    const custPinStemG = trackG(new THREE.CylinderGeometry(0.025, 0.025, 0.52, 8));
    const custPinStem = new THREE.Mesh(custPinStemG, hubBaseMat);
    custPinStem.position.y = 0.48;
    custGroup.add(custPinStem);

    const custGemG = trackG(new THREE.SphereGeometry(0.145, 16, 16));
    const custGemM = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x192c26,
        emissive: 0x439784,
        emissiveIntensity: 0.32,
        roughness: 0.28,
      })
    );
    const custGem = new THREE.Mesh(custGemG, custGemM);
    custGem.position.y = 0.78;
    custGem.castShadow = true;
    custGroup.add(custGem);

    const custRingM = trackM(
      new THREE.MeshBasicMaterial({
        color: 0x202d29,
        transparent: true,
        opacity: 0.36,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const custRing = new THREE.Mesh(pulseRingGeo, custRingM);
    custRing.position.y = 0.026;
    custRing.scale.setScalar(0.8);
    custGroup.add(custRing);
    world.add(custGroup);

    // Secondary drop pin
    const drop2 = new THREE.Mesh(
      trackG(new THREE.CylinderGeometry(0.16, 0.2, 0.24, 10)),
      trackM(new THREE.MeshStandardMaterial({ color: 0x477d85, roughness: 0.5 }))
    );
    drop2.position.set(DROP_TWO_POS.x, 0.14, DROP_TWO_POS.z);
    drop2.castShadow = true;
    world.add(drop2);

    // Helper to build parabolic 3D arc
    const makeCurve = (from: THREE.Vector3, to: THREE.Vector3, heightBoost: number) => {
      const mid = new THREE.Vector3().lerpVectors(from, to, 0.5);
      mid.y = Math.max(from.y, to.y) + heightBoost;
      return new THREE.QuadraticBezierCurve3(from.clone(), mid, to.clone());
    };

    const ds1Pos = new THREE.Vector3(STORES[0].x, 0.42, STORES[0].z);
    const ds2Pos = new THREE.Vector3(STORES[1].x, 0.42, STORES[1].z);
    const ds3Pos = new THREE.Vector3(STORES[2].x, 0.42, STORES[2].z);
    const ds4Pos = new THREE.Vector3(STORES[3].x, 0.42, STORES[3].z);
    const ds5Pos = new THREE.Vector3(STORES[4].x, 0.42, STORES[4].z);
    const custTarget = new THREE.Vector3(CUSTOMER_POS.x, 0.42, CUSTOMER_POS.z);

    // Subtle standby network mesh arcs (dashed lines)
    const standbyMat = trackM(
      new THREE.LineDashedMaterial({
        color: 0x477d85,
        dashSize: 0.18,
        gapSize: 0.14,
        transparent: true,
        opacity: 0.36,
      })
    );
    const standbyPairs: Array<[THREE.Vector3, THREE.Vector3, number]> = [
      [ds1Pos, ds3Pos, 1.1],
      [ds1Pos, ds4Pos, 0.95],
      [ds2Pos, ds5Pos, 1.15],
      [ds3Pos, ds5Pos, 1.4],
      [ds2Pos, ds4Pos, 1.2],
    ];
    for (const [a, b, h] of standbyPairs) {
      const pts = makeCurve(a, b, h).getPoints(36);
      const lg = trackG(new THREE.BufferGeometry().setFromPoints(pts));
      const line = new THREE.Line(lg, standbyMat);
      line.computeLineDistances();
      world.add(line);
    }

    // Primary hero arc: DS-1 -> Customer
    const primaryCurve = makeCurve(ds1Pos, custTarget, 2.05);
    const primaryArcGeo = trackG(new THREE.TubeGeometry(primaryCurve, 56, 0.052, 10, false));
    const primaryArcMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0xe5ad48,
        emissive: 0xe5ad48,
        emissiveIntensity: 0.45,
        transparent: true,
        opacity: 0.94,
        roughness: 0.3,
      })
    );
    const primaryArc = new THREE.Mesh(primaryArcGeo, primaryArcMat);
    world.add(primaryArc);

    // Blocked dashed indicator when DS-1 is in stock-out
    const blockedLineGeo = trackG(new THREE.BufferGeometry().setFromPoints(primaryCurve.getPoints(44)));
    const blockedLineMat = trackM(
      new THREE.LineDashedMaterial({
        color: 0xbf6852,
        dashSize: 0.2,
        gapSize: 0.18,
        transparent: true,
        opacity: 0,
      })
    );
    const blockedLine = new THREE.Line(blockedLineGeo, blockedLineMat);
    blockedLine.computeLineDistances();
    world.add(blockedLine);

    // Failover relay arc: DS-1 -> DS-2
    const relayCurve = makeCurve(ds1Pos, ds2Pos, 1.28);
    const relayArcGeo = trackG(new THREE.TubeGeometry(relayCurve, 44, 0.044, 10, false));
    const relayArcMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x439784,
        emissive: 0x439784,
        emissiveIntensity: 0.6,
        transparent: true,
        opacity: 0,
        roughness: 0.28,
      })
    );
    const relayArc = new THREE.Mesh(relayArcGeo, relayArcMat);
    world.add(relayArc);

    // Failover rescue arc: DS-2 -> Customer
    const rescueCurve = makeCurve(ds2Pos, custTarget, 2.35);
    const rescueArcGeo = trackG(new THREE.TubeGeometry(rescueCurve, 56, 0.06, 10, false));
    const rescueArcMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x439784,
        emissive: 0x439784,
        emissiveIntensity: 0.68,
        transparent: true,
        opacity: 0,
        roughness: 0.22,
      })
    );
    const rescueArc = new THREE.Mesh(rescueArcGeo, rescueArcMat);
    world.add(rescueArc);

    // Secondary ambient arc: DS-3 -> DS-4 via North drop
    const secCurve = makeCurve(ds3Pos, new THREE.Vector3(DROP_TWO_POS.x, 0.35, DROP_TWO_POS.z), 1.25);
    const secArcGeo = trackG(new THREE.TubeGeometry(secCurve, 38, 0.032, 8, false));
    const secArcMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x477d85,
        emissive: 0x477d85,
        emissiveIntensity: 0.28,
        transparent: true,
        opacity: 0.66,
        roughness: 0.4,
      })
    );
    world.add(new THREE.Mesh(secArcGeo, secArcMat));

    // EV delivery pods + trailing glow beads
    const heroPodParts = buildScooterPod(0xe5ad48, geometries, materials);
    world.add(heroPodParts.pod);

    const trailGeo = trackG(new THREE.SphereGeometry(0.065, 10, 10));
    const heroTrails: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
    for (let i = 0; i < 4; i++) {
      const mat = trackM(
        new THREE.MeshBasicMaterial({
          color: 0xe5ad48,
          transparent: true,
          opacity: 0.65 - i * 0.14,
          depthWrite: false,
        })
      );
      const mesh = new THREE.Mesh(trailGeo, mat);
      mesh.scale.setScalar(1 - i * 0.17);
      world.add(mesh);
      heroTrails.push({ mesh, mat });
    }

    const secPodParts = buildScooterPod(0x477d85, geometries, materials);
    secPodParts.pod.scale.setScalar(0.8);
    world.add(secPodParts.pod);

    // Monsoon rain streaks (sleek slanted LineSegments)
    const rainCount = 240;
    const rainPositions = new Float32Array(rainCount * 6);
    const rainSeeds: Array<{ x: number; y: number; z: number; speed: number; len: number }> = [];
    for (let i = 0; i < rainCount; i++) {
      const x = (rand() - 0.5) * 11.4;
      const y = 0.5 + rand() * 5.8;
      const z = (rand() - 0.5) * 9.6;
      const speed = 4.6 + rand() * 2.8;
      const len = 0.34 + rand() * 0.28;
      rainSeeds.push({ x, y, z, speed, len });
    }
    const rainGeo = trackG(new THREE.BufferGeometry());
    rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPositions, 3));
    const rainMat = trackM(
      new THREE.LineBasicMaterial({
        color: 0x4b8792,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      })
    );
    const rainLines = new THREE.LineSegments(rainGeo, rainMat);
    world.add(rainLines);

    // Pointer interaction: orbit + subtle mouse parallax + raycast click/hover
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(99, 99);
    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let movedDist = 0;
    let targetYawOffset = 0;
    let targetPitchOffset = 0;
    let currentYawOffset = 0;
    let currentPitchOffset = 0;
    let parallaxX = 0;
    let parallaxY = 0;

    const updateNdc = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    };

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      movedDist = 0;
      canvas.style.cursor = "grabbing";
    };

    const onPointerMove = (e: PointerEvent) => {
      updateNdc(e.clientX, e.clientY);
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        parallaxX = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
        parallaxY = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
      }

      if (dragging) {
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        movedDist += Math.hypot(dx, dy);
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        targetYawOffset = THREE.MathUtils.clamp(targetYawOffset - dx * 0.0065, -0.55, 0.55);
        targetPitchOffset = THREE.MathUtils.clamp(targetPitchOffset + dy * 0.0045, -0.18, 0.22);
      } else {
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(hitMeshes, false);
        const nextHover = hits.length > 0 ? String(hits[0].object.userData.storeId) : null;
        if (nextHover !== hoveredStoreRef.current) {
          setHoveredStoreId(nextHover);
        }
        canvas.style.cursor = nextHover ? "pointer" : "grab";
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      canvas.style.cursor = hoveredStoreRef.current ? "pointer" : "grab";
      if (movedDist < 6) {
        updateNdc(e.clientX, e.clientY);
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(hitMeshes, false);
        if (hits.length > 0) {
          const id = String(hits[0].object.userData.storeId);
          setSelectedStoreId(id);
        }
      }
    };

    const onPointerLeave = () => {
      dragging = false;
      parallaxX = 0;
      parallaxY = 0;
      if (hoveredStoreRef.current) setHoveredStoreId(null);
      canvas.style.cursor = "grab";
    };

    canvas.style.cursor = "grab";
    canvas.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointerleave", onPointerLeave);

    // ResizeObserver for razor-sharp rendering at all breakpoints
    let viewW = width;
    let viewH = height;
    const ro = new ResizeObserver(() => {
      if (!host || !renderer) return;
      const w = Math.max(host.clientWidth, 260);
      const h = Math.max(host.clientHeight, 260);
      viewW = w;
      viewH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      baseDist = computeCameraDist(w / h);
      renderer.setSize(w, h, false);
    });
    ro.observe(host);

    // Pause loop when hidden or scrolled off-screen
    let isVisible = true;
    let isTabActive = !document.hidden;
    const io = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.05 }
    );
    io.observe(container);

    const onVisChange = () => {
      isTabActive = !document.hidden;
    };
    document.addEventListener("visibilitychange", onVisChange);

    // Reusable scratch vectors & colors (zero GC churn per frame!)
    const tmpPos = new THREE.Vector3();
    const tmpTan = new THREE.Vector3();
    const tmpProj = new THREE.Vector3();
    const colNormalSky = new THREE.Color(0xf6faf7);
    const colMonsoonSky = new THREE.Color(0xcce4e6);
    const colNormalGround = new THREE.Color(0xbfd1c6);
    const colMonsoonGround = new THREE.Color(0x88a9ae);
    const colNormalKey = new THREE.Color(0xfff6e7);
    const colMonsoonKey = new THREE.Color(0xd2e6e8);
    const colAmber = new THREE.Color(0xe5ad48);
    const colTeal = new THREE.Color(0x439784);
    const colAlarm = new THREE.Color(0xbf6852);
    const colForest = new THREE.Color(0x202d29);
    const colLakeDay = new THREE.Color(0x529299);
    const colLakeRain = new THREE.Color(0x3a6f78);

    interface PinBox {
      el: HTMLDivElement;
      x: number;
      y: number;
      w: number;
      h: number;
      priority: number; // 0 = fixed landmark, 1 = moving rider
    }
    const pinSmooth: Record<string, { x: number; y: number; init: boolean }> = {
      store: { x: 0, y: 0, init: false },
      customer: { x: 0, y: 0, init: false },
      rider: { x: 0, y: 0, init: false },
    };

    const projectAnchor = (
      worldPt: THREE.Vector3,
      w: number,
      h: number,
      offsetX: number,
      offsetY: number,
      alignY: "above" | "below"
    ) => {
      tmpProj.copy(worldPt).project(camera);
      const sx = (tmpProj.x * 0.5 + 0.5) * viewW;
      const sy = (-tmpProj.y * 0.5 + 0.5) * viewH;
      const top = alignY === "above" ? sy + offsetY - h : sy + offsetY;
      return {
        x: sx + offsetX - w * 0.5,
        y: top,
        visible: tmpProj.z < 1,
      };
    };

    const clampBox = (b: PinBox) => {
      const marginX = 14;
      const topSafe = 52;
      const bottomSafe = 68;
      const maxX = Math.max(marginX, viewW - marginX - b.w);
      const maxY = Math.max(topSafe, viewH - bottomSafe - b.h);
      b.x = THREE.MathUtils.clamp(b.x, marginX, maxX);
      b.y = THREE.MathUtils.clamp(b.y, topSafe, maxY);
    };

    const resolvePinCollisions = (boxes: PinBox[]) => {
      const gapX = 12;
      const gapY = 10;
      for (const b of boxes) clampBox(b);

      for (let iter = 0; iter < 6; iter++) {
        let moved = false;
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i];
            const b = boxes[j];
            const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gapX;
            const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gapY;
            if (overlapX > 0 && overlapY > 0) {
              moved = true;
              const aCenterX = a.x + a.w * 0.5;
              const bCenterX = b.x + b.w * 0.5;
              const aCenterY = a.y + a.h * 0.5;
              const bCenterY = b.y + b.h * 0.5;
              const pushX = bCenterX >= aCenterX ? 1 : -1;
              const pushY = bCenterY >= aCenterY ? 1 : -1;

              // Prefer moving lower-priority pin (moving rider) out of fixed landmarks' way
              const weightA = a.priority === b.priority ? 0.5 : a.priority > b.priority ? 0.9 : 0.1;
              const weightB = 1 - weightA;

              const aAtTop = a.y <= 53;
              const bAtBottom = b.y >= viewH - 68 - b.h - 1;
              const canSeparateY = !(
                (b.priority > a.priority && bAtBottom && aAtTop) ||
                (b.priority >= a.priority && bAtBottom)
              );

              if (canSeparateY && overlapY <= overlapX * 1.35) {
                // Separate vertically cleanly (push rider down below landmark when room exists)
                const dir = b.priority > a.priority ? 1 : a.priority > b.priority ? -1 : pushY;
                a.y -= dir * overlapY * weightA;
                b.y += dir * overlapY * weightB;
              } else {
                a.x -= pushX * overlapX * weightA;
                b.x += pushX * overlapX * weightB;
              }
              clampBox(a);
              clampBox(b);
            }
          }
        }
        if (!moved) break;
      }
    };

    let rafId = 0;
    let lastTs = performance.now();
    let elapsed = 0;
    let heroT = 0.22;
    let secT = 0.55;
    let rainBlend = 0;
    let stockoutBlend = 0;

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      if (!isVisible || !isTabActive || !renderer) {
        lastTs = now;
        return;
      }
      const dt = Math.min((now - lastTs) / 1000, 0.05);
      lastTs = now;
      elapsed += dt;

      const mode = scenarioRef.current;
      const isMonsoon = mode === "monsoon";
      const isStockout = mode === "stockout";

      rainBlend = THREE.MathUtils.lerp(rainBlend, isMonsoon ? 1 : 0, dt * 3.8);
      stockoutBlend = THREE.MathUtils.lerp(stockoutBlend, isStockout ? 1 : 0, dt * 4.2);

      // Gentle idle sway + mouse parallax + clamped orbit
      const idleYaw = Math.sin(elapsed * 0.36) * 0.045;
      const idlePitch = Math.sin(elapsed * 0.27) * 0.018;
      currentYawOffset = THREE.MathUtils.lerp(currentYawOffset, targetYawOffset, dt * 5.2);
      currentPitchOffset = THREE.MathUtils.lerp(currentPitchOffset, targetPitchOffset, dt * 5.2);

      const yaw = baseYaw + currentYawOffset + idleYaw + parallaxX * 0.055;
      const pitch = THREE.MathUtils.clamp(
        basePitch + currentPitchOffset + idlePitch + parallaxY * 0.032,
        0.4,
        0.92
      );
      camera.position.set(
        Math.sin(yaw) * Math.cos(pitch) * baseDist,
        Math.sin(pitch) * baseDist,
        Math.cos(yaw) * Math.cos(pitch) * baseDist
      );
      camera.lookAt(lookTarget);

      // Dynamic lighting shifts for Monsoon / Stock-out
      hemiLight.color.lerpColors(colNormalSky, colMonsoonSky, rainBlend);
      hemiLight.groundColor.lerpColors(colNormalGround, colMonsoonGround, rainBlend);
      keyLight.color.lerpColors(colNormalKey, colMonsoonKey, rainBlend);
      keyLight.intensity = THREE.MathUtils.lerp(1.52, 1.05, rainBlend);
      lakeMat.color.lerpColors(colLakeDay, colLakeRain, rainBlend);

      const alarmPulse = 0.72 + Math.sin(elapsed * 5.2) * 0.35;
      ds1Point.color.lerpColors(colAmber, colAlarm, stockoutBlend);
      ds1Point.intensity = THREE.MathUtils.lerp(0.85, 2.2 * alarmPulse, stockoutBlend);

      // Arc transitions
      primaryArcMat.opacity = THREE.MathUtils.lerp(0.94, 0.08, stockoutBlend);
      primaryArc.visible = primaryArcMat.opacity > 0.03;
      primaryArcMat.color.lerpColors(colAmber, colTeal, rainBlend * 0.65);
      primaryArcMat.emissive.copy(primaryArcMat.color);

      blockedLineMat.opacity = stockoutBlend * 0.72;
      relayArcMat.opacity = stockoutBlend * (0.78 + Math.sin(elapsed * 4) * 0.16);
      rescueArcMat.opacity = stockoutBlend * 0.96;

      // EV pods moving smoothly along curves
      const heroSpeed = isStockout ? 0.32 : isMonsoon ? 0.19 : 0.25;
      heroT = (heroT + dt * heroSpeed) % 1;
      const activeHeroCurve = isStockout ? rescueCurve : primaryCurve;
      activeHeroCurve.getPointAt(heroT, tmpPos);
      activeHeroCurve.getTangentAt(heroT, tmpTan);
      heroPodParts.pod.position.copy(tmpPos);
      heroPodParts.pod.lookAt(tmpPos.x + tmpTan.x, tmpPos.y + tmpTan.y, tmpPos.z + tmpTan.z);

      const podAccent = isStockout ? colTeal : isMonsoon ? colTeal : colAmber;
      heroPodParts.bandMat.color.lerp(podAccent, dt * 6);
      heroPodParts.bandMat.emissive.copy(heroPodParts.bandMat.color);
      heroPodParts.haloMat.color.copy(heroPodParts.bandMat.color);

      for (let i = 0; i < heroTrails.length; i++) {
        const tt = (heroT - (i + 1) * 0.036 + 1) % 1;
        activeHeroCurve.getPointAt(tt, tmpPos);
        heroTrails[i].mesh.position.copy(tmpPos);
        heroTrails[i].mat.color.copy(heroPodParts.bandMat.color);
      }

      secT = (secT + dt * (isMonsoon ? 0.16 : 0.21)) % 1;
      secCurve.getPointAt(secT, tmpPos);
      secCurve.getTangentAt(secT, tmpTan);
      secPodParts.pod.position.copy(tmpPos);
      secPodParts.pod.lookAt(tmpPos.x + tmpTan.x, tmpPos.y + tmpTan.y, tmpPos.z + tmpTan.z);

      // Animate hub pulsing rings & selection lift
      const focusId = hoveredStoreRef.current ?? selectedStoreRef.current;
      hubs.forEach((h, i) => {
        const isDs1 = h.spec.id === "ds-1";
        const isDs2 = h.spec.id === "ds-2";
        const isFocused = h.spec.id === focusId;

        const targetScale = isFocused ? 1.12 : 1.0;
        h.group.scale.setScalar(THREE.MathUtils.lerp(h.group.scale.x, targetScale, dt * 8));

        const targetCol = isDs1
          ? isStockout
            ? colAlarm
            : colAmber
          : isDs2 && isStockout
            ? colTeal
            : isFocused
              ? colAmber
              : colTeal;
        h.beaconMat.color.lerp(targetCol, dt * 6);
        h.beaconMat.emissive.copy(h.beaconMat.color);
        h.stripMat.color.copy(h.beaconMat.color);
        h.stripMat.emissive.copy(h.beaconMat.color);
        h.ringAMat.color.copy(h.beaconMat.color);
        h.ringBMat.color.copy(h.beaconMat.color);

        const speed = isDs1 && isStockout ? 1.35 : 0.65;
        const pA = (elapsed * speed + i * 0.21) % 1;
        const pB = (elapsed * speed + i * 0.21 + 0.5) % 1;
        h.ringA.scale.setScalar(0.85 + pA * 1.45);
        h.ringAMat.opacity = (1 - pA) * (isDs1 && isStockout ? 0.72 : 0.42);
        h.ringB.scale.setScalar(0.85 + pB * 1.45);
        h.ringBMat.opacity = (1 - pB) * (isDs1 && isStockout ? 0.62 : 0.34);

        h.orb.position.y = 0.9 + Math.sin(elapsed * 2.4 + i) * 0.06;
        h.orb.rotation.y += dt * 1.1;
      });

      // Customer ring subtle pulse
      const cp = (elapsed * 0.55) % 1;
      custRing.scale.setScalar(0.65 + cp * 1.1);
      custRingM.opacity = (1 - cp) * 0.32;
      custRingM.color.lerp(isStockout ? colTeal : colForest, dt * 4);

      // Lake ripples
      rippleRings.forEach((rm, i) => {
        const rp = (elapsed * (isMonsoon ? 0.95 : 0.34) + i * 0.33) % 1;
        rm.scale.setScalar(0.5 + rp * (isMonsoon ? 2.4 : 1.55));
        (rm.material as THREE.MeshBasicMaterial).opacity =
          (1 - rp) * (isMonsoon ? 0.55 : 0.22);
      });

      // Rain particles update
      rainMat.opacity = rainBlend * 0.52;
      rainLines.visible = rainBlend > 0.02;
      if (rainLines.visible) {
        const arr = (rainGeo.attributes.position as THREE.BufferAttribute).array as Float32Array;
        for (let i = 0; i < rainCount; i++) {
          const rs = rainSeeds[i];
          rs.y -= rs.speed * dt;
          rs.x += rs.speed * 0.22 * dt;
          if (rs.y < 0.08) {
            rs.y = 6.2;
            rs.x = -5.7 + ((i * 73) % 100) * 0.114;
          }
          const idx = i * 6;
          arr[idx] = rs.x;
          arr[idx + 1] = rs.y;
          arr[idx + 2] = rs.z;
          arr[idx + 3] = rs.x - rs.len * 0.22;
          arr[idx + 4] = rs.y + rs.len;
          arr[idx + 5] = rs.z;
        }
        rainGeo.attributes.position.needsUpdate = true;
      }

      renderer.render(scene, camera);

      // Project live 3D coordinates to DOM pins with safe-edge clamp + zero-overlap AABB solver
      const activeHub = hubs.find((h) => h.spec.id === focusId) ?? hubs[0];
      const storeEl = pinStoreRef.current;
      const riderEl = pinRiderRef.current;
      const custEl = pinCustomerRef.current;
      if (storeEl && riderEl && custEl) {
        // Read all dimensions before writing transforms
        const sw = storeEl.offsetWidth || 152;
        const sh = storeEl.offsetHeight || 38;
        const rw = riderEl.offsetWidth || 156;
        const rh = riderEl.offsetHeight || 38;
        const cw = custEl.offsetWidth || 166;
        const ch = custEl.offsetHeight || 38;

        const pStore = projectAnchor(activeHub.anchor, sw, sh, -18, -14, "above");
        const pCust = projectAnchor(
          tmpPos.set(CUSTOMER_POS.x, 1.24, CUSTOMER_POS.z),
          cw,
          ch,
          0,
          -16,
          "above"
        );
        // Rider pin floats cleanly beneath the elevated parabolic arc so it doesn't crowd Customer pin
        const pRider = projectAnchor(heroPodParts.pod.position, rw, rh, -6, 26, "below");

        const boxes: PinBox[] = [
          { el: storeEl, x: pStore.x, y: pStore.y, w: sw, h: sh, priority: 0 },
          { el: custEl, x: pCust.x, y: pCust.y, w: cw, h: ch, priority: 0 },
          { el: riderEl, x: pRider.x, y: pRider.y, w: rw, h: rh, priority: 1 },
        ];
        resolvePinCollisions(boxes);

        const keys = ["store", "customer", "rider"] as const;
        const vis = [pStore.visible, pCust.visible, pRider.visible];
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i];
          const s = pinSmooth[keys[i]];
          if (!s.init) {
            s.x = b.x;
            s.y = b.y;
            s.init = true;
          } else {
            const blend = Math.min(1, dt * 12);
            s.x = THREE.MathUtils.lerp(s.x, b.x, blend);
            s.y = THREE.MathUtils.lerp(s.y, b.y, blend);
          }
          // Guarantee final frame render stays inside safe bounds without waiting for lerp
          const fx = THREE.MathUtils.clamp(s.x, 14, Math.max(14, viewW - 14 - b.w));
          const fy = THREE.MathUtils.clamp(s.y, 52, Math.max(52, viewH - 68 - b.h));
          b.el.style.transform = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0)`;
          b.el.style.opacity = vis[i] ? "1" : "0";
        }
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisChange);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
      renderer?.dispose();
      if (canvas.parentNode === host) {
        host.removeChild(canvas);
      }
    };
  }, [reduced]);

  const scenarios: Array<{ id: DioramaScenario; label: string; Icon: typeof Sun }> = [
    { id: "normal", label: "Normal flow", Icon: Sun },
    { id: "monsoon", label: "Monsoon rain", Icon: CloudRain },
    { id: "stockout", label: "DS-1 Stock-out", Icon: TriangleAlert },
  ];

  const storeToneClass =
    scenario === "stockout" && activeStore.id === "ds-1"
      ? styles.pinDotAlarm
      : scenario === "stockout" && activeStore.id === "ds-2"
        ? styles.pinDotTeal
        : styles.pinDotAmber;

  return (
    <div ref={containerRef} className={styles.dioramaStage}>
      <div
        className={`${styles.dioramaGlow} ${
          scenario === "monsoon"
            ? styles.dioramaGlowMonsoon
            : scenario === "stockout"
              ? styles.dioramaGlowStockout
              : ""
        }`}
        aria-hidden="true"
      />

      {!reduced && webglReady ? (
        <>
          <div ref={canvasHostRef} className={styles.dioramaCanvasHost} />

          {/* Projected 2D glassmorphic telemetry callout pins */}
          <div className={styles.dioramaPinsLayer} aria-hidden="true">
            <div ref={pinStoreRef} className={styles.dioramaPin}>
              <span className={`${styles.pinDot} ${storeToneClass}`} />
              <span>
                <b>
                  {activeStore.code} {activeStore.name}
                </b>
                <small>
                  {scenario === "stockout" && activeStore.id === "ds-1"
                    ? "Depleted · Failover active"
                    : scenario === "stockout" && activeStore.id === "ds-2"
                      ? "Absorbing Koramangala"
                      : activeStore.loadText}
                </small>
              </span>
            </div>

            <div ref={pinRiderRef} className={`${styles.dioramaPin} ${styles.dioramaPinAccent}`}>
              <span
                className={`${styles.pinDot} ${
                  scenario === "monsoon"
                    ? styles.pinDotTeal
                    : scenario === "stockout"
                      ? styles.pinDotTeal
                      : styles.pinDotAmber
                }`}
              />
              <span>
                <b>{meta.riderTitle}</b>
                <small>{meta.riderSub}</small>
              </span>
            </div>

            <div ref={pinCustomerRef} className={styles.dioramaPin}>
              <MapPin size={14} className={styles.pinIcon} />
              <span>
                <b>Customer destination</b>
                <small>{meta.customerSub}</small>
              </span>
            </div>
          </div>

          <div className={styles.dioramaHint} aria-hidden="true">
            <Compass size={12} />
            <span>Drag to orbit · Click a hub</span>
          </div>
        </>
      ) : (
        <DioramaSvgFallback
          scenario={scenario}
          selectedStoreId={selectedStoreId}
          onSelectStore={setSelectedStoreId}
        />
      )}

      {/* Subtle status badge top-left */}
      <div className={styles.dioramaStatusChip} aria-live="polite">
        <span
          className={`${styles.dioramaStatusDot} ${
            scenario === "monsoon"
              ? styles.pinDotTeal
              : scenario === "stockout"
                ? styles.pinDotAlarm
                : styles.pinDotOk
          }`}
        />
        {meta.badge}
      </div>

      {/* Floating pill Scenario Mode Switcher */}
      <div
        className={styles.scenarioSwitcher}
        role="group"
        aria-label="Hero city scenario mode"
      >
        {scenarios.map(({ id, label, Icon }) => {
          const active = scenario === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => handleSelectScenario(id)}
              aria-pressed={active}
              className={`${styles.scenarioBtn} ${active ? styles.scenarioBtnActive : ""}`}
            >
              {active ? (
                <motion.span
                  layoutId="diorama-scenario-pill"
                  className={`${styles.scenarioActiveBg} ${
                    id === "monsoon"
                      ? styles.scenarioBgMonsoon
                      : id === "stockout"
                        ? styles.scenarioBgStockout
                        : ""
                  }`}
                  transition={{ type: "spring", stiffness: 420, damping: 34 }}
                />
              ) : null}
              <Icon size={13} className={styles.scenarioBtnIcon} aria-hidden="true" />
              <span className={styles.scenarioBtnLabel}>{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
