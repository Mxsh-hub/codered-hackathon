"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { createRouteLayer, createSymbols } from "./telemetry";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
  ARTERIAL_X_ROADS,
  ARTERIAL_Z_ROADS,
} from "@/services/simulation/cityGraph";
import { BENGALURU_DARK_STORES } from "@/services/simulation/scenarios";
import { deriveFallbackH3Cells, type H3OverlayCell } from "@/services/simulation/heatmap";
import type { PolicySnapshot, RiderStatus } from "@/services/simulation/types";
import type { SelectedMapEntity } from "@/stores/PulseOpsContext";
import {
  buildBengaluruCityEnvironment,
  buildDarkStoreModel,
  buildRiderModel,
  KM_TO_WORLD,
  kmToWorldX,
  kmToWorldZ,
  type DarkStoreVisualRig,
  type RiderVisualRig,
} from "./cityModels";
import {
  createContactShadowTexture,
  createGroundTextures,
  createRoadTexture,
} from "./proceduralTextures";

export type CameraPresetId =
  | "overview"
  | "topdown"
  | "ds0"
  | "ds1"
  | "ds2"
  | "ds3"
  | "ds4"
  | "street";

export type { H3OverlayCell } from "@/services/simulation/heatmap";

interface BengaluruCity3DProps {
  snapshotRef: React.MutableRefObject<PolicySnapshot>;
  snapshot: PolicySnapshot;
  cameraPreset?: CameraPresetId;
  cameraPresetTrigger?: number;
  zoomStepTrigger?: { dir: "in" | "out"; seq: number } | null;
  selectedEntity?: SelectedMapEntity | null;
  onSelectEntity?: (entity: SelectedMapEntity | null) => void;
  showStores?: boolean;
  showRiders?: boolean;
  showDestinations?: boolean;
  showRoutes?: boolean;
  showBatchedOnly?: boolean;
  showDelayedOnly?: boolean;
  showDisruptions?: boolean;
  showLabels?: boolean;
  showBatchArcs?: boolean;
  showH3Heatmap?: boolean;
  h3OverlayCells?: H3OverlayCell[];
  h3ForecastCells?: H3OverlayCell[];
  forecastHorizonMin?: number;
  filterLocality?: string;
  reducedMotion?: boolean;
  interactive?: boolean;
}

const CAMERA_PRESETS: Record<
  CameraPresetId,
  { pos: [number, number, number]; target: [number, number, number] }
> = {
  overview: { pos: [-14, 66, 73], target: [3, 0, 0] },
  topdown: { pos: [0, 128, 1.5], target: [0, 0, 0] },
  ds0: {
    pos: [
      kmToWorldX(BENGALURU_DARK_STORES[0].pos.x) + 18,
      24,
      kmToWorldZ(BENGALURU_DARK_STORES[0].pos.z) + 22,
    ],
    target: [
      kmToWorldX(BENGALURU_DARK_STORES[0].pos.x),
      1.5,
      kmToWorldZ(BENGALURU_DARK_STORES[0].pos.z),
    ],
  },
  ds1: {
    pos: [
      kmToWorldX(BENGALURU_DARK_STORES[1].pos.x) + 18,
      24,
      kmToWorldZ(BENGALURU_DARK_STORES[1].pos.z) + 22,
    ],
    target: [
      kmToWorldX(BENGALURU_DARK_STORES[1].pos.x),
      1.5,
      kmToWorldZ(BENGALURU_DARK_STORES[1].pos.z),
    ],
  },
  ds2: {
    pos: [
      kmToWorldX(BENGALURU_DARK_STORES[2].pos.x) + 18,
      24,
      kmToWorldZ(BENGALURU_DARK_STORES[2].pos.z) + 22,
    ],
    target: [
      kmToWorldX(BENGALURU_DARK_STORES[2].pos.x),
      1.5,
      kmToWorldZ(BENGALURU_DARK_STORES[2].pos.z),
    ],
  },
  ds3: {
    pos: [
      kmToWorldX(BENGALURU_DARK_STORES[3].pos.x) + 18,
      24,
      kmToWorldZ(BENGALURU_DARK_STORES[3].pos.z) + 22,
    ],
    target: [
      kmToWorldX(BENGALURU_DARK_STORES[3].pos.x),
      1.5,
      kmToWorldZ(BENGALURU_DARK_STORES[3].pos.z),
    ],
  },
  ds4: {
    pos: [
      kmToWorldX(BENGALURU_DARK_STORES[4].pos.x) + 18,
      24,
      kmToWorldZ(BENGALURU_DARK_STORES[4].pos.z) + 22,
    ],
    target: [
      kmToWorldX(BENGALURU_DARK_STORES[4].pos.x),
      1.5,
      kmToWorldZ(BENGALURU_DARK_STORES[4].pos.z),
    ],
  },
  street: { pos: [-4, 15, 22], target: [-12, 1.5, -6] },
};

const RIDER_STATUS_COLORS: Record<RiderStatus, number> = {
  OFF_SHIFT: 0x475569,
  IDLE: 0x3a9470,
  APPROACHING_STORE: 0x458996,
  DELIVERING_SINGLE: 0x458996,
  DELIVERING_BATCH: 0xd99b26,
  REPOSITIONING: 0x68859a,
  ON_BREAK: 0x687785,
};

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _targetSky = new THREE.Color();
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();
const _pointerNdc = new THREE.Vector2();
const _projVec = new THREE.Vector3();

const MAX_ORDER_PINS = 420;
const MAX_ROUTE_SEGMENTS = 1400;
const RAIN_PARTICLE_COUNT = 800;

const _hexLow = new THREE.Color(0x5a9d82);
const _hexMid = new THREE.Color(0xb8be5c);
const _hexHigh = new THREE.Color(0xe5ad48);
const _hexFcLow = new THREE.Color(0x5a9d82);
const _hexFcMid = new THREE.Color(0xc8be5d);
const _hexFcHigh = new THREE.Color(0xe5ad48);
const _hexFcPeak = new THREE.Color(0xbf6852);
const _hexWaterLow = new THREE.Color(0x477d85);
const _hexWaterHigh = new THREE.Color(0x2d5e67);
const _hexGridlock = new THREE.Color(0xbf6852);
const _tmpColorA = new THREE.Color();
const _tmpColorB = new THREE.Color();

interface BatchArcRingAnim {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  baseOpacity: number;
  phase: number;
}

interface H3TileAnim {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  edgeMat: THREE.LineBasicMaterial;
  nowIntensity: number;
  fcIntensity: number;
  nowKind: H3OverlayCell["kind"];
  fcKind: H3OverlayCell["kind"];
  phase: number;
}

function disposeGroupResources(group: THREE.Group) {
  const resources = new Set<{ dispose(): void }>();
  group.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Points ||
      obj instanceof THREE.Line
    ) {
      resources.add(obj.geometry);
      const materials = Array.isArray(obj.material)
        ? obj.material
        : [obj.material];
      for (const material of materials) {
        resources.add(material);
      }
    }
  });
  resources.forEach((resource) => resource.dispose());
  group.clear();
}

function computeH3Color(
  kind: H3OverlayCell["kind"],
  intensity: number,
  out: THREE.Color,
) {
  const t = THREE.MathUtils.clamp(intensity, 0, 1);
  if (kind === "waterlog") {
    out.copy(_hexWaterLow).lerp(_hexWaterHigh, t * 0.65);
    return;
  }
  if (kind === "gridlock") {
    out.copy(_hexGridlock);
    return;
  }
  if (t <= 0.52) {
    out.copy(_hexLow).lerp(_hexMid, t / 0.52);
  } else {
    out.copy(_hexMid).lerp(_hexHigh, (t - 0.52) / 0.48);
  }
}

