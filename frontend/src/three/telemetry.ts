import * as THREE from "three";

// Small, camera-facing symbols keep moving entities legible behind rooftops.
// Their positions are always sourced from the same world transforms as the models.
export function createSymbols(scene: THREE.Scene, capacity: number, rider: boolean) {
  const coordinates = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
  const colors = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
  const sizes = new THREE.BufferAttribute(new Float32Array(capacity), 1);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", coordinates);
  geometry.setAttribute("tint", colors);
  geometry.setAttribute("diameter", sizes);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms: { pixelRatio: { value: 1 } },
    vertexShader: `
      attribute vec3 tint;
      attribute float diameter;
      uniform float pixelRatio;
      varying vec3 shade;
      void main() {
        shade = tint;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = diameter * pixelRatio;
      }
    `,
    fragmentShader: `
      varying vec3 shade;
      void main() {
        vec2 p = abs(gl_PointCoord * 2.0 - 1.0);
        float radius = ${rider ? "length(p)" : "p.x + p.y"};
        if (radius > 1.0) discard;
        vec3 ink = mix(shade, vec3(1.0), smoothstep(0.57, 0.72, radius));
        gl_FragColor = vec4(ink, 1.0 - smoothstep(0.82, 1.0, radius));
        #include <colorspace_fragment>
      }
    `,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = rider ? 6 : 5;
  scene.add(points);
  const color = new THREE.Color();
  let index = 0;
  return {
    add(x: number, y: number, z: number, hex: number, size: number) {
      coordinates.setXYZ(index, x, y, z);
      color.setHex(hex);
      colors.setXYZ(index, color.r, color.g, color.b);
      sizes.setX(index++, size);
    },
    flush(pixelRatio: number) {
      material.uniforms.pixelRatio.value = pixelRatio;
      geometry.setDrawRange(0, index);
      coordinates.needsUpdate = colors.needsUpdate = sizes.needsUpdate = true;
      index = 0;
    },
  };
}

export function createRouteLayer(scene: THREE.Scene, capacity: number) {
  const plane = new THREE.PlaneGeometry();
  plane.rotateX(-Math.PI / 2);
  const routes = new THREE.InstancedMesh(plane, new THREE.MeshBasicMaterial({
    transparent: true, depthWrite: false, opacity: 0.89,
    toneMapped: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true,
  }), capacity);
  routes.frustumCulled = false;
  routes.renderOrder = 3;
  // Reuse the instance buffers for a faint continuation behind structures.
  // The complementary depth tests keep the visible road colour saturated.
  const ghostMaterial = routes.material.clone();
  ghostMaterial.depthFunc = THREE.GreaterDepth;
  ghostMaterial.opacity = 0.27;
  const occluded = new THREE.InstancedMesh(plane, ghostMaterial, 0);
  occluded.instanceMatrix = routes.instanceMatrix;
  occluded.frustumCulled = false;
  occluded.renderOrder = 2;
  scene.add(routes, occluded);
  const transform = new THREE.Object3D();
  const color = new THREE.Color();
  let index = 0;
  return {
    add(x: number, z: number, endX: number, endZ: number, y: number, width: number, hex: number) {
      if (index >= capacity) return;
      const dx = endX - x, dz = endZ - z;
      transform.position.set(x + dx / 2, y, z + dz / 2);
      transform.rotation.y = Math.atan2(dx, dz);
      transform.scale.set(width, 1, Math.hypot(dx, dz) + width * 0.6);
      transform.updateMatrix();
      routes.setMatrixAt(index, transform.matrix);
      routes.setColorAt(index++, color.setHex(hex));
    },
    flush() {
      occluded.instanceColor = routes.instanceColor;
      occluded.count = routes.count = index;
      routes.instanceMatrix.needsUpdate = true;
      if (routes.instanceColor) routes.instanceColor.needsUpdate = true;
      index = 0;
    },
  };
}
