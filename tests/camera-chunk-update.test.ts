import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { TerrainMeshManager } from '../src/scene/terrain-mesh';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateChunkMeshData } from '../src/terrain/chunk';
import type { NoiseParams, TerrainParams, WorkerMessage } from '../src/types/terrain';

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

// Small world: 4x4 chunks of 64 units, retention = view distance 90.
const terrainParams: TerrainParams = {
  heightScale: 50,
  waterLevel: 0.3,
  chunkSize: 64,
  worldSize: 256,
  lodDistances: [30, 60, 90],
};

// Synchronous fake worker: fulfills requests immediately using the same
// generation logic as the real worker (no timers, no fake delays).
function createFakeWorker(manager: TerrainMeshManager): Worker {
  return {
    postMessage(msg: WorkerMessage) {
      if (msg.type === 'GENERATE_HEIGHTMAP') {
        const size = msg.terrainParams.worldSize;
        const { data, min, max } = generateHeightmap(msg.noiseParams, size, size);
        manager.handleWorkerMessage({
          type: 'HEIGHTMAP_READY', data, width: size, height: size, min, max,
          generation: msg.generation,
        });
      } else if (msg.type === 'GENERATE_MESH') {
        const meshData = generateChunkMeshData(
          msg.chunkId, msg.lodLevel, msg.noiseParams, msg.terrainParams, msg.globalMin, msg.globalMax,
        );
        meshData.generation = msg.generation;
        manager.handleWorkerMessage({ type: 'MESH_READY', meshData });
      }
    },
  } as unknown as Worker;
}

function createManager() {
  const scene = new THREE.Scene();
  const manager = new TerrainMeshManager(scene, null as unknown as Worker, noiseParams, terrainParams);
  const worker = createFakeWorker(manager);
  (manager as unknown as { worker: Worker }).worker = worker;
  worker.postMessage({ type: 'GENERATE_HEIGHTMAP', noiseParams, terrainParams, generation: manager.getGeneration() });
  return { scene, manager };
}

function moveCamera(manager: TerrainMeshManager, x: number, z: number) {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
  camera.position.set(x, 50, z);
  manager.update(camera);
}

function loadedKeys(manager: TerrainMeshManager): string[] {
  return Array.from(manager.getChunks().keys()).sort();
}

function expectedKeys(camX: number, camZ: number): string[] {
  const { chunkSize, worldSize, lodDistances } = terrainParams;
  const viewDistance = lodDistances[2];
  const keys: string[] = [];
  const x0 = Math.max(0, Math.floor((camX - viewDistance) / chunkSize));
  const x1 = Math.floor((camX + viewDistance) / chunkSize);
  const z0 = Math.max(0, Math.floor((camZ - viewDistance) / chunkSize));
  const z1 = Math.floor((camZ + viewDistance) / chunkSize);
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      if ((cx + 1) * chunkSize > worldSize || (cz + 1) * chunkSize > worldSize) continue;
      keys.push(`${cx},${cz}`);
    }
  }
  return keys.sort();
}

function chunkPositions(manager: TerrainMeshManager, key: string): Float32Array {
  const mesh = manager.getChunks().get(key);
  if (!mesh) throw new Error(`chunk ${key} not loaded`);
  return new Float32Array(mesh.geometry.getAttribute('position').array as Float32Array);
}

describe('Camera-driven chunk updates', () => {
  it('crossing a chunk boundary loads new chunks and removes out-of-range ones', () => {
    const { manager } = createManager();

    // Start inside chunk (0,0): 2x2 neighborhood loaded
    moveCamera(manager, 32, 32);
    expect(loadedKeys(manager)).toEqual(['0,0', '0,1', '1,0', '1,1']);

    // Cross the x=64 boundary into chunk (1,0): column x=2 is loaded,
    // column x=0 is still within retention range.
    moveCamera(manager, 96, 32);
    expect(loadedKeys(manager)).toEqual(['0,0', '0,1', '1,0', '1,1', '2,0', '2,1']);

    // Move further: column x=0 leaves the retention range and is removed,
    // column x=3 is loaded instead.
    moveCamera(manager, 160, 32);
    expect(loadedKeys(manager)).toEqual(['1,0', '1,1', '2,0', '2,1', '3,0', '3,1']);
  });

  it('returning to the original position regenerates identical heights', () => {
    const { manager } = createManager();

    moveCamera(manager, 32, 32);
    const before = chunkPositions(manager, '0,0');
    const lodBefore = manager.getChunkLodLevels().get('0,0');

    // Move far away so chunk (0,0) is evicted
    moveCamera(manager, 224, 224);
    expect(manager.getChunks().has('0,0')).toBe(false);

    // Return to the original position: same seed and params must reproduce
    // the exact same vertex data.
    moveCamera(manager, 32, 32);
    const after = chunkPositions(manager, '0,0');
    expect(manager.getChunkLodLevels().get('0,0')).toBe(lodBefore);
    expect(after.length).toBe(before.length);
    for (let i = 0; i < before.length; i++) {
      expect(after[i]).toBe(before[i]);
    }
  });

  it('continuous movement keeps loaded set equal to the visible range at every step', () => {
    const { manager } = createManager();

    // Diagonal walk across the world in 16-unit steps
    for (let p = 32; p <= 224; p += 16) {
      moveCamera(manager, p, p);
      expect(loadedKeys(manager)).toEqual(expectedKeys(p, p));
      // No pending requests left dangling with the synchronous worker
      expect(loadedKeys(manager).length).toBe(manager.getChunks().size);
    }

    // Walk back: chunks are evicted and regenerated deterministically.
    // Verify every reloaded chunk matches a fresh generation with the same
    // seed and params at its current LOD.
    const { min: globalMin, max: globalMax } = generateHeightmap(
      noiseParams, terrainParams.worldSize, terrainParams.worldSize,
    );
    for (let p = 224; p >= 32; p -= 32) {
      moveCamera(manager, p, p);
      expect(loadedKeys(manager)).toEqual(expectedKeys(p, p));
      for (const key of loadedKeys(manager)) {
        const [cx, cz] = key.split(',').map(Number);
        const lod = manager.getChunkLodLevels().get(key);
        expect(lod).toBeDefined();
        const expected = generateChunkMeshData(
          { x: cx, z: cz }, lod!, noiseParams, terrainParams, globalMin, globalMax,
        );
        const now = chunkPositions(manager, key);
        expect(now.length).toBe(expected.positions.length);
        for (let i = 0; i < now.length; i++) {
          expect(now[i]).toBe(expected.positions[i]);
        }
      }
    }
  });
});
