import { describe, it, expect } from 'vitest';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateMesh } from '../src/terrain/mesh';
import type { NoiseParams } from '../src/types/terrain';

describe('Canvas non-empty render with fixed camera', () => {
  const baseParams: NoiseParams = {
    seed: 42,
    amplitude: 1,
    frequency: 0.01,
    octaves: 4,
    lacunarity: 2,
    persistence: 0.5,
    noiseType: 'perlin',
    fractalType: 'fbm',
  };

  const chunkSize = 64;
  const heightScale = 80;

  const camera = {
    fov: 60,
    aspect: 1,
    near: 0.1,
    far: 2000,
    position: [256, 200, 256] as [number, number, number],
    target: [256, 0, 256] as [number, number, number],
  };

  function lookAt(
    eye: [number, number, number],
    target: [number, number, number],
  ): { right: [number, number, number]; up: [number, number, number]; forward: [number, number, number] } {
    const fx = target[0] - eye[0];
    const fy = target[1] - eye[1];
    const fz = target[2] - eye[2];
    const fLen = Math.hypot(fx, fy, fz);
    const forward: [number, number, number] = [fx / fLen, fy / fLen, fz / fLen];

    const worldUpFallback: [number, number, number] =
      Math.abs(forward[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];

    const rx = worldUpFallback[1] * forward[2] - worldUpFallback[2] * forward[1];
    const ry = worldUpFallback[2] * forward[0] - worldUpFallback[0] * forward[2];
    const rz = worldUpFallback[0] * forward[1] - worldUpFallback[1] * forward[0];
    const rLen = Math.hypot(rx, ry, rz);
    const right: [number, number, number] = [rx / rLen, ry / rLen, rz / rLen];

    const ux = forward[1] * right[2] - forward[2] * right[1];
    const uy = forward[2] * right[0] - forward[0] * right[2];
    const uz = forward[0] * right[1] - forward[1] * right[0];
    const up: [number, number, number] = [ux, uy, uz];

    return { right, up, forward };
  }

  function renderToFramebuffer(
    positions: Float32Array,
    indices: Uint32Array,
    width: number,
    height: number,
  ): { coveredPixels: number; totalPixels: number } {
    const { right, up, forward } = lookAt(camera.position, camera.target);
    const tanHalfFov = Math.tan((camera.fov * Math.PI) / 180 / 2);
    const top = tanHalfFov * camera.near;
    const rightPlane = top * camera.aspect;
    const pixels = new Uint8Array(width * height);

    for (let i = 0; i < indices.length; i += 3) {
      const tri: [number, number, number][] = [];
      let behind = false;
      for (let v = 0; v < 3; v++) {
        const idx = indices[i + v] * 3;
        const px = positions[idx];
        const py = positions[idx + 1];
        const pz = positions[idx + 2];

        const dx = px - camera.position[0];
        const dy = py - camera.position[1];
        const dz = pz - camera.position[2];

        const viewX = dx * right[0] + dy * right[1] + dz * right[2];
        const viewY = dx * up[0] + dy * up[1] + dz * up[2];
        const viewZ = dx * forward[0] + dy * forward[1] + dz * forward[2];

        if (viewZ <= camera.near) behind = true;

        const ndcX = (viewX / rightPlane) * (camera.near / viewZ);
        const ndcY = (viewY / top) * (camera.near / viewZ);
        const screenX = (ndcX + 1) * 0.5 * width;
        const screenY = (1 - ndcY) * 0.5 * height;
        tri.push([screenX, screenY, viewZ]);
      }

      if (behind) continue;

      const minX = Math.max(0, Math.floor(Math.min(tri[0][0], tri[1][0], tri[2][0])));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(tri[0][0], tri[1][0], tri[2][0])));
      const minY = Math.max(0, Math.floor(Math.min(tri[0][1], tri[1][1], tri[2][1])));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(tri[0][1], tri[1][1], tri[2][1])));

      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          pixels[py * width + px] = 1;
        }
      }
    }

    let coveredPixels = 0;
    for (let i = 0; i < pixels.length; i++) {
      if (pixels[i] === 1) coveredPixels++;
    }

    return { coveredPixels, totalPixels: width * height };
  }

  it('fixed-camera render of a terrain chunk produces a non-empty canvas', () => {
    const lodLevel = 0;
    const lodScale = 1 << lodLevel;
    const effectiveChunkSize = Math.max(1, Math.floor(chunkSize / lodScale));
    const offsetX = 3 * chunkSize;
    const offsetZ = 3 * chunkSize;

    const { min, max } = generateHeightmap(
      baseParams,
      chunkSize + 1,
      chunkSize + 1,
      offsetX,
      offsetZ,
    );

    const { data: heightmap } = generateHeightmap(
      baseParams,
      effectiveChunkSize + 1,
      effectiveChunkSize + 1,
      offsetX,
      offsetZ,
      min,
      max,
      lodScale,
    );

    const mesh = generateMesh(
      heightmap,
      effectiveChunkSize + 1,
      effectiveChunkSize + 1,
      heightScale,
      chunkSize,
      offsetX,
      offsetZ,
    );

    const width = 256;
    const height = 256;
    const result = renderToFramebuffer(mesh.positions, mesh.indices, width, height);

    expect(result.coveredPixels).toBeGreaterThan(0);
    expect(result.coveredPixels / result.totalPixels).toBeGreaterThan(0.01);
  });

  it('fixed-camera render of an empty (zero-area) mesh produces an empty canvas', () => {
    const positions = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const indices = new Uint32Array([0, 1, 2]);
    const result = renderToFramebuffer(positions, indices, 64, 64);
    expect(result.coveredPixels).toBe(0);
  });
});
