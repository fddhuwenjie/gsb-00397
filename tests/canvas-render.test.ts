import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateMesh } from '../src/terrain/mesh';
import type { NoiseParams, TerrainParams } from '../src/types/terrain';

const noiseParams: NoiseParams = {
  seed: 42,
  amplitude: 1,
  frequency: 0.01,
  octaves: 4,
  lacunarity: 2,
  persistence: 0.5,
  noiseType: 'perlin',
  fractalType: 'fbm',
};

const terrainParams: TerrainParams = {
  heightScale: 80,
  waterLevel: 0.3,
  chunkSize: 64,
  worldSize: 512,
  lodDistances: [80, 160, 320],
};

const VIEW_W = 128;
const VIEW_H = 128;

function buildTerrainMesh() {
  const { chunkSize, heightScale } = terrainParams;
  const segments = chunkSize;
  const { data: heightmap } = generateHeightmap(
    noiseParams,
    segments + 1,
    segments + 1,
    0,
    0,
  );
  return generateMesh(
    heightmap,
    segments + 1,
    segments + 1,
    heightScale,
    chunkSize,
    0,
    0,
  );
}

function makeFixedCamera(lookAway = false): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, VIEW_W / VIEW_H, 0.1, 2000);
  camera.position.set(32, 80, 120);
  if (lookAway) {
    camera.lookAt(32, 80, 260);
  } else {
    camera.lookAt(32, 0, 32);
  }
  camera.updateMatrixWorld(true);
  return camera;
}

function countCoveredPixels(
  mesh: ReturnType<typeof buildTerrainMesh>,
  camera: THREE.PerspectiveCamera,
): number {
  const vp = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  );
  const e = vp.elements;

  const project = (x: number, y: number, z: number) => {
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    const nx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
    const ny = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
    return {
      x: (nx + 1) * 0.5 * VIEW_W,
      y: (1 - (ny + 1) * 0.5) * VIEW_H,
      w,
    };
  };

  const edge = (
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ) => (px - ax) * (by - ay) - (py - ay) * (bx - ax);

  const positions = mesh.positions;
  const indices = mesh.indices;
  const covered = new Uint8Array(VIEW_W * VIEW_H);

  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t];
    const i1 = indices[t + 1];
    const i2 = indices[t + 2];

    const p0 = project(
      positions[i0 * 3],
      positions[i0 * 3 + 1],
      positions[i0 * 3 + 2],
    );
    const p1 = project(
      positions[i1 * 3],
      positions[i1 * 3 + 1],
      positions[i1 * 3 + 2],
    );
    const p2 = project(
      positions[i2 * 3],
      positions[i2 * 3 + 1],
      positions[i2 * 3 + 2],
    );

    if (p0.w <= 0 || p1.w <= 0 || p2.w <= 0) continue;

    const minX = Math.max(0, Math.floor(Math.min(p0.x, p1.x, p2.x)));
    const maxX = Math.min(VIEW_W - 1, Math.ceil(Math.max(p0.x, p1.x, p2.x)));
    const minY = Math.max(0, Math.floor(Math.min(p0.y, p1.y, p2.y)));
    const maxY = Math.min(VIEW_H - 1, Math.ceil(Math.max(p0.y, p1.y, p2.y)));

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const cy = py + 0.5;
        const w0 = edge(cx, cy, p0.x, p0.y, p1.x, p1.y);
        const w1 = edge(cx, cy, p1.x, p1.y, p2.x, p2.y);
        const w2 = edge(cx, cy, p2.x, p2.y, p0.x, p0.y);
        const inside =
          (w0 >= 0 && w1 >= 0 && w2 >= 0) ||
          (w0 <= 0 && w1 <= 0 && w2 <= 0);
        if (inside) covered[py * VIEW_W + px] = 1;
      }
    }
  }

  let count = 0;
  for (let i = 0; i < covered.length; i++) count += covered[i];
  return count;
}

describe('Fixed camera Canvas non-empty', () => {
  it('renders non-empty canvas pixels with a fixed camera looking at terrain', () => {
    const mesh = buildTerrainMesh();
    const camera = makeFixedCamera(false);

    const covered = countCoveredPixels(mesh, camera);

    expect(covered).toBeGreaterThan(0);
    expect(covered).toBeGreaterThan(VIEW_W * VIEW_H * 0.15);
  });

  it('renders nothing when the fixed camera looks away from terrain', () => {
    const mesh = buildTerrainMesh();
    const camera = makeFixedCamera(true);

    const covered = countCoveredPixels(mesh, camera);

    expect(covered).toBe(0);
  });
});
