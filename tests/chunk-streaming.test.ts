import { describe, it, expect, beforeEach } from 'vitest';
import { createHarness, initHeightmap } from './helpers/terrain-harness';
import type { TerrainHarness } from './helpers/terrain-harness';
import type { NoiseParams, TerrainParams } from '../src/types/terrain';

const noiseParams: NoiseParams = {
  seed: 42,
  amplitude: 1,
  frequency: 0.02,
  octaves: 3,
  lacunarity: 2,
  persistence: 0.5,
  noiseType: 'perlin',
  fractalType: 'fbm',
};

const terrainParams: TerrainParams = {
  heightScale: 80,
  waterLevel: 0.3,
  chunkSize: 32,
  worldSize: 512,
  lodDistances: [30, 60, 90],
};

const CHUNK = terrainParams.chunkSize;
const VIEW = terrainParams.lodDistances[2];

function setCamera(harness: TerrainHarness, x: number, z: number): void {
  harness.camera.position.set(x, 200, z);
  harness.camera.lookAt(x, 0, z);
  harness.camera.updateMatrixWorld(true);
}

function expectedKeys(cx: number, cz: number): string[] {
  const startX = Math.max(0, Math.floor((cx - VIEW) / CHUNK));
  const endX = Math.min(
    Math.floor(terrainParams.worldSize / CHUNK) - 1,
    Math.floor((cx + VIEW) / CHUNK),
  );
  const startZ = Math.max(0, Math.floor((cz - VIEW) / CHUNK));
  const endZ = Math.min(
    Math.floor(terrainParams.worldSize / CHUNK) - 1,
    Math.floor((cz + VIEW) / CHUNK),
  );
  const keys: string[] = [];
  for (let x = startX; x <= endX; x++) {
    for (let z = startZ; z <= endZ; z++) {
      keys.push(`${x},${z}`);
    }
  }
  return keys.sort();
}

describe('Camera-driven chunk updates', () => {
  let harness: TerrainHarness;

  beforeEach(async () => {
    harness = createHarness(noiseParams, terrainParams);
    await initHeightmap(harness);
    expect(harness.manager.getChunks().size).toBe(0);
  });

  it('loads new chunks and removes old ones when crossing one chunk boundary', async () => {
    const ax = 8 * CHUNK;
    const bx = 9 * CHUNK;
    setCamera(harness, ax, ax);
    await harness.settle();

    const keysA = harness.getLoadedKeys();
    expect(keysA.length).toBeGreaterThan(0);
    expect(keysA).toEqual(expectedKeys(ax, ax));

    const leftChunk = '5,5';
    const rightChunk = '11,5';
    expect(harness.manager.getChunks().has(leftChunk)).toBe(true);
    expect(harness.manager.getChunks().has(rightChunk)).toBe(false);

    const countBefore = harness.manager.getChunks().size;

    setCamera(harness, bx, ax);
    await harness.settle();

    const keysB = harness.getLoadedKeys();
    expect(keysB).toEqual(expectedKeys(bx, ax));

    expect(harness.manager.getChunks().has(leftChunk)).toBe(false);
    expect(harness.manager.getChunks().has(rightChunk)).toBe(true);

    expect(harness.manager.getChunks().has('6,5')).toBe(true);

    expect(harness.manager.getChunks().size).toBe(countBefore);
    expect(harness.manager.getChunks().size).toBe(keysB.length);
  });

  it('regenerates identical heights when returning to the original position', async () => {
    const ax = 8 * CHUNK;
    const farX = 14 * CHUNK;
    const trackedChunk = '8,8';

    setCamera(harness, ax, ax);
    await harness.settle();

    const beforePositions = harness.getChunkPositions(trackedChunk);
    expect(beforePositions).not.toBeNull();
    const beforeCopy = new Float32Array(beforePositions!);

    expect(harness.manager.getChunks().has(trackedChunk)).toBe(true);

    setCamera(harness, farX, ax);
    await harness.settle();

    expect(harness.manager.getChunks().has(trackedChunk)).toBe(false);

    setCamera(harness, ax, ax);
    await harness.settle();

    expect(harness.manager.getChunks().has(trackedChunk)).toBe(true);
    const afterPositions = harness.getChunkPositions(trackedChunk);
    expect(afterPositions).not.toBeNull();

    expect(afterPositions!.length).toBe(beforeCopy.length);
    for (let i = 0; i < beforeCopy.length; i++) {
      expect(afterPositions![i]).toBe(beforeCopy[i]);
    }

    expect(harness.getLoadedKeys()).toEqual(expectedKeys(ax, ax));
  });

  it('updates chunks correctly across continuous movement through several chunks', async () => {
    const positions = [8, 9, 10, 11].map((c) => c * CHUNK);
    const seenChunks = new Set<string>();
    let previousKeys: string[] = [];

    for (let step = 0; step < positions.length; step++) {
      const x = positions[step];
      setCamera(harness, x, x);
      await harness.settle();

      const keys = harness.getLoadedKeys();
      expect(keys.length).toBeGreaterThan(0);
      expect(keys).toEqual(expectedKeys(x, x));

      for (const k of keys) seenChunks.add(k);

      if (step > 0) {
        expect(keys).not.toEqual(previousKeys);

        const prevSet = new Set(previousKeys);
        const currSet = new Set(keys);
        let added = 0;
        let removed = 0;
        for (const k of keys) if (!prevSet.has(k)) added++;
        for (const k of previousKeys) if (!currSet.has(k)) removed++;

        expect(added).toBeGreaterThan(0);
        expect(removed).toBeGreaterThan(0);
      }

      previousKeys = keys;
    }

    expect(seenChunks.size).toBeGreaterThan(harness.getLoadedKeys().length);
    expect(harness.worker.meshRequestCount).toBeGreaterThan(0);
  });
});
