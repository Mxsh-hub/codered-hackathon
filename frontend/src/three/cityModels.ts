import * as THREE from "three";
import {
  ARTERIAL_X_ROADS,
  ARTERIAL_Z_ROADS,
} from "@/services/simulation/cityGraph";
import { SeededRNG } from "@/services/simulation/rng";
import { BENGALURU_DARK_STORES } from "@/services/simulation/scenarios";
import {
  createBuildingFacadeTexture,
  createJunctionTexture,
  createStoreRoofSignTexture,
} from "./proceduralTextures";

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
 * Physical low-rise micro-fulfillment dark-store warehouse grounded at y = 0.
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

  const shadowPlane = new THREE.Mesh(
    new THREE.CircleGeometry(4.5, 24),
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    }),
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.02;
  group.add(shadowPlane);

  // Concrete loading plinth & apron
  const plinth = new THREE.Mesh(
    new THREE.BoxGeometry(6.0, 0.35, 4.6),
    new THREE.MeshStandardMaterial({
      color: 0x4b545f,
      roughness: 0.88,
      metalness: 0.05,
    }),
  );
  plinth.position.y = 0.175;
  plinth.receiveShadow = true;
  group.add(plinth);

  // Neutral warehouse shell
  const hall = new THREE.Mesh(
    new THREE.BoxGeometry(5.1, 2.25, 3.7),
    new THREE.MeshStandardMaterial({
      color: 0x3b444f,
      roughness: 0.65,
      metalness: 0.16,
    }),
  );
  hall.position.y = 0.35 + 1.125;
  hall.castShadow = true;
  hall.receiveShadow = true;
  group.add(hall);

  // Corrugated steel roof parapet
  const roofTrim = new THREE.Mesh(
    new THREE.BoxGeometry(5.35, 0.26, 3.95),
    new THREE.MeshStandardMaterial({
      color: 0x57616d,
      roughness: 0.42,
      metalness: 0.45,
    }),
  );
  roofTrim.position.y = 2.68;
  roofTrim.castShadow = true;
  group.add(roofTrim);

  // Dispatch bay overhang + subtle warm interior bay strip
  const canopy = new THREE.Mesh(
    new THREE.BoxGeometry(3.2, 0.14, 1.1),
    new THREE.MeshStandardMaterial({
      color: 0x28303a,
      roughness: 0.45,
      metalness: 0.45,
    }),
  );
  canopy.position.set(0, 1.48, 2.3);
  group.add(canopy);

  const bayStrip = new THREE.Mesh(
    new THREE.BoxGeometry(2.6, 0.85, 0.1),
    new THREE.MeshStandardMaterial({
      color: 0xe6cfa0,
      emissive: 0xd99b26,
      emissiveIntensity: 0.25,
      roughness: 0.35,
    }),
  );
  bayStrip.position.set(0, 0.84, 1.86);
  group.add(bayStrip);

  // Rooftop solar & HVAC
  const solarMat = new THREE.MeshStandardMaterial({
    color: 0x243b5c,
    roughness: 0.26,
    metalness: 0.6,
  });
  for (let i = -1; i <= 1; i++) {
    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.06, 0.75),
      solarMat,
    );
    panel.position.set(i * 1.45, 2.95, -0.95);
    panel.rotation.x = 0.22;
    group.add(panel);
  }

  const hvac = new THREE.Mesh(
    new THREE.BoxGeometry(0.75, 0.44, 0.65),
    new THREE.MeshStandardMaterial({
      color: 0x6b7480,
      roughness: 0.55,
      metalness: 0.3,
    }),
  );
  hvac.position.set(-1.6, 2.98, 0.85);
  group.add(hvac);

  // Crisp non-neon rooftop plaque
  const signTex = createStoreRoofSignTexture(code, zone, maxAnisotropy);
  const signBoard = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 1.3),
    new THREE.MeshStandardMaterial({
      map: signTex,
      color: 0xffffff,
      roughness: 0.5,
      metalness: 0.1,
    }),
  );
  signBoard.rotation.x = -Math.PI / 2;
  signBoard.position.set(0.35, 2.83, 0.65);
  group.add(signBoard);

  // Compact operational status mast
  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.08, 0.11, 2.8, 10),
    new THREE.MeshStandardMaterial({
      color: 0x87929e,
      roughness: 0.35,
      metalness: 0.6,
    }),
  );
  mast.position.set(-1.95, 4.1, -1.15);
  group.add(mast);

  const beaconCapMat = new THREE.MeshStandardMaterial({
    color: 0x3a9470,
    emissive: 0x3a9470,
    emissiveIntensity: 0.45,
    roughness: 0.3,
    metalness: 0.2,
  });
  const beaconCapMesh = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.36, 0),
    beaconCapMat,
  );
  beaconCapMesh.position.set(-1.95, 5.65, -1.15);
  group.add(beaconCapMesh);

  // Restrained perimeter status ring
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x3a9470,
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const ringMesh = new THREE.Mesh(
    new THREE.RingGeometry(4.0, 4.45, 36),
    ringMat,
  );
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.position.y = 0.08;
  group.add(ringMesh);

  const stockoutHalo = new THREE.Mesh(
    new THREE.RingGeometry(4.85, 5.35, 36),
    new THREE.MeshBasicMaterial({
      color: 0xc94a38,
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

  const hitProxy = new THREE.Mesh(
    new THREE.BoxGeometry(7.2, 6.8, 6.2),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  hitProxy.position.y = 3.4;
  hitProxy.userData = { entityType: "store", storeId };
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

export interface RiderVisualRig {
  riderId: number;
  group: THREE.Group;
  boxMat: THREE.MeshStandardMaterial;
  hitProxy: THREE.Mesh;
}

const sharedRiderGeo = {
  chassis: new THREE.BoxGeometry(0.46, 0.28, 1.18),
  wheel: new THREE.CylinderGeometry(0.21, 0.21, 0.14, 10),
  fairing: new THREE.BoxGeometry(0.42, 0.54, 0.28),
  headlight: new THREE.BoxGeometry(0.24, 0.12, 0.08),
  torso: new THREE.CylinderGeometry(0.19, 0.23, 0.56, 8),
  helmet: new THREE.SphereGeometry(0.2, 10, 8),
  thermalBox: new THREE.BoxGeometry(0.58, 0.54, 0.58),
  shadow: new THREE.CircleGeometry(0.88, 14),
  hitBox: new THREE.BoxGeometry(2.0, 2.2, 2.2),
};
sharedRiderGeo.wheel.rotateZ(Math.PI / 2);

const sharedRiderMats = {
  chassis: new THREE.MeshStandardMaterial({
    color: 0xd8dee6,
    roughness: 0.38,
    metalness: 0.35,
  }),
  wheel: new THREE.MeshStandardMaterial({
    color: 0x161a20,
    roughness: 0.85,
    metalness: 0.1,
  }),
  fairing: new THREE.MeshStandardMaterial({
    color: 0x353f4b,
    roughness: 0.3,
    metalness: 0.45,
  }),
  headlight: new THREE.MeshStandardMaterial({
    color: 0xfef6d8,
    emissive: 0xf5e2a8,
    emissiveIntensity: 0.55,
    roughness: 0.25,
  }),
  torso: new THREE.MeshStandardMaterial({
    color: 0x202934,
    roughness: 0.72,
    metalness: 0.05,
  }),
  helmet: new THREE.MeshStandardMaterial({
    color: 0xedf1f5,
    roughness: 0.26,
    metalness: 0.12,
  }),
  hitMat: new THREE.MeshBasicMaterial({ visible: false }),
};

export function buildRiderModel(
  riderId: number,
  contactShadowTex: THREE.CanvasTexture,
): RiderVisualRig {
  const group = new THREE.Group();

  const shadow = new THREE.Mesh(
    sharedRiderGeo.shadow,
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.04;
  group.add(shadow);

  const chassis = new THREE.Mesh(
    sharedRiderGeo.chassis,
    sharedRiderMats.chassis,
  );
  chassis.position.y = 0.32;
  group.add(chassis);

  const frontWheel = new THREE.Mesh(
    sharedRiderGeo.wheel,
    sharedRiderMats.wheel,
  );
  frontWheel.position.set(0, 0.21, 0.45);
  group.add(frontWheel);

  const rearWheel = new THREE.Mesh(sharedRiderGeo.wheel, sharedRiderMats.wheel);
  rearWheel.position.set(0, 0.21, -0.45);
  group.add(rearWheel);

  const fairing = new THREE.Mesh(
    sharedRiderGeo.fairing,
    sharedRiderMats.fairing,
  );
  fairing.position.set(0, 0.68, 0.42);
  fairing.rotation.x = -0.18;
  group.add(fairing);

  const headlight = new THREE.Mesh(
    sharedRiderGeo.headlight,
    sharedRiderMats.headlight,
  );
  headlight.position.set(0, 0.74, 0.56);
  group.add(headlight);

  const torso = new THREE.Mesh(sharedRiderGeo.torso, sharedRiderMats.torso);
  torso.position.set(0, 0.85, 0.04);
  group.add(torso);

  const helmet = new THREE.Mesh(sharedRiderGeo.helmet, sharedRiderMats.helmet);
  helmet.position.set(0, 1.32, 0.06);
  group.add(helmet);

  const boxMat = new THREE.MeshStandardMaterial({
    color: 0x458996,
    emissive: 0x458996,
    emissiveIntensity: 0.16,
    roughness: 0.42,
    metalness: 0.1,
  });
  const thermalBox = new THREE.Mesh(sharedRiderGeo.thermalBox, boxMat);
  thermalBox.position.set(0, 0.88, -0.43);
  group.add(thermalBox);

  const hitProxy = new THREE.Mesh(
    sharedRiderGeo.hitBox,
    sharedRiderMats.hitMat,
  );
  hitProxy.position.y = 0.9;
  hitProxy.userData = { entityType: "rider", riderId };
  group.add(hitProxy);

  return { riderId, group, boxMat, hitProxy };
}

/**
 * Populate South-East Bengaluru architectural city: arterial roads with sidewalks,
 * 4-way crosswalk junctions, Bellandur/Agara lakes, varied concrete/slate buildings,
 * and avenue rain-tree canopies.
 */
export function buildBengaluruCityEnvironment(
  scene: THREE.Scene,
  roadTex: THREE.CanvasTexture,
  maxAnisotropy: number,
): { roadMaterials: THREE.MeshStandardMaterial[] } {
  const roadMaterials: THREE.MeshStandardMaterial[] = [];

  const roadMatNS = new THREE.MeshStandardMaterial({
    map: roadTex.clone(),
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.06,
  });
  roadMatNS.map!.repeat.set(1, 26);
  roadMatNS.map!.needsUpdate = true;
  roadMaterials.push(roadMatNS);

  const roadMatEW = new THREE.MeshStandardMaterial({
    map: roadTex.clone(),
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.06,
  });
  roadMatEW.map!.repeat.set(1, 26);
  roadMatEW.map!.needsUpdate = true;
  roadMaterials.push(roadMatEW);

  const roadLength = 152;
  const roadWidth = 3.1; // Includes sidewalk shoulders on both flanks

  for (const xKm of ARTERIAL_X_ROADS) {
    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(roadWidth, roadLength),
      roadMatNS,
    );
    road.rotation.x = -Math.PI / 2;
    road.position.set(kmToWorldX(xKm), 0.035, 0);
    road.receiveShadow = true;
    scene.add(road);
  }

  for (const zKm of ARTERIAL_Z_ROADS) {
    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(roadWidth, roadLength),
      roadMatEW,
    );
    road.rotation.x = -Math.PI / 2;
    road.rotation.z = Math.PI / 2;
    road.position.set(0, 0.04, kmToWorldZ(zKm));
    road.receiveShadow = true;
    scene.add(road);
  }

  // Realistic 4-way intersection crosswalk pads at every arterial crossing
  const junctionTex = createJunctionTexture(maxAnisotropy);
  const junctionMat = new THREE.MeshStandardMaterial({
    map: junctionTex,
    roughness: 0.78,
    metalness: 0.06,
  });
  roadMaterials.push(junctionMat);

  const junctionGeo = new THREE.PlaneGeometry(roadWidth, roadWidth);
  for (const xKm of ARTERIAL_X_ROADS) {
    for (const zKm of ARTERIAL_Z_ROADS) {
      const pad = new THREE.Mesh(junctionGeo, junctionMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(kmToWorldX(xKm), 0.052, kmToWorldZ(zKm));
      pad.receiveShadow = true;
      scene.add(pad);
    }
  }

  // Agara & Bellandur Lakes (desaturated slate-teal water + concrete shoreline trim)
  const lakeMat = new THREE.MeshStandardMaterial({
    color: 0x264050,
    roughness: 0.18,
    metalness: 0.35,
  });
  const shoreMat = new THREE.MeshStandardMaterial({
    color: 0x454e58,
    roughness: 0.9,
    metalness: 0.04,
  });

  const addLake = (
    radius: number,
    scaleX: number,
    scaleY: number,
    kmX: number,
    kmZ: number,
  ) => {
    const shore = new THREE.Mesh(
      new THREE.CircleGeometry(radius + 0.65, 28),
      shoreMat,
    );
    shore.rotation.x = -Math.PI / 2;
    shore.scale.set(scaleX, scaleY, 1);
    shore.position.set(kmToWorldX(kmX), 0.02, kmToWorldZ(kmZ));
    scene.add(shore);

    const water = new THREE.Mesh(new THREE.CircleGeometry(radius, 28), lakeMat);
    water.rotation.x = -Math.PI / 2;
    water.scale.set(scaleX, scaleY, 1);
    water.position.set(kmToWorldX(kmX), 0.032, kmToWorldZ(kmZ));
    scene.add(water);
  };

  addLake(7.2, 1.3, 0.85, 1.12, 1.68); // Agara Lake
  addLake(10.5, 1.45, 0.75, 2.45, -0.95); // Bellandur Lake

  // Instanced Architectural Residential & Commercial Buildings
  const rng = new SeededRNG(42077);
  const bldgPositions: Array<{
    x: number;
    z: number;
    sx: number;
    sy: number;
    sz: number;
    tint: number;
  }> = [];

  const isClearOfRoadsAndStores = (
    wx: number,
    wz: number,
    pad = 3.5,
  ): boolean => {
    const xKm = wx / KM_TO_WORLD;
    const zKm = wz / KM_TO_WORLD;
    for (const rx of ARTERIAL_X_ROADS) {
      if (Math.abs(wx - kmToWorldX(rx)) < pad) return false;
    }
    for (const rz of ARTERIAL_Z_ROADS) {
      if (Math.abs(wz - kmToWorldZ(rz)) < pad) return false;
    }
    for (const ds of BENGALURU_DARK_STORES) {
      if (Math.hypot(xKm - ds.pos.x, zKm - ds.pos.z) < 0.36) return false;
    }
    if (Math.hypot(wx - kmToWorldX(1.12), wz - kmToWorldZ(1.68)) < 11.2)
      return false;
    if (Math.hypot(wx - kmToWorldX(2.45), wz - kmToWorldZ(-0.95)) < 15.0)
      return false;
    return true;
  };

  for (let i = 0; i < 680; i++) {
    const wx = rng.range(-72, 72);
    const wz = rng.range(-72, 72);
    if (!isClearOfRoadsAndStores(wx, wz, 3.45)) continue;

    const isTechParkZone = wx > 18 || wz < -20;
    const sx = rng.range(2.2, 5.2);
    const sz = rng.range(2.2, 5.0);
    const sy = isTechParkZone ? rng.range(2.8, 8.6) : rng.range(1.6, 5.2);
    bldgPositions.push({ x: wx, z: wz, sx, sy, sz, tint: rng.next() });
    if (bldgPositions.length >= 340) break;
  }

  const facadeTex = createBuildingFacadeTexture(maxAnisotropy);
  const bldgGeo = new THREE.BoxGeometry(1, 1, 1);
  bldgGeo.translate(0, 0.5, 0);
  const bldgMat = new THREE.MeshStandardMaterial({
    map: facadeTex,
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.1,
  });

  const bldgMesh = new THREE.InstancedMesh(
    bldgGeo,
    bldgMat,
    bldgPositions.length,
  );
  bldgMesh.castShadow = true;
  bldgMesh.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  // Natural desaturated concrete, warm limestone, and muted architectural slate
  const palette = [0x676f78, 0x737a82, 0x5b646f, 0x7b7871, 0x4f5863];

  const capGeo = new THREE.BoxGeometry(0.86, 0.2, 0.86);
  capGeo.translate(0, 0.1, 0);
  const capMat = new THREE.MeshStandardMaterial({
    color: 0x3e4650,
    roughness: 0.52,
    metalness: 0.3,
  });
  const capMesh = new THREE.InstancedMesh(
    capGeo,
    capMat,
    bldgPositions.length,
  );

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

  // Restrained Urban Greenery (Rain-tree canopies)
  const treeSpots: Array<{ x: number; z: number; scale: number; tint: number }> =
    [];
  for (let i = 0; i < 440; i++) {
    const wx = rng.range(-68, 68);
    const wz = rng.range(-68, 68);
    if (!isClearOfRoadsAndStores(wx, wz, 2.5)) continue;
    let overlap = false;
    for (let j = 0; j < bldgPositions.length; j++) {
      const b = bldgPositions[j];
      if (
        Math.abs(wx - b.x) < b.sx * 0.65 &&
        Math.abs(wz - b.z) < b.sz * 0.65
      ) {
        overlap = true;
        break;
      }
    }
    if (overlap) continue;
    treeSpots.push({
      x: wx,
      z: wz,
      scale: rng.range(0.85, 1.25),
      tint: rng.next(),
    });
    if (treeSpots.length >= 180) break;
  }

  const trunkGeo = new THREE.CylinderGeometry(0.12, 0.18, 1.1, 6);
  trunkGeo.translate(0, 0.55, 0);
  const trunkMat = new THREE.MeshStandardMaterial({
    color: 0x453528,
    roughness: 0.92,
    metalness: 0.0,
  });
  const trunkInst = new THREE.InstancedMesh(
    trunkGeo,
    trunkMat,
    treeSpots.length,
  );

  const crownGeo = new THREE.DodecahedronGeometry(0.95, 0);
  crownGeo.translate(0, 1.65, 0);
  const crownMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.0,
  });
  const crownInst = new THREE.InstancedMesh(
    crownGeo,
    crownMat,
    treeSpots.length,
  );

  for (let i = 0; i < treeSpots.length; i++) {
    const t = treeSpots[i];
    dummy.position.set(t.x, 0, t.z);
    dummy.scale.set(t.scale, t.scale, t.scale);
    dummy.rotation.set(0, t.tint * Math.PI * 2, 0);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    crownInst.setMatrixAt(i, dummy.matrix);

    color
      .setHex(0x3a5642)
      .offsetHSL((t.tint - 0.5) * 0.04, 0.03, (t.tint - 0.5) * 0.06);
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
