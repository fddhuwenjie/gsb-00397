import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { TerrainMeshManager } from '../src/scene/terrain-mesh';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateChunkMeshData } from '../src/terrain/chunk';
import type { NoiseParams, TerrainParams, WorkerMessage } from '../src/types/terrain';

const baseNoise: NoiseParams = {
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
  worldSize: 256,
  lodDistances: [30, 60, 90],
};

function noiseWithSeed(seed: number): NoiseParams {
  return { ...baseNoise, seed };
}

// Fake worker with a manually drained inbox: responses are only delivered
// when the test calls deliverAll()/deliverNext(), simulating late arrivals
// deterministically (no timers).
interface QueuedWorker {
  worker: Worker;
  deliverAll: () => void;
  deliverNext: () => void;
  pending: () => number;
}

function createQueuedWorker(getManager: () => TerrainMeshManager): QueuedWorker {
  const inbox: WorkerMessage[] = [];

  const respond = (msg: WorkerMessage) => {
    const manager = getManager();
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
  };

  return {
    worker: { postMessage: (msg: WorkerMessage) => { inbox.push(msg); } } as unknown as Worker,
    deliverAll: () => { while (inbox.length > 0) respond(inbox.shift()!); },
    deliverNext: () => { if (inbox.length > 0) respond(inbox.shift()!); },
    pending: () => inbox.length,
  };
}

function createManager(noise: NoiseParams) {
  const scene = new THREE.Scene();
  let manager!: TerrainMeshManager;
  const queued = createQueuedWorker(() => manager);
  manager = new TerrainMeshManager(scene, queued.worker, noise, terrainParams);
  return { manager, queued };
}

function initLoad(manager: TerrainMeshManager, queued: QueuedWorker, noise: NoiseParams) {
  // Initial load: params come from the constructor, generation stays 0.
  queued.worker.postMessage({
    type: 'GENERATE_HEIGHTMAP', noiseParams: noise, terrainParams,
    generation: manager.getGeneration(),
  });
}

function regenerate(manager: TerrainMeshManager, queued: QueuedWorker, noise: NoiseParams) {
  manager.updateParams(noise, terrainParams);
  queued.worker.postMessage({
    type: 'GENERATE_HEIGHTMAP', noiseParams: noise, terrainParams,
    generation: manager.getGeneration(),
  });
}

function moveCamera(manager: TerrainMeshManager, x: number, z: number) {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
  camera.position.set(x, 50, z);
  manager.update(camera);
}

// Assert every loaded chunk was generated from the given seed.
function expectChunksFromSeed(manager: TerrainMeshManager, noise: NoiseParams) {
  const { min, max } = generateHeightmap(noise, terrainParams.worldSize, terrainParams.worldSize);
  const chunks = manager.getChunks();
  expect(chunks.size).toBeGreaterThan(0);
  for (const [key, mesh] of chunks) {
    const [cx, cz] = key.split(',').map(Number);
    const lod = manager.getChunkLodLevels().get(key)!;
    const expected = generateChunkMeshData({ x: cx, z: cz }, lod, noise, terrainParams, min, max);
    const actual = mesh.geometry.getAttribute('position').array as Float32Array;
    expect(actual.length).toBe(expected.positions.length);
    for (let i = 0; i < actual.length; i++) {
      expect(actual[i]).toBe(expected.positions[i]);
    }
  }
}

describe('Seed switching (generation guard)', () => {
  it('switching between two seeds keeps only the last seed in the scene', () => {
    const seedA = noiseWithSeed(42);
    const seedB = noiseWithSeed(1337);
    const { manager, queued } = createManager(seedA);

    // Initial generation with seed A
    initLoad(manager, queued, seedA);
    queued.deliverAll();
    moveCamera(manager, 32, 32);
    queued.deliverAll(); // seed A chunks in flight and delivered
    expect(manager.getChunks().size).toBeGreaterThan(0);

    // Switch to seed B; some seed A mesh requests are still unanswered
    moveCamera(manager, 96, 32); // more seed A requests queued
    regenerate(manager, queued, seedB);
    expect(manager.getGeneration()).toBe(1);
    expect(manager.getChunks().size).toBe(0); // old chunks cleared

    // Deliver everything: late seed A meshes must be dropped, seed B applied
    queued.deliverAll();
    moveCamera(manager, 96, 32);
    queued.deliverAll();

    expectChunksFromSeed(manager, seedB);
  });

  it('a late heightmap from the old seed never becomes active', () => {
    const seedA = noiseWithSeed(42);
    const seedB = noiseWithSeed(7);
    const { manager, queued } = createManager(seedA);

    // Seed A heightmap requested but not yet returned
    initLoad(manager, queued, seedA);

    // Switch to seed B before seed A's heightmap arrives
    regenerate(manager, queued, seedB);

    // Deliver only the stale seed A heightmap: must be ignored
    queued.deliverNext();
    moveCamera(manager, 32, 32);
    expect(manager.getChunks().size).toBe(0); // still not ready, nothing loaded
    expect(queued.pending()).toBe(1); // no mesh requests were issued either

    // Deliver seed B heightmap: now generation proceeds with seed B only
    queued.deliverAll();
    moveCamera(manager, 32, 32);
    queued.deliverAll();

    expectChunksFromSeed(manager, seedB);
  });

  it('three rapid switches converge to the final seed only', () => {
    const seedA = noiseWithSeed(42);
    const seedB = noiseWithSeed(123);
    const seedC = noiseWithSeed(999);
    const { manager, queued } = createManager(seedA);

    // Three switches without delivering anything in between
    initLoad(manager, queued, seedA);
    regenerate(manager, queued, seedB);
    regenerate(manager, queued, seedC);
    expect(manager.getGeneration()).toBe(2);

    // Worker returns results in FIFO order: A and B heightmaps arrive late
    // and must be dropped; only C is applied.
    queued.deliverAll();
    moveCamera(manager, 32, 32);
    queued.deliverAll();
    moveCamera(manager, 96, 32);
    queued.deliverAll();

    expect(manager.getGeneration()).toBe(2);
    expectChunksFromSeed(manager, seedC);
  });
});
