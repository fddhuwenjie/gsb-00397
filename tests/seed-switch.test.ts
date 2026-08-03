import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { TerrainMeshManager } from '../src/scene/terrain-mesh';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateChunkMeshData } from '../src/terrain/chunk';
import type { NoiseParams, TerrainParams } from '../src/types/terrain';

/**
 * Verifies that rapidly switching the seed never lets a stale worker result
 * overwrite the newest terrain. Each seed change bumps the manager's
 * generation; only results tagged with the current generation are written into
 * the scene. A controllable fake worker lets us deliver results out of order
 * (old task returning late) without any fixed delay.
 */
describe('Seed switch generation guard', () => {
  const baseNoise: NoiseParams = {
    seed: 1,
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
    lodDistances: [30, 60, 90],
  };

  interface QueuedJob {
    generation?: number;
    seed: number;
    run: () => { type: string; [k: string]: unknown };
  }

  /**
   * Fake worker that captures each request as a job instead of responding
   * immediately, so tests can flush results in any order. Each job reuses the
   * real generation logic and echoes the generation tag exactly like the real
   * worker.
   */
  class ControllableWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    jobs: QueuedJob[] = [];

    postMessage(msg: any): void {
      if (msg.type === 'GENERATE_HEIGHTMAP') {
        this.jobs.push({
          generation: msg.generation,
          seed: msg.noiseParams.seed,
          run: () => {
            const size = msg.terrainParams.worldSize;
            const { data, min, max } = generateHeightmap(msg.noiseParams, size, size);
            return {
              type: 'HEIGHTMAP_READY',
              data,
              width: size,
              height: size,
              min,
              max,
              generation: msg.generation,
            };
          },
        });
      } else if (msg.type === 'GENERATE_MESH') {
        this.jobs.push({
          generation: msg.generation,
          seed: msg.noiseParams.seed,
          run: () => {
            const meshData = generateChunkMeshData(
              msg.chunkId,
              msg.lodLevel,
              msg.noiseParams,
              msg.terrainParams,
              msg.globalMin,
              msg.globalMax,
            );
            return { type: 'MESH_READY', meshData, generation: msg.generation };
          },
        });
      }
    }

    /** Deliver and remove the first queued job matching the predicate. */
    flushWhere(pred: (j: QueuedJob) => boolean): boolean {
      const idx = this.jobs.findIndex(pred);
      if (idx === -1) return false;
      const [job] = this.jobs.splice(idx, 1);
      this.onmessage?.({ data: job.run() });
      return true;
    }

    /** Deliver every queued job (FIFO), including any enqueued while flushing. */
    flushAll(): void {
      while (this.jobs.length > 0) {
        const job = this.jobs.shift()!;
        this.onmessage?.({ data: job.run() });
      }
    }

    terminate(): void {}
  }

  let scene: THREE.Scene;
  let worker: ControllableWorker;
  let manager: TerrainMeshManager;

  function cameraAt(x: number, z: number): THREE.Camera {
    return { position: new THREE.Vector3(x, 200, z) } as unknown as THREE.Camera;
  }

  /** Reference mesh positions for a chunk generated purely from a given seed. */
  function referencePositions(seed: number): Float32Array {
    const noise = { ...baseNoise, seed };
    const { min, max } = generateHeightmap(noise, terrainParams.worldSize, terrainParams.worldSize);
    const mesh = generateChunkMeshData({ x: 2, z: 2 }, 0, noise, terrainParams, min, max);
    return mesh.positions;
  }

  /** Switch to a seed: bump generation and dispatch the heightmap request. */
  function switchSeed(seed: number): void {
    manager.updateParams({ ...baseNoise, seed }, terrainParams);
    worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      noiseParams: { ...baseNoise, seed },
      terrainParams,
      generation: manager.getGeneration(),
    });
  }

  function sceneChunkPositions(key: string): Float32Array | null {
    const mesh = manager.getChunks().get(key);
    if (!mesh) return null;
    return Float32Array.from(mesh.geometry.getAttribute('position').array);
  }

  beforeEach(() => {
    scene = new THREE.Scene();
    worker = new ControllableWorker();
    manager = new TerrainMeshManager(scene, worker as unknown as Worker, { ...baseNoise }, terrainParams);
    worker.onmessage = (e) => manager.handleWorkerMessage(e.data);
  });

  it('switching two seeds in succession: final scene uses the last seed', () => {
    switchSeed(11);
    switchSeed(22);

    // Resolve everything; camera-driven mesh requests are enqueued as we go.
    worker.flushAll();
    manager.update(cameraAt(160, 160));
    worker.flushAll();

    const scenePos = sceneChunkPositions('2,2');
    expect(scenePos).not.toBeNull();
    const expected = referencePositions(22);
    let maxDiff = 0;
    for (let i = 0; i < expected.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(scenePos![i] - expected[i]));
    }
    expect(maxDiff).toBe(0);
  });

  it('a stale task returning late does not overwrite the new terrain', () => {
    // Start seed 11, but hold its results in the queue.
    switchSeed(11);
    // Switch to seed 22 (bumps generation); its heightmap resolves now.
    switchSeed(22);
    expect(worker.flushWhere((j) => j.seed === 22)).toBe(true);

    manager.update(cameraAt(160, 160));
    // Resolve the new-seed mesh jobs so the scene is populated with seed 22.
    while (worker.flushWhere((j) => j.seed === 22)) { /* new meshes */ }
    const beforeStale = sceneChunkPositions('2,2');
    expect(beforeStale).not.toBeNull();

    // Now the OLD seed-11 tasks finally return, out of order.
    worker.flushWhere((j) => j.seed === 11); // stale heightmap
    while (worker.flushWhere((j) => j.seed === 11)) { /* stale meshes */ }

    const afterStale = sceneChunkPositions('2,2');
    expect(afterStale).not.toBeNull();

    // The scene must still show seed 22, unchanged by the stale results.
    const expected = referencePositions(22);
    let maxDiffExpected = 0;
    let maxDiffStable = 0;
    for (let i = 0; i < expected.length; i++) {
      maxDiffExpected = Math.max(maxDiffExpected, Math.abs(afterStale![i] - expected[i]));
      maxDiffStable = Math.max(maxDiffStable, Math.abs(afterStale![i] - beforeStale![i]));
    }
    expect(maxDiffExpected).toBe(0);
    expect(maxDiffStable).toBe(0);
  });

  it('three consecutive switches: only the last seed ends up in the scene', () => {
    switchSeed(7);
    switchSeed(8);
    switchSeed(9);

    // Flush all outstanding heightmap/mesh jobs regardless of order.
    worker.flushAll();
    manager.update(cameraAt(160, 160));
    worker.flushAll();

    const scenePos = sceneChunkPositions('2,2');
    expect(scenePos).not.toBeNull();

    const expectedLast = referencePositions(9);
    let diffLast = 0;
    for (let i = 0; i < expectedLast.length; i++) {
      diffLast = Math.max(diffLast, Math.abs(scenePos![i] - expectedLast[i]));
    }
    expect(diffLast).toBe(0);

    // Sanity: it must NOT match an earlier seed.
    const expectedFirst = referencePositions(7);
    let diffFirst = 0;
    for (let i = 0; i < expectedFirst.length; i++) {
      diffFirst = Math.max(diffFirst, Math.abs(scenePos![i] - expectedFirst[i]));
    }
    expect(diffFirst).toBeGreaterThan(0);
  });
});
