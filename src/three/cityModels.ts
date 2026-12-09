import * as THREE from 'three';
import { ARTERIAL_X_ROADS, ARTERIAL_Z_ROADS } from '../sim/cityGraph';
import { SeededRNG } from '../sim/rng';
import { BENGALURU_DARK_STORES } from '../sim/scenarios';
import { createStoreRoofSignTexture } from './proceduralTextures';

/** Scale conversion: 1 km = 20 Three.js world units (6 km zone = 120x120 units) */
export const KM_TO_WORLD = 20;

export function kmToWorldX(kmX: number): number {
  return kmX * KM_TO_WORLD;
}

export function kmToWorldZ(kmZ: number): number {
  return kmZ * KM_TO_WORLD;
}

export interface DarkStoreVisualRig {
  storeId: number;
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  beaconCapMesh: THREE.Mesh;
  beaconCapMat: THREE.MeshStandardMaterial;
  stockoutHalo: THREE.Mesh;
  hitProxy: THREE.Mesh;
}

/**
 * Build a composite 8-part architectural 3D Dark Store hub grounded at y = 0.
 */
export function buildDarkStoreModel(
  storeId: number,
  code: string,
  zone: string,
  maxAnisotropy: number,
  contactShadowTex: THREE.CanvasTexture,
): DarkStoreVisualRig {
  const group = new THREE.Group();
  group.name = `dark-store-${storeId}`;

  // 1. Soft contact shadow grounding
  const shadowPlane = new THREE.Mesh(
    new THREE.CircleGeometry(4.4, 24),
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    }),
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.02;
  group.add(shadowPlane);

  // 2. Concrete plinth foundation (matte, high roughness)
  const plinth = new THREE.Mesh(
    new THREE.BoxGeometry(5.8, 0.35, 4.4),
    new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.88, metalness: 0.05 }),
  );
  plinth.position.y = 0.175;
  plinth.receiveShadow = true;
  group.add(plinth);

  // 3. Main dark-store fulfillment hall (satin architectural facade)
  const hall = new THREE.Mesh(
    new THREE.BoxGeometry(5.0, 2.2, 3.6),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.62, metalness: 0.18 }),
  );
  hall.position.y = 0.35 + 1.1;
  hall.castShadow = true;
  hall.receiveShadow = true;
  group.add(hall);

  // 4. Metallic corrugated parapet roof trim (varied roughness delta > 0.25)
  const roofTrim = new THREE.Mesh(
    new THREE.BoxGeometry(5.25, 0.28, 3.85),
    new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.32, metalness: 0.65 }),
  );
  roofTrim.position.y = 2.65;
  roofTrim.castShadow = true;
  group.add(roofTrim);

  // 5. Recessed rider loading-dock canopy + warm interior bay strip
  const canopy = new THREE.Mesh(
    new THREE.BoxGeometry(3.2, 0.14, 1.1),
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.55 }),
  );
  canopy.position.set(0, 1.45, 2.25);
  group.add(canopy);

  const bayGlow = new THREE.Mesh(
    new THREE.BoxGeometry(2.7, 0.95, 0.12),
    new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.65,
      roughness: 0.25,
    }),
  );
  bayGlow.position.set(0, 0.85, 1.82);
  group.add(bayGlow);

  // 6. Rooftop tilted solar panels + HVAC units
  const solarMat = new THREE.MeshStandardMaterial({
    color: 0x1d4ed8,
    roughness: 0.18,
    metalness: 0.72,
  });
  for (let i = -1; i <= 1; i++) {
    const panel = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 0.75), solarMat);
    panel.position.set(i * 1.45, 2.95, -0.95);
    panel.rotation.x = 0.22;
    group.add(panel);
  }

  const hvacMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.55, metalness: 0.35 });
  const hvac1 = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.45, 0.65), hvacMat);
  hvac1.position.set(-1.6, 3.0, 0.85);
  group.add(hvac1);

  // 7. Rooftop Store Signage Panel (crisp CanvasTexture)
  const signTex = createStoreRoofSignTexture(code, zone, maxAnisotropy);
  const signBoard = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 1.3),
    new THREE.MeshStandardMaterial({
      map: signTex,
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.1,
    }),
  );
  signBoard.rotation.x = -Math.PI / 2;
  signBoard.position.set(0.35, 2.82, 0.65);
  group.add(signBoard);

  // 8. Vertical Telemetry Beacon Mast + Status Cap
  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.08, 0.12, 3.4, 10),
    new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.8 }),
  );
  mast.position.set(-1.95, 4.4, -1.15);
  group.add(mast);

  const beaconCapMat = new THREE.MeshStandardMaterial({
    color: 0x10b981,
    emissive: 0x10b981,
    emissiveIntensity: 0.9,
    roughness: 0.2,
    metalness: 0.2,
  });
  const beaconCapMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), beaconCapMat);
  beaconCapMesh.position.set(-1.95, 6.25, -1.15);
  group.add(beaconCapMesh);

  // Utilization Perimeter Ring (offset y = 0.08 with polygonOffset — zero Z-fighting)
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x10b981,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const ringMesh = new THREE.Mesh(new THREE.RingGeometry(4.0, 4.65, 36), ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.position.y = 0.08;
  group.add(ringMesh);

  // Stock-Out Alert Halo (hidden unless store stock-out active)
  const stockoutHalo = new THREE.Mesh(
    new THREE.RingGeometry(5.1, 5.85, 36),
    new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  );
  stockoutHalo.rotation.x = -Math.PI / 2;
  stockoutHalo.position.y = 0.1;
  stockoutHalo.visible = false;
  group.add(stockoutHalo);

  // Invisible simplified raycast hit-proxy on Layer 1
  const hitProxy = new THREE.Mesh(
    new THREE.BoxGeometry(7.2, 6.8, 6.2),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  hitProxy.position.y = 3.4;
  hitProxy.userData = { entityType: 'store', storeId };
  group.add(hitProxy);

  return {
    storeId,
    group,
    ringMesh,
    ringMat,
    beaconCapMesh,
    beaconCapMat,
    stockoutHalo,
    hitProxy,
  };
}

/**
 * Build a composite 6-part 3D electric delivery scooter + rider model grounded at y = 0.
 * Faces +Z in local space so `lookAt` / `rotation.y = atan2(dx, dz)` aligns seamlessly.
 */
export interface RiderVisualRig {
  riderId: number;
  group: THREE.Group;
  boxMat: THREE.MeshStandardMaterial;
  hitProxy: THREE.Mesh;
}

// Shared geometries for rider pool (single allocation, zero GC overhead)
const sharedRiderGeo = {
  chassis: new THREE.BoxGeometry(0.44, 0.28, 1.15),
  wheel: new THREE.CylinderGeometry(0.2, 0.2, 0.14, 10),
  fairing: new THREE.BoxGeometry(0.4, 0.52, 0.28),
  headlight: new THREE.BoxGeometry(0.24, 0.12, 0.08),
  torso: new THREE.CylinderGeometry(0.18, 0.22, 0.56, 8),
  helmet: new THREE.SphereGeometry(0.2, 10, 8),
  thermalBox: new THREE.BoxGeometry(0.56, 0.52, 0.56),
  shadow: new THREE.CircleGeometry(0.85, 14),
  hitBox: new THREE.BoxGeometry(1.8, 2.0, 2.0),
};
sharedRiderGeo.wheel.rotateZ(Math.PI / 2);

const sharedRiderMats = {
  chassis: new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35, metalness: 0.4 }),
  wheel: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85, metalness: 0.1 }),
  fairing: new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.25, metalness: 0.55 }),
  headlight: new THREE.MeshStandardMaterial({
    color: 0xfef9c3,
    emissive: 0xfef08a,
    emissiveIntensity: 1.1,
    roughness: 0.2,
  }),
  torso: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.72, metalness: 0.05 }),
  helmet: new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.22, metalness: 0.15 }),
  hitMat: new THREE.MeshBasicMaterial({ visible: false }),
};

