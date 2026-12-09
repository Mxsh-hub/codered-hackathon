import * as THREE from 'three';

/**
 * Procedural HTML5 Canvas textures for zero-404 PBR realism in the Bengaluru 3D digital twin.
 */

export function createGroundTextures(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const ctx = colorCanvas.getContext('2d')!;

  // Rich cool urban slate base (not pitch black — ensures buildings & shadows read clearly)
  ctx.fillStyle = '#182232';
  ctx.fillRect(0, 0, size, size);

  // Subtle land-parcel block grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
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

  // Subtle fine micro-grain noise for realistic tarmac/concrete feel
  for (let i = 0; i < 4500; i++) {
    const x = (i * 7919) % size;
    const y = (i * 104729) % size;
    const v = 24 + ((i * 31) % 18);
    ctx.fillStyle = `rgba(${v + 12}, ${v + 22}, ${v + 38}, 0.22)`;
    ctx.fillRect(x, y, 2, 2);
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(16, 16);
  map.anisotropy = maxAnisotropy;

  // Grayscale bump map (linear NoColorSpace)
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = 256;
  bumpCanvas.height = 256;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3200; i++) {
    const x = (i * 3571) % 256;
    const y = (i * 9973) % 256;
    const g = 100 + ((i * 53) % 55);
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

export function createRoadTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Dark slate asphalt
  ctx.fillStyle = '#202b3d';
  ctx.fillRect(0, 0, 128, 256);

  // Subtle outer shoulder lines
  ctx.fillStyle = 'rgba(203, 213, 225, 0.28)';
  ctx.fillRect(8, 0, 3, 256);
  ctx.fillRect(117, 0, 3, 256);

  // Dashed center divider
  ctx.fillStyle = 'rgba(241, 245, 249, 0.42)';
  for (let y = 12; y < 256; y += 44) {
    ctx.fillRect(62, y, 4, 22);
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
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 128);

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 120);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 48px Outfit, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(code, 128, 48);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 22px Plus Jakarta Sans, sans-serif';
  ctx.fillText(zone.toUpperCase(), 128, 92);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(3, 7, 18, 0.65)');
  grad.addColorStop(0.55, 'rgba(3, 7, 18, 0.25)');
  grad.addColorStop(1, 'rgba(3, 7, 18, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
