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
  ctx.fillStyle = "#2c333c";
  ctx.fillRect(0, 0, size, size);

  // Subtle city parcel grid divisions
  ctx.strokeStyle = "rgba(203, 213, 225, 0.08)";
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
  ctx.fillStyle = "#4c5560";
  ctx.fillRect(0, 0, 160, 256);

  // Subtle curb border
  ctx.fillStyle = "#616b78";
  ctx.fillRect(21, 0, 3, 256);
  ctx.fillRect(136, 0, 3, 256);

  // Charcoal asphalt carriageway
  ctx.fillStyle = "#20252c";
  ctx.fillRect(24, 0, 112, 256);

  // Crisp outer lane edge markings
  ctx.fillStyle = "rgba(226, 232, 240, 0.34)";
  ctx.fillRect(28, 0, 2, 256);
  ctx.fillRect(130, 0, 2, 256);

  // Dashed center divider
  ctx.fillStyle = "rgba(237, 241, 245, 0.5)";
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
  ctx.fillStyle = "#4c5560";
  ctx.fillRect(0, 0, size, size);

  // Asphalt cross box
  ctx.fillStyle = "#20252c";
  ctx.fillRect(24, 0, 112, size);
  ctx.fillRect(0, 24, size, 112);

  // Zebra crosswalk stripes on 4 approaches
  ctx.fillStyle = "rgba(226, 232, 240, 0.42)";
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
 * Subtle precast architectural window-band facade texture for residential/commercial buildings.
 */
export function createBuildingFacadeTexture(
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#e2e6ea";
  ctx.fillRect(0, 0, 128, 256);

  // Horizontal floor slabs & muted architectural glass bands
  for (let y = 10; y < 252; y += 22) {
    ctx.fillStyle = "rgba(32, 41, 54, 0.34)";
    ctx.fillRect(8, y, 112, 10);
    // Vertical mullions
    ctx.fillStyle = "rgba(226, 230, 234, 0.35)";
    for (let x = 22; x < 118; x += 20) {
      ctx.fillRect(x, y, 3, 10);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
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

  ctx.fillStyle = "#141c26";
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
