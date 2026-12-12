import * as THREE from "three";
import { SeededRNG } from "@/services/simulation/rng";
import { createBuildingFacadeTexture, createLakeTexture } from "./proceduralTextures";

type Point = { x: number; z: number };

// Compose the static city once. Draw calls scale with material types, not plot count.
function batch(
  scene: THREE.Scene,
  geometry: THREE.BufferGeometry,
  material: THREE.MeshStandardMaterial,
  shadows = true,
) {
  const matrices: THREE.Matrix4[] = [];
  const colors: number[] = [];
  const transform = new THREE.Object3D();
  return {
    add(x: number, y: number, z: number, w: number, h: number, d: number, color: number, yaw = 0) {
      transform.position.set(x, y + h / 2, z);
      transform.rotation.y = yaw;
      transform.scale.set(w, h, d);
      transform.updateMatrix();
      matrices.push(transform.matrix.clone());
      colors.push(color);
    },
    finish() {
      const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
      const color = new THREE.Color();
      matrices.forEach((matrix, i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, color.setHex(colors[i]));
      });
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      scene.add(mesh);
    },
  };
}

const lakes = [
  { name: "AGARA LAKE", x: 22, z: 33, rx: 6.2, rz: 5.1 },
  { name: "BELLANDUR LAKE", x: 59, z: -15, rx: 9.1, rz: 5.25 },
];

function shoreline(angle: number) {
  return 1 + 0.08 * Math.sin(angle * 3) + 0.06 * Math.cos(angle * 5) + 0.03 * Math.sin(angle * 9);
}

function lakeSurface(scene: THREE.Scene, lake: typeof lakes[number], anisotropy: number) {
  const outline = new THREE.Shape();
  for (let i = 0; i < 96; i++) {
    const a = i * Math.PI / 48;
    const x = Math.cos(a) * shoreline(a);
    const y = Math.sin(a) * shoreline(a);
    if (!i) outline.moveTo(x, y);
    else outline.lineTo(x, y);
  }
  outline.closePath();
  const geometry = new THREE.ShapeGeometry(outline);
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, 0.5 + uv.getX(i) * 0.44, 0.5 + uv.getY(i) * 0.44);
  }
  const layers = [
    new THREE.MeshStandardMaterial({ color: 0x78975d }),
    new THREE.MeshStandardMaterial({ color: 0xe3cfa4 }),
    new THREE.MeshStandardMaterial({ color: 0x729979 }),
    new THREE.MeshStandardMaterial({
      map: createLakeTexture(lake.name, anisotropy),
      roughness: 0.32, metalness: 0.12,
    }),
  ];
  layers.forEach((material, i) => {
    const mesh = new THREE.Mesh(geometry, material);
    const margin = (3 - i) * 0.24;
    mesh.scale.set(lake.rx + margin, lake.rz + margin, 1);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(lake.x, 0.055 + i * 0.026, lake.z);
    mesh.receiveShadow = true;
    scene.add(mesh);
  });
}

export function streetLayout(xRoads: number[], zRoads: number[]) {
  return {
    xs: [-132, -113, -94, -75, -59, ...xRoads, 71, 88, 105, 124],
    zs: [-116, -95, -76, -58, ...zRoads, 58, 76, 96, 115],
  };
}

