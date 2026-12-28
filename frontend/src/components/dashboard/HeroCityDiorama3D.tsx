"use client";

import { motion, type MotionValue } from "framer-motion";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { CloudRain, Compass, MapPin, Store, Sun, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import styles from "./Landing.module.css";

export type DioramaScenario = "normal" | "monsoon" | "stockout";

export interface HeroCityDiorama3DProps {
  /** Optional normalized hero scroll progress (0..1) to dolly and orbit the 3D camera smoothly. */
  scrollProgress?: MotionValue<number>;
}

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

function safeNum(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function easeOutQuint(t: number): number {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return 1 - Math.pow(1 - c, 5);
}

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
    grad.addColorStop(0, "rgba(15, 26, 22, 0.26)");
    grad.addColorStop(0.52, "rgba(25, 44, 38, 0.13)");
    grad.addColorStop(0.82, "rgba(25, 44, 38, 0.04)");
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
    ctx.strokeStyle = "rgba(182, 198, 189, 0.42)";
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
    ctx.strokeStyle = "rgba(229, 173, 72, 0.12)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 512; i += 128) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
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

/** Soft vertical light-pillar gradient texture fading gracefully upward. */
function createBeaconGradientTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 256, 0, 0);
    grad.addColorStop(0.0, "rgba(255, 255, 255, 0.92)");
    grad.addColorStop(0.18, "rgba(255, 255, 255, 0.56)");
    grad.addColorStop(0.52, "rgba(255, 255, 255, 0.18)");
    grad.addColorStop(0.84, "rgba(255, 255, 255, 0.04)");
    grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft circular glow sprite for rising data particles. */
function createSoftDotTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0, "rgba(255, 255, 255, 1)");
    grad.addColorStop(0.35, "rgba(255, 255, 255, 0.72)");
    grad.addColorStop(0.7, "rgba(255, 255, 255, 0.18)");
    grad.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMistTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 16, 128, 128, 122);
    grad.addColorStop(0, "rgba(250, 249, 244, 0.72)");
    grad.addColorStop(0.45, "rgba(209, 219, 213, 0.34)");
    grad.addColorStop(1, "rgba(209, 219, 213, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildScooterPod(accentHex: number, trackGeo: THREE.BufferGeometry[], trackMat: THREE.Material[]) {
  const pod = new THREE.Group();

  const chassisGeo = new THREE.BoxGeometry(0.24, 0.09, 0.42);
  const chassisMat = new THREE.MeshStandardMaterial({ color: 0x202d29, roughness: 0.4, metalness: 0.28 });
  const chassis = new THREE.Mesh(chassisGeo, chassisMat);
  chassis.position.y = 0.08;
  pod.add(chassis);

  const cargoGeo = new THREE.BoxGeometry(0.22, 0.19, 0.22);
  const cargoMat = new THREE.MeshStandardMaterial({ color: 0xfaf9f4, roughness: 0.52 });
  const cargo = new THREE.Mesh(cargoGeo, cargoMat);
  cargo.position.set(0, 0.21, -0.06);
  pod.add(cargo);

  const bandGeo = new THREE.BoxGeometry(0.24, 0.058, 0.24);
  const bandMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: 0.55,
    roughness: 0.28,
  });
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.position.set(0, 0.23, -0.06);
  pod.add(band);

  const headGeo = new THREE.SphereGeometry(0.058, 10, 10);
  const headMat = new THREE.MeshBasicMaterial({ color: 0xfff5d6 });
  const headlamp = new THREE.Mesh(headGeo, headMat);
  headlamp.position.set(0, 0.14, 0.22);
  pod.add(headlamp);

  const glowGeo = new THREE.SphereGeometry(0.32, 14, 14);
  const glowMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.24,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glowSphere = new THREE.Mesh(glowGeo, glowMat);
  glowSphere.position.set(0, 0.16, 0);
  pod.add(glowSphere);

  const haloGeo = new THREE.RingGeometry(0.21, 0.34, 28);
  const haloMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const halo = new THREE.Mesh(haloGeo, haloMat);
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = -0.01;
  pod.add(halo);

  trackGeo.push(chassisGeo, cargoGeo, bandGeo, headGeo, glowGeo, haloGeo);
  trackMat.push(chassisMat, cargoMat, bandMat, headMat, glowMat, haloMat);

  return { pod, bandMat, haloMat, glowMat };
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
    safeNum(300 + x * 48 + z * 18, 300),
    safeNum(240 + z * 42 - x * 12, 240),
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
          <linearGradient id="pillarWarm" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="#e5ad48" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#e5ad48" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="pillarAlarm" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="#bf6852" stopOpacity="0.58" />
            <stop offset="100%" stopColor="#bf6852" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="pillarTeal" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor="#439784" stopOpacity="0.42" />
            <stop offset="100%" stopColor="#439784" stopOpacity="0" />
          </linearGradient>
        </defs>

        <ellipse cx="300" cy="304" rx="248" ry="122" fill="#0f1a16" fillOpacity="0.12" />
        <polygon points="62,256 300,378 538,256 538,280 300,404 62,280" fill="#c7d3cb" />
        <polygon points="62,256 300,132 538,256 300,378" fill="url(#slabGrad)" stroke="#ffffff" strokeWidth="2" />

        <ellipse cx="426" cy="222" rx="48" ry="24" fill={isMonsoon ? "#3a737d" : "#56959c"} fillOpacity="0.88" />
        <ellipse cx="192" cy="272" rx="34" ry="16" fill="#c3d9c3" />
        <ellipse cx="305" cy="196" rx="28" ry="13" fill="#c8dec8" />

        <path
          d={`M${ds1x} ${ds1y} Q${(ds1x + ds3x) / 2} ${(ds1y + ds3y) / 2 - 42} ${ds3x} ${ds3y}`}
          fill="none"
          stroke="#477d85"
          strokeOpacity="0.35"
          strokeWidth="2"
          strokeDasharray="5 6"
        />

        <path
          d={`M${ds1x} ${ds1y} Q${(ds1x + custx) / 2} ${(ds1y + custy) / 2 - 78} ${custx} ${custy}`}
          fill="none"
          stroke={isStockout ? "#bf6852" : isMonsoon ? "#477d85" : "#e5ad48"}
          strokeOpacity={isStockout ? 0.55 : 0.95}
          strokeWidth={isStockout ? 2.5 : 4.5}
          strokeDasharray={isStockout ? "7 7" : undefined}
          strokeLinecap="round"
        />

        {isStockout ? (
          <>
            <circle cx={ds1x} cy={ds1y} r="36" fill="none" stroke="#bf6852" strokeOpacity="0.45" strokeWidth="2" />
            <circle cx={ds1x} cy={ds1y} r="56" fill="none" stroke="#bf6852" strokeOpacity="0.22" strokeWidth="1.5" />
            <path
              d={`M${ds1x} ${ds1y} Q${(ds1x + ds2x) / 2} ${(ds1y + ds2y) / 2 - 36} ${ds2x} ${ds2y} Q${(ds2x + custx) / 2 + 12} ${(ds2y + custy) / 2 - 76} ${custx} ${custy}`}
              fill="none"
              stroke="#439784"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
          </>
        ) : null}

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

        {STORES.map((store) => {
          const [sx, sy] = toSvg(store.x, store.z);
          const selected = store.id === selectedStoreId;
          const isDs1 = store.id === "ds-1";
          const isDs2 = store.id === "ds-2";
          const color = isDs1
            ? isStockout
              ? "#bf6852"
              : "#e5ad48"
            : isDs2 && isStockout
              ? "#439784"
              : "#202d29";
          const pillarFill = isDs1
            ? isStockout
              ? "url(#pillarAlarm)"
              : "url(#pillarWarm)"
            : "url(#pillarTeal)";
          return (
            <g
              key={store.id}
              onClick={() => onSelectStore(store.id)}
              style={{ cursor: "pointer" }}
            >
              <rect x={sx - 9} y={sy - 68} width="18" height="68" rx="9" fill={pillarFill} />
              <circle cx={sx} cy={sy} r={selected ? 18 : 13} fill={color} fillOpacity="0.18" />
              <circle cx={sx} cy={sy} r={selected ? 10 : 8} fill={color} stroke="#ffffff" strokeWidth="2.5" />
              <text x={sx} y={sy + 23} fontSize="10" fontWeight="700" textAnchor="middle" fill="#192c26">
                {store.code}
              </text>
            </g>
          );
        })}

        <circle cx={custx} cy={custy} r="10" fill="#202d29" stroke="#ffffff" strokeWidth="2.5" />
        <circle cx={custx} cy={custy} r="3.5" fill="#e5ad48" />
      </svg>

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

