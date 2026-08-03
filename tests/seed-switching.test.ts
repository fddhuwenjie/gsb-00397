import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { TerrainMeshManager } from '../src/scene/terrain-mesh';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateMesh } from '../src/terrain/mesh';
import { generateColors } from '../src/terrain/coloring';
import type {
  NoiseParams,
  TerrainParams,
  WorkerMessage,
  WorkerResult,
  ChunkMeshData,
} from '../src/types/terrain';

interface PendingJob {
  msg: Extract<WorkerMessage, { type: 'GENERATE_HEIGHTMAP' | 'GENERATE_MESH' }>;
  resolve: () => void;
}

class ControllableWorker {
  public onmessage: ((e: MessageEvent) => void) | null = null;
  private queue: PendingJob[] = [];
  private scheduled: boolean = false;
  private autoDrain: boolean;
  private heldTaskIds: Set<number> = new Set();
  private heldJobs: PendingJob[] = [];

  constructor(autoDrain: boolean = true) {
    this.autoDrain = autoDrain;
  }

  setHeldTaskIds(ids: number[]): void {
    this.heldTaskIds = new Set(ids);
  }

  releaseHeldJobs(): void {
    const jobs = this.heldJobs;
    this.heldJobs = [];
    for (const job of jobs) {
      this.execute(job);
    }
  }

  postMessage(message: WorkerMessage): void {
    if (message.type !== 'GENERATE_HEIGHTMAP' && message.type !== 'GENERATE_MESH') {
      return;
    }
    const taskId = (message as { taskId?: number }).taskId;
    const job: PendingJob = {
      msg: message,
      resolve: () => this.executeNow(message),
    };
    if (taskId !== undefined && this.heldTaskIds.has(taskId)) {
      this.heldJobs.push(job);
      return;
    }
    this.queue.push(job);
    if (this.autoDrain && !this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => this.drain());
    }
  }

  async drain(): Promise<void> {
    this.scheduled = false;
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.execute(job);
      await flushMicrotasks();
    }
  }

  private execute(job: PendingJob): void {
    this.executeNow(job.msg);
    job.resolve();
  }

  private emit(result: WorkerResult): void {
    if (this.onmessage) {
      this.onmessage({ data: result } as MessageEvent);
    }
  }

  private executeNow(msg: PendingJob['msg']): void {
    if (msg.type === 'GENERATE_HEIGHTMAP') {
      const size = msg.terrainParams.worldSize;
      const { data, min, max } = generateHeightmap(msg.noiseParams, size, size);
      this.emit({
        type: 'HEIGHTMAP_READY',
        data,
        width: size,
        height: size,
        min,
        max,
        taskId: msg.taskId,
      });
    } else if (msg.type === 'GENERATE_MESH') {
      const { chunkSize, heightScale, waterLevel } = msg.terrainParams;
      const lodScale = Math.pow(2, msg.lodLevel);
      const effectiveChunkSize = Math.max(1, Math.floor(chunkSize / lodScale));
      const offsetX = msg.chunkId.x * chunkSize;
      const offsetZ = msg.chunkId.z * chunkSize;

      const { data: heightmap } = generateHeightmap(
        msg.noiseParams,
        effectiveChunkSize + 1,
        effectiveChunkSize + 1,
        offsetX,
        offsetZ,
        msg.globalMin,
        msg.globalMax,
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

      const vertexCount = (effectiveChunkSize + 1) * (effectiveChunkSize + 1);
      const colors = generateColors(heightmap, mesh.normals, vertexCount, waterLevel);

      const meshData: ChunkMeshData = {
        id: msg.chunkId,
        lodLevel: msg.lodLevel,
        positions: mesh.positions,
        normals: mesh.normals,
        colors,
        indices: mesh.indices,
      };

      this.emit({ type: 'MESH_READY', meshData, taskId: msg.taskId });
    }
  }

  terminate(): void {
    this.queue = [];
    this.heldJobs = [];
    this.onmessage = null;
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(() => resolve()));
}

async function settle(worker: ControllableWorker): Promise<void> {
  await worker.drain();
  for (let i = 0; i < 20; i++) {
    await flushMicrotasks();
  }
}

function makeNoiseParams(seed: number): NoiseParams {
  return {
    seed,
    amplitude: 1,
    frequency: 0.01,
    octaves: 4,
    lacunarity: 2,
    persistence: 0.5,
    noiseType: 'perlin',
    fractalType: 'fbm',
  };
}

const terrainParams: TerrainParams = {
  heightScale: 80,
  waterLevel: 0.3,
  chunkSize: 64,
  worldSize: 512,
  lodDistances: [80, 160, 200],
  retainDistance: 260,
};

function captureChunkHashes(manager: TerrainMeshManager): Map<string, string> {
  const snapshot = new Map<string, string>();
  for (const [key, mesh] of manager.getChunks()) {
    const positions = mesh.geometry.getAttribute('position').array as Float32Array;
    snapshot.set(key, hashFloat32Array(positions));
  }
  return snapshot;
}

