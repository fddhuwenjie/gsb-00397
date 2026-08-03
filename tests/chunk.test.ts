import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateChunkMeshData, getChunkResolution } from '../src/terrain/chunk';
import type { ChunkMeshData, NoiseParams, TerrainParams } from '../src/types/terrain';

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
  heightScale: 50,
  waterLevel: 0.3,
  chunkSize: 64,
  worldSize: 512,
  lodDistances: [100, 200, 300],
};

const { min: globalMin, max: globalMax } = generateHeightmap(
  noiseParams,
  terrainParams.worldSize,
  terrainParams.worldSize,
);

function makeChunk(x: number, z: number, lod: number): ChunkMeshData {
  return generateChunkMeshData({ x, z }, lod, noiseParams, terrainParams, globalMin, globalMax);
}

// Indices of the shared-edge vertex pairs for horizontally (east/west) or
// vertically (south/north) adjacent chunks: A's far edge vs B's near edge.
function edgePairIndex(i: number, res: number, horizontal: boolean): [number, number] {
  return horizontal
    ? [i * res + (res - 1), i * res]
    : [(res - 1) * res + i, i];
}

describe('Chunk shared edges (same LOD, same size)', () => {
  const cases: Array<{ name: string; a: [number, number]; b: [number, number]; horizontal: boolean }> = [
    // positive coordinates
    { name: 'positive X-adjacent (0,0)-(1,0)', a: [0, 0], b: [1, 0], horizontal: true },
    { name: 'positive Z-adjacent (0,0)-(0,1)', a: [0, 0], b: [0, 1], horizontal: false },
    // negative coordinates
    { name: 'negative X-adjacent (-2,-3)-(-1,-3)', a: [-2, -3], b: [-1, -3], horizontal: true },
    { name: 'negative Z-adjacent (-2,-3)-(-2,-2)', a: [-2, -3], b: [-2, -2], horizontal: false },
  ];

  for (const lod of [0, 1, 2]) {
    for (const { name, a, b, horizontal } of cases) {
      it(`LOD ${lod} ${name}: shared edge has identical position and height`, () => {
        const chunkA = makeChunk(a[0], a[1], lod);
        const chunkB = makeChunk(b[0], b[1], lod);
        const res = getChunkResolution(terrainParams.chunkSize, lod) + 1;

        let maxHeightErr = 0;
        for (let i = 0; i < res; i++) {
          const [ia, ib] = edgePairIndex(i, res, horizontal);
          for (let c = 0; c < 3; c++) {
            const err = Math.abs(chunkA.positions[ia * 3 + c] - chunkB.positions[ib * 3 + c]);
            expect(err).toBe(0);
            if (c === 1 && err > maxHeightErr) maxHeightErr = err;
          }
        }
        expect(maxHeightErr).toBe(0);
      });
    }
  }

  it('chunk world origin and extent match chunk grid', () => {
    for (const lod of [0, 1, 2]) {
      const chunk = makeChunk(1, -2, lod);
      const res = getChunkResolution(terrainParams.chunkSize, lod) + 1;
      const { chunkSize } = terrainParams;

      // first vertex sits at the chunk origin
      expect(chunk.positions[0]).toBe(1 * chunkSize);
      expect(chunk.positions[2]).toBe(-2 * chunkSize);
      // last vertex sits at origin + chunkSize (shared with the next chunk's origin)
      const last = (res * res - 1) * 3;
      expect(chunk.positions[last]).toBe(2 * chunkSize);
      expect(chunk.positions[last + 2]).toBe(-1 * chunkSize);
    }
  });
});

describe('Fixed-camera canvas rendering', () => {
  // Minimal software rasterizer: projects chunk triangles through a fixed
  // camera and fills them into an RGBA framebuffer ("canvas").
  function renderToCanvas(
    chunks: ChunkMeshData[],
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
  ): Uint8ClampedArray {
    const canvas = new Uint8ClampedArray(width * height * 4);
    camera.updateMatrixWorld(true);
    const viewProj = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );

    const v = new THREE.Vector4();
    const project = (positions: Float32Array, idx: number): [number, number] | null => {
      v.set(positions[idx * 3], positions[idx * 3 + 1], positions[idx * 3 + 2], 1)
        .applyMatrix4(viewProj);
      if (v.w <= 0) return null;
      const nx = v.x / v.w;
      const ny = v.y / v.w;
      return [(nx * 0.5 + 0.5) * width, (1 - (ny * 0.5 + 0.5)) * height];
    };

    for (const chunk of chunks) {
      for (let t = 0; t < chunk.indices.length; t += 3) {
        const p0 = project(chunk.positions, chunk.indices[t]);
        const p1 = project(chunk.positions, chunk.indices[t + 1]);
        const p2 = project(chunk.positions, chunk.indices[t + 2]);
        if (!p0 || !p1 || !p2) continue;

        const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
        const maxX = Math.min(width - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
        const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
        const maxY = Math.min(height - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));

        const d = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
        if (d === 0) continue;

        for (let y = minY; y <= maxY; y++) {
          for (let x = minX; x <= maxX; x++) {
            const px = x + 0.5;
            const py = y + 0.5;
            const w1 = ((px - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (py - p0[1])) / d;
            const w2 = ((p1[0] - p0[0]) * (py - p0[1]) - (px - p0[0]) * (p1[1] - p0[1])) / d;
            const w0 = 1 - w1 - w2;
            if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
              const o = (y * width + x) * 4;
              canvas[o] = 200;
              canvas[o + 1] = 200;
              canvas[o + 2] = 200;
              canvas[o + 3] = 255;
            }
          }
        }
      }
    }
    return canvas;
  }

  it('canvas is non-empty with a fixed camera looking at adjacent chunks', () => {
    const width = 320;
    const height = 240;
    const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 2000);
    camera.position.set(64, 120, 260);
    camera.lookAt(64, 0, 32);

    const chunks = [makeChunk(0, 0, 0), makeChunk(1, 0, 0), makeChunk(0, 1, 1), makeChunk(1, 1, 1)];
    const canvas = renderToCanvas(chunks, camera, width, height);

    let nonEmptyPixels = 0;
    for (let i = 3; i < canvas.length; i += 4) {
      if (canvas[i] !== 0) nonEmptyPixels++;
    }
    expect(nonEmptyPixels).toBeGreaterThan(0);
  });
});
