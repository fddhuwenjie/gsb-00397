import { describe, it, expect } from 'vitest';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateMesh } from '../src/terrain/mesh';
import type { NoiseParams } from '../src/types/terrain';

describe('Chunk shared edges', () => {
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

  function buildChunkMesh(cx: number, cz: number, lodLevel: number, globalMin: number, globalMax: number) {
    const lodScale = 1 << lodLevel;
    const effectiveChunkSize = Math.max(1, Math.floor(chunkSize / lodScale));
    const offsetX = cx * chunkSize;
    const offsetZ = cz * chunkSize;

    const { data: heightmap } = generateHeightmap(
      baseParams,
      effectiveChunkSize + 1,
      effectiveChunkSize + 1,
      offsetX,
      offsetZ,
      globalMin,
      globalMax,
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

    return { mesh, width: effectiveChunkSize + 1, offsetX, offsetZ };
  }

  function computeGlobalRange(
    a: { cx: number; cz: number },
    b: { cx: number; cz: number },
  ): { min: number; max: number } {
    const minX = Math.min(a.cx, b.cx) * chunkSize;
    const maxX = (Math.max(a.cx, b.cx) + 1) * chunkSize;
    const minZ = Math.min(a.cz, b.cz) * chunkSize;
    const maxZ = (Math.max(a.cz, b.cz) + 1) * chunkSize;
    const spanW = maxX - minX + 1;
    const spanH = maxZ - minZ + 1;
    const { min, max } = generateHeightmap(baseParams, spanW, spanH, minX, minZ);
    return { min, max };
  }

  function measureSharedEdgeError(
    a: { cx: number; cz: number },
    b: { cx: number; cz: number },
    lodLevel: number,
  ): { maxPositionError: number; maxHeightError: number } {
    const { min: globalMin, max: globalMax } = computeGlobalRange(a, b);
    const chunkA = buildChunkMesh(a.cx, a.cz, lodLevel, globalMin, globalMax);
    const chunkB = buildChunkMesh(b.cx, b.cz, lodLevel, globalMin, globalMax);
    const w = chunkA.width;

    const horizontal = a.cz === b.cz;
    const aIsWestOrSouth = horizontal ? a.cx < b.cx : a.cz < b.cz;

    let maxPositionError = 0;
    let maxHeightError = 0;

    for (let i = 0; i < w; i++) {
      let ia: number;
      let ib: number;
      if (horizontal) {
        if (aIsWestOrSouth) {
          ia = i * w + (w - 1);
          ib = i * w + 0;
        } else {
          ia = i * w + 0;
          ib = i * w + (w - 1);
        }
      } else {
        if (aIsWestOrSouth) {
          ia = (w - 1) * w + i;
          ib = 0 * w + i;
        } else {
          ia = 0 * w + i;
          ib = (w - 1) * w + i;
        }
      }

      const pa = chunkA.mesh.positions;
      const pb = chunkB.mesh.positions;

      const ax = pa[ia * 3];
      const ay = pa[ia * 3 + 1];
      const az = pa[ia * 3 + 2];
      const bx = pb[ib * 3];
      const by = pb[ib * 3 + 1];
      const bz = pb[ib * 3 + 2];

      maxPositionError = Math.max(maxPositionError, Math.abs(ax - bx), Math.abs(az - bz));
      maxHeightError = Math.max(maxHeightError, Math.abs(ay - by));
    }

    return { maxPositionError, maxHeightError };
  }

  it('positive-coordinate horizontal adjacent chunks share identical edge at all same-LOD levels', () => {
    for (const lodLevel of [0, 1, 2, 3]) {
      const { maxPositionError, maxHeightError } = measureSharedEdgeError(
        { cx: 1, cz: 2 },
        { cx: 2, cz: 2 },
        lodLevel,
      );
      expect(maxPositionError)
        .withContext(`LOD ${lodLevel} positive horizontal position error`)
        .toBeLessThan(1e-6);
      expect(maxHeightError)
        .withContext(`LOD ${lodLevel} positive horizontal height error`)
        .toBeLessThan(1e-6);
    }
  });

  it('positive-coordinate vertical adjacent chunks share identical edge at all same-LOD levels', () => {
    for (const lodLevel of [0, 1, 2, 3]) {
      const { maxPositionError, maxHeightError } = measureSharedEdgeError(
        { cx: 1, cz: 2 },
        { cx: 1, cz: 3 },
        lodLevel,
      );
      expect(maxPositionError)
        .withContext(`LOD ${lodLevel} positive vertical position error`)
        .toBeLessThan(1e-6);
      expect(maxHeightError)
        .withContext(`LOD ${lodLevel} positive vertical height error`)
        .toBeLessThan(1e-6);
    }
  });

  it('negative-coordinate horizontal adjacent chunks share identical edge at all same-LOD levels', () => {
    for (const lodLevel of [0, 1, 2, 3]) {
      const { maxPositionError, maxHeightError } = measureSharedEdgeError(
        { cx: -2, cz: -1 },
        { cx: -1, cz: -1 },
        lodLevel,
      );
      expect(maxPositionError)
        .withContext(`LOD ${lodLevel} negative horizontal position error`)
        .toBeLessThan(1e-6);
      expect(maxHeightError)
        .withContext(`LOD ${lodLevel} negative horizontal height error`)
        .toBeLessThan(1e-6);
    }
  });

  it('negative-coordinate vertical adjacent chunks share identical edge at all same-LOD levels', () => {
    for (const lodLevel of [0, 1, 2, 3]) {
      const { maxPositionError, maxHeightError } = measureSharedEdgeError(
        { cx: -2, cz: -2 },
        { cx: -2, cz: -1 },
        lodLevel,
      );
      expect(maxPositionError)
        .withContext(`LOD ${lodLevel} negative vertical position error`)
        .toBeLessThan(1e-6);
      expect(maxHeightError)
        .withContext(`LOD ${lodLevel} negative vertical height error`)
        .toBeLessThan(1e-6);
    }
  });
});
