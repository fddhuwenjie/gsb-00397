import { describe, it, expect } from 'vitest';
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

type ChunkMesh = ReturnType<typeof generateMesh>;

function buildChunkMesh(
  cx: number,
  cz: number,
  lodLevel: number,
  globalMin: number,
  globalMax: number,
): { mesh: ChunkMesh; effectiveChunkSize: number } {
  const { chunkSize, heightScale } = terrainParams;
  const lodScale = Math.pow(2, lodLevel);
  const effectiveChunkSize = Math.max(1, Math.floor(chunkSize / lodScale));
  const cellSize = chunkSize / effectiveChunkSize;
  const offsetX = cx * chunkSize;
  const offsetZ = cz * chunkSize;

  const { data: heightmap } = generateHeightmap(
    noiseParams,
    effectiveChunkSize + 1,
    effectiveChunkSize + 1,
    offsetX,
    offsetZ,
    globalMin,
    globalMax,
    cellSize,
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

  return { mesh, effectiveChunkSize };
}

function regionMinMax(offsetX: number, offsetZ: number, size: number) {
  const { min, max } = generateHeightmap(noiseParams, size, size, offsetX, offsetZ);
  return { min, max };
}

const EPS = 1e-6;

describe('Chunk shared edges (same LOD)', () => {
  const lods = [0, 1, 2, 3];

  describe('positive coordinates', () => {
    const baseCx = 1;
    const baseCz = 1;
    const { min, max } = regionMinMax(0, 0, terrainParams.chunkSize * 4);

    for (const lod of lods) {
      it(`LOD ${lod}: horizontally adjacent chunks share an edge`, () => {
        const a = buildChunkMesh(baseCx, baseCz, lod, min, max);
        const b = buildChunkMesh(baseCx + 1, baseCz, lod, min, max);
        const n = a.effectiveChunkSize;

        expect(a.mesh.positions[0]).toBeCloseTo(baseCx * terrainParams.chunkSize, 6);
        expect(a.mesh.positions[2]).toBeCloseTo(baseCz * terrainParams.chunkSize, 6);

        for (let z = 0; z <= n; z++) {
          const ia = z * (n + 1) + n;
          const ib = z * (n + 1) + 0;

          expect(a.mesh.positions[ia * 3]).toBeCloseTo(
            b.mesh.positions[ib * 3],
            6,
          );
          expect(a.mesh.positions[ia * 3 + 2]).toBeCloseTo(
            b.mesh.positions[ib * 3 + 2],
            6,
          );
          expect(a.mesh.positions[ia * 3 + 1]).toBeCloseTo(
            b.mesh.positions[ib * 3 + 1],
            6,
          );
        }
      });

      it(`LOD ${lod}: vertically adjacent chunks share an edge`, () => {
        const a = buildChunkMesh(baseCx, baseCz, lod, min, max);
        const b = buildChunkMesh(baseCx, baseCz + 1, lod, min, max);
        const n = a.effectiveChunkSize;

        for (let x = 0; x <= n; x++) {
          const ia = n * (n + 1) + x;
          const ib = 0 * (n + 1) + x;

          expect(a.mesh.positions[ia * 3]).toBeCloseTo(
            b.mesh.positions[ib * 3],
            6,
          );
          expect(a.mesh.positions[ia * 3 + 2]).toBeCloseTo(
            b.mesh.positions[ib * 3 + 2],
            6,
          );
          expect(a.mesh.positions[ia * 3 + 1]).toBeCloseTo(
            b.mesh.positions[ib * 3 + 1],
            6,
          );
        }
      });
    }

    it('maximum shared-edge height error is zero across all LODs', () => {
      let worst = 0;
      for (const lod of lods) {
        const a = buildChunkMesh(baseCx, baseCz, lod, min, max);
        const bx = buildChunkMesh(baseCx + 1, baseCz, lod, min, max);
        const bz = buildChunkMesh(baseCx, baseCz + 1, lod, min, max);
        const n = a.effectiveChunkSize;
        for (let i = 0; i <= n; i++) {
          const hAx = a.mesh.positions[(i * (n + 1) + n) * 3 + 1];
          const hBx = bx.mesh.positions[(i * (n + 1) + 0) * 3 + 1];
          const hAz = a.mesh.positions[(n * (n + 1) + i) * 3 + 1];
          const hBz = bz.mesh.positions[(0 * (n + 1) + i) * 3 + 1];
          worst = Math.max(worst, Math.abs(hAx - hBx), Math.abs(hAz - hBz));
        }
      }
      expect(worst).toBeLessThan(EPS);
    });
  });

  describe('negative coordinates', () => {
    const baseCx = -3;
    const baseCz = -3;
    const { min, max } = regionMinMax(
      -terrainParams.chunkSize * 4,
      -terrainParams.chunkSize * 4,
      terrainParams.chunkSize * 4,
    );

    for (const lod of lods) {
      it(`LOD ${lod}: horizontally adjacent chunks share an edge`, () => {
        const a = buildChunkMesh(baseCx, baseCz, lod, min, max);
        const b = buildChunkMesh(baseCx + 1, baseCz, lod, min, max);
        const n = a.effectiveChunkSize;

        expect(a.mesh.positions[0]).toBeCloseTo(baseCx * terrainParams.chunkSize, 6);
        expect(a.mesh.positions[2]).toBeCloseTo(baseCz * terrainParams.chunkSize, 6);

        for (let z = 0; z <= n; z++) {
          const ia = z * (n + 1) + n;
          const ib = z * (n + 1) + 0;

          expect(a.mesh.positions[ia * 3]).toBeCloseTo(
            b.mesh.positions[ib * 3],
            6,
          );
          expect(a.mesh.positions[ia * 3 + 2]).toBeCloseTo(
            b.mesh.positions[ib * 3 + 2],
            6,
          );
          expect(a.mesh.positions[ia * 3 + 1]).toBeCloseTo(
            b.mesh.positions[ib * 3 + 1],
            6,
          );
        }
      });

      it(`LOD ${lod}: vertically adjacent chunks share an edge`, () => {
        const a = buildChunkMesh(baseCx, baseCz, lod, min, max);
        const b = buildChunkMesh(baseCx, baseCz + 1, lod, min, max);
        const n = a.effectiveChunkSize;

        for (let x = 0; x <= n; x++) {
          const ia = n * (n + 1) + x;
          const ib = 0 * (n + 1) + x;

          expect(a.mesh.positions[ia * 3]).toBeCloseTo(
            b.mesh.positions[ib * 3],
            6,
          );
          expect(a.mesh.positions[ia * 3 + 2]).toBeCloseTo(
            b.mesh.positions[ib * 3 + 2],
            6,
          );
          expect(a.mesh.positions[ia * 3 + 1]).toBeCloseTo(
            b.mesh.positions[ib * 3 + 1],
            6,
          );
        }
      });
    }

    it('maximum shared-edge height error is zero across all LODs', () => {
      let worst = 0;
      for (const lod of lods) {
        const a = buildChunkMesh(baseCx, baseCz, lod, min, max);
        const bx = buildChunkMesh(baseCx + 1, baseCz, lod, min, max);
        const bz = buildChunkMesh(baseCx, baseCz + 1, lod, min, max);
        const n = a.effectiveChunkSize;
        for (let i = 0; i <= n; i++) {
          const hAx = a.mesh.positions[(i * (n + 1) + n) * 3 + 1];
          const hBx = bx.mesh.positions[(i * (n + 1) + 0) * 3 + 1];
          const hAz = a.mesh.positions[(n * (n + 1) + i) * 3 + 1];
          const hBz = bz.mesh.positions[(0 * (n + 1) + i) * 3 + 1];
          worst = Math.max(worst, Math.abs(hAx - hBx), Math.abs(hAz - hBz));
        }
      }
      expect(worst).toBeLessThan(EPS);
    });
  });
});