export function HeroCityDiorama3D({ scrollProgress }: HeroCityDiorama3DProps = {}) {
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
    if (reduced || !webglReady) return;
    const host = canvasHostRef.current;
    const container = containerRef.current;
    if (!host || !container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: window.devicePixelRatio < 1.5,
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

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.35));
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = true;
    // Cache the fixed buildings and trees. Moving markers do not cast baked shadows.
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.09;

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
    const fogColor = new THREE.Color(0xd5e4e6);
    scene.fog = new THREE.FogExp2(fogColor, 0.0001);

    const width = Math.max(host.clientWidth, 320);
    const height = Math.max(host.clientHeight, 300);
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.5, 110);
    const computeCameraDist = (aspect: number) => {
      const tanHalfV = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
      const tanHalfH = tanHalfV * Math.max(aspect, 0.72);
      const distW = 6.25 / Math.sin(Math.atan(tanHalfH * 0.92));
      const distH = 4.95 / Math.sin(Math.atan(tanHalfV * 0.86));
      return Math.max(distW, distH, 21.0);
    };
    const frameCity = (w: number, h: number) => {
      const scale = Number(getComputedStyle(container).getPropertyValue("--model-scale")) || 1;
      camera.zoom = scale;
      // Leave space below the enlarged slab for the scenario controls.
      const lift = w < 540 ? 0.04 : (scale - 1) * 0.26;
      camera.setViewOffset(w, h, 0, lift * h, w, h);
      return computeCameraDist(w / h / scale);
    };
    let baseDist = frameCity(width, height);
    const baseYaw = Math.PI * 0.21;
    const basePitch = 0.61;
    const lookTarget = new THREE.Vector3(0, -0.08, 0.05);

    renderer.setSize(width, height, false);

    // Cinematic studio lighting (daylight editorial -> misty monsoon teal -> terracotta alert)
    const hemiLight = new THREE.HemisphereLight(0xf8fbf7, 0xbdd1c6, 0.96);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff5e3, 1.56);
    keyLight.position.set(-7.5, 13.8, 8.5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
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

    const rimLight = new THREE.DirectionalLight(0x9bd0c2, 0.66);
    rimLight.position.set(9.5, 6.2, -9.0);
    scene.add(rimLight);

    const warmBounce = new THREE.DirectionalLight(0xf5c869, 0.24);
    warmBounce.position.set(-4.5, 3.0, -7.0);
    scene.add(warmBounce);

    const ds1Point = new THREE.PointLight(0xe5ad48, 0.95, 9.5);
    ds1Point.position.set(STORES[0].x, 1.55, STORES[0].z);
    scene.add(ds1Point);

    const ds2Point = new THREE.PointLight(0x439784, 0.35, 8.5);
    ds2Point.position.set(STORES[1].x, 1.5, STORES[1].z);
    scene.add(ds2Point);

    const world = new THREE.Group();
    scene.add(world);

    // Soft floating drop shadow plane underneath slab
    const shadowTex = trackT(createDropShadowTexture());
    const shadowGeo = trackG(new THREE.PlaneGeometry(15.4, 13.0));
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
      new THREE.MeshStandardMaterial({ color: 0xd0dcd5, roughness: 0.8, metalness: 0.04 })
    );
    const slab = new THREE.Mesh(slabGeo, slabBaseMat);
    slab.position.y = -0.08;
    slab.receiveShadow = true;
    slab.castShadow = true;
    world.add(slab);

    // Deep forest rim skirt underneath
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
    const skirtMat = trackM(new THREE.MeshStandardMaterial({ color: 0x192c26, roughness: 0.68, metalness: 0.08 }));
    const skirt = new THREE.Mesh(skirtGeo, skirtMat);
    skirt.position.y = -0.62;
    world.add(skirt);

    // Subtle glowing hairline trim tucked between plinth and skirt
    const trimShape = createRoundedRectShape(10.68, 8.68, 0.98);
    const trimGeo = trackG(new THREE.ShapeGeometry(trimShape, 24));
    trimGeo.rotateX(-Math.PI / 2);
    const trimMat = trackM(
      new THREE.MeshBasicMaterial({
        color: 0xe5ad48,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      })
    );
    const trim = new THREE.Mesh(trimGeo, trimMat);
    trim.position.y = -0.605;
    world.add(trim);

    // Top deck plate with crisp architectural grid texture
    const gridTex = trackT(createGridTexture());
    const deckShape = createRoundedRectShape(10.45, 8.45, 0.88);
    const deckGeo = trackG(new THREE.ShapeGeometry(deckShape, 24));
    deckGeo.rotateX(-Math.PI / 2);
    const deckMat = trackM(
      new THREE.MeshStandardMaterial({
        map: gridTex,
        color: 0xf4f5ef,
        roughness: 0.85,
        metalness: 0.02,
      })
    );
    const deck = new THREE.Mesh(deckGeo, deckMat);
    deck.position.y = 0.005;
    deck.receiveShadow = true;
    world.add(deck);

    // Arterial road ribbons
    const roadMat = trackM(
      new THREE.MeshStandardMaterial({ color: 0xfdfcf8, roughness: 0.76 })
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

    addRoad(0.46, 8.3, -1.55, 0, 0.02);
    addRoad(0.42, 8.2, 0.55, 0, -0.04);
    addRoad(0.5, 10.2, 0, 0.65, Math.PI / 2 - 0.14);
    addRoad(0.36, 9.8, 0, -1.75, Math.PI / 2 + 0.09);
    addRoad(0.32, 7.6, 2.75, 0.3, 0.36);

    // Serene Ulsoor/Bellandur-inspired lake
    const lakeShape = createLakeShape();
    const lakeGeo = trackG(new THREE.ShapeGeometry(lakeShape, 32));
    lakeGeo.rotateX(-Math.PI / 2);
    const lakeMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x529299,
        roughness: 0.16,
        metalness: 0.26,
        transparent: true,
        opacity: 0.92,
      })
    );
    const lake = new THREE.Mesh(lakeGeo, lakeMat);
    lake.position.set(0.05, 0.022, 0.0);
    lake.receiveShadow = true;
    world.add(lake);

    // Animated water shimmer ripple rings + monsoon raindrop splashes
    const rippleRings: THREE.Mesh[] = [];
    const rippleGeo = trackG(new THREE.RingGeometry(0.14, 0.19, 28));
    rippleGeo.rotateX(-Math.PI / 2);
    const splashAnchors: Array<[number, number]> = [
      [2.34, 0.33],
      [2.9, 0.83],
      [3.46, 0.33],
      [2.65, 0.12],
      [3.22, 0.66],
      [-0.4, 0.68],
      [-2.15, 0.42],
      [1.1, -0.92],
    ];
    for (let i = 0; i < splashAnchors.length; i++) {
      const rMat = trackM(
        new THREE.MeshBasicMaterial({
          color: i < 5 ? 0xd9f1f0 : 0x7cb0b8,
          transparent: true,
          opacity: 0.36,
          depthWrite: false,
        })
      );
      const mesh = new THREE.Mesh(rippleGeo, rMat);
      mesh.position.set(splashAnchors[i][0], 0.029, splashAnchors[i][1]);
      world.add(mesh);
      rippleRings.push(mesh);
    }

    // Green Park Patches + Stylized Low-Poly Trees
    const parkMat = trackM(new THREE.MeshStandardMaterial({ color: 0xc2d8c2, roughness: 0.92 }));
    const parkDarkMat = trackM(new THREE.MeshStandardMaterial({ color: 0xb1ccb2, roughness: 0.92 }));
    const trunkMat = trackM(new THREE.MeshStandardMaterial({ color: 0x4b5e54, roughness: 0.85 }));
    const canopyMat = trackM(new THREE.MeshStandardMaterial({ roughness: 0.84 }));
    const canopyLight = new THREE.Color(0x739c76);
    const canopyDeep = new THREE.Color(0x4e7c5a);
    const trunkGeo = trackG(new THREE.CylinderGeometry(0.032, 0.046, 0.22, 6));
    const canopyGeo = trackG(new THREE.IcosahedronGeometry(0.18, 1));

    // Submit repeated architecture in batches instead of one draw per object.
    const batches: THREE.InstancedMesh[] = [];
    const batch = (geometry: THREE.BufferGeometry, material: THREE.Material, count: number) => {
      const mesh = new THREE.InstancedMesh(geometry, material, count);
      mesh.castShadow = true;
      batches.push(mesh);
      world.add(mesh);
      return mesh;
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
    const trunks = batch(trunkGeo, trunkMat, trees.length);
    const canopies = batch(canopyGeo, canopyMat, trees.length);
    const transform = new THREE.Matrix4();
    trees.forEach(([x, z, scale, dark], i) => {
      trunks.setMatrixAt(i, transform.makeScale(scale, scale, scale).setPosition(x, 0.02 + 0.11 * scale, z));
      canopies.setMatrixAt(i, transform.makeScale(scale, scale * 1.15, scale).setPosition(x, 0.02 + 0.31 * scale, z));
      canopies.setColorAt(i, dark ? canopyDeep : canopyLight);
    });

    // Procedural architectural city blocks
    const blockMats = [
      trackM(new THREE.MeshStandardMaterial({ color: 0xfaf9f3, roughness: 0.82 })),
      trackM(new THREE.MeshStandardMaterial({ color: 0xe3e8e1, roughness: 0.84 })),
      trackM(new THREE.MeshStandardMaterial({ color: 0xd0dcd4, roughness: 0.82 })),
      trackM(new THREE.MeshStandardMaterial({ color: 0xeceae0, roughness: 0.86 })),
      trackM(new THREE.MeshStandardMaterial({ color: 0xc2d4ca, roughness: 0.8 })),
    ];
    const roofCapMat = trackM(new THREE.MeshStandardMaterial({ color: 0x3a5249, roughness: 0.76 }));
    const warmTrimMat = trackM(new THREE.MeshStandardMaterial({ color: 0xe5ad48, roughness: 0.55 }));

    let seed = 202607;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const isClearSpot = (x: number, z: number): boolean => {
      if (Math.abs(x) > 4.45 || Math.abs(z) > 3.55) return false;
      for (const s of STORES) {
        if (Math.hypot(x - s.x, z - s.z) < 0.88) return false;
      }
      if (Math.hypot(x - CUSTOMER_POS.x, z - CUSTOMER_POS.z) < 0.72) return false;
      if (Math.hypot(x - DROP_TWO_POS.x, z - DROP_TWO_POS.z) < 0.68) return false;
      if (Math.abs(x + 1.55) < 0.48) return false;
      if (Math.abs(x - 0.55) < 0.46) return false;
      if (Math.abs(z - 0.65) < 0.52) return false;
      if (Math.abs(z + 1.75) < 0.44) return false;
      if (x > 1.45 && x < 4.5 && z > -0.82 && z < 1.85) return false;
      for (const p of parkSpecs) {
        const dx = (x - p.x) / (p.rx + 0.25);
        const dz = (z - p.z) / (p.rz + 0.25);
        if (dx * dx + dz * dz < 1.0) return false;
      }
      return true;
    };

    const unitBox = trackG(new THREE.BoxGeometry(1, 1, 1));
    const blocks = new Map<THREE.Material, THREE.Matrix4[]>();
    const addBlock = (material: THREE.Material, matrix: THREE.Matrix4) => {
      const group = blocks.get(material);
      if (group) group.push(matrix);
      else blocks.set(material, [matrix]);
    };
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

      const districtBoost = bx > 0.8 ? 1.25 : bz < -0.5 ? 1.05 : 0.78;
      const h = (0.24 + Math.pow(rand(), 1.65) * 1.15) * districtBoost;
      const mat = blockMats[Math.floor(rand() * blockMats.length)];
      addBlock(mat, new THREE.Matrix4().makeScale(w, h, dp).setPosition(bx, h / 2 + 0.02, bz));
      if (h > 0.58) {
        addBlock(rand() > 0.86 ? warmTrimMat : roofCapMat,
          new THREE.Matrix4().makeScale(w * 0.82, 0.045, dp * 0.82).setPosition(bx, h + 0.042, bz));
      }
      if (h > 0.92 && rand() > 0.42) {
        addBlock(blockMats[0], new THREE.Matrix4().makeScale(w * 0.54, 0.22, dp * 0.54)
          .setPosition(bx + (rand() - 0.5) * 0.08, h + 0.14, bz + (rand() - 0.5) * 0.08));
      }
    }
    blocks.forEach((matrices, material) => {
      const mesh = batch(unitBox, material, matrices.length);
      mesh.receiveShadow = true;
      matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
    });

    // Store hub beacons (DS-1 .. DS-5) + Translucent Vertical Light Pillars + Orbiting Telemetry Rings
    const beaconTex = trackT(createBeaconGradientTexture());
    const dotTex = trackT(createSoftDotTexture());
    const mistTex = trackT(createMistTexture());

    interface HubVisual {
      spec: StoreSpec;
      group: THREE.Group;
      orb: THREE.Mesh;
      orbitGroup: THREE.Group;
      orbitRingMat: THREE.MeshBasicMaterial;
      orbitBeadMat: THREE.MeshBasicMaterial;
      pillarOuter: THREE.Mesh;
      pillarOuterMat: THREE.MeshBasicMaterial;
      pillarCore: THREE.Mesh;
      pillarCoreMat: THREE.MeshBasicMaterial;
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
    const stripGeo = trackG(new THREE.CylinderGeometry(0.44, 0.44, 0.045, 16));
    const stemGeo = trackG(new THREE.CylinderGeometry(0.028, 0.028, 0.56, 8));
    const orbGeo = trackG(new THREE.OctahedronGeometry(0.145, 1));
    const pulseRingGeo = trackG(new THREE.RingGeometry(0.42, 0.51, 36));
    pulseRingGeo.rotateX(-Math.PI / 2);
    const hitGeo = trackG(new THREE.CylinderGeometry(0.62, 0.62, 1.45, 12));

    // Translucent tapered vertical light pillar geometries
    const pillarOuterGeo = trackG(new THREE.CylinderGeometry(0.09, 0.36, 2.7, 24, 1, true));
    pillarOuterGeo.translate(0, 1.35, 0);
    const pillarCoreGeo = trackG(new THREE.CylinderGeometry(0.032, 0.11, 2.45, 14, 1, true));
    pillarCoreGeo.translate(0, 1.225, 0);

    // Orbiting telemetry ring & satellite bead
    const orbitRingGeo = trackG(new THREE.TorusGeometry(0.58, 0.014, 8, 48));
    const orbitBeadGeo = trackG(new THREE.SphereGeometry(0.048, 10, 10));

    const hubBaseMat = trackM(new THREE.MeshStandardMaterial({ color: 0x202d29, roughness: 0.48, metalness: 0.18 }));
    const hubRoofMat = trackM(new THREE.MeshStandardMaterial({ color: 0xfaf9f4, roughness: 0.56 }));
    const hitMat = trackM(new THREE.MeshBasicMaterial({ visible: false }));

    for (let idx = 0; idx < STORES.length; idx++) {
      const spec = STORES[idx];
      const group = new THREE.Group();
      group.position.set(spec.x, 0.02, spec.z);

      const base = new THREE.Mesh(baseHubGeo, hubBaseMat);
      base.position.y = 0.11;
      base.receiveShadow = true;
      group.add(base);

      const roof = new THREE.Mesh(roofHubGeo, hubRoofMat);
      roof.position.y = 0.265;
      group.add(roof);

      const initHex = spec.isPrimary ? 0xe5ad48 : 0x439784;
      const stripMat = trackM(
        new THREE.MeshStandardMaterial({
          color: initHex,
          emissive: initHex,
          emissiveIntensity: spec.isPrimary ? 0.72 : 0.44,
          roughness: 0.28,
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
          emissiveIntensity: spec.isPrimary ? 0.92 : 0.52,
          roughness: 0.22,
          metalness: 0.22,
        })
      );
      const orb = new THREE.Mesh(orbGeo, beaconMat);
      orb.position.y = 0.9;
      group.add(orb);

      // Outer vertical light pillar (normal-blended tint stays vivid over Warm Paper!)
      const pillarOuterMat = trackM(
        new THREE.MeshBasicMaterial({
          color: initHex,
          map: beaconTex,
          transparent: true,
          opacity: spec.isPrimary ? 0.34 : 0.18,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const pillarOuter = new THREE.Mesh(pillarOuterGeo, pillarOuterMat);
      pillarOuter.position.y = 0.28;
      group.add(pillarOuter);

      // Inner additive core filament for silky sunlit radiance
      const pillarCoreMat = trackM(
        new THREE.MeshBasicMaterial({
          color: spec.isPrimary ? 0xf5c869 : 0xc9ddd2,
          map: beaconTex,
          transparent: true,
          opacity: spec.isPrimary ? 0.62 : 0.36,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const pillarCore = new THREE.Mesh(pillarCoreGeo, pillarCoreMat);
      pillarCore.position.y = 0.3;
      group.add(pillarCore);

      // Orbiting live dispatch telemetry ring
      const orbitGroup = new THREE.Group();
      orbitGroup.position.y = 0.56;
      orbitGroup.rotation.x = Math.PI * 0.48 + (idx % 2 === 0 ? 0.14 : -0.14);
      orbitGroup.rotation.y = idx * 0.7;

      const orbitRingMat = trackM(
        new THREE.MeshBasicMaterial({
          color: initHex,
          transparent: true,
          opacity: spec.isPrimary ? 0.58 : 0.28,
          depthWrite: false,
        })
      );
      const orbitRing = new THREE.Mesh(orbitRingGeo, orbitRingMat);
      orbitGroup.add(orbitRing);

      const orbitBeadMat = trackM(
        new THREE.MeshBasicMaterial({
          color: spec.isPrimary ? 0xf5c869 : 0x439784,
          transparent: true,
          opacity: spec.isPrimary ? 0.92 : 0.68,
        })
      );
      const beadA = new THREE.Mesh(orbitBeadGeo, orbitBeadMat);
      beadA.position.set(0.58, 0, 0);
      orbitGroup.add(beadA);
      if (spec.isPrimary || spec.id === "ds-2") {
        const beadB = new THREE.Mesh(orbitBeadGeo, orbitBeadMat);
        beadB.scale.setScalar(0.75);
        beadB.position.set(-0.58, 0, 0);
        orbitGroup.add(beadB);
      }
      group.add(orbitGroup);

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
      hitMesh.position.y = 0.6;
      hitMesh.userData.storeId = spec.id;
      group.add(hitMesh);
      hitMeshes.push(hitMesh);

      world.add(group);
      hubs.push({
        spec,
        group,
        orb,
        orbitGroup,
        orbitRingMat,
        orbitBeadMat,
        pillarOuter,
        pillarOuterMat,
        pillarCore,
        pillarCoreMat,
        beaconMat,
        stripMat,
        ringA,
        ringB,
        ringAMat,
        ringBMat,
        hitMesh,
        anchor: new THREE.Vector3(spec.x, 1.44, spec.z),
      });
    }

    // Dramatic DS-1 Stock-out alert artifacts: double ground shockwaves + hovering rotating alert octahedron
    const shockGeo = trackG(new THREE.RingGeometry(0.45, 0.62, 48));
    shockGeo.rotateX(-Math.PI / 2);
    const shockAMat = trackM(
      new THREE.MeshBasicMaterial({
        color: 0xbf6852,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const shockA = new THREE.Mesh(shockGeo, shockAMat);
    shockA.position.set(STORES[0].x, 0.036, STORES[0].z);
    shockA.visible = false;
    world.add(shockA);

    const shockBMat = trackM(
      new THREE.MeshBasicMaterial({
        color: 0xbf6852,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const shockB = new THREE.Mesh(shockGeo, shockBMat);
    shockB.position.set(STORES[0].x, 0.038, STORES[0].z);
    shockB.visible = false;
    world.add(shockB);

    const alertGroup = new THREE.Group();
    alertGroup.position.set(STORES[0].x, 1.72, STORES[0].z);
    const alertCoreGeo = trackG(new THREE.OctahedronGeometry(0.24, 0));
    const alertCoreMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0xbf6852,
        emissive: 0xbf6852,
        emissiveIntensity: 0.95,
        roughness: 0.25,
        metalness: 0.15,
        transparent: true,
        opacity: 0,
      })
    );
    const alertCore = new THREE.Mesh(alertCoreGeo, alertCoreMat);
    alertGroup.add(alertCore);

    const alertWireGeo = trackG(new THREE.OctahedronGeometry(0.35, 0));
    const alertWireMat = trackM(
      new THREE.MeshBasicMaterial({
        color: 0xf5c869,
        wireframe: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      })
    );
    const alertWire = new THREE.Mesh(alertWireGeo, alertWireMat);
    alertGroup.add(alertWire);
    alertGroup.visible = false;
    world.add(alertGroup);

    // Rising luminous data particles hovering above the 5 dark store hubs
    const moteCount = 65;
    const motePositions = new Float32Array(moteCount * 3);
    const moteColors = new Float32Array(moteCount * 3);
    const moteSeeds: Array<{ hubIdx: number; angle: number; radius: number; y: number; speed: number }> = [];
    const tmpColor = new THREE.Color();
    for (let i = 0; i < moteCount; i++) {
      const hubIdx = i < 20 ? 0 : i < 34 ? 1 : (i % STORES.length);
      const st = STORES[hubIdx];
      const angle = rand() * Math.PI * 2;
      const radius = 0.16 + rand() * 0.44;
      const y = 0.35 + rand() * 2.4;
      const speed = 0.32 + rand() * 0.45;
      moteSeeds.push({ hubIdx, angle, radius, y, speed });
      motePositions[i * 3] = st.x + Math.cos(angle) * radius;
      motePositions[i * 3 + 1] = y;
      motePositions[i * 3 + 2] = st.z + Math.sin(angle) * radius;
      tmpColor.setHex(hubIdx === 0 ? 0xe5ad48 : 0x439784);
      moteColors[i * 3] = tmpColor.r;
      moteColors[i * 3 + 1] = tmpColor.g;
      moteColors[i * 3 + 2] = tmpColor.b;
    }
    const moteGeo = trackG(new THREE.BufferGeometry());
    moteGeo.setAttribute("position", new THREE.BufferAttribute(motePositions, 3));
    moteGeo.setAttribute("color", new THREE.BufferAttribute(moteColors, 3));
    const moteMat = trackM(
      new THREE.PointsMaterial({
        size: 0.22,
        map: dotTex,
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        sizeAttenuation: true,
      })
    );
    const motes = new THREE.Points(moteGeo, moteMat);
    world.add(motes);

    // Ambient floating micro-clouds & translucent glass mist pads drifting lazily near edges
    interface CloudDrift {
      group: THREE.Group;
      baseX: number;
      baseY: number;
      baseZ: number;
      amp: number;
      speed: number;
      phase: number;
      mats: THREE.MeshStandardMaterial[];
    }
    const clouds: CloudDrift[] = [];
    const puffGeo = trackG(new THREE.IcosahedronGeometry(0.45, 2));
    const cloudConfigs: Array<{ x: number; y: number; z: number; scale: number; amp: number; speed: number }> = [
      { x: -4.85, y: 2.35, z: -2.4, scale: 1.0, amp: 0.42, speed: 0.26 },
      { x: 4.95, y: 2.6, z: -2.1, scale: 0.92, amp: 0.36, speed: 0.22 },
      { x: -4.55, y: 1.9, z: 3.15, scale: 0.85, amp: 0.32, speed: 0.29 },
      { x: 4.65, y: 2.15, z: 2.8, scale: 0.78, amp: 0.38, speed: 0.24 },
      { x: 0.3, y: 3.1, z: -4.15, scale: 1.1, amp: 0.48, speed: 0.19 },
    ];
    cloudConfigs.forEach((cfg, idx) => {
      const g = new THREE.Group();
      const mat = trackM(
        new THREE.MeshStandardMaterial({
          color: 0xfaf9f4,
          roughness: 0.92,
          metalness: 0.0,
          transparent: true,
          opacity: 0.56,
        })
      );
      const puffs = [
        [0, 0, 0, 1.05, 0.44, 0.72],
        [-0.42, -0.05, 0.08, 0.72, 0.36, 0.58],
        [0.44, -0.04, -0.06, 0.68, 0.32, 0.55],
      ];
      for (const [px, py, pz, sx, sy, sz] of puffs) {
        const m = new THREE.Mesh(puffGeo, mat);
        m.position.set(px * cfg.scale, py * cfg.scale, pz * cfg.scale);
        m.scale.set(sx * cfg.scale, sy * cfg.scale, sz * cfg.scale);
        g.add(m);
      }
      g.position.set(cfg.x, cfg.y, cfg.z);
      world.add(g);
      clouds.push({
        group: g,
        baseX: cfg.x,
        baseY: cfg.y,
        baseZ: cfg.z,
        amp: cfg.amp,
        speed: cfg.speed,
        phase: idx * 1.4,
        mats: [mat],
      });
    });

    // Translucent frosted glass mist pads near plinth corners
    const mistPadGeo = trackG(new THREE.PlaneGeometry(3.4, 2.5));
    mistPadGeo.rotateX(-Math.PI / 2);
    const mistPads: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; baseY: number; phase: number }> = [];
    const mistSpecs: Array<[number, number, number, number]> = [
      [-4.6, 0.55, -2.5, 0.25],
      [4.4, 0.45, 2.3, 0.22],
      [1.2, 0.38, -3.4, 0.18],
    ];
    mistSpecs.forEach(([mx, my, mz, op], i) => {
      const mMat = trackM(
        new THREE.MeshBasicMaterial({
          map: mistTex,
          color: 0xd1dbd5,
          transparent: true,
          opacity: op,
          depthWrite: false,
        })
      );
      const m = new THREE.Mesh(mistPadGeo, mMat);
      m.position.set(mx, my, mz);
      world.add(m);
      mistPads.push({ mesh: m, mat: mMat, baseY: my, phase: i * 2.1 });
    });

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

    const custGemG = trackG(new THREE.SphereGeometry(0.15, 16, 16));
    const custGemM = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x192c26,
        emissive: 0x439784,
        emissiveIntensity: 0.4,
        roughness: 0.24,
      })
    );
    const custGem = new THREE.Mesh(custGemG, custGemM);
    custGem.position.y = 0.78;
    custGroup.add(custGem);

    const custRingM = trackM(
      new THREE.MeshBasicMaterial({
        color: 0x202d29,
        transparent: true,
        opacity: 0.38,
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

    // Standby network mesh arcs (dashed lines)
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
    const primaryArcGeo = trackG(new THREE.TubeGeometry(primaryCurve, 60, 0.054, 10, false));
    const primaryArcMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0xe5ad48,
        emissive: 0xe5ad48,
        emissiveIntensity: 0.5,
        transparent: true,
        opacity: 0.94,
        roughness: 0.28,
      })
    );
    const primaryArc = new THREE.Mesh(primaryArcGeo, primaryArcMat);
    world.add(primaryArc);

    // Blocked dashed indicator when DS-1 is in stock-out
    const blockedLineGeo = trackG(new THREE.BufferGeometry().setFromPoints(primaryCurve.getPoints(48)));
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
    const relayCurve = makeCurve(ds1Pos, ds2Pos, 1.3);
    const relayArcGeo = trackG(new THREE.TubeGeometry(relayCurve, 44, 0.048, 10, false));
    const relayArcMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x439784,
        emissive: 0x439784,
        emissiveIntensity: 0.72,
        transparent: true,
        opacity: 0,
        roughness: 0.25,
      })
    );
    const relayArc = new THREE.Mesh(relayArcGeo, relayArcMat);
    world.add(relayArc);

    // Failover rescue arc: DS-2 -> Customer
    const rescueCurve = makeCurve(ds2Pos, custTarget, 2.35);
    const rescueArcGeo = trackG(new THREE.TubeGeometry(rescueCurve, 60, 0.064, 10, false));
    const rescueArcMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x439784,
        emissive: 0x439784,
        emissiveIntensity: 0.78,
        transparent: true,
        opacity: 0,
        roughness: 0.2,
      })
    );
    const rescueArc = new THREE.Mesh(rescueArcGeo, rescueArcMat);
    world.add(rescueArc);

    // Secondary ambient arc: DS-3 -> North drop
    const secCurve = makeCurve(ds3Pos, new THREE.Vector3(DROP_TWO_POS.x, 0.35, DROP_TWO_POS.z), 1.25);
    const secArcGeo = trackG(new THREE.TubeGeometry(secCurve, 38, 0.032, 8, false));
    const secArcMat = trackM(
      new THREE.MeshStandardMaterial({
        color: 0x477d85,
        emissive: 0x477d85,
        emissiveIntensity: 0.32,
        transparent: true,
        opacity: 0.68,
        roughness: 0.38,
      })
    );
    world.add(new THREE.Mesh(secArcGeo, secArcMat));

    // EV delivery pods + rich staggered glowing trail beads
    const heroPodParts = buildScooterPod(0xe5ad48, geometries, materials);
    world.add(heroPodParts.pod);

    const trailGeo = trackG(new THREE.SphereGeometry(0.068, 10, 10));
    const heroTrails: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
    for (let i = 0; i < 9; i++) {
      const mat = trackM(
        new THREE.MeshBasicMaterial({
          color: 0xf5c869,
          transparent: true,
          opacity: Math.max(0.12, 0.78 - i * 0.078),
          depthWrite: false,
        })
      );
      const mesh = new THREE.Mesh(trailGeo, mat);
      mesh.scale.setScalar(Math.max(0.28, 1.05 - i * 0.088));
      world.add(mesh);
      heroTrails.push({ mesh, mat });
    }

    const secPodParts = buildScooterPod(0x477d85, geometries, materials);
    secPodParts.pod.scale.setScalar(0.8);
    world.add(secPodParts.pod);

    const secTrails: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
    for (let i = 0; i < 4; i++) {
      const mat = trackM(
        new THREE.MeshBasicMaterial({
          color: 0x477d85,
          transparent: true,
          opacity: 0.56 - i * 0.12,
          depthWrite: false,
        })
      );
      const mesh = new THREE.Mesh(trailGeo, mat);
      mesh.scale.setScalar(0.68 - i * 0.12);
      world.add(mesh);
      secTrails.push({ mesh, mat });
    }

    // Energetic O(1) failover packet beads pulsing along DS-1 -> DS-2 relay during stock-out
    const relayBeads: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
    for (let i = 0; i < 6; i++) {
      const mat = trackM(
        new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? 0xf5c869 : 0x439784,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        })
      );
      const mesh = new THREE.Mesh(trailGeo, mat);
      mesh.scale.setScalar(0.95);
      world.add(mesh);
      relayBeads.push({ mesh, mat });
    }

    // Expanded Atmospheric Monsoon rain streaks (2 layers: foreground bold + background fine mist)
    const rainCount = 540;
    const rainPositions = new Float32Array(rainCount * 6);
    const rainSeeds: Array<{ x: number; y: number; z: number; speed: number; len: number; layer: number }> = [];
    for (let i = 0; i < rainCount; i++) {
      const layer = i < 320 ? 0 : 1;
      const x = (rand() - 0.5) * 12.6;
      const y = 0.2 + rand() * 6.8;
      const z = (rand() - 0.5) * 10.6;
      const speed = layer === 0 ? 5.6 + rand() * 3.1 : 3.9 + rand() * 2.2;
      const len = layer === 0 ? 0.42 + rand() * 0.34 : 0.24 + rand() * 0.2;
      rainSeeds.push({ x, y, z, speed, len, layer });
    }
    const rainGeo = trackG(new THREE.BufferGeometry());
    rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPositions, 3));
    const rainMat = trackM(
      new THREE.LineBasicMaterial({
        color: 0x5c96a0,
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
      parallaxX = pointerNdc.x;
      parallaxY = -pointerNdc.y;

      if (dragging) {
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        movedDist += Math.hypot(dx, dy);
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        targetYawOffset = THREE.MathUtils.clamp(targetYawOffset - dx * 0.0065, -0.6, 0.6);
        targetPitchOffset = THREE.MathUtils.clamp(targetPitchOffset + dy * 0.0045, -0.18, 0.24);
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
    canvas.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointerleave", onPointerLeave);

    let viewW = width;
    let viewH = height;
    const ro = new ResizeObserver(() => {
      if (!host || !renderer) return;
      const w = Math.max(host.clientWidth, 260);
      const h = Math.max(host.clientHeight, 260);
      viewW = w;
      viewH = h;
      baseDist = frameCity(w, h);
      renderer.setSize(w, h, false);
    });
    ro.observe(host);

    let isVisible = false;
    let isTabActive = !document.hidden;
    const syncPlayback = () => {
      cancelAnimationFrame(rafId);
      if (isVisible && isTabActive) {
        lastTs = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
        syncPlayback();
      },
      { threshold: 0.05 }
    );
    io.observe(container);

    const onVisChange = () => {
      isTabActive = !document.hidden;
      syncPlayback();
    };
    document.addEventListener("visibilitychange", onVisChange);

    // Reusable scratch vectors & colors
    const tmpPos = new THREE.Vector3();
    const tmpTan = new THREE.Vector3();
    const tmpProj = new THREE.Vector3();
    const tmpLook = new THREE.Vector3();
    const colNormalSky = new THREE.Color(0xf8fbf7);
    const colMonsoonSky = new THREE.Color(0xc2dfe3);
    const colNormalGround = new THREE.Color(0xbdd1c6);
    const colMonsoonGround = new THREE.Color(0x7ea2a8);
    const colNormalKey = new THREE.Color(0xfff5e3);
    const colMonsoonKey = new THREE.Color(0xcde4e8);
    const colCloudDay = new THREE.Color(0xfaf9f4);
    const colCloudRain = new THREE.Color(0xd2e1e2);
    const colAmber = new THREE.Color(0xe5ad48);
    const colAmberBright = new THREE.Color(0xf5c869);
    const colTeal = new THREE.Color(0x439784);
    const colSageMint = new THREE.Color(0xc9ddd2);
    const colAlarm = new THREE.Color(0xbf6852);
    const colForest = new THREE.Color(0x202d29);
    const colLakeDay = new THREE.Color(0x529299);
    const colLakeRain = new THREE.Color(0x32656f);

    interface PinBox {
      el: HTMLDivElement;
      x: number;
      y: number;
      w: number;
      h: number;
      priority: number;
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
      const sx = safeNum((tmpProj.x * 0.5 + 0.5) * viewW, viewW * 0.5);
      const sy = safeNum((-tmpProj.y * 0.5 + 0.5) * viewH, viewH * 0.5);
      const top = alignY === "above" ? sy + offsetY - h : sy + offsetY;
      return {
        x: sx + offsetX - w * 0.5,
        y: top,
        visible: tmpProj.z < 1 && Number.isFinite(tmpProj.x) && Number.isFinite(tmpProj.y),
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

              const weightA = a.priority === b.priority ? 0.5 : a.priority > b.priority ? 0.9 : 0.1;
              const weightB = 1 - weightA;

              const aAtTop = a.y <= 53;
              const bAtBottom = b.y >= viewH - 68 - b.h - 1;
              const canSeparateY = !(
                (b.priority > a.priority && bAtBottom && aAtTop) ||
                (b.priority >= a.priority && bAtBottom)
              );

              if (canSeparateY && overlapY <= overlapX * 1.35) {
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
    const readScroll = () => THREE.MathUtils.clamp(scrollProgress?.get() ?? 0, 0, 1);
    let currentScroll = readScroll();

    const tick = (now: number) => {
      if (!renderer || !isVisible || !isTabActive) return;
      rafId = requestAnimationFrame(tick);
      const targetScroll = readScroll();
      const interacting = dragging || Math.abs(targetScroll - currentScroll) > 0.005
        || Math.abs(targetYawOffset - currentYawOffset) > 0.005
        || Math.abs(targetPitchOffset - currentPitchOffset) > 0.005;
      // Keep direct manipulation responsive, limit idle work on high-refresh displays.
      const frameMs = 1000 / (interacting || elapsed < 1.45 ? 60 : 30);
      if (now - lastTs < frameMs - 1) return;
      const frameSeconds = (now - lastTs) / 1000;
      const dt = Math.min(frameSeconds, 0.1);
      lastTs = now;
      elapsed += frameSeconds;

      const mode = scenarioRef.current;
      const isMonsoon = mode === "monsoon";
      const isStockout = mode === "stockout";

      rainBlend = THREE.MathUtils.lerp(rainBlend, isMonsoon ? 1 : 0, dt * 3.6);
      stockoutBlend = THREE.MathUtils.lerp(stockoutBlend, isStockout ? 1 : 0, dt * 4.2);
      currentScroll = THREE.MathUtils.lerp(currentScroll, targetScroll, Math.min(1, dt * 6.5));

      // Cinematic camera fly-in on mount (~1.45s silky easeOutQuint)
      const introProgress = THREE.MathUtils.clamp(elapsed / 1.45, 0, 1);
      const introEase = easeOutQuint(introProgress);
      const introInv = 1 - introEase;

      // Subtle living maquette float
      const cameraLift = 0.34 * introInv - Math.sin(elapsed * 0.65) * 0.036;

      // Scroll-driven camera parallax + idle sway + mouse parallax + clamped orbit
      const idleYaw = Math.sin(elapsed * 0.34) * 0.048;
      const idlePitch = Math.sin(elapsed * 0.26) * 0.02;
      currentYawOffset = THREE.MathUtils.lerp(currentYawOffset, targetYawOffset, dt * 5.2);
      currentPitchOffset = THREE.MathUtils.lerp(currentPitchOffset, targetPitchOffset, dt * 5.2);

      const scrollYaw = currentScroll * 0.42;
      const scrollPitch = -currentScroll * 0.14;
      const scrollZoom = 1 - currentScroll * 0.035;

      const yaw = baseYaw - 0.42 * introInv + currentYawOffset + idleYaw + parallaxX * 0.06 + scrollYaw;
      const pitch = THREE.MathUtils.clamp(
        basePitch + 0.32 * introInv + currentPitchOffset + idlePitch + parallaxY * 0.034 + scrollPitch,
        0.38,
        1.05
      );
      const orbitFit = 1 + Math.max(0, pitch - 0.65) * 0.64;
      const activeDist = baseDist * Math.max(1 + 0.3 * introInv, orbitFit) * scrollZoom;

      camera.position.set(
        Math.sin(yaw) * Math.cos(pitch) * activeDist,
        Math.sin(pitch) * activeDist + cameraLift,
        Math.cos(yaw) * Math.cos(pitch) * activeDist
      );
      tmpLook.set(lookTarget.x, lookTarget.y + currentScroll * 0.22 + cameraLift, lookTarget.z);
      camera.lookAt(tmpLook);

      // Gentle overcast sky illumination pulse in Monsoon mode (tasteful & realistic)
      const cycle = elapsed % 6.8;
      const softFlash =
        cycle > 4.2 && cycle < 4.55
          ? Math.sin(((cycle - 4.2) / 0.35) * Math.PI) * 0.42
          : cycle > 4.65 && cycle < 4.88
            ? Math.sin(((cycle - 4.65) / 0.23) * Math.PI) * 0.22
            : 0;
      const flashBoost = softFlash * rainBlend;

      // Dynamic lighting shifts for Monsoon / Stock-out
      hemiLight.color.lerpColors(colNormalSky, colMonsoonSky, rainBlend);
      hemiLight.groundColor.lerpColors(colNormalGround, colMonsoonGround, rainBlend);
      hemiLight.intensity = THREE.MathUtils.lerp(0.96, 0.88, rainBlend) + flashBoost * 0.85;
      keyLight.color.lerpColors(colNormalKey, colMonsoonKey, rainBlend);
      keyLight.intensity = THREE.MathUtils.lerp(1.56, 0.98, rainBlend) + flashBoost * 0.95;
      rimLight.intensity = THREE.MathUtils.lerp(0.66, 1.05, rainBlend) + flashBoost * 0.65;
      lakeMat.color.lerpColors(colLakeDay, colLakeRain, rainBlend);

      if (scene.fog instanceof THREE.FogExp2) {
        scene.fog.density = 0.0001 + rainBlend * 0.024;
      }

      const alarmPulse = 0.78 + Math.sin(elapsed * 5.8) * 0.34;
      ds1Point.color.lerpColors(colAmber, colAlarm, stockoutBlend);
      ds1Point.intensity = THREE.MathUtils.lerp(0.95, 2.55 * alarmPulse, stockoutBlend);
      ds2Point.intensity = THREE.MathUtils.lerp(0.32, 1.75, stockoutBlend);

      trimMat.color.lerpColors(colAmber, stockoutBlend > 0.4 ? colTeal : colAmber, stockoutBlend);
      trimMat.opacity = 0.14 + stockoutBlend * 0.18 + rainBlend * 0.06;

      // Ambient clouds drift lazily around perimeter
      clouds.forEach((c) => {
        c.group.position.x = c.baseX + Math.sin(elapsed * c.speed + c.phase) * c.amp;
        c.group.position.y = c.baseY + Math.cos(elapsed * c.speed * 0.7 + c.phase) * 0.1 - rainBlend * 0.28;
        c.group.position.z = c.baseZ + Math.cos(elapsed * c.speed * 0.55 + c.phase) * (c.amp * 0.35);
        c.mats[0].color.lerpColors(colCloudDay, colCloudRain, rainBlend);
        c.mats[0].opacity = THREE.MathUtils.lerp(0.56, 0.44, rainBlend);
      });

      mistPads.forEach((mp) => {
        mp.mesh.position.y = mp.baseY + Math.sin(elapsed * 0.42 + mp.phase) * 0.06;
        mp.mat.opacity = 0.16 + rainBlend * 0.26;
      });

      // Dramatic DS-1 double expanding ground shockwave rings & alert octahedron
      const showStockout = stockoutBlend > 0.02;
      shockA.visible = showStockout;
      shockB.visible = showStockout;
      alertGroup.visible = showStockout;
      if (showStockout) {
        const sA = (elapsed * 0.95) % 1;
        const sB = (elapsed * 0.95 + 0.5) % 1;
        shockA.scale.setScalar(0.8 + sA * 3.8);
        shockAMat.opacity = Math.pow(1 - sA, 1.4) * 0.85 * stockoutBlend;
        shockB.scale.setScalar(0.8 + sB * 3.8);
        shockBMat.opacity = Math.pow(1 - sB, 1.4) * 0.72 * stockoutBlend;

        alertGroup.position.y = 1.78 + Math.sin(elapsed * 3.8) * 0.1;
        alertGroup.scale.setScalar(THREE.MathUtils.lerp(0.01, 1.0, stockoutBlend));
        alertCore.rotation.y += dt * 2.2;
        alertCore.rotation.x += dt * 1.1;
        alertWire.rotation.y -= dt * 1.6;
        alertWire.rotation.z += dt * 0.9;
        alertCoreMat.opacity = stockoutBlend * 0.95;
        alertWireMat.opacity = stockoutBlend * 0.7;
      }

      // Arc transitions with vivid snapping emerald failover
      primaryArcMat.opacity = THREE.MathUtils.lerp(0.94, 0.08, stockoutBlend);
      primaryArc.visible = primaryArcMat.opacity > 0.03;
      primaryArcMat.color.lerpColors(colAmber, colTeal, rainBlend * 0.62);
      primaryArcMat.emissive.copy(primaryArcMat.color);

      blockedLineMat.opacity = stockoutBlend * (0.58 + Math.sin(elapsed * 5.2) * 0.18);
      relayArcMat.opacity = stockoutBlend * (0.86 + Math.sin(elapsed * 4.5) * 0.12);
      relayArcMat.emissiveIntensity = 0.75 + Math.sin(elapsed * 6.0) * 0.25;
      rescueArcMat.opacity = stockoutBlend * 0.98;
      rescueArcMat.emissiveIntensity = 0.82 + Math.sin(elapsed * 4.2) * 0.2;

      // EV pods moving smoothly along curves with lush comet trails
      const heroSpeed = isStockout ? 0.34 : isMonsoon ? 0.19 : 0.26;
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
      heroPodParts.glowMat.color.copy(heroPodParts.bandMat.color);

      for (let i = 0; i < heroTrails.length; i++) {
        const tt = (heroT - (i + 1) * 0.024 + 1) % 1;
        activeHeroCurve.getPointAt(tt, tmpPos);
        heroTrails[i].mesh.position.copy(tmpPos);
        heroTrails[i].mat.color.copy(isStockout ? colTeal : isMonsoon ? colTeal : colAmberBright);
      }

      secT = (secT + dt * (isMonsoon ? 0.16 : 0.22)) % 1;
      secCurve.getPointAt(secT, tmpPos);
      secCurve.getTangentAt(secT, tmpTan);
      secPodParts.pod.position.copy(tmpPos);
      secPodParts.pod.lookAt(tmpPos.x + tmpTan.x, tmpPos.y + tmpTan.y, tmpPos.z + tmpTan.z);
      for (let i = 0; i < secTrails.length; i++) {
        const tt = (secT - (i + 1) * 0.036 + 1) % 1;
        secCurve.getPointAt(tt, tmpPos);
        secTrails[i].mesh.position.copy(tmpPos);
      }

      // Failover O(1) data beads rushing along DS-1 -> DS-2 relay
      for (let i = 0; i < relayBeads.length; i++) {
        const rt = (elapsed * 0.92 + i / relayBeads.length) % 1;
        relayCurve.getPointAt(rt, tmpPos);
        relayBeads[i].mesh.position.copy(tmpPos);
        relayBeads[i].mesh.visible = showStockout;
        relayBeads[i].mat.opacity = stockoutBlend * Math.sin(rt * Math.PI) * 0.92;
      }

      // Rising glowing data motes around hubs
      const mPosArr = (moteGeo.attributes.position as THREE.BufferAttribute).array as Float32Array;
      const mColArr = (moteGeo.attributes.color as THREE.BufferAttribute).array as Float32Array;
      for (let i = 0; i < moteCount; i++) {
        const ms = moteSeeds[i];
        const st = STORES[ms.hubIdx];
        ms.y += ms.speed * dt * (ms.hubIdx === 0 && isStockout ? 1.8 : 1.0);
        if (ms.y > 2.85) ms.y = 0.32;
        const swirl = ms.angle + elapsed * 0.65 + ms.y * 0.8;
        mPosArr[i * 3] = st.x + Math.cos(swirl) * ms.radius;
        mPosArr[i * 3 + 1] = ms.y;
        mPosArr[i * 3 + 2] = st.z + Math.sin(swirl) * ms.radius;

        const targetC =
          ms.hubIdx === 0 ? (isStockout ? colAlarm : colAmberBright) : ms.hubIdx === 1 && isStockout ? colTeal : colSageMint;
        mColArr[i * 3] = THREE.MathUtils.lerp(mColArr[i * 3], targetC.r, dt * 5);
        mColArr[i * 3 + 1] = THREE.MathUtils.lerp(mColArr[i * 3 + 1], targetC.g, dt * 5);
        mColArr[i * 3 + 2] = THREE.MathUtils.lerp(mColArr[i * 3 + 2], targetC.b, dt * 5);
      }
      moteGeo.attributes.position.needsUpdate = true;
      moteGeo.attributes.color.needsUpdate = true;

      // Animate hub pulsing rings, light pillars, orbiting dispatch rings & selection lift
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
        h.pillarOuterMat.color.copy(h.beaconMat.color);
        h.pillarCoreMat.color.lerpColors(colSageMint, isDs1 && isStockout ? colAlarm : colAmberBright, isDs1 || isFocused ? 0.72 : 0.15);
        h.orbitRingMat.color.copy(h.beaconMat.color);
        h.orbitBeadMat.color.copy(h.pillarCoreMat.color);

        // Dynamic light pillar heights & breathing intensity
        const basePillarScale = isDs1
          ? isStockout
            ? 1.28 + Math.sin(elapsed * 6.5) * 0.16
            : 1.06 + Math.sin(elapsed * 2.1) * 0.06
          : isDs2 && isStockout
            ? 1.22 + Math.sin(elapsed * 3.0) * 0.08
            : isFocused
              ? 1.02
              : 0.74 + Math.sin(elapsed * 1.8 + i) * 0.05;
        h.pillarOuter.scale.y = THREE.MathUtils.lerp(h.pillarOuter.scale.y, basePillarScale, dt * 6);
        h.pillarCore.scale.y = h.pillarOuter.scale.y * 0.96;

        const targetOuterOp = isDs1
          ? isStockout
            ? 0.42 + Math.sin(elapsed * 7.2) * 0.16
            : 0.34
          : isDs2 && isStockout
            ? 0.38
            : isFocused
              ? 0.3
              : 0.17;
        h.pillarOuterMat.opacity = THREE.MathUtils.lerp(h.pillarOuterMat.opacity, targetOuterOp, dt * 6);
        h.pillarCoreMat.opacity = Math.min(0.85, h.pillarOuterMat.opacity * 1.9);

        // Orbiting telemetry ring precession
        h.orbitGroup.rotation.z += dt * (isDs1 || isDs2 ? 1.35 : 0.72);
        h.orbitRingMat.opacity = isDs1 || (isDs2 && isStockout) || isFocused ? 0.62 : 0.28;

        const speed = isDs1 && isStockout ? 1.4 : 0.68;
        const pA = (elapsed * speed + i * 0.21) % 1;
        const pB = (elapsed * speed + i * 0.21 + 0.5) % 1;
        h.ringA.scale.setScalar(0.85 + pA * 1.5);
        h.ringAMat.opacity = (1 - pA) * (isDs1 && isStockout ? 0.72 : 0.42);
        h.ringB.scale.setScalar(0.85 + pB * 1.5);
        h.ringBMat.opacity = (1 - pB) * (isDs1 && isStockout ? 0.62 : 0.34);

        h.orb.position.y = 0.9 + Math.sin(elapsed * 2.4 + i) * 0.06;
        h.orb.rotation.y += dt * 1.15;
      });

      // Customer ring subtle pulse
      const cp = (elapsed * 0.58) % 1;
      custRing.scale.setScalar(0.65 + cp * 1.18);
      custRingM.opacity = (1 - cp) * (isStockout ? 0.46 : 0.32);
      custRingM.color.lerp(isStockout ? colTeal : colForest, dt * 4);

      // Lake shimmer + monsoon raindrop splash ripples
      rippleRings.forEach((rm, i) => {
        const isLake = i < 5;
        const speed = isMonsoon ? 1.05 : 0.32;
        const rp = (elapsed * speed + i * 0.29) % 1;
        rm.scale.setScalar(0.45 + rp * (isMonsoon ? (isLake ? 2.4 : 1.7) : 1.5));
        const mat = rm.material as THREE.MeshBasicMaterial;
        mat.opacity = isLake
          ? (1 - rp) * (isMonsoon ? 0.56 : 0.24)
          : (1 - rp) * 0.46 * rainBlend;
        rm.visible = isLake || rainBlend > 0.05;
      });

      // Expanded Monsoon slanted rain streaks
      rainMat.opacity = rainBlend * 0.58;
      rainLines.visible = rainBlend > 0.02;
      if (rainLines.visible) {
        const arr = (rainGeo.attributes.position as THREE.BufferAttribute).array as Float32Array;
        for (let i = 0; i < rainCount; i++) {
          const rs = rainSeeds[i];
          rs.y -= rs.speed * dt;
          rs.x += rs.speed * 0.25 * dt;
          if (rs.y < 0.06) {
            rs.y = 6.9;
            rs.x = -6.3 + ((i * 73) % 126) * 0.1;
          }
          const idx = i * 6;
          arr[idx] = rs.x;
          arr[idx + 1] = rs.y;
          arr[idx + 2] = rs.z;
          arr[idx + 3] = rs.x - rs.len * 0.25;
          arr[idx + 4] = rs.y + rs.len;
          arr[idx + 5] = rs.z;
        }
        rainGeo.attributes.position.needsUpdate = true;
      }

      renderer.render(scene, camera);

      // Project live 3D coordinates to DOM pins with safe-edge clamp + 6-iter AABB collision solver
      const activeHub = hubs.find((h) => h.spec.id === focusId) ?? hubs[0];
      const storeEl = pinStoreRef.current;
      const riderEl = pinRiderRef.current;
      const custEl = pinCustomerRef.current;
      if (storeEl && riderEl && custEl) {
        const sw = storeEl.offsetWidth || 152;
        const sh = storeEl.offsetHeight || 38;
        const rw = riderEl.offsetWidth || 156;
        const rh = riderEl.offsetHeight || 38;
        const cw = custEl.offsetWidth || 166;
        const ch = custEl.offsetHeight || 38;

        const pStore = projectAnchor(activeHub.anchor, sw, sh, -18, -14, "above");
        const pCust = projectAnchor(
          tmpPos.set(CUSTOMER_POS.x, 1.28, CUSTOMER_POS.z),
          cw,
          ch,
          0,
          -16,
          "above"
        );
        const pRider = projectAnchor(heroPodParts.pod.position, rw, rh, -6, 26, "below");

        const boxes: PinBox[] = [
          { el: storeEl, x: pStore.x, y: pStore.y, w: sw, h: sh, priority: 0 },
          { el: custEl, x: pCust.x, y: pCust.y, w: cw, h: ch, priority: 0 },
          { el: riderEl, x: pRider.x, y: pRider.y, w: rw, h: rh, priority: 1 },
        ];
        resolvePinCollisions(boxes);

        const keys = ["store", "customer", "rider"] as const;
        const vis = [pStore.visible, pCust.visible, pRider.visible];
        const introPinAlpha = THREE.MathUtils.clamp((introProgress - 0.35) / 0.45, 0, 1);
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
          const fx = THREE.MathUtils.clamp(safeNum(s.x, 14), 14, Math.max(14, viewW - 14 - b.w));
          const fy = THREE.MathUtils.clamp(safeNum(s.y, 52), 52, Math.max(52, viewH - 68 - b.h));
          b.el.style.transform = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0)`;
          b.el.style.opacity = vis[i] ? introPinAlpha.toFixed(3) : "0";
        }
      }
    };

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisChange);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      batches.forEach((mesh) => mesh.dispose());
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
      renderer?.dispose();
      if (canvas.parentNode === host) {
        host.removeChild(canvas);
      }
    };
  }, [reduced, scrollProgress, webglReady]);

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