function computeH3ForecastColor(
  kind: H3OverlayCell["kind"],
  intensity: number,
  out: THREE.Color,
) {
  const t = THREE.MathUtils.clamp(intensity, 0, 1);
  if (kind === "waterlog") {
    out.copy(_hexWaterLow).lerp(_hexWaterHigh, t * 0.72);
    return;
  }
  if (kind === "gridlock") {
    out.copy(_hexGridlock);
    return;
  }
  if (t <= 0.42) {
    out.copy(_hexFcLow).lerp(_hexFcMid, t / 0.42);
  } else if (t <= 0.72) {
    out.copy(_hexFcMid).lerp(_hexFcHigh, (t - 0.42) / 0.3);
  } else {
    out.copy(_hexFcHigh).lerp(_hexFcPeak, (t - 0.72) / 0.28);
  }
}

function deriveFallbackForecastH3Cells(
  snap: PolicySnapshot,
  nowCells: H3OverlayCell[],
  showDisruptions: boolean,
): H3OverlayCell[] {
  const byKey = new Map<string, H3OverlayCell>();
  for (const c of nowCells) {
    let lift = 0.08;
    let kind: H3OverlayCell["kind"] = c.kind;
    for (const st of snap.stores) {
      const dist = Math.hypot(st.pos.x - c.x_km, st.pos.z - c.z_km);
      if (dist <= 1.25) {
        const boost =
          st.id === 0 ? 0.52 : st.id === 1 ? 0.46 : st.id === 4 ? 0.34 : 0.2;
        lift = Math.max(lift, (1 - dist / 1.35) * boost);
        if (showDisruptions && snap.isRaining && (st.id === 4 || st.id === 1) && dist < 0.75) {
          kind = "waterlog";
        } else if (showDisruptions && st.stockoutActive && dist < 0.7) {
          kind = "gridlock";
        }
      }
    }
    byKey.set(c.h3_cell, {
      ...c,
      intensity: THREE.MathUtils.clamp(c.intensity + lift, 0.22, 0.98),
      kind,
    });
  }

  // Ensure visible forecast columns around Koramangala (DS-1) and HSR Layout (DS-2)
  const bloomOffsets: Array<[number, number, number]> = [
    [0, 0, 0.92],
    [0.5, 0, 0.76],
    [-0.5, 0, 0.74],
    [0, 0.5, 0.72],
    [0, -0.5, 0.68],
  ];
  for (const st of snap.stores) {
    if (st.id !== 0 && st.id !== 1) continue;
    for (let i = 0; i < bloomOffsets.length; i++) {
      const [dx, dz, peak] = bloomOffsets[i];
      const cx = Math.round((st.pos.x + dx) * 2) / 2;
      const cz = Math.round((st.pos.z + dz) * 2) / 2;
      const key = `fc-${st.id}-${i}`;
      let exists = false;
      byKey.forEach((cell) => {
        if (Math.hypot(cell.x_km - cx, cell.z_km - cz) < 0.28) {
          cell.intensity = Math.max(cell.intensity, peak);
          exists = true;
        }
      });
      if (!exists) {
        byKey.set(key, {
          h3_cell: key,
          x_km: cx,
          z_km: cz,
          intensity: peak,
          speed_mult: 0.74,
          kind: "demand",
        });
      }
    }
  }
  return Array.from(byKey.values());
}
interface LabelScreenPos {
  id: number;
  code: string;
  zone: string;
  x: number;
  y: number;
  visible: boolean;
  stockout: boolean;
  utilPct: number;
}

/**
 * Clean 2D SVG fallback rendered automatically if WebGL context cannot be created.
 */
function BengaluruCityFallback2D({
  snapshot,
  selectedEntity,
  onSelectEntity,
  showRoutes,
}: {
  snapshot: PolicySnapshot;
  selectedEntity?: SelectedMapEntity | null;
  onSelectEntity?: (entity: SelectedMapEntity | null) => void;
  showRoutes: boolean;
}) {
  const toSvg = (kmX: number, kmZ: number) => ({
    x: ((kmX + 3.0) / 6.0) * 920 + 40,
    y: ((kmZ + 3.0) / 6.0) * 480 + 40,
  });

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#141a22]">
      <svg
        viewBox="0 0 1000 560"
        className="h-full w-full select-none"
        role="img"
        aria-label="Simulated 2D South-East Bengaluru operations map fallback"
      >
        <rect width="1000" height="560" fill="#DCE3E0" />
        {ARTERIAL_X_ROADS.map((rx) => {
          const p = toSvg(rx, 0);
          return (
            <line
              key={`x-${rx}`}
              x1={p.x}
              y1={20}
              x2={p.x}
              y2={540}
              stroke="#B8C5C4"
              strokeWidth="12"
            />
          );
        })}
        {ARTERIAL_Z_ROADS.map((rz) => {
          const p = toSvg(0, rz);
          return (
            <line
              key={`z-${rz}`}
              x1={20}
              y1={p.y}
              x2={980}
              y2={p.y}
              stroke="#B8C5C4"
              strokeWidth="12"
            />
          );
        })}
        {showRoutes &&
          snapshot.activeOrders.slice(0, 60).map((ord) => {
            if (!ord.routePoints || ord.routePoints.length < 2) return null;
            const d = ord.routePoints
              .map((pt, idx) => {
                const s = toSvg(pt.x, pt.z);
                return `${idx === 0 ? "M" : "L"} ${s.x.toFixed(1)} ${s.y.toFixed(1)}`;
              })
              .join(" ");
            return (
              <path
                key={ord.id}
                d={d}
                fill="none"
                stroke={ord.batchSize > 1 ? "#E8A317" : "#2F7F86"}
                strokeWidth="2"
                strokeOpacity="0.7"
              />
            );
          })}
        {snapshot.stores.map((st) => {
          const p = toSvg(st.pos.x, st.pos.z);
          const sel =
            selectedEntity?.type === "store" && selectedEntity.id === st.id;
          return (
            <g
              key={st.id}
              transform={`translate(${p.x}, ${p.y})`}
              onClick={() => onSelectEntity?.({ type: "store", id: st.id })}
              className="cursor-pointer"
            >
              <rect
                x="-12"
                y="-12"
                width="24"
                height="24"
                rx="4"
                fill={st.stockoutActive ? "#D2452B" : "#12202B"}
                stroke={sel ? "#E8A317" : "#F7F9F8"}
                strokeWidth="2"
              />
              <text
                x="18"
                y="4"
                className="fill-[#12202B] text-[12px] font-semibold"
              >
                {st.code} {st.zone}
              </text>
            </g>
          );
        })}
        {snapshot.riders
          .filter((r) => r.status !== "OFF_SHIFT")
          .slice(0, 60)
          .map((r) => {
            const p = toSvg(r.pos.x, r.pos.z);
            return (
              <circle
                key={r.id}
                cx={p.x}
                cy={p.y}
                r="4.5"
                fill={r.batchSize > 1 ? "#2F7F86" : "#E8A317"}
                stroke="#F7F9F8"
                strokeWidth="1.5"
                onClick={() => onSelectEntity?.({ type: "rider", id: r.id })}
                className="cursor-pointer"
              />
            );
          })}
      </svg>
    </div>
  );
}

