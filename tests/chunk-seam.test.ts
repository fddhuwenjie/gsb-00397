import { describe, it, expect } from 'vitest';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateChunkMeshData } from '../src/terrain/chunk';
import type { NoiseParams, TerrainParams, ChunkId } from '../src/types/terrain';

/**
 * These tests guard against the same-LOD chunk misalignment and shared-edge
 * cracks. After unifying the world origin and the noise sampling coordinate,
 * two same-size adjacent chunks must expose identical vertex positions AND
 * heights along their shared edge.
 */
describe('Chunk shared edge (same LOD)', () => {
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

  // Global min/max normalization shared by every chunk (matches the app).
  const { min: globalMin, max: globalMax } = generateHeightmap(
    noiseParams,
    terrainParams.worldSize,
    terrainParams.worldSize,
  );

  function chunk(id: ChunkId, lod: number) {
    const data = generateChunkMeshData(
      id,
      lod,
      noiseParams,
      terrainParams,
      globalMin,
      globalMax,
    );
    const grid = Math.round(Math.sqrt(data.positions.length / 3));
    return { ...data, grid };
  }

  type Edge = 'left' | 'right' | 'top' | 'bottom';

  function edgeVertices(
    c: { positions: Float32Array; grid: number },
    edge: Edge,
  ): Array<{ x: number; y: number; z: number }> {
    const { positions, grid } = c;
    const verts: Array<{ x: number; y: number; z: number }> = [];
    for (let i = 0; i < grid; i++) {
      let idx: number;
      if (edge === 'right') idx = i * grid + (grid - 1);
      else if (edge === 'left') idx = i * grid + 0;
      else if (edge === 'bottom') idx = (grid - 1) * grid + i;
      else idx = 0 * grid + i; // top
      verts.push({
        x: positions[idx * 3],
        y: positions[idx * 3 + 1],
        z: positions[idx * 3 + 2],
      });
    }
    return verts;
  }

  function maxSeamError(
    a: Array<{ x: number; y: number; z: number }>,
    b: Array<{ x: number; y: number; z: number }>,
  ): { pos: number; height: number } {
    expect(a.length).toBe(b.length);
    let maxPos = 0;
    let maxHeight = 0;
    for (let i = 0; i < a.length; i++) {
      maxPos = Math.max(
        maxPos,
        Math.abs(a[i].x - b[i].x),
        Math.abs(a[i].z - b[i].z),
      );
      maxHeight = Math.max(maxHeight, Math.abs(a[i].y - b[i].y));
    }
    return { pos: maxPos, height: maxHeight };
  }

  for (const lod of [0, 1, 2]) {
    it(`positive coords: horizontally adjacent chunks share an identical edge (LOD ${lod})`, () => {
      const left = chunk({ x: 0, z: 0 }, lod);
      const right = chunk({ x: 1, z: 0 }, lod);
      const err = maxSeamError(edgeVertices(left, 'right'), edgeVertices(right, 'left'));
      expect(err.pos).toBe(0);
      expect(err.height).toBe(0);
    });

    it(`negative coords: horizontally adjacent chunks share an identical edge (LOD ${lod})`, () => {
      const left = chunk({ x: -2, z: -1 }, lod);
      const right = chunk({ x: -1, z: -1 }, lod);
      const err = maxSeamError(edgeVertices(left, 'right'), edgeVertices(right, 'left'));
      expect(err.pos).toBe(0);
      expect(err.height).toBe(0);
    });

    it(`positive coords: vertically adjacent chunks share an identical edge (LOD ${lod})`, () => {
      const top = chunk({ x: 0, z: 0 }, lod);
      const bottom = chunk({ x: 0, z: 1 }, lod);
      const err = maxSeamError(edgeVertices(top, 'bottom'), edgeVertices(bottom, 'top'));
      expect(err.pos).toBe(0);
      expect(err.height).toBe(0);
    });

    it(`negative coords: vertically adjacent chunks share an identical edge (LOD ${lod})`, () => {
      const top = chunk({ x: -1, z: -2 }, lod);
      const bottom = chunk({ x: -1, z: -1 }, lod);
      const err = maxSeamError(edgeVertices(top, 'bottom'), edgeVertices(bottom, 'top'));
      expect(err.pos).toBe(0);
      expect(err.height).toBe(0);
    });
  }
});
