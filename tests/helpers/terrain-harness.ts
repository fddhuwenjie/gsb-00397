import * as THREE from 'three';
import { generateHeightmap } from '../../src/terrain/heightmap';
import { generateMesh } from '../../src/terrain/mesh';
import { generateColors } from '../../src/terrain/coloring';
import { TerrainMeshManager } from '../../src/scene/terrain-mesh';
import type {
  NoiseParams,
  TerrainParams,
  WorkerMessage,
  WorkerResult,
  ChunkMeshData,
} from '../../src/types/terrain';

type WorkerMessageHandler = (event: { data: unknown }) => void;

export class MockTerrainWorker {
  public onmessage: WorkerMessageHandler | null = null;
  public meshRequestCount = 0;
  private outstanding = 0;
  private idleResolve: (() => void) | null = null;
  private idlePromise: Promise<void> = Promise.resolve();

  constructor() {
    this.resetIdle();
  }

  private resetIdle(): void {
    this.idlePromise = new Promise<void>((resolve) => {
      this.idleResolve = resolve;
    });
  }

  postMessage(msg: WorkerMessage): void {
    this.outstanding++;
    queueMicrotask(() => {
      const result = this.handle(msg);
      if (this.onmessage && result) {
        this.onmessage({ data: result });
      }
      this.outstanding--;
      if (this.outstanding === 0 && this.idleResolve) {
        const resolve = this.idleResolve;
        this.resetIdle();
        resolve();
      }
    });
  }

  waitForIdle(): Promise<void> {
    return this.outstanding === 0 ? Promise.resolve() : this.idlePromise;
  }

  terminate(): void {
    this.onmessage = null;
  }

  private handle(msg: WorkerMessage): unknown {
    switch (msg.type) {
      case 'GENERATE_HEIGHTMAP':
        return this.handleGenerateHeightmap(msg.taskId, msg.noiseParams, msg.terrainParams);
      case 'GENERATE_MESH':
        this.meshRequestCount++;
        return this.handleGenerateMesh(
          msg.taskId,
          msg.chunkId.x,
          msg.chunkId.z,
          msg.lodLevel,
          msg.noiseParams,
          msg.terrainParams,
          msg.globalMin,
          msg.globalMax,
        );
      default:
        return null;
    }
  }

  private handleGenerateHeightmap(
    taskId: number,
    noiseParams: NoiseParams,
    terrainParams: TerrainParams,
  ) {
    const size = terrainParams.worldSize;
    const { data, min, max } = generateHeightmap(noiseParams, size, size);
    return { type: 'HEIGHTMAP_READY' as const, taskId, data, width: size, height: size, min, max };
  }

  private handleGenerateMesh(
    taskId: number,
    chunkX: number,
    chunkZ: number,
    lodLevel: number,
    noiseParams: NoiseParams,
    terrainParams: TerrainParams,
    globalMin?: number,
    globalMax?: number,
  ) {
    const { chunkSize, heightScale, waterLevel } = terrainParams;
    const lodScale = Math.pow(2, lodLevel);
    const effectiveChunkSize = Math.max(1, Math.floor(chunkSize / lodScale));
    const cellSize = chunkSize / effectiveChunkSize;
    const offsetX = chunkX * chunkSize;
    const offsetZ = chunkZ * chunkSize;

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

    const vertexCount = (effectiveChunkSize + 1) * (effectiveChunkSize + 1);
    const colors = generateColors(heightmap, mesh.normals, vertexCount, waterLevel);

    const meshData: ChunkMeshData = {
      id: { x: chunkX, z: chunkZ },
      lodLevel,
      positions: mesh.positions,
      normals: mesh.normals,
      colors,
      indices: mesh.indices,
    };

    return { type: 'MESH_READY' as const, taskId, meshData };
  }
}

export interface TerrainHarness {
  scene: THREE.Scene;
  worker: MockTerrainWorker;
  manager: TerrainMeshManager;
  camera: THREE.PerspectiveCamera;
  noiseParams: NoiseParams;
  terrainParams: TerrainParams;
  settle: (camera?: THREE.PerspectiveCamera) => Promise<void>;
  getChunkPositions: (key: string) => Float32Array | null;
  getLoadedKeys: () => string[];
}

export function createHarness(
  noiseParams: NoiseParams,
  terrainParams: TerrainParams,
): TerrainHarness {
  const scene = new THREE.Scene();
  const worker = new MockTerrainWorker();
  const manager = new TerrainMeshManager(
    scene,
    worker as unknown as Worker,
    noiseParams,
    terrainParams,
  );
  worker.onmessage = (e) => manager.handleWorkerMessage(e.data as WorkerResult);

  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
  camera.position.set(0, 200, 0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);

  const settle = async (cam: THREE.PerspectiveCamera = camera) => {
    manager.update(cam);
    await worker.waitForIdle();
    manager.update(cam);
    await worker.waitForIdle();
  };

  const getChunkPositions = (key: string): Float32Array | null => {
    const mesh = manager.getChunks().get(key);
    if (!mesh) return null;
    return mesh.geometry.getAttribute('position').array as Float32Array;
  };

  const getLoadedKeys = (): string[] =>
    Array.from(manager.getChunks().keys()).sort();

  return {
    scene,
    worker,
    manager,
    camera,
    noiseParams,
    terrainParams,
    settle,
    getChunkPositions,
    getLoadedKeys,
  };
}

export async function initHeightmap(harness: TerrainHarness): Promise<number> {
  const taskId = harness.manager.beginGeneration(harness.noiseParams, harness.terrainParams);
  harness.worker.postMessage({
    type: 'GENERATE_HEIGHTMAP',
    taskId,
    noiseParams: harness.noiseParams,
    terrainParams: harness.terrainParams,
  });
  await harness.worker.waitForIdle();
  return taskId;
}
