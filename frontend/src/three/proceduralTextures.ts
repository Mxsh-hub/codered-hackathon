import * as THREE from "three";

/**
 * Procedural HTML5 Canvas textures for crisp architectural materials in the
 * South-East Bengaluru 3D digital twin (zero external image asset dependencies).
 */

export function createGroundTextures(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = size;
  colorCanvas.height = size;
  const ctx = colorCanvas.getContext("2d")!;

  // Warm-neutral concrete urban substrate (ensures roads & buildings remain crisp)
  ctx.fillStyle = "#9fa48c";
  ctx.fillRect(0, 0, size, size);

  // Subtle city parcel grid divisions
  ctx.strokeStyle = "rgba(68, 81, 58, 0.05)";
  ctx.lineWidth = 1;
  const step = 64;
  for (let i = 0; i <= size; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  // Subtle mineral surface grain
  for (let i = 0; i < 4200; i++) {
    const x = (i * 7919) % size;
    const y = (i * 104729) % size;
    const v = 42 + ((i * 31) % 20);
    ctx.fillStyle = `rgba(${v + 4}, ${v + 8}, ${v + 14}, 0.24)`;
    ctx.fillRect(x, y, 2, 2);
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(16, 16);
  map.anisotropy = maxAnisotropy;

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = 256;
  bumpCanvas.height = 256;
  const bCtx = bumpCanvas.getContext("2d")!;
  bCtx.fillStyle = "#808080";
  bCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2800; i++) {
    const x = (i * 3571) % 256;
    const y = (i * 9973) % 256;
    const g = 104 + ((i * 53) % 48);
    bCtx.fillStyle = `rgb(${g},${g},${g})`;
    bCtx.fillRect(x, y, 2, 2);
  }
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(24, 24);
  bumpMap.anisotropy = maxAnisotropy;

  return { map, bumpMap };
}

/**
 * Asphalt roadway flanked by raised concrete sidewalk/pavement shoulders & lane markings.
 */
export function createRoadTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;

  // Sidewalk / pavement shoulders (outer 22px each side)
  ctx.fillStyle = "#b3ad9f";
  ctx.fillRect(0, 0, 160, 256);

  // Subtle curb border
  ctx.fillStyle = "#e7dfca";
  ctx.fillRect(21, 0, 3, 256);
  ctx.fillRect(136, 0, 3, 256);

  // Charcoal asphalt carriageway
  ctx.fillStyle = "#424a50";
  ctx.fillRect(24, 0, 112, 256);

  for (let y = 0; y < 256; y += 32) {
    ctx.fillStyle = "#898878";
    ctx.fillRect(0, y, 21, 1);
    ctx.fillRect(139, y, 21, 1);
    ctx.fillStyle = y % 64 ? "#efc36a" : "#313633";
    ctx.fillRect(21, y, 4, 32);
    ctx.fillRect(135, y, 4, 32);
  }
  for (let i = 0; i < 1200; i++) {
    ctx.fillStyle = i % 2 ? "#ffffff10" : "#00000021";
    ctx.fillRect(25 + (i * 167) % 110, (i * 131) % 256, 1, 2);
  }

  // Crisp outer lane edge markings
  ctx.fillStyle = "rgba(226, 232, 240, 0.34)";
  ctx.fillRect(28, 0, 2, 256);
  ctx.fillRect(130, 0, 2, 256);

  // Dashed center divider
  ctx.fillStyle = "rgba(255, 224, 158, 0.85)";
  for (let y = 10; y < 256; y += 44) {
    ctx.fillRect(78, y, 4, 22);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Clean 4-way road junction pad with pedestrian crosswalk bars so road intersections look realistic.
 */
export function createJunctionTexture(
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const size = 160;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  // Concrete corner curb aprons
  ctx.fillStyle = "#b3ad9f";
  ctx.fillRect(0, 0, size, size);

  // Asphalt cross box
  ctx.fillStyle = "#424a50";
  ctx.fillRect(24, 0, 112, size);
  ctx.fillRect(0, 24, size, 112);

  // Zebra crosswalk stripes on 4 approaches
  ctx.fillStyle = "rgba(249, 245, 223, 0.77)";
  for (let x = 34; x <= 118; x += 14) {
    ctx.fillRect(x, 6, 7, 14);
    ctx.fillRect(x, size - 20, 7, 14);
  }
  for (let y = 34; y <= 118; y += 14) {
    ctx.fillRect(6, y, 14, 7);
    ctx.fillRect(size - 20, y, 14, 7);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Floor count follows the building typology. Roof slabs cover the cap UVs.
 */
export function createBuildingFacadeTexture(
  maxAnisotropy: number,
  kind: "home" | "apartment" | "office",
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  const office = kind === "office";
  const floors = office ? 10 : kind === "home" ? 3 : 6;
  canvas.width = 256;
  canvas.height = floors * 48;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = office ? "#385968" : "#fffcf5";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let floor = 0; floor < floors; floor++) {
    const y = floor * 48;
    ctx.fillStyle = office ? "#b3c6c6" : "#b8b6aa";
    ctx.fillRect(0, y, 256, 4);
    const cols = office ? 8 : 4;
    for (let col = 0; col < cols; col++) {
      const inset = office ? 1 : 12;
      const x = col * (256 / cols) + inset;
      const w = 256 / cols - 2 * inset;
      const light = (floor * 23 + col * 7) % 13;
      const pane = ctx.createLinearGradient(0, y + 4, 0, y + 43);
      pane.addColorStop(0, office ? "#95b7c4" : "#283d45");
      pane.addColorStop(1, light === 1 ? "#f6dba4" : office ? "#416374" : "#79929b");
      ctx.fillStyle = pane;
      ctx.fillRect(x, y + (office ? 4 : 10), w, office ? 42 : 25);
      if (!office) {
        ctx.fillStyle = "#d7dad1";
        ctx.fillRect(x + w / 2, y + 10, 2, 25);
        ctx.fillStyle = "#57574955";
        ctx.fillRect(x - 3, y + 9, w + 6, 5);
        if (col === 0 || col === cols - 1) {
          ctx.fillStyle = "#657273";
          ctx.fillRect(x - 6, y + 27, w + 12, 3);
          ctx.fillRect(x - 6, y + 32, w + 12, 2);
          ctx.fillStyle = "#c9c3b8";
          ctx.fillRect(x - 8, y + 36, w + 16, 6);
        }
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createLakeTexture(name: string, anisotropy: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const depth = ctx.createRadialGradient(256, 128, 6, 256, 128, 236);
  depth.addColorStop(0, "#28657b");
  depth.addColorStop(0.65, "#438b91");
  depth.addColorStop(1, "#8eb6a0");
  ctx.fillStyle = depth;
  ctx.fillRect(0, 0, 512, 256);
  for (let i = 0; i < 1800; i++) {
    ctx.fillStyle = i % 2 ? "#f4ffff21" : "#15495b30";
    ctx.fillRect((i * 127) % 511, (i * 223) % 257, 2 + i % 12, 1);
  }
  ctx.fillStyle = "#eefbf7";
  ctx.font = "600 24px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(name, 256, 136);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;
  return texture;
}

export function createStoreRoofSignTexture(
  code: string,
  zone: string,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#103e33";
  ctx.fillRect(0, 0, 256, 128);

  ctx.strokeStyle = "#d99b26";
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 120);

  ctx.fillStyle = "#edf1f5";
  ctx.font = "bold 48px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(code, 128, 48);

  ctx.fillStyle = "#9ba8b5";
  ctx.font = "600 20px system-ui, sans-serif";
  ctx.fillText(zone.toUpperCase(), 128, 92);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, "rgba(8, 11, 15, 0.6)");
  grad.addColorStop(0.55, "rgba(8, 11, 15, 0.22)");
  grad.addColorStop(1, "rgba(8, 11, 15, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
