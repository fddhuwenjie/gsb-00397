import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateChunkMeshData } from '../src/terrain/chunk';
import type { NoiseParams, TerrainParams } from '../src/types/terrain';

/**
 * Renders the terrain with a FIXED camera into an in-memory "canvas" (a pixel
 * buffer) using a minimal software rasterizer, then asserts the canvas is not
 * empty. Because the test environment has no WebGL context, we project the
 * chunk meshes with a real THREE.PerspectiveCamera and shade filled triangles
 * so that a correctly generated terrain produces visible (non-background)
 * pixels. A broken/degenerate terrain would leave the canvas empty.
 */
describe('Fixed-camera canvas non-empty', () => {
  const noiseParams: NoiseParams = {
    seed: 42,
    amplitude: 1.0,
    frequency: 0.01,
    octaves: 4,
    lacunarity: 2.0,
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

  const WIDTH = 160;
  const HEIGHT = 120;

  function renderToCanvas(): { drawn: number; total: number } {
    const { min: globalMin, max: globalMax } = generateHeightmap(
      noiseParams,
      terrainParams.worldSize,
      terrainParams.worldSize,
    );

    // Fixed camera (mirrors src/scene/camera.ts framing).
    const camera = new THREE.PerspectiveCamera(60, WIDTH / HEIGHT, 0.1, 2000);
    camera.position.set(256, 200, 256);
    camera.lookAt(256, 0, 256);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    const viewProj = new THREE.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );

    // A few chunks around the camera target.
    const framebuffer = new Uint8Array(WIDTH * HEIGHT); // 0 = background
    const depth = new Float32Array(WIDTH * HEIGHT).fill(Infinity);

    const v = new THREE.Vector4();
    const projectVertex = (
      positions: Float32Array,
      i: number,
    ): { x: number; y: number; z: number; visible: boolean } => {
      v.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], 1);
      v.applyMatrix4(viewProj);
      if (v.w <= 0) return { x: 0, y: 0, z: 0, visible: false };
      const ndcX = v.x / v.w;
      const ndcY = v.y / v.w;
      const ndcZ = v.z / v.w;
      const sx = (ndcX * 0.5 + 0.5) * WIDTH;
      const sy = (1 - (ndcY * 0.5 + 0.5)) * HEIGHT;
      return { x: sx, y: sy, z: ndcZ, visible: true };
    };

    const rasterTriangle = (
      a: { x: number; y: number; z: number },
      b: { x: number; y: number; z: number },
      c: { x: number; y: number; z: number },
    ) => {
      const minX = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
      const maxX = Math.min(WIDTH - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
      const minY = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
      const maxY = Math.min(HEIGHT - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
      const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (Math.abs(area) < 1e-9) return;

      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const cx = px + 0.5;
          const cy = py + 0.5;
          const w0 = ((b.x - cx) * (c.y - cy) - (b.y - cy) * (c.x - cx)) / area;
          const w1 = ((c.x - cx) * (a.y - cy) - (c.y - cy) * (a.x - cx)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = w0 * a.z + w1 * b.z + w2 * c.z;
          const idx = py * WIDTH + px;
          if (z < depth[idx]) {
            depth[idx] = z;
            framebuffer[idx] = 1;
          }
        }
      }
    };

    for (let cx = 3; cx <= 4; cx++) {
      for (let cz = 3; cz <= 4; cz++) {
        const { positions, indices } = generateChunkMeshData(
          { x: cx, z: cz },
          0,
          noiseParams,
          terrainParams,
          globalMin,
          globalMax,
        );
        for (let t = 0; t < indices.length; t += 3) {
          const pa = projectVertex(positions, indices[t]);
          const pb = projectVertex(positions, indices[t + 1]);
          const pc = projectVertex(positions, indices[t + 2]);
          if (!pa.visible || !pb.visible || !pc.visible) continue;
          rasterTriangle(pa, pb, pc);
        }
      }
    }

    let drawn = 0;
    for (let i = 0; i < framebuffer.length; i++) if (framebuffer[i] !== 0) drawn++;
    return { drawn, total: framebuffer.length };
  }

  it('produces a non-empty canvas from a fixed camera', () => {
    const { drawn, total } = renderToCanvas();
    expect(drawn).toBeGreaterThan(0);
    // Terrain should cover a meaningful fraction of the viewport, not a stray pixel.
    expect(drawn / total).toBeGreaterThan(0.05);
  });
});
