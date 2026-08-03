import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { TerrainMeshManager } from '../src/scene/terrain-mesh';
import { ControllableWorker } from './helpers/controllable-worker';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateMesh } from '../src/terrain/mesh';
import type { NoiseParams, TerrainParams, WorkerMessage } from '../src/types/terrain';

const baseNoise: NoiseParams = {
  seed: 42,
  amplitude: 1,
  frequency: 0.05,
  octaves: 3,
  lacunarity: 2,
  persistence: 0.5,
  noiseType: 'perlin',
  fractalType: 'fbm',
};

const terrainParams: TerrainParams = {
  heightScale: 80,
  waterLevel: 0.3,
  chunkSize: 16,
  worldSize: 64,
  lodDistances: [200, 400, 600],
};

function seedParams(seed: number): NoiseParams {
  return { ...baseNoise, seed };
}

function isTaskMessage(taskId: number) {
  return (msg: WorkerMessage) =>
    (msg.type === 'GENERATE_HEIGHTMAP' || msg.type === 'GENERATE_MESH') &&
    msg.taskId === taskId;
}

function expectedChunkPositions(
  noiseParams: NoiseParams,
  cx: number,
  cz: number,
): Float32Array {
  const { chunkSize, heightScale, worldSize } = terrainParams;
  const { min, max } = generateHeightmap(noiseParams, worldSize, worldSize);
  const offsetX = cx * chunkSize;
  const offsetZ = cz * chunkSize;
  const { data } = generateHeightmap(
    noiseParams,
    chunkSize + 1,
    chunkSize + 1,
    offsetX,
    offsetZ,
    min,
    max,
    1,
  );
  return generateMesh(
    data,
    chunkSize + 1,
    chunkSize + 1,
    heightScale,
    chunkSize,
    offsetX,
    offsetZ,
  ).positions;
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

function arraysDiffer(a: Float32Array, b: Float32Array): boolean {
  return maxAbsDiff(a, b) > 1e-6;
}

interface SeedHarness {
  scene: THREE.Scene;
  worker: ControllableWorker;
  manager: TerrainMeshManager;
  camera: THREE.PerspectiveCamera;
  settle: (taskId: number) => void;
}

function createHarness(): SeedHarness {
  const scene = new THREE.Scene();
  const worker = new ControllableWorker();
  const manager = new TerrainMeshManager(
    scene,
    worker as unknown as Worker,
    baseNoise,
    terrainParams,
  );
  worker.onmessage = (e) => manager.handleWorkerMessage(e.data);

  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
  camera.position.set(32, 200, 32);
  camera.lookAt(32, 0, 32);
  camera.updateMatrixWorld(true);

  const settle = (taskId: number) => {
    const pred = isTaskMessage(taskId);
    for (let i = 0; i < 30; i++) {
      worker.deliverAllWhere(pred);
      manager.update(camera);
      if (!worker.hasPending(pred)) break;
    }
    worker.deliverAllWhere(pred);
    manager.update(camera);
  };

  return { scene, worker, manager, camera, settle };
}

const SAMPLE_CHUNK = '2,2';

function assertSceneUsesSeed(
  harness: SeedHarness,
  noiseParams: NoiseParams,
): void {
  const chunks = harness.manager.getChunks();
  expect(chunks.size).toBeGreaterThan(0);
  for (const [key] of chunks) {
    const [cx, cz] = key.split(',').map(Number);
    const mesh = chunks.get(key)!;
    const actual = mesh.geometry.getAttribute('position').array as Float32Array;
    const expected = expectedChunkPositions(noiseParams, cx, cz);
    expect(maxAbsDiff(actual, expected)).toBeLessThan(1e-6);
  }
}

describe('Seed switching task isolation', () => {
  let harness: SeedHarness;

  beforeEach(() => {
    harness = createHarness();
  });

  it('switches between two seeds in sequence and keeps only the latest', () => {
    const seedA = seedParams(101);
    const seedB = seedParams(202);

    const taskA = harness.manager.beginGeneration(seedA, terrainParams);
    harness.worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      taskId: taskA,
      noiseParams: seedA,
      terrainParams,
    });
    harness.settle(taskA);

    expect(harness.manager.isReady()).toBe(true);
    expect(harness.manager.getTaskId()).toBe(taskA);
    const chunksA = harness.manager.getChunks().size;
    expect(chunksA).toBeGreaterThan(0);

    const posA_expected = expectedChunkPositions(seedA, 2, 2);
    const posB_expected = expectedChunkPositions(seedB, 2, 2);
    expect(arraysDiffer(posA_expected, posB_expected)).toBe(true);

    const meshA = harness.manager.getChunks().get(SAMPLE_CHUNK)!;
    const actualA = meshA.geometry.getAttribute('position').array as Float32Array;
    expect(maxAbsDiff(actualA, posA_expected)).toBeLessThan(1e-6);

    const taskB = harness.manager.beginGeneration(seedB, terrainParams);
    harness.worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      taskId: taskB,
      noiseParams: seedB,
      terrainParams,
    });
    harness.settle(taskB);

    expect(harness.manager.getTaskId()).toBe(taskB);
    expect(harness.manager.isReady()).toBe(true);
    expect(harness.manager.getChunks().size).toBe(chunksA);

    assertSceneUsesSeed(harness, seedB);

    const actualB = harness.manager
      .getChunks()
      .get(SAMPLE_CHUNK)!.geometry.getAttribute('position').array as Float32Array;
    expect(arraysDiffer(actualB, posA_expected)).toBe(true);
  });

  it('discards a stale heightmap and mesh from the old seed that arrive late', () => {
    const seedA = seedParams(303);
    const seedB = seedParams(404);

    const taskA = harness.manager.beginGeneration(seedA, terrainParams);
    harness.worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      taskId: taskA,
      noiseParams: seedA,
      terrainParams,
    });

    const taskB = harness.manager.beginGeneration(seedB, terrainParams);
    harness.worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      taskId: taskB,
      noiseParams: seedB,
      terrainParams,
    });

    expect(harness.manager.getTaskId()).toBe(taskB);

    const bHeightmapIdx = harness.worker.findIndex(
      (m) => m.type === 'GENERATE_HEIGHTMAP' && (m as { taskId: number }).taskId === taskB,
    );
    expect(bHeightmapIdx).toBeGreaterThanOrEqual(0);
    harness.worker.deliver(bHeightmapIdx);
    harness.settle(taskB);

    expect(harness.manager.isReady()).toBe(true);
    const chunkCountB = harness.manager.getChunks().size;
    expect(chunkCountB).toBeGreaterThan(0);
    assertSceneUsesSeed(harness, seedB);

    const aHeightmapIdx = harness.worker.findIndex(
      (m) => m.type === 'GENERATE_HEIGHTMAP' && (m as { taskId: number }).taskId === taskA,
    );
    expect(aHeightmapIdx).toBeGreaterThanOrEqual(0);

    const beforeStale = harness.manager
      .getChunks()
      .get(SAMPLE_CHUNK)!.geometry.getAttribute('position').array.slice() as Float32Array;

    harness.worker.deliver(aHeightmapIdx);

    expect(harness.manager.getTaskId()).toBe(taskB);
    expect(harness.manager.isReady()).toBe(true);
    expect(harness.manager.getChunks().size).toBe(chunkCountB);
    assertSceneUsesSeed(harness, seedB);

    harness.worker.postMessage({
      type: 'GENERATE_MESH',
      taskId: taskA,
      chunkId: { x: 2, z: 2 },
      lodLevel: 0,
      noiseParams: seedA,
      terrainParams,
    });
    harness.worker.deliverAllWhere(
      (m) => m.type === 'GENERATE_MESH' && (m as { taskId: number }).taskId === taskA,
    );

    expect(harness.manager.getChunks().size).toBe(chunkCountB);
    assertSceneUsesSeed(harness, seedB);

    const afterStale = harness.manager
      .getChunks()
      .get(SAMPLE_CHUNK)!.geometry.getAttribute('position').array as Float32Array;
    expect(maxAbsDiff(afterStale, beforeStale)).toBeLessThan(1e-6);
  });

  it('keeps only the third seed after three rapid consecutive switches', () => {
    const seedA = seedParams(11);
    const seedB = seedParams(22);
    const seedC = seedParams(33);

    const taskA = harness.manager.beginGeneration(seedA, terrainParams);
    harness.worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      taskId: taskA,
      noiseParams: seedA,
      terrainParams,
    });

    const taskB = harness.manager.beginGeneration(seedB, terrainParams);
    harness.worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      taskId: taskB,
      noiseParams: seedB,
      terrainParams,
    });

    const taskC = harness.manager.beginGeneration(seedC, terrainParams);
    harness.worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      taskId: taskC,
      noiseParams: seedC,
      terrainParams,
    });

    expect(harness.manager.getTaskId()).toBe(taskC);
    expect(taskA).not.toBe(taskB);
    expect(taskB).not.toBe(taskC);

    const cIdx = harness.worker.findIndex(
      (m) => m.type === 'GENERATE_HEIGHTMAP' && (m as { taskId: number }).taskId === taskC,
    );
    harness.worker.deliver(cIdx);
    harness.settle(taskC);

    expect(harness.manager.isReady()).toBe(true);
    expect(harness.manager.getChunks().size).toBeGreaterThan(0);
    assertSceneUsesSeed(harness, seedC);

    const chunkCountC = harness.manager.getChunks().size;

    harness.worker.deliverAllWhere(
      (m) => m.type === 'GENERATE_HEIGHTMAP' && (m as { taskId: number }).taskId === taskA,
    );
    harness.worker.deliverAllWhere(
      (m) => m.type === 'GENERATE_HEIGHTMAP' && (m as { taskId: number }).taskId === taskB,
    );

    expect(harness.manager.getTaskId()).toBe(taskC);
    expect(harness.manager.getChunks().size).toBe(chunkCountC);
    assertSceneUsesSeed(harness, seedC);

    harness.worker.postMessage({
      type: 'GENERATE_MESH',
      taskId: taskA,
      chunkId: { x: 2, z: 2 },
      lodLevel: 0,
      noiseParams: seedA,
      terrainParams,
    });
    harness.worker.postMessage({
      type: 'GENERATE_MESH',
      taskId: taskB,
      chunkId: { x: 2, z: 2 },
      lodLevel: 0,
      noiseParams: seedB,
      terrainParams,
    });
    harness.worker.deliverAllWhere(
      (m) =>
        m.type === 'GENERATE_MESH' &&
        ((m as { taskId: number }).taskId === taskA ||
          (m as { taskId: number }).taskId === taskB),
    );

    expect(harness.manager.getChunks().size).toBe(chunkCountC);
    assertSceneUsesSeed(harness, seedC);
  });
});
