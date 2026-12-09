import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { BENGALURU_DARK_STORES } from '../sim/scenarios';
import type { PolicySnapshot, RiderStatus } from '../sim/types';
import {
  buildBengaluruCityEnvironment,
  buildDarkStoreModel,
  buildRiderModel,
  KM_TO_WORLD,
  kmToWorldX,
  kmToWorldZ,
  type DarkStoreVisualRig,
  type RiderVisualRig,
} from './cityModels';
import {
  createContactShadowTexture,
  createGroundTextures,
  createRoadTexture,
} from './proceduralTextures';

export type CameraPresetId = 'overview' | 'ds1' | 'ds2' | 'street';

export interface SelectedEntity {
  type: 'store' | 'rider';
  id: number;
}

interface CityViewport3DProps {
  snapshotRef: React.MutableRefObject<PolicySnapshot>;
  cameraPreset: CameraPresetId;
  cameraPresetTrigger: number;
  selectedEntity: SelectedEntity | null;
  onSelectEntity: (entity: SelectedEntity | null) => void;
  showRoutes: boolean;
}

const CAMERA_PRESETS: Record<CameraPresetId, { pos: [number, number, number]; target: [number, number, number] }> = {
  overview: { pos: [0, 74, 86], target: [0, 0, 2] },
  ds1: { pos: [-13 + 22, 24, -7 + 26], target: [-13, 1.5, -7] },
  ds2: { pos: [15 + 22, 24, 19 + 26], target: [15, 1.5, 19] },
  street: { pos: [-4, 14, 24], target: [-12, 1.5, -6] },
};

const RIDER_STATUS_COLORS: Record<RiderStatus, number> = {
  OFF_SHIFT: 0x475569,
  IDLE: 0x10b981, // Emerald
  APPROACHING_STORE: 0x38bdf8, // Sky
  DELIVERING_SINGLE: 0x0ea5e9, // Cyan/Blue
  DELIVERING_BATCH: 0xf59e0b, // Warm Amber-Gold (micro-batched 2-3x!)
  REPOSITIONING: 0xa78bfa, // Soft Violet
  ON_BREAK: 0x94a3b8, // Slate (Mandatory paid break)
};

// Reusable scratch math objects (zero GC allocations inside render loop)
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _targetSky = new THREE.Color();
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();
const _pointerNdc = new THREE.Vector2();

const MAX_ORDER_PINS = 420;
const MAX_ROUTE_VERTICES = 2800; // 1,400 line segments
const RAIN_PARTICLE_COUNT = 1100;

