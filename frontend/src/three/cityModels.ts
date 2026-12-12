import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  ARTERIAL_X_ROADS,
  ARTERIAL_Z_ROADS,
} from "@/services/simulation/cityGraph";
import { buildNeighbourhoods, streetLayout } from "./neighbourhoods";
import { BENGALURU_DARK_STORES, CUSTOMER_PRESET_PINS } from "@/services/simulation/scenarios";
import {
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
      color: 0x737874,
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
      color: 0x215348,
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
      color: 0xe9ab43,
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
      color: 0x193833,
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

  // Framed loading doors, lintel and protective bollards.
  const posts = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.12, 1.04, 0.13),
    new THREE.MeshStandardMaterial({ color: 0x29413f }), 4,
  );
  const bollards = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.06, 0.08, 0.57, 8),
    new THREE.MeshStandardMaterial({ color: 0xf5b53d }), 4,
  );
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * 0.88;
    posts.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.88, 1.92));
    bollards.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.62, 2.23));
  }
  group.add(posts, bollards);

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

// Bake the fixed parts into one shared, vertex-coloured mesh. The insulated
// delivery box stays separate because its colour follows each rider's status.
function scooterGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  const color = new THREE.Color();
  function part(
    geometry: THREE.BufferGeometry, hex: number,
    x: number, y: number, z: number, pitch = 0,
  ) {
    geometry.rotateX(pitch).translate(x, y, z);
    const count = geometry.getAttribute("position").count;
    const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    color.setHex(hex);
    for (let i = 0; i < count; i++) colors.setXYZ(i, color.r, color.g, color.b);
    geometry.setAttribute("color", colors);
    parts.push(geometry);
  }

  const rubber = 0x20272b, paint = 0xe3e6dd, jacket = 0x145948, trim = 0xf2b03c;
  for (const z of [-0.45, 0.45]) {
    part(new THREE.CylinderGeometry(0.21, 0.21, 0.14, 14).rotateZ(Math.PI / 2), rubber, 0, 0.21, z);
    part(new THREE.CylinderGeometry(0.115, 0.115, 0.155, 12).rotateZ(Math.PI / 2), 0xb6bfc0, 0, 0.21, z);
  }
  part(new THREE.BoxGeometry(0.45, 0.16, 1.12), paint, 0, 0.31, 0);
  part(new THREE.BoxGeometry(0.48, 0.21, 0.6), jacket, 0, 0.45, -0.27);
  part(new THREE.BoxGeometry(0.43, 0.11, 0.52), rubber, 0, 0.58, -0.18);
  part(new THREE.BoxGeometry(0.4, 0.53, 0.21), paint, 0, 0.63, 0.46, -0.19);
  part(new THREE.BoxGeometry(0.64, 0.06, 0.08), rubber, 0, 0.92, 0.39);
  part(new THREE.BoxGeometry(0.23, 0.13, 0.1), 0xffdc87, 0, 0.85, 0.54);
  part(new THREE.BoxGeometry(0.3, 0.09, 0.05), 0xc53b2a, 0, 0.46, -0.57);
  part(new THREE.CylinderGeometry(0.2, 0.17, 0.52, 10), jacket, 0, 0.9, 0.01, 0.16);
  part(new THREE.CylinderGeometry(0.2, 0.2, 0.06, 10), trim, 0, 0.99, 0.025, 0.16);
  for (const side of [-1, 1]) {
    const x = side * 0.204;
    part(new THREE.CylinderGeometry(0.074, 0.054, 0.41, 7), jacket, x, 0.987, 0.217, -1.21);
    part(new THREE.BoxGeometry(0.114, 0.15, 0.39), rubber, x, 0.63, 0.09);
    part(new THREE.BoxGeometry(0.118, 0.3, 0.128), rubber, x, 0.517, 0.23, 0.19);
  }
  part(new THREE.SphereGeometry(0.208, 14, 9), trim, 0, 1.32, 0.093);
  part(new THREE.SphereGeometry(0.19, 12, 7).scale(1, 0.56, 0.71), rubber, 0, 1.32, 0.183);
  const merged = mergeGeometries(parts);
  parts.forEach(part => part.dispose());
  return merged;
}

const scooter = scooterGeometry();
const scooterMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.57 });
const riderShadow = new THREE.CircleGeometry(0.88, 14);
const thermalBoxGeometry = new THREE.BoxGeometry(0.58, 0.54, 0.58);
const riderHitBox = new THREE.BoxGeometry(2, 2.2, 2.2);
const hitMaterial = new THREE.MeshBasicMaterial({ visible: false });

export function buildRiderModel(
  riderId: number,
  contactShadowTex: THREE.CanvasTexture,
): RiderVisualRig {
  const group = new THREE.Group();
  const shadow = new THREE.Mesh(riderShadow, new THREE.MeshBasicMaterial({
    map: contactShadowTex, transparent: true, opacity: 0.52, depthWrite: false,
  }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.07;
  group.add(shadow, new THREE.Mesh(scooter, scooterMaterial));

  const boxMat = new THREE.MeshStandardMaterial({
    color: 0x458996,
    emissive: 0x458996,
    emissiveIntensity: 0.16,
    roughness: 0.42,
    metalness: 0.1,
  });
  const thermalBox = new THREE.Mesh(thermalBoxGeometry, boxMat);
  thermalBox.position.set(0, 0.88, -0.43);
  group.add(thermalBox);

  const hitProxy = new THREE.Mesh(
    riderHitBox,
    hitMaterial,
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

  const xRoads = ARTERIAL_X_ROADS.map(kmToWorldX);
  const zRoads = ARTERIAL_Z_ROADS.map(kmToWorldZ);
  const toWorld = ({ pos }: { pos: { x: number; z: number } }) => ({
    x: kmToWorldX(pos.x), z: kmToWorldZ(pos.z),
  });
  roadMaterials.push(buildNeighbourhoods(
    scene, xRoads, zRoads, BENGALURU_DARK_STORES.map(toWorld),
    CUSTOMER_PRESET_PINS.map(toWorld), maxAnisotropy,
  ));

  // Continue roads through the skyline beyond the simulated area.
  const { xs, zs } = streetLayout(xRoads, zRoads);
  const width = 3.1;
  roadTex.repeat.set(1, 46);
  function roadBatch(count: number, length: number, map: THREE.CanvasTexture) {
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.78, metalness: 0.04 });
    roadMaterials.push(material);
    const surface = new THREE.PlaneGeometry(width, length);
    surface.rotateX(-Math.PI / 2);
    const mesh = new THREE.InstancedMesh(surface, material, count);
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  }
  const roads = roadBatch(xs.length + zs.length, 272, roadTex);
  const junctions = roadBatch(xs.length * zs.length, width, createJunctionTexture(maxAnisotropy));
  const matrix = new THREE.Matrix4();
  xs.forEach((x, i) => {
    roads.setMatrixAt(i, matrix.makeTranslation(x, 0.035, 0));
    zs.forEach((z, j) => {
      junctions.setMatrixAt(i * zs.length + j, matrix.makeTranslation(x, 0.061, z));
    });
  });
  zs.forEach((z, j) => {
    roads.setMatrixAt(xs.length + j, matrix.makeRotationY(Math.PI / 2).setPosition(0, 0.045, z));
  });
  return { roadMaterials };
}