function hashFloat32Array(arr: Float32Array): string {
  let hash = 2166136261;
  const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  for (let i = 0; i < view.length; i++) {
    hash ^= view[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

describe('Seed switching task isolation', () => {
  let scene: THREE.Scene;
  let worker: ControllableWorker;
  let manager: TerrainMeshManager;

  beforeEach(() => {
    scene = new THREE.Scene();
    worker = new ControllableWorker();
    manager = new TerrainMeshManager(
      scene,
      worker as unknown as Worker,
      makeNoiseParams(42),
      terrainParams,
    );
    worker.onmessage = (event: MessageEvent) => manager.handleWorkerMessage(event.data);
  });

  afterEach(() => {
    manager.dispose();
    worker.terminate();
  });

  it('switching between two seeds leaves only the latest seed in the scene', async () => {
    const cameraPos = { x: 128, z: 128 };

    const firstTask = manager.beginGeneration(makeNoiseParams(42), terrainParams);
    await settle(worker);
    manager.update(cameraPos);
    await settle(worker);
    const firstChunks = captureChunkHashes(manager);
    expect(firstChunks.size).toBeGreaterThan(0);
    expect(manager.getCurrentTaskId()).toBe(firstTask);

    const secondTask = manager.beginGeneration(makeNoiseParams(123), terrainParams);
    expect(secondTask).toBeGreaterThan(firstTask);
    await settle(worker);
    manager.update(cameraPos);
    await settle(worker);

    const secondChunks = captureChunkHashes(manager);
    expect(secondChunks.size).toBeGreaterThan(0);
    expect(manager.getCurrentTaskId()).toBe(secondTask);
    expect(manager.isCurrentTask(firstTask)).toBe(false);
    expect(manager.isCurrentTask(secondTask)).toBe(true);

    let different = 0;
    for (const [key, hash] of secondChunks) {
      if (firstChunks.get(key) !== hash) different++;
    }
    expect(different).toBeGreaterThan(0);

    for (const [key, mesh] of manager.getChunks()) {
      const positions = mesh.geometry.getAttribute('position').array as Float32Array;
      const h = hashFloat32Array(positions);
      expect(h).toBe(secondChunks.get(key));
    }
  });

  it('a late result from an older task is discarded and never overwrites the new terrain', async () => {
    const cameraPos = { x: 128, z: 128 };
    const delayedWorker = new ControllableWorker(false);
    const delayedManager = new TerrainMeshManager(
      new THREE.Scene(),
      delayedWorker as unknown as Worker,
      makeNoiseParams(42),
      terrainParams,
    );
    delayedWorker.onmessage = (event: MessageEvent) =>
      delayedManager.handleWorkerMessage(event.data);

    const firstTask = delayedManager.beginGeneration(makeNoiseParams(42), terrainParams);
    delayedWorker.setHeldTaskIds([firstTask]);
    delayedWorker.drain();
    await flushMicrotasks();

    const secondTask = delayedManager.beginGeneration(makeNoiseParams(999), terrainParams);
    expect(secondTask).toBeGreaterThan(firstTask);

    delayedWorker.setHeldTaskIds([]);
    delayedWorker.releaseHeldJobs();
    await settle(delayedWorker);

    delayedManager.update(cameraPos);
    await settle(delayedWorker);

    const referenceWorker = new ControllableWorker();
    const referenceManager = new TerrainMeshManager(
      new THREE.Scene(),
      referenceWorker as unknown as Worker,
      makeNoiseParams(999),
      terrainParams,
    );
    referenceWorker.onmessage = (event: MessageEvent) =>
      referenceManager.handleWorkerMessage(event.data);
    referenceManager.beginGeneration(makeNoiseParams(999), terrainParams);
    await settle(referenceWorker);
    referenceManager.update(cameraPos);
    await settle(referenceWorker);

    const actual = captureChunkHashes(delayedManager);
    const expected = captureChunkHashes(referenceManager);

    expect(actual.size).toBe(expected.size);
    for (const [key, hash] of expected) {
      expect(actual.get(key)).toBe(hash);
    }

    delayedManager.dispose();
    delayedWorker.terminate();
    referenceManager.dispose();
    referenceWorker.terminate();
  });

  it('three rapid seed switches always end up showing the third seed', async () => {
    const cameraPos = { x: 128, z: 128 };

    const t1 = manager.beginGeneration(makeNoiseParams(11), terrainParams);
    const t2 = manager.beginGeneration(makeNoiseParams(22), terrainParams);
    const t3 = manager.beginGeneration(makeNoiseParams(33), terrainParams);

    expect(t2).toBeGreaterThan(t1);
    expect(t3).toBeGreaterThan(t2);
    expect(manager.getCurrentTaskId()).toBe(t3);

    await settle(worker);
    manager.update(cameraPos);
    await settle(worker);

    const referenceWorker = new ControllableWorker();
    const referenceManager = new TerrainMeshManager(
      new THREE.Scene(),
      referenceWorker as unknown as Worker,
      makeNoiseParams(33),
      terrainParams,
    );
    referenceWorker.onmessage = (event: MessageEvent) =>
      referenceManager.handleWorkerMessage(event.data);
    referenceManager.beginGeneration(makeNoiseParams(33), terrainParams);
    await settle(referenceWorker);
    referenceManager.update(cameraPos);
    await settle(referenceWorker);

    const actual = captureChunkHashes(manager);
    const expected = captureChunkHashes(referenceManager);

    expect(actual.size).toBe(expected.size);
    for (const [key, hash] of expected) {
      expect(actual.get(key)).toBe(hash);
    }
    expect(manager.isCurrentTask(t1)).toBe(false);
    expect(manager.isCurrentTask(t2)).toBe(false);
    expect(manager.isCurrentTask(t3)).toBe(true);

    referenceManager.dispose();
    referenceWorker.terminate();
  });
});