export function CityViewport3D({
  snapshotRef,
  cameraPreset,
  cameraPresetTrigger,
  selectedEntity,
  onSelectEntity,
  showRoutes,
}: CityViewport3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onSelectRef = useRef(onSelectEntity);
  onSelectRef.current = onSelectEntity;

  const showRoutesRef = useRef(showRoutes);
  showRoutesRef.current = showRoutes;

  const selectedRef = useRef(selectedEntity);
  selectedRef.current = selectedEntity;

  const camTransitionRef = useRef<{
    active: boolean;
    pos: THREE.Vector3;
    target: THREE.Vector3;
  }>({
    active: false,
    pos: new THREE.Vector3(...CAMERA_PRESETS.overview.pos),
    target: new THREE.Vector3(...CAMERA_PRESETS.overview.target),
  });

  useEffect(() => {
    const preset = CAMERA_PRESETS[cameraPreset];
    camTransitionRef.current.pos.set(...preset.pos);
    camTransitionRef.current.target.set(...preset.target);
    camTransitionRef.current.active = true;
  }, [cameraPreset, cameraPresetTrigger]);

  // Mount Three.js renderer and scene ONCE
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Detect software WebGL (SwiftShader / llvmpipe / WARP) from renderer string
    const isSoftwareGl = (() => {
      try {
        const probeCanvas = document.createElement('canvas');
        const gl = probeCanvas.getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(240, container.clientHeight);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: isSoftwareGl,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const baseSky = new THREE.Color(0x0d1524);
    scene.background = baseSky.clone();
    scene.fog = new THREE.FogExp2(0x0d1524, 0.0046);

    // Mandatory procedural RoomEnvironment studio reflection on EVERY device
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.5, 420);
    camera.position.set(...CAMERA_PRESETS.overview.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_PRESETS.overview.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI / 2 - 0.08;
    controls.minPolarAngle = 0.2;
    controls.minDistance = 16;
    controls.maxDistance = 165;
    controls.update();

    // Cancel scripted camera transition immediately when user interacts
    const onControlStart = () => {
      camTransitionRef.current.active = false;
    };
    controls.addEventListener('start', onControlStart);

    // Warm/cool 3-point outdoor lighting rig
    const hemiLight = new THREE.HemisphereLight(0x8bb8e8, 0x1e293b, 0.92);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1d6, 1.55);
    keyLight.position.set(48, 76, 42);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 210;
    const d = 72;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.45);
    rimLight.position.set(-55, 38, -50);
    scene.add(rimLight);

    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();

    // Continuous extended urban terrain fading seamlessly into horizon fog
    const { map: groundMap, bumpMap: groundBump } = createGroundTextures(maxAnisotropy);
    const groundMat = new THREE.MeshStandardMaterial({
      map: groundMap,
      bumpMap: groundBump,
      bumpScale: 0.08,
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0.06,
    });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(420, 420), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const roadTex = createRoadTexture(maxAnisotropy);
    const { roadMaterials } = buildBengaluruCityEnvironment(scene, roadTex);
    const contactShadowTex = createContactShadowTexture();

    // 5 Composite Multi-Part Dark Stores
    const storeRigs: DarkStoreVisualRig[] = [];
    const pickableProxies: THREE.Object3D[] = [];

    for (const cfg of BENGALURU_DARK_STORES) {
      const rig = buildDarkStoreModel(cfg.id, cfg.code, cfg.zone, maxAnisotropy, contactShadowTex);
      rig.group.position.set(kmToWorldX(cfg.pos.x), 0, kmToWorldZ(cfg.pos.z));
      scene.add(rig.group);
      storeRigs.push(rig);
      pickableProxies.push(rig.hitProxy);
    }

    // Rider Fleet Visual Pool (118 composite 3D scooters)
    const initialRiders = snapshotRef.current.riders;
    const riderRigs = new Map<number, RiderVisualRig>();
    const riderSmoothPos = new Map<number, { x: number; z: number; yaw: number }>();

    for (const r of initialRiders) {
      const rig = buildRiderModel(r.id, contactShadowTex);
      const wx = kmToWorldX(r.pos.x);
      const wz = kmToWorldZ(r.pos.z);
      rig.group.position.set(wx, 0, wz);
      rig.group.visible = r.status !== 'OFF_SHIFT';
      scene.add(rig.group);
      riderRigs.set(r.id, rig);
      riderSmoothPos.set(r.id, { x: wx, z: wz, yaw: 0 });
      pickableProxies.push(rig.hitProxy);
    }

    // Active Order Destination Pins (InstancedMesh diamond beacons)
    const pinGeo = new THREE.OctahedronGeometry(0.46, 0);
    const pinMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x334155,
      emissiveIntensity: 0.35,
      roughness: 0.25,
      metalness: 0.3,
    });
    const orderPinMesh = new THREE.InstancedMesh(pinGeo, pinMat, MAX_ORDER_PINS);
    orderPinMesh.frustumCulled = false;
    orderPinMesh.count = 0;
    scene.add(orderPinMesh);

    // Dynamic Multi-Stop Route Polylines (LineSegments with per-vertex colors)
    const routePosArr = new Float32Array(MAX_ROUTE_VERTICES * 3);
    const routeColArr = new Float32Array(MAX_ROUTE_VERTICES * 3);
    const routeGeo = new THREE.BufferGeometry();
    routeGeo.setAttribute('position', new THREE.BufferAttribute(routePosArr, 3));
    routeGeo.setAttribute('color', new THREE.BufferAttribute(routeColArr, 3));
    routeGeo.setDrawRange(0, 0);

    const routeLineMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
    });
    const routeLines = new THREE.LineSegments(routeGeo, routeLineMat);
    routeLines.frustumCulled = false;
    scene.add(routeLines);

    // Selection Highlight Ring (follows selected store or rider)
    const selRing = new THREE.Mesh(
      new THREE.RingGeometry(1.5, 2.0, 28),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      }),
    );
    selRing.rotation.x = -Math.PI / 2;
    selRing.position.y = 0.14;
    selRing.visible = false;
    scene.add(selRing);

    // 3D Monsoon Rain Streaks (slanted LineSegments for unmistakable monsoon atmosphere)
    const rainPositions = new Float32Array(RAIN_PARTICLE_COUNT * 2 * 3);
    for (let i = 0; i < RAIN_PARTICLE_COUNT; i++) {
      const rx = (Math.random() - 0.5) * 145;
      const ry = Math.random() * 48;
      const rz = (Math.random() - 0.5) * 145;
      const base = i * 6;
      rainPositions[base] = rx;
      rainPositions[base + 1] = ry;
      rainPositions[base + 2] = rz;
      rainPositions[base + 3] = rx - 0.55;
      rainPositions[base + 4] = ry - 2.3;
      rainPositions[base + 5] = rz;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: 0x93c5fd,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const rainPoints = new THREE.LineSegments(rainGeo, rainMat);
    rainPoints.visible = false;
    scene.add(rainPoints);

    // Pre-warm shaders on GPU
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Interactive Click Raycasting (dedicated proxies only — never scene.children recursively!)
    const raycaster = new THREE.Raycaster();
    let pointerDownPos = { x: 0, y: 0 };

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (moved > 6) return; // Ignore orbit drags

      const rect = renderer.domElement.getBoundingClientRect();
      _pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(_pointerNdc, camera);
      const hits = raycaster.intersectObjects(pickableProxies, false);
      if (hits.length > 0) {
        const ud = hits[0].object.userData;
        if (ud.entityType === 'store') {
          onSelectRef.current({ type: 'store', id: ud.storeId });
        } else if (ud.entityType === 'rider') {
          onSelectRef.current({ type: 'rider', id: ud.riderId });
        }
      } else {
        onSelectRef.current(null);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // WebGL Context loss safety
    let contextLost = false;
    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
    };
    const onContextRestored = () => {
      contextLost = false;
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    // ResizeObserver for crisp responsive viewport without blanking buffer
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
        renderer.setSize(w, h);
        if (!contextLost) {
          renderer.render(scene, camera);
        }
      }
    });
    resizeObserver.observe(container);

    // Software-WebGL-safe render loop pacing via fenceSync `afterDraw`
    let frameId = 0;
    let disposed = false;
    let lastTime = performance.now();

    function afterDraw(cb: () => void) {
      if (disposed) return;
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(0.12, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;

      if (!contextLost) {
        const snap = snapshotRef.current;

        // 1. Smooth exponentially damped camera transitions
        if (camTransitionRef.current.active) {
          const k = 1 - Math.exp(-5.2 * dt);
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

        // 2. Dynamic Time-of-Day & Monsoon Weather Atmosphere
        const hour = 7 + snap.simMin / 60;
        if (snap.isRaining) {
          _targetSky.setHex(0x0b1628);
          keyLight.intensity = THREE.MathUtils.damp(keyLight.intensity, 0.95, 3, dt);
          hemiLight.intensity = THREE.MathUtils.damp(hemiLight.intensity, 1.05, 3, dt);
        } else if (hour >= 17.5 && hour < 19.5) {
          // Warm Bengaluru golden dusk
          _targetSky.setHex(0x13192b);
          keyLight.color.setHex(0xffd7a8);
          keyLight.intensity = THREE.MathUtils.damp(keyLight.intensity, 1.42, 3, dt);
        } else if (hour >= 19.5) {
          // Crisp night ops
          _targetSky.setHex(0x09101d);
          keyLight.color.setHex(0xcbd5e1);
          keyLight.intensity = THREE.MathUtils.damp(keyLight.intensity, 1.15, 3, dt);
        } else {
          // Crisp Bengaluru morning/daylight
          _targetSky.setHex(0x101c2e);
          keyLight.color.setHex(0xfff1d6);
          keyLight.intensity = THREE.MathUtils.damp(keyLight.intensity, 1.55, 3, dt);
        }

        if (scene.background instanceof THREE.Color) {
          scene.background.lerp(_targetSky, 1 - Math.exp(-3 * dt));
        }
        if (scene.fog instanceof THREE.FogExp2) {
          scene.fog.color.lerp(_targetSky, 1 - Math.exp(-3 * dt));
          scene.fog.density = THREE.MathUtils.damp(
            scene.fog.density,
            snap.isRaining ? 0.0064 : 0.0044,
            3,
            dt,
          );
        }

        // Wet road specular sheen during rain
        const targetRoadRough = snap.isRaining ? 0.24 : 0.78;
        for (const rm of roadMaterials) {
          rm.roughness = THREE.MathUtils.damp(rm.roughness, targetRoadRough, 3, dt);
        }

        // Rain streak animation
        rainPoints.visible = snap.isRaining;
        if (snap.isRaining) {
          const posAttr = rainGeo.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          const dxRain = -12 * dt;
          const dyRain = -54 * dt;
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
            arr[base + 3] = x - 0.55;
            arr[base + 4] = y - 2.3;
          }
          posAttr.needsUpdate = true;
        }

        // 3. Update Dark Store Utilization Rings & Stock-Out Halos
        for (let i = 0; i < storeRigs.length; i++) {
          const rig = storeRigs[i];
          const st = snap.stores[i];
          if (!st) continue;

          const hex = st.stockoutActive
            ? 0xef4444
            : st.pickerUtilization > 0.82
              ? 0xef4444
              : st.pickerUtilization > 0.58
                ? 0xf59e0b
                : 0x10b981;

          rig.ringMat.color.setHex(hex);
          rig.beaconCapMat.color.setHex(hex);
          rig.beaconCapMat.emissive.setHex(hex);
          rig.beaconCapMesh.rotation.y += dt * 1.1;
          rig.stockoutHalo.visible = st.stockoutActive;
        }

        // 4. Update Smooth Rider Positions, Headings & State-Colored Thermal Packs
        const lerpAlpha = 1 - Math.exp(-8.5 * dt);
        for (const r of snap.riders) {
          const rig = riderRigs.get(r.id);
          if (!rig) continue;

          if (r.status === 'OFF_SHIFT') {
            rig.group.visible = false;
            continue;
          }
          rig.group.visible = true;

          const targetX = kmToWorldX(r.pos.x);
          const targetZ = kmToWorldZ(r.pos.z);
          const smooth = riderSmoothPos.get(r.id)!;

          const dx = targetX - smooth.x;
          const dz = targetZ - smooth.z;
          if (Math.hypot(dx, dz) > 8.0) {
            // Instant snap after chapter jump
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

          const hex = RIDER_STATUS_COLORS[r.status] ?? 0x10b981;
          rig.boxMat.color.setHex(hex);
          rig.boxMat.emissive.setHex(hex);
        }

        // 5. Update Active Order Destination Pins & Batched Route Polylines
        const orders = snap.activeOrders;
        let pinCount = 0;
        let vIdx = 0;

        for (let i = 0; i < orders.length; i++) {
          const ord = orders[i];
          const wx = kmToWorldX(ord.pos.x);
          const wz = kmToWorldZ(ord.pos.z);

          if (pinCount < MAX_ORDER_PINS) {
            const slackMin = ord.deadlineMin - snap.simMin;
            const scale = ord.isCustomerInjected ? 1.85 : 1.0;
            _dummy.position.set(wx, 0.9 + (ord.isCustomerInjected ? 0.5 : 0), wz);
            _dummy.rotation.set(0, now * 0.0012 + i, 0);
            _dummy.scale.set(scale, scale * 1.35, scale);
            _dummy.updateMatrix();
            orderPinMesh.setMatrixAt(pinCount, _dummy.matrix);

            if (ord.isCustomerInjected) {
              _color.setHex(0xfef08a); // Highlighted live user order
            } else if (slackMin < 0) {
              _color.setHex(0xef4444); // SLA Breached
            } else if (slackMin < 2.2) {
              _color.setHex(0xf59e0b); // Tight slack warning
            } else if (ord.batchSize > 1) {
              _color.setHex(0xfbbf24); // Batched order
            } else {
              _color.setHex(0x38bdf8); // Normal active order
            }
            orderPinMesh.setColorAt(pinCount, _color);
            pinCount++;
          }

          // Render active route polylines
          if (
            showRoutesRef.current &&
            ord.routePoints &&
            ord.routePoints.length >= 2 &&
            (ord.status === 'OUT_FOR_DELIVERY' || ord.status === 'ASSIGNED_JIT')
          ) {
            const isBatch = ord.batchSize > 1;
            const isCustom = !!ord.isCustomerInjected;
            const rCol = isCustom ? 1.0 : isBatch ? 0.96 : 0.22;
            const gCol = isCustom ? 0.94 : isBatch ? 0.68 : 0.74;
            const bCol = isCustom ? 0.45 : isBatch ? 0.14 : 0.97;
            const yHeight = isCustom ? 0.55 : isBatch ? 0.36 : 0.24;

            for (let p = 0; p < ord.routePoints.length - 1; p++) {
              if (vIdx + 2 >= MAX_ROUTE_VERTICES) break;
              const a = ord.routePoints[p];
              const b = ord.routePoints[p + 1];

              routePosArr[vIdx * 3] = a.x * KM_TO_WORLD;
              routePosArr[vIdx * 3 + 1] = yHeight;
              routePosArr[vIdx * 3 + 2] = a.z * KM_TO_WORLD;
              routeColArr[vIdx * 3] = rCol;
              routeColArr[vIdx * 3 + 1] = gCol;
              routeColArr[vIdx * 3 + 2] = bCol;
              vIdx++;

              routePosArr[vIdx * 3] = b.x * KM_TO_WORLD;
              routePosArr[vIdx * 3 + 1] = yHeight;
              routePosArr[vIdx * 3 + 2] = b.z * KM_TO_WORLD;
              routeColArr[vIdx * 3] = rCol;
              routeColArr[vIdx * 3 + 1] = gCol;
              routeColArr[vIdx * 3 + 2] = bCol;
              vIdx++;
            }
          }
        }

        orderPinMesh.count = pinCount;
        orderPinMesh.instanceMatrix.needsUpdate = true;
        if (orderPinMesh.instanceColor) orderPinMesh.instanceColor.needsUpdate = true;

        routeGeo.setDrawRange(0, vIdx);
        (routeGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
        (routeGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;

        // 6. Selection Ring tracking
        const sel = selectedRef.current;
        if (sel) {
          if (sel.type === 'store') {
            const st = snap.stores[sel.id];
            if (st) {
              selRing.visible = true;
              selRing.position.set(kmToWorldX(st.pos.x), 0.16, kmToWorldZ(st.pos.z));
              selRing.scale.set(3.4, 3.4, 1);
            }
          } else {
            const smooth = riderSmoothPos.get(sel.id);
            const r = snap.riders.find((x) => x.id === sel.id);
            if (smooth && r && r.status !== 'OFF_SHIFT') {
              selRing.visible = true;
              selRing.position.set(smooth.x, 0.16, smooth.z);
              selRing.scale.set(1.0, 1.0, 1);
            } else {
              selRing.visible = false;
            }
          }
        } else {
          selRing.visible = false;
        }

        renderer.render(scene, camera);
      }

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      envTex.dispose();
      groundMap.dispose();
      groundBump.dispose();
      roadTex.dispose();
      contactShadowTex.dispose();
      pinGeo.dispose();
      pinMat.dispose();
      routeGeo.dispose();
      routeLineMat.dispose();
      rainGeo.dispose();
      rainMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [snapshotRef]);

  return (
    <div
      ref={containerRef}
      data-testid="threejs-city-canvas"
      className="relative h-full w-full overflow-hidden bg-[#0d1524]"
      aria-label="Interactive 3D South-East Bengaluru Quick-Commerce Digital Twin"
    />
  );
}