export function buildRiderModel(
  riderId: number,
  contactShadowTex: THREE.CanvasTexture,
): RiderVisualRig {
  const group = new THREE.Group();

  // Contact shadow disc
  const shadow = new THREE.Mesh(
    sharedRiderGeo.shadow,
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.04;
  group.add(shadow);

  // 1. Scooter lower chassis
  const chassis = new THREE.Mesh(sharedRiderGeo.chassis, sharedRiderMats.chassis);
  chassis.position.y = 0.32;
  group.add(chassis);

  // 2. Front & rear wheels
  const frontWheel = new THREE.Mesh(sharedRiderGeo.wheel, sharedRiderMats.wheel);
  frontWheel.position.set(0, 0.2, 0.44);
  group.add(frontWheel);

  const rearWheel = new THREE.Mesh(sharedRiderGeo.wheel, sharedRiderMats.wheel);
  rearWheel.position.set(0, 0.2, -0.44);
  group.add(rearWheel);

  // 3. Front fairing + bright LED headlight
  const fairing = new THREE.Mesh(sharedRiderGeo.fairing, sharedRiderMats.fairing);
  fairing.position.set(0, 0.68, 0.42);
  fairing.rotation.x = -0.18;
  group.add(fairing);

  const headlight = new THREE.Mesh(sharedRiderGeo.headlight, sharedRiderMats.headlight);
  headlight.position.set(0, 0.74, 0.56);
  group.add(headlight);

  // 4. Rider torso & safety helmet
  const torso = new THREE.Mesh(sharedRiderGeo.torso, sharedRiderMats.torso);
  torso.position.set(0, 0.85, 0.04);
  group.add(torso);

  const helmet = new THREE.Mesh(sharedRiderGeo.helmet, sharedRiderMats.helmet);
  helmet.position.set(0, 1.32, 0.06);
  group.add(helmet);

  // 5. State-colored insulated thermal delivery pack
  const boxMat = new THREE.MeshStandardMaterial({
    color: 0x10b981,
    emissive: 0x10b981,
    emissiveIntensity: 0.35,
    roughness: 0.38,
    metalness: 0.12,
  });
  const thermalBox = new THREE.Mesh(sharedRiderGeo.thermalBox, boxMat);
  thermalBox.position.set(0, 0.88, -0.42);
  group.add(thermalBox);

  // 6. Raycast hit proxy
  const hitProxy = new THREE.Mesh(sharedRiderGeo.hitBox, sharedRiderMats.hitMat);
  hitProxy.position.y = 0.85;
  hitProxy.userData = { entityType: 'rider', riderId };
  group.add(hitProxy);

  return { riderId, group, boxMat, hitProxy };
}

/**
 * Populate SE Bengaluru urban backdrop: arterial roads, Bellandur/Agara lakes,
 * instanced apartment & tech-park blocks, and avenue canopy trees.
 */
export function buildBengaluruCityEnvironment(
  scene: THREE.Scene,
  roadTex: THREE.CanvasTexture,
): { roadMaterials: THREE.MeshStandardMaterial[] } {
  const roadMaterials: THREE.MeshStandardMaterial[] = [];

  // 1. Arterial Roads (N-S and E-W) elevated at y = 0.035 to avoid coplanar Z-fighting
  const roadMatNS = new THREE.MeshStandardMaterial({
    map: roadTex.clone(),
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.08,
  });
  roadMatNS.map!.repeat.set(1, 26);
  roadMatNS.map!.needsUpdate = true;
  roadMaterials.push(roadMatNS);

  const roadMatEW = new THREE.MeshStandardMaterial({
    map: roadTex.clone(),
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.08,
  });
  roadMatEW.map!.repeat.set(1, 26);
  roadMatEW.map!.needsUpdate = true;
  roadMaterials.push(roadMatEW);

  const roadLength = 150;
  const roadWidth = 2.6;

  for (const xKm of ARTERIAL_X_ROADS) {
    const road = new THREE.Mesh(new THREE.PlaneGeometry(roadWidth, roadLength), roadMatNS);
    road.rotation.x = -Math.PI / 2;
    road.position.set(kmToWorldX(xKm), 0.035, 0);
    road.receiveShadow = true;
    scene.add(road);
  }

  for (const zKm of ARTERIAL_Z_ROADS) {
    const road = new THREE.Mesh(new THREE.PlaneGeometry(roadWidth, roadLength), roadMatEW);
    road.rotation.x = -Math.PI / 2;
    road.rotation.z = Math.PI / 2;
    road.position.set(0, 0.04, kmToWorldZ(zKm));
    road.receiveShadow = true;
    scene.add(road);
  }

  // 2. Agara & Bellandur Lakes (signature SE Bengaluru landmarks)
  const lakeMat = new THREE.MeshStandardMaterial({
    color: 0x16324f,
    roughness: 0.14,
    metalness: 0.45,
  });

  const agaraLake = new THREE.Mesh(new THREE.CircleGeometry(7.2, 24), lakeMat);
  agaraLake.rotation.x = -Math.PI / 2;
  agaraLake.scale.set(1.3, 0.85, 1);
  agaraLake.position.set(kmToWorldX(1.12), 0.025, kmToWorldZ(1.68));
  scene.add(agaraLake);

  const bellandurLake = new THREE.Mesh(new THREE.CircleGeometry(10.5, 28), lakeMat);
  bellandurLake.rotation.x = -Math.PI / 2;
  bellandurLake.scale.set(1.45, 0.75, 1);
  bellandurLake.position.set(kmToWorldX(2.45), 0.025, kmToWorldZ(-0.95));
  scene.add(bellandurLake);

  // 3. Instanced Bengaluru City Blocks (Residential Societies & Tech Parks)
  const rng = new SeededRNG(42077);
  const bldgPositions: Array<{ x: number; z: number; sx: number; sy: number; sz: number; tint: number }> = [];

  const isClearOfRoadsAndStores = (wx: number, wz: number, pad = 3.2): boolean => {
    const xKm = wx / KM_TO_WORLD;
    const zKm = wz / KM_TO_WORLD;
    for (const rx of ARTERIAL_X_ROADS) {
      if (Math.abs(wx - kmToWorldX(rx)) < pad) return false;
    }
    for (const rz of ARTERIAL_Z_ROADS) {
      if (Math.abs(wz - kmToWorldZ(rz)) < pad) return false;
    }
    for (const ds of BENGALURU_DARK_STORES) {
      if (Math.hypot(xKm - ds.pos.x, zKm - ds.pos.z) < 0.34) return false;
    }
    // Keep clear of Agara & Bellandur lakes
    if (Math.hypot(wx - kmToWorldX(1.12), wz - kmToWorldZ(1.68)) < 10.5) return false;
    if (Math.hypot(wx - kmToWorldX(2.45), wz - kmToWorldZ(-0.95)) < 14.5) return false;
    return true;
  };

  for (let i = 0; i < 620; i++) {
    const wx = rng.range(-72, 72);
    const wz = rng.range(-72, 72);
    if (!isClearOfRoadsAndStores(wx, wz, 3.1)) continue;

    // Taller tech-park clusters near Bellandur / Indiranagar, medium apartments elsewhere
    const isTechParkZone = wx > 18 || wz < -20;
    const sx = rng.range(2.2, 5.2);
    const sz = rng.range(2.2, 5.0);
    const sy = isTechParkZone ? rng.range(2.6, 8.8) : rng.range(1.6, 5.4);
    bldgPositions.push({ x: wx, z: wz, sx, sy, sz, tint: rng.next() });
    if (bldgPositions.length >= 340) break;
  }

  const bldgGeo = new THREE.BoxGeometry(1, 1, 1);
  bldgGeo.translate(0, 0.5, 0); // pivot at bottom-center
  const bldgMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.76,
    metalness: 0.14,
  });

  const bldgMesh = new THREE.InstancedMesh(bldgGeo, bldgMat, bldgPositions.length);
  bldgMesh.castShadow = true;
  bldgMesh.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const palette = [0x263245, 0x2d3b52, 0x334155, 0x1e293b, 0x3b4961];

  // Rooftop accent trim cap instances (gives 2-part architectural silhouette!)
  const capGeo = new THREE.BoxGeometry(0.84, 0.18, 0.84);
  capGeo.translate(0, 0.09, 0);
  const capMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.42,
    metalness: 0.45,
  });
  const capMesh = new THREE.InstancedMesh(capGeo, capMat, bldgPositions.length);

  for (let i = 0; i < bldgPositions.length; i++) {
    const b = bldgPositions[i];
    dummy.position.set(b.x, 0, b.z);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    bldgMesh.setMatrixAt(i, dummy.matrix);

    const baseHex = palette[Math.floor(b.tint * palette.length)];
    color.setHex(baseHex).offsetHSL(0, 0, (b.tint - 0.5) * 0.05);
    bldgMesh.setColorAt(i, color);

    // Rooftop cap sitting cleanly on top of building
    dummy.position.set(b.x, b.sy, b.z);
    dummy.scale.set(b.sx, 1, b.sz);
    dummy.updateMatrix();
    capMesh.setMatrixAt(i, dummy.matrix);
  }
  bldgMesh.instanceMatrix.needsUpdate = true;
  if (bldgMesh.instanceColor) bldgMesh.instanceColor.needsUpdate = true;
  bldgMesh.computeBoundingSphere();
  capMesh.instanceMatrix.needsUpdate = true;
  capMesh.computeBoundingSphere();
  scene.add(bldgMesh);
  scene.add(capMesh);

  // 4. Instanced Bengaluru Rain-Tree Canopy (2-part: trunks + leafy crowns along roads & parks)
  const treeSpots: Array<{ x: number; z: number; scale: number; tint: number }> = [];
  for (let i = 0; i < 420; i++) {
    const wx = rng.range(-68, 68);
    const wz = rng.range(-68, 68);
    if (!isClearOfRoadsAndStores(wx, wz, 2.2)) continue;
    // Check not inside a building
    let overlap = false;
    for (let j = 0; j < bldgPositions.length; j++) {
      const b = bldgPositions[j];
      if (Math.abs(wx - b.x) < b.sx * 0.65 && Math.abs(wz - b.z) < b.sz * 0.65) {
        overlap = true;
        break;
      }
    }
    if (overlap) continue;
    treeSpots.push({ x: wx, z: wz, scale: rng.range(0.85, 1.25), tint: rng.next() });
    if (treeSpots.length >= 180) break;
  }

  const trunkGeo = new THREE.CylinderGeometry(0.12, 0.18, 1.1, 6);
  trunkGeo.translate(0, 0.55, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3f2e21, roughness: 0.92, metalness: 0.0 });
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpots.length);

  const crownGeo = new THREE.DodecahedronGeometry(0.95, 0);
  crownGeo.translate(0, 1.65, 0);
  const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.84, metalness: 0.0 });
  const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, treeSpots.length);

  for (let i = 0; i < treeSpots.length; i++) {
    const t = treeSpots[i];
    dummy.position.set(t.x, 0, t.z);
    dummy.scale.set(t.scale, t.scale, t.scale);
    dummy.rotation.set(0, t.tint * Math.PI * 2, 0);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    crownInst.setMatrixAt(i, dummy.matrix);

    color.setHex(0x1f4e3d).offsetHSL((t.tint - 0.5) * 0.05, 0.04, (t.tint - 0.5) * 0.07);
    crownInst.setColorAt(i, color);
  }
  trunkInst.instanceMatrix.needsUpdate = true;
  crownInst.instanceMatrix.needsUpdate = true;
  if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
  trunkInst.computeBoundingSphere();
  crownInst.computeBoundingSphere();
  scene.add(trunkInst);
  scene.add(crownInst);

  return { roadMaterials };
}