export function buildNeighbourhoods(
  scene: THREE.Scene,
  xRoads: number[],
  zRoads: number[],
  stores: Point[],
  customerPins: Point[],
  anisotropy: number,
) {
  const rng = new SeededRNG(42077);
  const pick = (palette: number[]) => palette[rng.int(0, palette.length - 1)];
  const cube = new THREE.BoxGeometry();
  const plaster = new THREE.MeshStandardMaterial({ roughness: 0.85 });
  const details = batch(scene, cube, plaster);
  const paving = batch(scene, cube, plaster, false);
  const poles = batch(scene, new THREE.CylinderGeometry(0.4, 0.5, 1, 7), plaster);
  const crowns = batch(scene, new THREE.IcosahedronGeometry(0.5, 0),
    new THREE.MeshStandardMaterial({ flatShading: true }));
  const localAsphalt = new THREE.MeshStandardMaterial({ roughness: 0.78 });
  const streets = batch(scene, cube, localAsphalt, false);
  const [homes, apartments, offices] = (["home", "apartment", "office"] as const).map(kind =>
    batch(scene, cube, new THREE.MeshStandardMaterial({
      map: createBuildingFacadeTexture(anisotropy, kind),
      roughness: kind === "office" ? 0.34 : 0.82,
      metalness: kind === "office" ? 0.16 : 0,
    })),
  );

  function nearHub(x: number, z: number, margin: number) {
    return stores.some(s => Math.hypot(x - s.x, z - s.z) < margin);
  }

  function tree(x: number, z: number, size: number) {
    if (nearHub(x, z, 5.5)) return;
    poles.add(x, 0, z, 0.15 * size, 1.05 * size, 0.15 * size, 0x614937);
    const foliage = pick([0x406b46, 0x527e4e, 0x72934a, 0x336951, 0x668850]);
    crowns.add(x, 0.72 * size, z, 1.85 * size, 1.52 * size, 1.65 * size, foliage, rng.range(0, 6));
    crowns.add(x + 0.33 * size, 1.22 * size, z - 0.22 * size,
      1.23 * size, 1.12 * size, 1.16 * size, foliage, rng.range(0, 6));
  }

  function building(x: number, z: number, w: number, d: number) {
    const east = x > 31 || (x > 8 && z < -24);
    const office = rng.next() < (east ? 0.54 : 0.075);
    const low = !office && rng.next() < (z > 0 || x < -20 ? 0.72 : 0.45);
    const h = low ? rng.range(1.35, 2.25) : office ? rng.range(4.5, 9.8) : rng.range(2.6, 4.45);
    const body = office ? offices : low ? homes : apartments;
    const tint = office ? pick([0xd7eeff, 0xd2eae5, 0xadc0ca]) :
      pick([0xf2e3cc, 0xe5ceb4, 0xe7ebdf, 0xe5d2cb, 0xd0dcd7, 0xe6e1d2, 0xd4bd99]);
    body.add(x, 0, z, w, h, d, tint);
    details.add(x, h, z, w + 0.12, 0.13, d + 0.12, 0xe8e4d8);
    details.add(x, h + 0.13, z, w - 0.21, 0.04, d - 0.21, pick([0xbab7ad, 0xaaa79c, 0xc9c1b3]));
    // Lift cores, domestic water tanks, sunshades and stepped glass podiums.
    details.add(x - w * 0.22, h + 0.17, z - d * 0.2, w * 0.32, low ? 0.31 : 0.52, d * 0.29, tint);
    if (office) {
      details.add(x, 0, z, w + 0.3, 0.55, d + 0.3, 0x596b71);
      for (const side of [-1, 1]) {
        details.add(x + side * w * 0.42, 0, z, 0.13, h, d + 0.12, 0xd2d4ca);
      }
      details.add(x + w * 0.19, h + 0.2, z, w * 0.32, 0.17, d * 0.72, 0x344e60);
    } else {
      poles.add(x + w * 0.22, h + 0.17, z - d * 0.19, 0.48, 0.46, 0.48, 0x3a4345);
      const awning = low ? pick([0xb16a4b, 0x597d74, 0x70889a, 0xb38c54]) : 0xe4ded0;
      details.add(x, 0.66, z + d / 2, w * 0.86, 0.09, 0.43, awning);
      if (!low) {
        for (let i = 1; i < 6; i++) {
          details.add(x - w * 0.25, h * i / 6, z + d / 2, w * 0.43, 0.075, 0.42, 0xeae4d8);
        }
      }
    }
  }

  function park(x: number, z: number, w: number, d: number) {
    paving.add(x, 0, z, w, 0.043, d, 0x8cab65);
    paving.add(x, 0.043, z, w - 0.48, 0.015, d - 0.48, 0xd4c598);
    paving.add(x, 0.058, z, w - 1, 0.012, d - 1, 0x82a45c);
    for (let i = 0; i < 7; i++) {
      const angle = i * 2 * Math.PI / 7;
      tree(x + Math.cos(angle) * (w * 0.5 - 0.55), z + Math.sin(angle) * (d * 0.5 - 0.55), rng.range(0.64, 1.05));
    }
    if (w > 4 && d > 4) {
      // Community playing court.
      paving.add(x, 0.07, z, 2.15, 0.025, 3.15, 0xf5e6c9);
      for (const side of [-1, 1]) paving.add(x, 0.095, z + side * 0.77, 2, 0.015, 1.44, 0xb37554);
    }
  }

  // Subdivide only between the simulator's arterials. Local lanes are scenery,
  // never additional graph edges or a source of delivery waypoints.
  const { xs, zs } = streetLayout(xRoads, zRoads);
  for (let i = 1; i < xs.length; i++) {
    for (let j = 1; j < zs.length; j++) {
      const left = xs[i - 1] + 1.55, right = xs[i] - 1.55;
      const top = zs[j - 1] + 1.55, bottom = zs[j] - 1.55;
      const w = right - left, d = bottom - top;
      const x = left + w / 2, z = top + d / 2;
      const lake = lakes.find(l => l.x > left && l.x < right && l.z > top && l.z < bottom);
      if (lake) {
        paving.add(x, 0, z, w, 0.03, d, 0x96ac74);
        lakeSurface(scene, lake, anisotropy);
        for (let t = 0; t < 48; t++) {
          const a = t * Math.PI / 24;
          const radius = shoreline(a) + rng.range(0.16, 0.3);
          const tx = lake.x + Math.cos(a) * lake.rx * radius;
          const tz = lake.z - Math.sin(a) * lake.rz * radius;
          if (tx > left && tx < right && tz > top && tz < bottom) tree(tx, tz, rng.range(0.45, 0.9));
        }
        continue;
      }
      const outer = Math.abs(x) > 65 || Math.abs(z) > 63;
      if (outer) {
        streets.add(x, 0.015, z, 1.1, 0.009, d, 0x686c68);
        streets.add(x, 0.015, z, w, 0.014, 1.1, 0x686c68);
        tree(left + 0.65, top + 0.65, 1.2);
        tree(right - 0.65, bottom - 0.65, 1.2);
        for (const dx of [-1, 1]) {
          for (const dz of [-1, 1]) {
            const tower = rng.next() < (x > 20 ? 0.55 : 0.14);
            const shell = tower ? offices : apartments;
            const height = tower ? rng.range(5, 11) : rng.range(2.4, 5.2);
            const bx = x + dx * w / 4, bz = z + dz * d / 4;
            const bw = w * rng.range(0.26, 0.4), bd = d * rng.range(0.26, 0.4);
            shell.add(bx, 0, bz, bw, height, bd, tower ? 0xc6d6da : 0xd5cdb9);
            details.add(bx, height, bz, bw, 0.12, bd, 0xb8b6ab);
            details.add(bx - 0.4, height + 0.12, bz, bw * 0.41, 0.49, bd * 0.35, 0x96958b);
          }
        }
        continue;
      }
      const mx = x + rng.range(-1.15, 1.15), mz = z + rng.range(-1, 1);
      paving.add(x, 0, z, w, 0.015, d, pick([0xbcb9aa, 0xc8c0ae, 0xb4b5a3]));
      streets.add(mx, 0.015, z, 1.12, 0.009, d, 0x686c68);
      streets.add(x, 0.015, mz, w, 0.014, 1.12, 0x686c68);
      for (const [x0, x1] of [[left, mx - 0.65], [mx + 0.65, right]]) {
        for (const [z0, z1] of [[top, mz - 0.65], [mz + 0.65, bottom]]) {
          const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
          const width = x1 - x0, depth = z1 - z0;
          if (!nearHub(cx, cz, 8) && rng.next() < 0.105) {
            park(cx, cz, width - 0.16, depth - 0.16);
            continue;
          }
          const cols = width > 5.5 && rng.next() < 0.72 ? 2 : 1;
          const rows = depth > 5.3 && rng.next() < 0.54 ? 2 : 1;
          const pw = width / cols, pd = depth / rows;
          for (let a = 0; a < cols; a++) {
            for (let b = 0; b < rows; b++) {
              const bx = x0 + (a + 0.5) * pw, bz = z0 + (b + 0.5) * pd;
              if (nearHub(bx, bz, 5.4 + Math.max(pw, pd) * 0.5) ||
                customerPins.some(p => Math.abs(p.x - bx) < pw / 2 + 0.5 && Math.abs(p.z - bz) < pd / 2 + 0.5)) continue;
              building(bx, bz, Math.min(5.8, pw * rng.range(0.66, 0.82)), Math.min(5.2, pd * rng.range(0.64, 0.81)));
            }
          }
          tree(x0 + 0.24, z0 + 0.24, rng.range(0.54, 0.94));
        }
      }
    }
  }

  // A simplified outer skyline carries the view past the interactive city.
  // Use a separate stream so changes here never rearrange the central blocks.
  const horizon = new SeededRNG(5091);
  for (let i = 0; i < 1900; i++) {
    const x = horizon.range(-180, 180), z = horizon.range(-180, 180);
    if (x > xs[0] - 5 && x < xs[xs.length - 1] + 5 && z > zs[0] - 5 && z < zs[zs.length - 1] + 5) continue;
    const tall = horizon.next() < 0.23;
    const shell = tall ? offices : apartments;
    shell.add(x, 0, z, horizon.range(3, 7), horizon.range(3, tall ? 14 : 6),
      horizon.range(3, 6), tall ? 0x91a9b7 : 0xbcbdb1);
  }

  for (const x of xRoads) {
    for (const z of zRoads) {
      // Paired street lights and treelined pavements at arterial junctions.
      for (const side of [-1, 1]) {
        const px = x + side * 1.39, pz = z + side * 1.41;
        if (!nearHub(px, pz, 4)) {
          poles.add(px, 0, pz, 0.067, 1.28, 0.067, 0x46555a);
          details.add(px - side * 0.17, 1.28, pz, 0.44, 0.09, 0.13, 0x455357);
        }
        for (let k = 3; k < 15; k += 3) {
          tree(x + side * 1.65, z + k, rng.range(0.48, 0.78));
          tree(x + k, z + side * 1.65, rng.range(0.45, 0.75));
        }
      }
    }
  }
  for (const group of [homes, apartments, offices, paving, streets, poles, details, crowns]) group.finish();
  return localAsphalt;
}