export function BengaluruCity3D({
  snapshotRef,
  snapshot,
  cameraPreset = "overview",
  cameraPresetTrigger = 0,
  zoomStepTrigger = null,
  selectedEntity = null,
  onSelectEntity,
  showStores = true,
  showRiders = true,
  showDestinations = true,
  showRoutes = true,
  showBatchedOnly = false,
  showDelayedOnly = false,
  showDisruptions = true,
  showLabels = true,
  showBatchArcs = false,
  showH3Heatmap = false,
  h3OverlayCells,
  h3ForecastCells,
  forecastHorizonMin = 0,
  filterLocality = "All locations",
  reducedMotion = false,
  interactive = true,
}: BengaluruCity3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const [storeLabels, setStoreLabels] = useState<LabelScreenPos[]>([]);
  const [selectedLabel, setSelectedLabel] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);

  const onSelectRef = useRef(onSelectEntity);
  onSelectRef.current = onSelectEntity;

  const propsRef = useRef({
    showStores,
    showRiders,
    showDestinations,
    showRoutes,
    showBatchedOnly,
    showDelayedOnly,
    showDisruptions,
    showLabels,
    showBatchArcs,
    showH3Heatmap,
    h3OverlayCells,
    h3ForecastCells,
    forecastHorizonMin,
    filterLocality,
    reducedMotion,
    selectedEntity,
  });
  propsRef.current = {
    showStores,
    showRiders,
    showDestinations,
    showRoutes,
    showBatchedOnly,
    showDelayedOnly,
    showDisruptions,
    showLabels,
    showBatchArcs,
    showH3Heatmap,
    h3OverlayCells,
    h3ForecastCells,
    forecastHorizonMin,
    filterLocality,
    reducedMotion,
    selectedEntity,
  };

  const camTransitionRef = useRef<{
    active: boolean;
    pos: THREE.Vector3;
    target: THREE.Vector3;
  }>({
    active: false,
    pos: new THREE.Vector3(...CAMERA_PRESETS.overview.pos),
    target: new THREE.Vector3(...CAMERA_PRESETS.overview.target),
  });

  const zoomRequestRef = useRef<"in" | "out" | null>(null);

  useEffect(() => {
    const preset = CAMERA_PRESETS[cameraPreset] ?? CAMERA_PRESETS.overview;
    camTransitionRef.current.pos.set(...preset.pos);
    camTransitionRef.current.target.set(...preset.target);
    camTransitionRef.current.active = true;
  }, [cameraPreset, cameraPresetTrigger]);

  useEffect(() => {
    if (zoomStepTrigger) {
      zoomRequestRef.current = zoomStepTrigger.dir;
    }
  }, [zoomStepTrigger]);

  const localityTargetStoreId = useMemo(() => {
    if (filterLocality === "All locations") return null;
    const match = BENGALURU_DARK_STORES.find((s) => s.zone === filterLocality);
    return match ? match.id : null;
  }, [filterLocality]);
  const localityStoreIdRef = useRef<number | null>(localityTargetStoreId);
  localityStoreIdRef.current = localityTargetStoreId;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      const probeCanvas = document.createElement("canvas");
      const gl = probeCanvas.getContext("webgl2") ?? probeCanvas.getContext("webgl");
      if (!gl) {
        setWebglFailed(true);
        return;
      }
      gl.getExtension("WEBGL_lose_context")?.loseContext();

      const width = Math.max(320, container.clientWidth);
      const height = Math.max(240, container.clientHeight);

      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: "high-performance",
      });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.97;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setSize(width, height, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      renderer.domElement.style.display = "block";
      renderer.shadowMap.enabled = true;
      // Only fixed buildings, trees and warehouses cast directional shadows.
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      container.appendChild(renderer.domElement);
    } catch {
      setWebglFailed(true);
      return;
    }

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(240, container.clientHeight);

    const scene = new THREE.Scene();
    const baseSky = new THREE.Color(0xe1ebe7);
    scene.background = baseSky.clone();
    scene.fog = new THREE.Fog(0xe1ebe7, 102, 224);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const environment = pmremGenerator.fromScene(room, 0.04);
    room.dispose();
    scene.environment = environment.texture;
    scene.environmentIntensity = 0.52;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.5, 420);
    camera.position.set(...CAMERA_PRESETS.overview.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_PRESETS.overview.target);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.enableZoom = interactive;
    controls.enablePan = interactive;
    controls.enableRotate = interactive;
    controls.maxPolarAngle = Math.PI / 2 - 0.06;
    controls.minPolarAngle = 0.02; // Allows true zenith 2D top-down mode
    controls.minDistance = 16;
    controls.maxDistance = 165;
    controls.update();

    const onControlStart = () => {
      camTransitionRef.current.active = false;
    };
    controls.addEventListener("start", onControlStart);

    // Daylight-neutral outdoor lighting so architectural buildings & asphalt roads stay crisp
    const hemiLight = new THREE.HemisphereLight(0xdce6f0, 0x8c806c, 1.35);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1d7, 2.15);
    keyLight.position.set(-46, 74, 36);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 210;
    const d = 89;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x9fb8d1, 0.48);
    rimLight.position.set(-55, 42, -50);
    scene.add(rimLight);

    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();

    const { map: groundMap, bumpMap: groundBump } =
      createGroundTextures(maxAnisotropy);
    const groundMat = new THREE.MeshStandardMaterial({
      map: groundMap,
      bumpMap: groundBump,
      bumpScale: 0.08,
      color: 0xffffff,
      roughness: 0.88,
      metalness: 0.04,
    });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(420, 420), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const roadTex = createRoadTexture(maxAnisotropy);
    const { roadMaterials } = buildBengaluruCityEnvironment(
      scene,
      roadTex,
      maxAnisotropy,
    );
    const contactShadowTex = createContactShadowTexture();

    const storeRigs: DarkStoreVisualRig[] = [];
    const pickableProxies: THREE.Object3D[] = [];

    for (const cfg of BENGALURU_DARK_STORES) {
      const rig = buildDarkStoreModel(
        cfg.id,
        cfg.code,
        cfg.zone,
        maxAnisotropy,
        contactShadowTex,
      );
      rig.group.position.set(
        kmToWorldX(cfg.pos.x),
        0,
        kmToWorldZ(cfg.pos.z),
      );
      scene.add(rig.group);
      storeRigs.push(rig);
      pickableProxies.push(rig.hitProxy);
    }

    const initialRiders = snapshotRef.current.riders;
    const riderRigs = new Map<number, RiderVisualRig>();
    const riderSmoothPos = new Map<
      number,
      { x: number; z: number; yaw: number }
    >();

    for (const r of initialRiders) {
      const rig = buildRiderModel(r.id, contactShadowTex);
      const wx = kmToWorldX(r.pos.x);
      const wz = kmToWorldZ(r.pos.z);
      rig.group.position.set(wx, 0, wz);
      rig.group.visible = r.status !== "OFF_SHIFT";
      scene.add(rig.group);
      riderRigs.set(r.id, rig);
      riderSmoothPos.set(r.id, { x: wx, z: wz, yaw: 0 });
      pickableProxies.push(rig.hitProxy);
    }

    // Subtle destination marker pins
    const pinGeo = new THREE.OctahedronGeometry(0.42, 0);
    const pinMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.35,
      metalness: 0.2,
    });
    const orderPinMesh = new THREE.InstancedMesh(
      pinGeo,
      pinMat,
      MAX_ORDER_PINS,
    );
    orderPinMesh.frustumCulled = false;
    orderPinMesh.count = 0;
    scene.add(orderPinMesh);

    const routes = createRouteLayer(scene, MAX_ROUTE_SEGMENTS);
    const riderSymbols = createSymbols(scene, initialRiders.length, true);
    const destinationSymbols = createSymbols(scene, MAX_ORDER_PINS, false);

    // Restrained selection highlight ring
    const selRing = new THREE.Mesh(
      new THREE.RingGeometry(1.73, 1.86, 64),
      new THREE.MeshBasicMaterial({
        color: 0xd99b26,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      }),
    );
    selRing.material.depthTest = false;
    selRing.material.depthWrite = false;
    selRing.renderOrder = 4;
    selRing.rotation.x = -Math.PI / 2;
    selRing.position.y = 0.14;
    selRing.visible = false;
    scene.add(selRing);

    // Subtle rain streaks during monsoon window
    const rainPositions = new Float32Array(RAIN_PARTICLE_COUNT * 2 * 3);
    for (let i = 0; i < RAIN_PARTICLE_COUNT; i++) {
      const rx = (Math.random() - 0.5) * 145;
      const ry = Math.random() * 48;
      const rz = (Math.random() - 0.5) * 145;
      const base = i * 6;
      rainPositions[base] = rx;
      rainPositions[base + 1] = ry;
      rainPositions[base + 2] = rz;
      rainPositions[base + 3] = rx - 0.5;
      rainPositions[base + 4] = ry - 2.1;
      rainPositions[base + 5] = rz;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(rainPositions, 3),
    );
    const rainMat = new THREE.LineBasicMaterial({
      color: 0x5b7c8e,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const rainPoints = new THREE.LineSegments(rainGeo, rainMat);
    rainPoints.visible = false;
    scene.add(rainPoints);

    // X-Ray Overlay 1: Elevated multi-order batch arcs (Store -> Drop 1 -> Drop 2 -> Drop 3)
    const batchArcsGroup = new THREE.Group();
    batchArcsGroup.name = "batch-arcs-overlay";
    batchArcsGroup.renderOrder = 6;
    scene.add(batchArcsGroup);
    let lastBatchArcSig = "";
    let batchArcRings: BatchArcRingAnim[] = [];

    // X-Ray Overlay 2: Translucent H3 demand & disruption hex tiles
    const h3Group = new THREE.Group();
    h3Group.name = "h3-heatmap-overlay";
    h3Group.renderOrder = 1;
    scene.add(h3Group);
    let lastH3Sig = "";
    let h3Tiles: H3TileAnim[] = [];

    const updateBatchArcsOverlay = (
      snap: PolicySnapshot,
      p: typeof propsRef.current,
      locStoreId: number | null,
      elapsedSec: number,
    ) => {
      if (!p.showBatchArcs) {
        if (lastBatchArcSig !== "off") {
          disposeGroupResources(batchArcsGroup);
          batchArcRings = [];
          lastBatchArcSig = "off";
        }
        batchArcsGroup.visible = false;
        return;
      }

      batchArcsGroup.visible = true;

      // Group active orders by riderId (or batchId when awaiting rider) to expose true micro-batching
      const groups = new Map<
        string,
        {
          key: string;
          riderId: number | null;
          orders: PolicySnapshot["activeOrders"];
        }
      >();
      const activeById = new Map<number, PolicySnapshot["activeOrders"][number]>();

      for (let i = 0; i < snap.activeOrders.length; i++) {
        const ord = snap.activeOrders[i];
        if (ord.status === "DELIVERED" || ord.status === "CANCELLED_STOCKOUT") {
          continue;
        }
        if (locStoreId !== null && ord.assignedStoreId !== locStoreId) continue;
        activeById.set(ord.id, ord);
      }

      const assignedOrderIds = new Set<number>();
      for (let i = 0; i < snap.riders.length; i++) {
        const r = snap.riders[i];
        if (r.status === "OFF_SHIFT") continue;
        if (
          locStoreId !== null &&
          r.assignedStoreId !== locStoreId &&
          r.homeStoreId !== locStoreId
        ) {
          continue;
        }
        const matched: PolicySnapshot["activeOrders"] = [];
        for (let j = 0; j < r.assignedOrderIds.length; j++) {
          const ord = activeById.get(r.assignedOrderIds[j]);
          if (ord) {
            matched.push(ord);
            assignedOrderIds.add(ord.id);
          }
        }
        if (matched.length >= 2) {
          const key = `rider-${r.id}`;
          groups.set(key, { key, riderId: r.id, orders: matched });
        }
      }

      activeById.forEach((ord) => {
        if (assignedOrderIds.has(ord.id)) return;
        const gKey =
          ord.riderId !== null
            ? `rider-${ord.riderId}`
            : ord.batchId !== null
              ? `batch-${ord.batchId}`
              : null;
        if (!gKey) return;
        const existing = groups.get(gKey);
        if (existing) {
          existing.orders.push(ord);
        } else {
          groups.set(gKey, { key: gKey, riderId: ord.riderId, orders: [ord] });
        }
      });

      const qualifying = Array.from(groups.values()).filter((g) => {
        if (g.orders.length < 2) return false;
        if (p.showDelayedOnly) {
          return g.orders.some((o) => snap.simMin > o.deadlineMin - 0.5);
        }
        return true;
      });

      const sel = p.selectedEntity;
      const selKey = sel ? `${sel.type}:${sel.id}` : "none";
      let sig = `${selKey}|${p.showDisruptions ? 1 : 0}|${p.showDelayedOnly ? 1 : 0}|${locStoreId ?? "all"}`;
      for (let i = 0; i < qualifying.length; i++) {
        const g = qualifying[i];
        const delayed =
          p.showDisruptions &&
          g.orders.some((o) => snap.simMin > o.deadlineMin - 0.5);
        const ids = g.orders
          .map(
            (o) =>
              `${o.id}@${Math.round(o.pos.x * 100)},${Math.round(o.pos.z * 100)}`,
          )
          .join(",");
        sig += `|${g.key}:${delayed ? 1 : 0}:${ids}`;
      }

      if (sig !== lastBatchArcSig) {
        disposeGroupResources(batchArcsGroup);
        batchArcRings = [];
        lastBatchArcSig = sig;

        if (qualifying.length > 0) {
          const sharedRingGeo = new THREE.RingGeometry(0.95, 1.48, 28);
          sharedRingGeo.rotateX(-Math.PI / 2);

          qualifying.forEach((g, batchIdx) => {
            const storeId = g.orders[0].assignedStoreId;
            const store =
              snap.stores.find((s) => s.id === storeId) ?? snap.stores[0];
            if (!store) return;

            // Nearest-neighbor ordering from dark store -> Drop 1 -> Drop 2 -> Drop 3
            const remaining = g.orders.slice();
            const ordered: PolicySnapshot["activeOrders"] = [];
            let curX = store.pos.x;
            let curZ = store.pos.z;
            while (remaining.length > 0) {
              let bestIdx = 0;
              let bestDist = Infinity;
              for (let k = 0; k < remaining.length; k++) {
                const cand = remaining[k];
                const d = Math.hypot(cand.pos.x - curX, cand.pos.z - curZ);
                if (d < bestDist) {
                  bestDist = d;
                  bestIdx = k;
                }
              }
              const next = remaining.splice(bestIdx, 1)[0];
              ordered.push(next);
              curX = next.pos.x;
              curZ = next.pos.z;
            }

            const isDelayed =
              p.showDisruptions &&
              ordered.some((o) => snap.simMin > o.deadlineMin - 0.5);
            const matchesSel =
              !sel ||
              (sel.type === "store" && sel.id === storeId) ||
              (sel.type === "rider" && g.riderId === sel.id) ||
              (sel.type === "order" && ordered.some((o) => o.id === sel.id));

            const arcHex = isDelayed
              ? 0xbf6852
              : batchIdx % 2 === 0
                ? 0xe5ad48
                : 0x439784;
            const tubeOpacity = sel && !matchesSel ? 0.2 : 0.88;
            const tubeRadius = sel && matchesSel ? 0.34 : 0.23;
            const ringBaseOpacity = sel && !matchesSel ? 0.18 : 0.82;

            let prevPt = new THREE.Vector3(
              kmToWorldX(store.pos.x),
              2.75,
              kmToWorldZ(store.pos.z),
            );

            ordered.forEach((ord, legIdx) => {
              const dropPt = new THREE.Vector3(
                kmToWorldX(ord.pos.x),
                1.0,
                kmToWorldZ(ord.pos.z),
              );
              const segDist = Math.hypot(
                dropPt.x - prevPt.x,
                dropPt.z - prevPt.z,
              );
              const apexY = THREE.MathUtils.clamp(
                4.4 + segDist * 0.2 + legIdx * 1.15,
                4.8,
                17.5,
              );
              const midPt = new THREE.Vector3(
                (prevPt.x + dropPt.x) * 0.5,
                apexY,
                (prevPt.z + dropPt.z) * 0.5,
              );
              const curve = new THREE.QuadraticBezierCurve3(
                prevPt,
                midPt,
                dropPt,
              );
              const tubeGeo = new THREE.TubeGeometry(
                curve,
                22,
                tubeRadius,
                6,
                false,
              );
              const tubeMat = new THREE.MeshBasicMaterial({
                color: arcHex,
                transparent: true,
                opacity: tubeOpacity,
                depthWrite: false,
              });
              const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
              tubeMesh.renderOrder = 6;
              batchArcsGroup.add(tubeMesh);

              const ringMat = new THREE.MeshBasicMaterial({
                color: arcHex,
                transparent: true,
                opacity: ringBaseOpacity,
                side: THREE.DoubleSide,
                depthWrite: false,
              });
              const ringMesh = new THREE.Mesh(sharedRingGeo, ringMat);
              ringMesh.position.set(dropPt.x, 0.24, dropPt.z);
              ringMesh.renderOrder = 5;
              batchArcsGroup.add(ringMesh);
              batchArcRings.push({
                mesh: ringMesh,
                mat: ringMat,
                baseOpacity: ringBaseOpacity,
                phase: batchIdx * 1.3 + legIdx * 0.85,
              });

              prevPt = dropPt;
            });
          });
        }
      }

      for (let i = 0; i < batchArcRings.length; i++) {
        const ring = batchArcRings[i];
        if (p.reducedMotion) {
          ring.mesh.scale.set(1, 1, 1);
          ring.mat.opacity = ring.baseOpacity;
        } else {
          const wave = Math.sin(elapsedSec * 3.1 + ring.phase);
          const s = 1 + 0.22 * wave;
          ring.mesh.scale.set(s, 1, s);
          ring.mat.opacity = ring.baseOpacity * (0.68 + 0.32 * wave);
        }
      }
    };

    const updateH3HeatmapOverlay = (
      snap: PolicySnapshot,
      p: typeof propsRef.current,
      elapsedSec: number,
      blend: number,
    ) => {
      if (!p.showH3Heatmap) {
        if (lastH3Sig !== "off") {
          disposeGroupResources(h3Group);
          h3Tiles = [];
          lastH3Sig = "off";
        }
        h3Group.visible = false;
        return;
      }

      h3Group.visible = true;
      const providedNow = p.h3OverlayCells;
      const providedFc = p.h3ForecastCells;
      const useProvidedNow =
        Array.isArray(providedNow) && providedNow.length > 0;
      const useProvidedFc =
        Array.isArray(providedFc) && providedFc.length > 0;
      const fallbackBucket = Math.floor(elapsedSec / 1.5);

      const nowSig = useProvidedNow
        ? "ext|" +
          providedNow
            .map(
              (c) =>
                `${c.h3_cell}:${c.kind}:${Math.round(c.intensity * 100)}`,
            )
            .join(",")
        : `drv|${snap.isRaining ? 1 : 0}|${snap.stockoutStoreId ?? "n"}|${p.showDisruptions ? 1 : 0}|${fallbackBucket}`;

      const fcSig = useProvidedFc
        ? "ext|" +
          providedFc
            .map(
              (c) =>
                `${c.h3_cell}:${c.kind}:${Math.round(c.intensity * 100)}`,
            )
            .join(",")
        : `drv|${snap.isRaining ? 1 : 0}|${snap.stockoutStoreId ?? "n"}|${p.showDisruptions ? 1 : 0}|${fallbackBucket}`;

      const sig = `${nowSig}||${fcSig}`;

      if (sig !== lastH3Sig) {
        const nowCells = useProvidedNow
          ? providedNow
          : deriveFallbackH3Cells(snap, p.showDisruptions);
        const fcCells = useProvidedFc
          ? providedFc
          : deriveFallbackForecastH3Cells(snap, nowCells, p.showDisruptions);

        const merged = new Map<
          string,
          {
            x_km: number;
            z_km: number;
            nowIntensity: number;
            fcIntensity: number;
            nowKind: H3OverlayCell["kind"];
            fcKind: H3OverlayCell["kind"];
          }
        >();

        for (const c of nowCells) {
          merged.set(c.h3_cell, {
            x_km: c.x_km,
            z_km: c.z_km,
            nowIntensity: c.intensity,
            fcIntensity: c.intensity,
            nowKind: c.kind,
            fcKind: c.kind,
          });
        }

        for (const c of fcCells) {
          const direct = merged.get(c.h3_cell);
          if (direct) {
            direct.fcIntensity = c.intensity;
            direct.fcKind = c.kind;
            continue;
          }
          let nearKey: string | null = null;
          merged.forEach((existing, key) => {
            if (
              nearKey === null &&
              Math.hypot(existing.x_km - c.x_km, existing.z_km - c.z_km) < 0.14
            ) {
              nearKey = key;
            }
          });
          if (nearKey !== null) {
            const existing = merged.get(nearKey)!;
            existing.fcIntensity = Math.max(existing.fcIntensity, c.intensity);
            existing.fcKind = c.kind;
          } else {
            merged.set(c.h3_cell, {
              x_km: c.x_km,
              z_km: c.z_km,
              nowIntensity: 0,
              fcIntensity: c.intensity,
              nowKind: c.kind,
              fcKind: c.kind,
            });
          }
        }

        const mergedList = Array.from(merged.values());

        disposeGroupResources(h3Group);
        h3Tiles = [];
        lastH3Sig = sig;

        if (mergedList.length > 0) {
          let hexRadius = 7.4;
          if (mergedList.length >= 2) {
            let minDist = Infinity;
            for (let i = 0; i < mergedList.length; i++) {
              for (let j = i + 1; j < mergedList.length; j++) {
                const d = Math.hypot(
                  kmToWorldX(mergedList[i].x_km - mergedList[j].x_km),
                  kmToWorldZ(mergedList[i].z_km - mergedList[j].z_km),
                );
                if (d > 1.0 && d < minDist) minDist = d;
              }
            }
            if (Number.isFinite(minDist)) {
              hexRadius = THREE.MathUtils.clamp(minDist * 0.52, 4.4, 8.2);
            }
          }

          // Unit-height hex prism anchored at y=0 so scale.y rises cleanly upward from city plane
          const hexGeo = new THREE.CylinderGeometry(
            hexRadius,
            hexRadius,
            1.0,
            6,
          );
          hexGeo.translate(0, 0.5, 0);
          const edgeGeo = new THREE.EdgesGeometry(hexGeo, 25);

          mergedList.forEach((cell, idx) => {
            computeH3Color(
              cell.nowKind,
              Math.max(0.08, cell.nowIntensity),
              _tmpColorA,
            );
            computeH3ForecastColor(
              cell.fcKind,
              Math.max(0.08, cell.fcIntensity),
              _tmpColorB,
            );
            const initColor = _tmpColorA.clone().lerp(_tmpColorB, blend);

            const tileMat = new THREE.MeshBasicMaterial({
              color: initColor,
              transparent: true,
              opacity: 0.25,
              depthWrite: false,
              polygonOffset: true,
              polygonOffsetFactor: -1,
              polygonOffsetUnits: -1,
            });
            const tileMesh = new THREE.Mesh(hexGeo, tileMat);
            tileMesh.position.set(
              kmToWorldX(cell.x_km),
              0.14,
              kmToWorldZ(cell.z_km),
            );
            tileMesh.renderOrder = 1;

            const edgeMat = new THREE.LineBasicMaterial({
              color: initColor.clone(),
              transparent: true,
              opacity: 0.5,
              depthWrite: false,
            });
            const edgeLines = new THREE.LineSegments(edgeGeo, edgeMat);
            edgeLines.renderOrder = 2;
            tileMesh.add(edgeLines);

            h3Group.add(tileMesh);
            h3Tiles.push({
              mesh: tileMesh,
              mat: tileMat,
              edgeMat,
              nowIntensity: cell.nowIntensity,
              fcIntensity: cell.fcIntensity,
              nowKind: cell.nowKind,
              fcKind: cell.fcKind,
              phase: idx * 0.43,
            });
          });
        }
      }

      for (let i = 0; i < h3Tiles.length; i++) {
        const tile = h3Tiles[i];
        const effIntensity = THREE.MathUtils.lerp(
          tile.nowIntensity,
          tile.fcIntensity,
          blend,
        );
        if (effIntensity < 0.025) {
          tile.mesh.visible = false;
          continue;
        }
        tile.mesh.visible = true;

        computeH3Color(
          tile.nowKind,
          Math.max(0.08, tile.nowIntensity),
          _tmpColorA,
        );
        computeH3ForecastColor(
          tile.fcKind,
          Math.max(0.08, tile.fcIntensity),
          _tmpColorB,
        );
        tile.mat.color.copy(_tmpColorA).lerp(_tmpColorB, blend);
        tile.edgeMat.color.copy(tile.mat.color);

        const breathe = p.reducedMotion
          ? 0
          : Math.sin(elapsedSec * 2.0 + tile.phase);
        const nowH = tile.nowIntensity > 0.02 ? 0.14 : 0.05;
        const fcH = 0.45 + Math.pow(tile.fcIntensity, 1.32) * 6.4;
        const targetH = THREE.MathUtils.lerp(nowH, fcH, blend);
        tile.mesh.scale.y = Math.max(
          0.05,
          targetH * (1 + (blend > 0.05 ? 0.045 : 0.18) * breathe),
        );

        const nowOpacity =
          tile.nowIntensity > 0.02
            ? THREE.MathUtils.clamp(0.16 + tile.nowIntensity * 0.34, 0.14, 0.52)
            : 0;
        const fcOpacity = THREE.MathUtils.clamp(
          0.22 + tile.fcIntensity * 0.42,
          0.18,
          0.62,
        );
        const baseOpacity = THREE.MathUtils.lerp(nowOpacity, fcOpacity, blend);
        const baseEdgeOpacity = Math.min(0.92, baseOpacity + 0.3);

        tile.mat.opacity = baseOpacity * (0.9 + 0.1 * breathe);
        tile.edgeMat.opacity = baseEdgeOpacity * (0.92 + 0.08 * breathe);
      }
    };

    const raycaster = new THREE.Raycaster();
    let pointerDownPos = { x: 0, y: 0 };

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!interactive) return;
      const moved = Math.hypot(
        e.clientX - pointerDownPos.x,
        e.clientY - pointerDownPos.y,
      );
      if (moved > 6) return;

      const rect = renderer.domElement.getBoundingClientRect();
      _pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(_pointerNdc, camera);
      const hits = raycaster.intersectObjects(pickableProxies, false)
        .filter(hit => hit.object.parent?.visible);
      if (hits.length > 0) {
        const ud = hits[0].object.userData;
        if (ud.entityType === "store") {
          onSelectRef.current?.({ type: "store", id: ud.storeId });
        } else if (ud.entityType === "rider") {
          onSelectRef.current?.({ type: "rider", id: ud.riderId });
        }
      } else {
        onSelectRef.current?.(null);
      }
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    let contextLost = false;
    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
    };
    const onContextRestored = () => {
      contextLost = false;
      renderer.shadowMap.needsUpdate = true;
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    renderer.domElement.addEventListener(
      "webglcontextrestored",
      onContextRestored,
    );

    let lastW = Math.round(width);
    let lastH = Math.round(height);
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.round(entry.contentRect.width));
        const h = Math.max(240, Math.round(entry.contentRect.height));
        if (w === lastW && h === lastH) continue;
        lastW = w;
        lastH = h;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
      }
    });
    resizeObserver.observe(container);

    let frameId = 0;
    let disposed = false;
    let lastTime = performance.now();
    let labelTickCounter = 0;
    let forecastBlend = 0;

    function tick() {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;

      if (!contextLost) {
        const snap = snapshotRef.current;
        const p = propsRef.current;
        const locStoreId = localityStoreIdRef.current;

        // Handle zoom step button requests
        if (zoomRequestRef.current) {
          const offset = camera.position.clone().sub(controls.target);
          const factor = zoomRequestRef.current === "in" ? 0.78 : 1.28;
          const nextDist = THREE.MathUtils.clamp(
            offset.length() * factor,
            controls.minDistance,
            controls.maxDistance,
          );
          offset.setLength(nextDist);
          camera.position.copy(controls.target).add(offset);
          zoomRequestRef.current = null;
        }

        if (camTransitionRef.current.active) {
          const k = p.reducedMotion ? 1 : 1 - Math.exp(-5.5 * dt);
          _camGoalPos.copy(camTransitionRef.current.pos);
          _camGoalTarget.copy(camTransitionRef.current.target);
          camera.position.lerp(_camGoalPos, k);
          controls.target.lerp(_camGoalTarget, k);
          if (
            camera.position.distanceTo(_camGoalPos) < 0.25 &&
            controls.target.distanceTo(_camGoalTarget) < 0.25
          ) {
            camera.position.copy(_camGoalPos);
            controls.target.copy(_camGoalTarget);
            camTransitionRef.current.active = false;
          }
        }
        controls.update();

        // Neutral daylight-to-overcast lighting transition
        const raining = snap.isRaining && p.showDisruptions;
        _targetSky.setHex(raining ? 0xc2d2d8 : 0xe1ebe7);
        if (scene.background instanceof THREE.Color) {
          scene.background.lerp(_targetSky, 1 - Math.exp(-3 * dt));
        }
        if (scene.fog instanceof THREE.Fog) {
          scene.fog.color.lerp(_targetSky, 1 - Math.exp(-3 * dt));
          scene.fog.far = THREE.MathUtils.damp(
            scene.fog.far,
            raining ? 190 : 224,
            3,
            dt,
          );
        }

        keyLight.intensity = THREE.MathUtils.damp(keyLight.intensity, raining ? 1.4 : 2.15, 3, dt);
        const targetRoadRough = raining ? 0.3 : 0.78;
        for (const rm of roadMaterials) {
          rm.roughness = THREE.MathUtils.damp(
            rm.roughness,
            targetRoadRough,
            3,
            dt,
          );
        }

        rainPoints.visible = raining && !p.reducedMotion;
        if (rainPoints.visible) {
          const posAttr = rainGeo.getAttribute(
            "position",
          ) as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          const dxRain = -10 * dt;
          const dyRain = -46 * dt;
          for (let i = 0; i < RAIN_PARTICLE_COUNT; i++) {
            const base = i * 6;
            let x = arr[base] + dxRain;
            let y = arr[base + 1] + dyRain;
            if (y < 0) {
              y = 45 + (i % 7);
              x = ((i * 37) % 145) - 72.5;
            }
            arr[base] = x;
            arr[base + 1] = y;
            arr[base + 3] = x - 0.5;
            arr[base + 4] = y - 2.1;
          }
          posAttr.needsUpdate = true;
        }

        // Update 5 Dark Stores
        for (let i = 0; i < storeRigs.length; i++) {
          const rig = storeRigs[i];
          const st = snap.stores[i];
          if (!st) continue;

          if (rig.group.visible !== p.showStores) {
            rig.group.visible = p.showStores;
            renderer.shadowMap.needsUpdate = true;
          }
          const isSelectedStore =
            p.selectedEntity?.type === "store" &&
            p.selectedEntity.id === st.id;
          const hex =
            st.stockoutActive && p.showDisruptions
              ? 0xd2452b
              : isSelectedStore
                ? 0xe8a317
                : st.pickerUtilization > 0.78
                  ? 0xe8a317
                  : 0x2e7d5b;

          rig.ringMat.color.setHex(hex);
          rig.ringMat.opacity =
            locStoreId !== null && locStoreId !== st.id ? 0.25 : 0.72;
          rig.beaconCapMat.color.setHex(hex);
          rig.beaconCapMat.emissive.setHex(hex);
          rig.stockoutHalo.visible = st.stockoutActive && p.showDisruptions;
        }

        const distance = controls.getDistance();
        const overview = distance > 54;
        // Update Riders along road-following routes
        const lerpAlpha = p.reducedMotion ? 1 : 1 - Math.exp(-8.5 * dt);
        for (const r of snap.riders) {
          const rig = riderRigs.get(r.id);
          if (!rig) continue;

          let visible = p.showRiders && r.status !== "OFF_SHIFT";
          if (visible && locStoreId !== null && r.assignedStoreId !== locStoreId && r.homeStoreId !== locStoreId) {
            visible = false;
          }
          if (visible && p.showBatchedOnly && r.batchSize <= 1) {
            visible = false;
          }
          if (visible && p.showDelayedOnly) {
            const hasDelayed = snap.activeOrders.some(
              (o) =>
                r.assignedOrderIds.includes(o.id) &&
                snap.simMin > o.deadlineMin - 1.0,
            );
            if (!hasDelayed) visible = false;
          }

          rig.group.visible = visible;
          if (!visible) continue;

          const targetX = kmToWorldX(r.pos.x);
          const targetZ = kmToWorldZ(r.pos.z);
          const smooth = riderSmoothPos.get(r.id)!;

          const dx = targetX - smooth.x;
          const dz = targetZ - smooth.z;
          if (Math.hypot(dx, dz) > 8.0 || p.reducedMotion) {
            smooth.x = targetX;
            smooth.z = targetZ;
          } else {
            smooth.x += dx * lerpAlpha;
            smooth.z += dz * lerpAlpha;
            if (Math.hypot(dx, dz) > 0.04) {
              const targetYaw = Math.atan2(dx, dz);
              let diff = targetYaw - smooth.yaw;
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              smooth.yaw += diff * Math.min(1, lerpAlpha * 1.4);
            }
          }

          rig.group.position.set(smooth.x, 0, smooth.z);
          rig.group.rotation.y = smooth.yaw;

          const isSelectedRider =
            p.selectedEntity?.type === "rider" && p.selectedEntity.id === r.id;
          const isDelayedRider = snap.activeOrders.some(
            (o) =>
              r.assignedOrderIds.includes(o.id) &&
              snap.simMin > o.deadlineMin - 0.5,
          );
          const hex = isSelectedRider
            ? 0xd99b26
            : isDelayedRider && p.showDisruptions
              ? 0xc94a38
              : (RIDER_STATUS_COLORS[r.status] ?? 0x458996);
          rig.boxMat.color.setHex(hex);
          rig.boxMat.emissive.setHex(hex);
          if (overview || isSelectedRider) {
            riderSymbols.add(smooth.x, 1.4, smooth.z, hex, isSelectedRider ? 14 : 9);
          }
        }

        // Update Order Destination Pins & Routes
        const orders = snap.activeOrders;
        let pinCount = 0;

        for (let i = 0; i < orders.length; i++) {
          const ord = orders[i];
          if (locStoreId !== null && ord.assignedStoreId !== locStoreId) {
            continue;
          }
          if (p.showBatchedOnly && ord.batchSize <= 1) continue;
          const slackMin = ord.deadlineMin - snap.simMin;
          if (p.showDelayedOnly && slackMin > 0.5) continue;

          const wx = kmToWorldX(ord.pos.x);
          const wz = kmToWorldZ(ord.pos.z);

          if (p.showDestinations && pinCount < MAX_ORDER_PINS) {
            const scale = ord.isCustomerInjected ? 1.85 : 1.0;
            _dummy.position.set(wx, 0.75, wz);
            _dummy.rotation.set(0, 0, 0);
            _dummy.scale.set(scale, scale * 1.25, scale);
            _dummy.updateMatrix();
            orderPinMesh.setMatrixAt(pinCount, _dummy.matrix);

            if (ord.isCustomerInjected) {
              _color.setHex(0xebb64e);
            } else if (slackMin < 0 && p.showDisruptions) {
              _color.setHex(0xc94a38);
            } else if (ord.batchSize > 1) {
              _color.setHex(0xd99b26);
            } else {
              _color.setHex(0x458996);
            }
            orderPinMesh.setColorAt(pinCount, _color);
            const selected = p.selectedEntity?.type === "order" && p.selectedEntity.id === ord.id;
            destinationSymbols.add(wx, 0.75, wz, _color.getHex(), selected || ord.isCustomerInjected ? 15 : 7);
            pinCount++;
          }

          if (
            p.showRoutes &&
            ord.routePoints &&
            ord.routePoints.length >= 2 &&
            (ord.status === "OUT_FOR_DELIVERY" ||
              ord.status === "ASSIGNED_JIT")
          ) {
            const matchesSel =
              !p.selectedEntity ||
              (p.selectedEntity.type === "store" &&
                p.selectedEntity.id === ord.assignedStoreId) ||
              (p.selectedEntity.type === "rider" &&
                p.selectedEntity.id === ord.riderId) ||
              (p.selectedEntity.type === "order" &&
                p.selectedEntity.id === ord.id);

            if (!matchesSel && p.selectedEntity) continue;

            const isBatch = ord.batchSize > 1;
            const isDelayed = slackMin < 0 && p.showDisruptions;
            const color = isDelayed ? 0xd8462e :
              isBatch || ord.isCustomerInjected ? 0xf4ab24 : 0x008a99;
            const focus = ord.isCustomerInjected || p.selectedEntity !== null;
            const width = THREE.MathUtils.clamp(distance / 240, 0.15, 0.52);
            for (let k = 1; k < ord.routePoints.length; k++) {
              const a = ord.routePoints[k - 1];
              const b = ord.routePoints[k];
              routes.add(
                a.x * KM_TO_WORLD, a.z * KM_TO_WORLD,
                b.x * KM_TO_WORLD, b.z * KM_TO_WORLD,
                ord.isCustomerInjected ? 0.52 : isBatch ? 0.34 : 0.22,
                focus ? width * 1.75 : width, color,
              );
            }
          }
        }

        orderPinMesh.count = pinCount;
        orderPinMesh.instanceMatrix.needsUpdate = true;
        if (orderPinMesh.instanceColor)
          orderPinMesh.instanceColor.needsUpdate = true;

        routes.flush();
        riderSymbols.flush(renderer.getPixelRatio());
        destinationSymbols.flush(renderer.getPixelRatio());

        // Update 3D X-Ray Overlays (Batch Arcs + H3 Heatmap / ML +30m Forecast Columns)
        const elapsedSec = now / 1000;
        const targetBlend = p.showH3Heatmap
          ? THREE.MathUtils.clamp((p.forecastHorizonMin ?? 0) / 30, 0, 1)
          : 0;
        forecastBlend = p.reducedMotion
          ? targetBlend
          : THREE.MathUtils.damp(forecastBlend, targetBlend, 6.5, dt);
        updateBatchArcsOverlay(snap, p, locStoreId, elapsedSec);
        updateH3HeatmapOverlay(snap, p, elapsedSec, forecastBlend);

        // Selection ring + projected HTML labels (throttled every 3 frames for zero React overhead)
        const sel = p.selectedEntity;
        let selWorld: THREE.Vector3 | null = null;
        let selText = "";

        if (sel) {
          if (sel.type === "store") {
            const st = snap.stores[sel.id];
            if (st) {
              selRing.visible = true;
              selRing.position.set(
                kmToWorldX(st.pos.x),
                0.16,
                kmToWorldZ(st.pos.z),
              );
              selRing.scale.set(3.2, 3.2, 1);
            }
          } else if (sel.type === "rider") {
            const smooth = riderSmoothPos.get(sel.id);
            const r = snap.riders.find((x) => x.id === sel.id);
            if (smooth && r && r.status !== "OFF_SHIFT") {
              selRing.visible = true;
              selRing.position.set(smooth.x, 0.16, smooth.z);
              selRing.scale.set(1.0, 1.0, 1);
              selWorld = new THREE.Vector3(smooth.x, 2.4, smooth.z);
              selText = `${r.name} · ${r.status.replace(/_/g, " ")}`;
            } else {
              selRing.visible = false;
            }
          } else if (sel.type === "order") {
            const ord = snap.activeOrders.find((o) => o.id === sel.id);
            if (ord) {
              const ox = kmToWorldX(ord.pos.x);
              const oz = kmToWorldZ(ord.pos.z);
              selRing.visible = true;
              selRing.position.set(ox, 0.16, oz);
              selRing.scale.set(1.25, 1.25, 1);
              selWorld = new THREE.Vector3(ox, 2.2, oz);
              selText = `Order #${ord.id}`;
            } else {
              selRing.visible = false;
            }
          }
        } else {
          selRing.visible = false;
        }

        renderer.render(scene, camera);

        labelTickCounter++;
        if (labelTickCounter === 1 || labelTickCounter % 3 === 0) {
          const cw = containerRef.current?.clientWidth ?? 0;
          const ch = containerRef.current?.clientHeight ?? 0;
          if (p.showLabels && p.showStores && cw > 0 && ch > 0) {
            const nextLabels: LabelScreenPos[] = snap.stores.map((st) => {
              _projVec.set(
                kmToWorldX(st.pos.x),
                6.2 + forecastBlend * 2.8,
                kmToWorldZ(st.pos.z),
              );
              _projVec.project(camera);
              const inFront = _projVec.z < 1;
              const sx = ((_projVec.x + 1) / 2) * cw;
              const sy = ((-_projVec.y + 1) / 2) * ch;
              const inBounds =
                inFront && sx > 40 && sx < cw - 40 && sy > 20 && sy < ch - 20;
              return {
                id: st.id,
                code: st.code,
                zone: st.zone,
                x: Math.round(sx),
                y: Math.round(sy),
                visible: inBounds,
                stockout: st.stockoutActive && p.showDisruptions,
                utilPct: Math.round(st.pickerUtilization * 100),
              };
            });
            setStoreLabels(nextLabels);
          } else {
            setStoreLabels([]);
          }

          if (selWorld && cw > 0 && ch > 0) {
            selWorld.project(camera);
            if (selWorld.z < 1) {
              setSelectedLabel({
                text: selText,
                x: Math.round(((selWorld.x + 1) / 2) * cw),
                y: Math.round(((-selWorld.y + 1) / 2) * ch),
              });
            } else {
              setSelectedLabel(null);
            }
          } else {
            setSelectedLabel(null);
          }
        }
      }

      frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener("start", onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener(
        "webglcontextlost",
        onContextLost,
      );
      renderer.domElement.removeEventListener(
        "webglcontextrestored",
        onContextRestored,
      );

      disposeGroupResources(batchArcsGroup);
      disposeGroupResources(h3Group);
      environment.dispose();
      keyLight.shadow.dispose();
      // Release each geometry, material, texture and instance buffer once on
      // view changes, including the procedurally generated neighbourhoods.
      const resources = new Set<{ dispose(): void }>();
      scene.traverse(object => {
        if (object instanceof THREE.InstancedMesh) resources.add(object);
        if (!(object instanceof THREE.Mesh || object instanceof THREE.Points ||
          object instanceof THREE.Line)) return;
        resources.add(object.geometry);
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          resources.add(material);
          for (const value of Object.values(material)) {
            if (value instanceof THREE.Texture) resources.add(value);
          }
        }
      });
      resources.forEach(resource => resource.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [snapshotRef, interactive]);

  if (webglFailed) {
    return (
      <BengaluruCityFallback2D
        snapshot={snapshot}
        selectedEntity={selectedEntity}
        onSelectEntity={onSelectEntity}
        showRoutes={showRoutes}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="threejs-city-canvas"
      className="relative h-full w-full overflow-hidden bg-[#d6dfdc]"
      aria-label="Interactive 3D South-East Bengaluru Urban Logistics Simulation"
    >
      {/* Projected Dark-Store Architectural Labels */}
      {storeLabels.map((lbl) =>
        lbl.visible ? (
          <button
            key={lbl.id}
            type="button"
            onClick={() =>
              interactive && onSelectEntity?.({ type: "store", id: lbl.id })
            }
            style={{
              transform: `translate(${lbl.x}px, ${lbl.y}px) translate(-50%, -100%)`,
            }}
            className={`absolute top-0 left-0 z-10 flex items-center gap-1.5 whitespace-nowrap rounded-[7px] border px-2 py-1 text-[11px] font-medium shadow-[0_2px_9px_#132c2938] transition-colors ${
              lbl.stockout
                ? "border-alarm bg-[#F7DBD5]/95 text-[#B2321B]"
                : selectedEntity?.type === "store" &&
                    selectedEntity.id === lbl.id
                  ? "border-[#12202B] bg-[#FBEFD0]/95 text-[#12202B]"
                  : "border-white/80 bg-[#fffef9]/95 text-forest hover:border-forest"
            }`}
          >
            <span className="font-bold">{lbl.code}</span>
            <span className="text-[#475A66]">{lbl.zone}</span>
            {lbl.stockout && (
              <span className="rounded-full bg-[#D2452B] px-1.5 text-[10px] font-medium text-[#F7F9F8]">
                Stock-out
              </span>
            )}
          </button>
        ) : null,
      )}

      {/* Selected Rider / Order Floating Callout */}
      {selectedLabel && (
        <div
          style={{
            transform: `translate(${selectedLabel.x}px, ${selectedLabel.y}px) translate(-50%, -120%)`,
          }}
          className="pointer-events-none absolute top-0 left-0 z-10 rounded-[6px] border border-[#12202B] bg-[#ECF0EE]/95 px-2.5 py-1 text-[11px] font-medium text-[#12202B]"
        >
          {selectedLabel.text}
        </div>
      )}
    </div>
  );
}
