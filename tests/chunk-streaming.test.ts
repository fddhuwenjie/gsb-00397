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

class InProcessWorker {
  public onmessage: ((e: MessageEvent) => void) | null = null;
  private noiseParams!: NoiseParams;
  private terrainParams!: TerrainParams;
  private globalMin: number = 0;
  private globalMax: number = 1;
  private queue: WorkerMessage[] = [];
  private scheduled: boolean = false;

  postMessage(message: WorkerMessage): void {
    this.queue.push(message);
    if (!this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => this.drain());
    }
  }

  private drain(): void {
    this.scheduled = false;
    while (this.queue.length > 0) {
      const msg = this.queue.shift()!;
      this.handle(msg);
    }
  }

  private emit(result: WorkerResult): void {
    if (this.onmessage) {
      this.onmessage({ data: result } as MessageEvent);
    }
  }

  private handle(msg: WorkerMessage): void {
    switch (msg.type) {
      case 'GENERATE_HEIGHTMAP': {
        this.noiseParams = msg.noiseParams;
        this.terrainParams = msg.terrainParams;
        const size = msg.terrainParams.worldSize;
        const { data, min, max } = generateHeightmap(msg.noiseParams, size, size);
        this.globalMin = min;
        this.globalMax = max;
        this.emit({ type: 'HEIGHTMAP_READY', data, width: size, height: size, min, max, taskId: msg.taskId });
        break;
      }
      case 'GENERATE_MESH': {
        this.noiseParams = msg.noiseParams;
        this.terrainParams = msg.terrainParams;
        const min = msg.globalMin ?? this.globalMin;
        const max = msg.globalMax ?? this.globalMax;
        this.globalMin = min;
        this.globalMax = max;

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
        break;
      }
      default:
        break;
    }
  }

  terminate(): void {
    this.queue = [];
    this.onmessage = null;
  }
}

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
  lodDistances: [80, 160, 200],
  retainDistance: 260,
};

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(() => resolve()));
}

async function settle(worker: InProcessWorker): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await flushMicrotasks();
    if ((worker as any).queue.length === 0) break;
  }
}

describe('Camera-driven chunk streaming', () => {
  let scene: THREE.Scene;
  let worker: InProcessWorker;
  let manager: TerrainMeshManager;
  let chunkCountFromCallback: number;

  beforeEach(async () => {
    scene = new THREE.Scene();
    worker = new InProcessWorker();
    chunkCountFromCallback = 0;
    manager = new TerrainMeshManager(
      scene,
      worker as unknown as Worker,
      noiseParams,
      terrainParams,
      {
        onChunksChange: (count) => {
          chunkCountFromCallback = count;
        },
      },
    );

    worker.onmessage = (event: MessageEvent) => {
      manager.handleWorkerMessage(event.data);
    };

    manager.beginGeneration(noiseParams, terrainParams);
    await settle(worker);
  });

  afterEach(() => {
    manager.dispose();
    worker.terminate();
  });

  it('loads new chunks and reports non-zero count after crossing a chunk boundary', async () => {
    expect(manager.getChunks().size).toBe(0);

    manager.update({ x: 64, z: 64 });
    await settle(worker);

    const initialCount = manager.getChunks().size;
    expect(initialCount).toBeGreaterThan(0);
    expect(chunkCountFromCallback).toBe(initialCount);

    const beforeKeys = new Set(manager.getChunks().keys());

    manager.update({ x: 64 + 64, z: 64 });
    await settle(worker);

    const afterCount = manager.getChunks().size;
    const afterKeys = new Set(manager.getChunks().keys());

    let addedNew = false;
    for (const key of afterKeys) {
      if (!beforeKeys.has(key)) {
        addedNew = true;
        break;
      }
    }
    expect(addedNew).toBe(true);
    expect(chunkCountFromCallback).toBe(afterCount);
  });

  it('removes chunks outside retain distance after moving far away', async () => {
    manager.update({ x: 0, z: 0 });
    await settle(worker);
    const nearKeys = new Set(manager.getChunks().keys());
    expect(nearKeys.size).toBeGreaterThan(0);

    manager.update({ x: 5000, z: 5000 });
    await settle(worker);

    for (const key of nearKeys) {
      expect(manager.getChunks().has(key)).toBe(false);
    }
    expect(chunkCountFromCallback).toBe(manager.getChunks().size);
  });

  it('returns deterministic geometry when returning to original position with same seed', async () => {
    manager.update({ x: 128, z: 128 });
    await settle(worker);
    const firstSnapshot = captureSnapshot(manager);
    expect(firstSnapshot.size).toBeGreaterThan(0);

    manager.update({ x: 2000, z: 2000 });
    await settle(worker);
    expect(manager.getChunks().size).toBeGreaterThan(0);
    for (const key of firstSnapshot.keys()) {
      expect(manager.getChunks().has(key)).toBe(false);
    }

    manager.update({ x: 128, z: 128 });
    await settle(worker);
    const secondSnapshot = captureSnapshot(manager);

    expect(secondSnapshot.size).toBe(firstSnapshot.size);
    for (const [key, firstHash] of firstSnapshot) {
      expect(secondSnapshot.has(key)).toBe(true);
      expect(secondSnapshot.get(key)).toBe(firstHash);
    }
  });

  it('continuously moving streams chunks with no fixed delay and stable counts via callback', async () => {
    const positions = [
      { x: 0, z: 0 },
      { x: 64, z: 0 },
      { x: 128, z: 0 },
      { x: 192, z: 64 },
      { x: 256, z: 128 },
    ];

    const observedCounts: number[] = [];
    let previousKeys = new Set<string>();

    for (const pos of positions) {
      manager.update(pos);
      await settle(worker);
      const currentKeys = new Set(manager.getChunks().keys());
      expect(currentKeys.size).toBeGreaterThan(0);
      expect(chunkCountFromCallback).toBe(currentKeys.size);
      observedCounts.push(currentKeys.size);

      let changed = false;
      for (const k of currentKeys) {
        if (!previousKeys.has(k)) {
          changed = true;
          break;
        }
      }
      if (previousKeys.size > 0) {
        expect(changed).toBe(true);
      }
      previousKeys = currentKeys;
    }

    expect(observedCounts.length).toBe(positions.length);
  });
});

function captureSnapshot(manager: TerrainMeshManager): Map<string, string> {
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
