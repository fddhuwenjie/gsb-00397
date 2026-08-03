import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { TerrainMeshManager } from '../src/scene/terrain-mesh';
import { generateHeightmap } from '../src/terrain/heightmap';
import { generateChunkMeshData } from '../src/terrain/chunk';
import type { NoiseParams, TerrainParams } from '../src/types/terrain';

/**
 * Exercises camera-driven chunk streaming. A synchronous fake Worker reuses the
 * real chunk generation logic (generateChunkMeshData) so MESH_READY is
 * delivered immediately — no fixed delay is used to fake "generation done".
 * Because generation is a pure function of (seed, params, chunk id, global
 * min/max), returning to a previous position regenerates identical heights.
 */
describe('Camera chunk update', () => {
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

  // Tight LOD distances keep the visible window small so boundary crossings are
  // easy to observe deterministically.
  const terrainParams: TerrainParams = {
    heightScale: 80,
    waterLevel: 0.3,
    chunkSize: 64,
    worldSize: 512,
    lodDistances: [30, 60, 90],
  };

  /** Synchronous fake worker driven by the real chunk generator. */
  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    postMessage(msg: any): void {
      if (msg.type === 'GENERATE_MESH') {
        const meshData = generateChunkMeshData(
          msg.chunkId,
          msg.lodLevel,
          msg.noiseParams,
          msg.terrainParams,
          msg.globalMin,
          msg.globalMax,
        );
        // Deliver synchronously, mirroring how App wires worker.onmessage.
        this.onmessage?.({ data: { type: 'MESH_READY', meshData } });
      }
    }
    terminate(): void {}
  }

  let scene: THREE.Scene;
  let manager: TerrainMeshManager;

  function cameraAt(x: number, z: number): THREE.Camera {
    return { position: new THREE.Vector3(x, 200, z) } as unknown as THREE.Camera;
  }

  function loadedKeys(): string[] {
    return Array.from(manager.getChunks().keys()).sort();
  }

  beforeEach(() => {
    scene = new THREE.Scene();
    const worker = new FakeWorker();
    manager = new TerrainMeshManager(
      scene,
      worker as unknown as Worker,
      noiseParams,
      terrainParams,
    );
    worker.onmessage = (e) => manager.handleWorkerMessage(e.data);

    // Prime global min/max exactly as the app does after GENERATE_HEIGHTMAP.
    const { data, min, max } = generateHeightmap(
      noiseParams,
      terrainParams.worldSize,
      terrainParams.worldSize,
    );
    manager.handleWorkerMessage({
      type: 'HEIGHTMAP_READY',
      data,
      width: terrainParams.worldSize,
      height: terrainParams.worldSize,
      min,
      max,
    });
  });

  it('crossing one chunk boundary loads new chunks and removes out-of-range ones', () => {
    // Camera centered in chunk 2 (world x ≈ 160).
    manager.update(cameraAt(160, 160));
    const before = new Set(loadedKeys());
    expect(before.size).toBeGreaterThan(0);
    // Chunk 1 is in range at x≈160 but should drop out after moving +1 chunk.
    expect(before.has('1,2')).toBe(true);

    // Move one whole chunk to the right (world x ≈ 224, chunk 3).
    manager.update(cameraAt(224, 160));
    const after = new Set(loadedKeys());

    // A newly-reachable chunk appears...
    expect(after.has('4,2')).toBe(true);
    // ...and a chunk that fell outside the retention window is removed.
    expect(after.has('1,2')).toBe(false);
    // No requests remain stuck pending (synchronous worker resolves them all).
    expect(manager.getChunks().size).toBe(after.size);
  });

  it('returning to the original position regenerates identical heights', () => {
    const key = '2,2';

    manager.update(cameraAt(160, 160));
    const first = manager.getChunks().get(key);
    expect(first).toBeDefined();
    const firstPositions = Float32Array.from(
      first!.geometry.getAttribute('position').array,
    );

    // Move far enough that chunk (2,2) is unloaded.
    manager.update(cameraAt(480, 480));
    expect(manager.getChunks().has(key)).toBe(false);

    // Return to the original position.
    manager.update(cameraAt(160, 160));
    const second = manager.getChunks().get(key);
    expect(second).toBeDefined();
    const secondPositions = Float32Array.from(
      second!.geometry.getAttribute('position').array,
    );

    expect(secondPositions.length).toBe(firstPositions.length);
    let maxDiff = 0;
    for (let i = 0; i < firstPositions.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(firstPositions[i] - secondPositions[i]));
    }
    expect(maxDiff).toBe(0);
  });

  it('continuous movement keeps the loaded set bounded with nothing stuck pending', () => {
    const path: Array<[number, number]> = [
      [96, 96],
      [160, 96],
      [224, 96],
      [288, 160],
      [352, 224],
      [288, 288],
      [224, 224],
      [160, 160],
    ];

    let maxLoaded = 0;
    for (const [x, z] of path) {
      manager.update(cameraAt(x, z));
      const size = manager.getChunks().size;
      expect(size).toBeGreaterThan(0);
      maxLoaded = Math.max(maxLoaded, size);
    }

    // Retention window is small, so the loaded set never blows up.
    expect(maxLoaded).toBeLessThanOrEqual(25);

    // Every loaded chunk is a real mesh in the scene; nothing left dangling.
    for (const mesh of manager.getChunks().values()) {
      expect(scene.children).toContain(mesh);
    }
  });
});
