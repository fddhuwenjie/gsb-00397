import * as THREE from 'three';
import type { NoiseParams, TerrainParams, ChunkMeshData } from '../types/terrain';
import { getLodLevel } from '../terrain/lod';

export interface ChunkManagerOptions {
  onChunksChange?: (chunkCount: number) => void;
}

export class TerrainMeshManager {
  private scene: THREE.Scene;
  private worker: Worker;
  private noiseParams: NoiseParams;
  private terrainParams: TerrainParams;
  private chunks: Map<string, THREE.Mesh> = new Map();
  private heightmapCache: Map<string, Float32Array> = new Map();
  private pendingRequests: Set<string> = new Set();
  private requestedLod: Map<string, number> = new Map();
  private lodDistances: [number, number, number];
  private retainDistance: number;
  private chunkLodLevels: Map<string, number> = new Map();
  private globalMin: number | null = null;
  private globalMax: number | null = null;
  private heightmapReady: boolean = false;
  private currentTaskId: number = 0;
  private hasActiveTask: boolean = false;
  private onChunksChange?: (chunkCount: number) => void;

  constructor(
    scene: THREE.Scene,
    worker: Worker,
    noiseParams: NoiseParams,
    terrainParams: TerrainParams,
    options?: ChunkManagerOptions,
  ) {
    this.scene = scene;
    this.worker = worker;
    this.noiseParams = noiseParams;
    this.terrainParams = terrainParams;
    this.lodDistances = terrainParams.lodDistances;
    this.retainDistance = terrainParams.retainDistance;
    this.onChunksChange = options?.onChunksChange;
  }

  beginGeneration(noiseParams: NoiseParams, terrainParams: TerrainParams): number {
    this.noiseParams = noiseParams;
    this.terrainParams = terrainParams;
    this.lodDistances = terrainParams.lodDistances;
    this.retainDistance = terrainParams.retainDistance;

    this.currentTaskId += 1;
    this.hasActiveTask = true;

    for (const [, mesh] of this.chunks) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.chunks.clear();
    this.chunkLodLevels.clear();
    this.pendingRequests.clear();
    this.requestedLod.clear();
    this.heightmapCache.clear();
    this.globalMin = null;
    this.globalMax = null;
    this.heightmapReady = false;

    this.worker.postMessage({
      type: 'GENERATE_HEIGHTMAP',
      noiseParams: this.noiseParams,
      terrainParams: this.terrainParams,
      taskId: this.currentTaskId,
    });

    this.notifyChunksChange();
    return this.currentTaskId;
  }

  isCurrentTask(taskId: number | undefined | null): boolean {
    if (taskId === undefined || taskId === null) {
      return !this.hasActiveTask;
    }
    return taskId === this.currentTaskId;
  }

  getCurrentTaskId(): number {
    return this.currentTaskId;
  }

  handleWorkerMessage(result: any): void {
    if (result.type === 'MESH_READY') {
      if (!this.isCurrentTask(result.taskId)) {
        return;
      }
      this.onMeshReady(result.meshData);
    } else if (result.type === 'HEIGHTMAP_READY') {
      if (!this.isCurrentTask(result.taskId)) {
        return;
      }
      this.hasActiveTask = false;
      this.heightmapCache.set('full', result.data);
      this.globalMin = result.min;
      this.globalMax = result.max;
      this.heightmapReady = true;
    }
  }

  update(cameraOrPosition: THREE.Camera | { x: number; z: number }): void {
    if (!this.heightmapReady || this.globalMin === null || this.globalMax === null) {
      return;
    }

    const camPos =
      cameraOrPosition instanceof THREE.Camera
        ? cameraOrPosition.position
        : cameraOrPosition;

    const chunkSize = this.terrainParams.chunkSize;
    const loadDistance = this.lodDistances[2];
    const retainDistance = Math.max(this.retainDistance, loadDistance);

    const loadStartX = Math.floor((camPos.x - loadDistance) / chunkSize);
    const loadEndX = Math.floor((camPos.x + loadDistance) / chunkSize);
    const loadStartZ = Math.floor((camPos.z - loadDistance) / chunkSize);
    const loadEndZ = Math.floor((camPos.z + loadDistance) / chunkSize);

    const retainStartX = Math.floor((camPos.x - retainDistance) / chunkSize);
    const retainEndX = Math.floor((camPos.x + retainDistance) / chunkSize);
    const retainStartZ = Math.floor((camPos.z - retainDistance) / chunkSize);
    const retainEndZ = Math.floor((camPos.z + retainDistance) / chunkSize);

    const retainedChunks = new Set<string>();

    for (let cx = retainStartX; cx <= retainEndX; cx++) {
      for (let cz = retainStartZ; cz <= retainEndZ; cz++) {
        retainedChunks.add(`${cx},${cz}`);
      }
    }

    for (let cx = loadStartX; cx <= loadEndX; cx++) {
      for (let cz = loadStartZ; cz <= loadEndZ; cz++) {
        const key = `${cx},${cz}`;
        const chunkCenterX = (cx + 0.5) * chunkSize;
        const chunkCenterZ = (cz + 0.5) * chunkSize;
        const dx = camPos.x - chunkCenterX;
        const dz = camPos.z - chunkCenterZ;
        const distance = Math.sqrt(dx * dx + dz * dz);

        const lodLevel = getLodLevel(distance, this.lodDistances);
        const currentLod = this.chunkLodLevels.get(key);
        const pendingLod = this.requestedLod.get(key);

        const needsRequest =
          currentLod === undefined ||
          currentLod !== lodLevel;
        const alreadyRequestedAtLod = pendingLod === lodLevel && this.pendingRequests.has(key);

        if (needsRequest && !alreadyRequestedAtLod) {
          this.requestChunk(cx, cz, lodLevel);
        }
      }
    }

    let removedAny = false;
    for (const [key, mesh] of this.chunks) {
      if (!retainedChunks.has(key)) {
        this.scene.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
        this.chunks.delete(key);
        this.chunkLodLevels.delete(key);
        this.requestedLod.delete(key);
        this.pendingRequests.delete(key);
        removedAny = true;
      }
    }

    if (removedAny) {
      this.notifyChunksChange();
    }
  }

  requestChunk(chunkX: number, chunkZ: number, lodLevel: number): void {
    const key = `${chunkX},${chunkZ}`;
    if (this.globalMin === null || this.globalMax === null) return;

    this.worker.postMessage({
      type: 'GENERATE_MESH',
      taskId: this.currentTaskId,
      chunkId: { x: chunkX, z: chunkZ },
      lodLevel,
      noiseParams: this.noiseParams,
      terrainParams: this.terrainParams,
      globalMin: this.globalMin,
      globalMax: this.globalMax,
    });

    this.pendingRequests.add(key);
    this.requestedLod.set(key, lodLevel);
  }

  onMeshReady(data: ChunkMeshData): void {
    const key = `${data.id.x},${data.id.z}`;

    if (!this.pendingRequests.has(key)) {
      return;
    }
    if (this.requestedLod.get(key) !== data.lodLevel) {
      return;
    }

    this.pendingRequests.delete(key);
    this.requestedLod.delete(key);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));

    const material = new THREE.MeshStandardMaterial({ vertexColors: true });

    const existingMesh = this.chunks.get(key);
    if (existingMesh) {
      existingMesh.geometry.dispose();
      (existingMesh.material as THREE.Material).dispose();
      this.scene.remove(existingMesh);
    }

    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    this.scene.add(mesh);

    this.chunks.set(key, mesh);
    this.chunkLodLevels.set(key, data.lodLevel);
    this.notifyChunksChange();
  }

  private notifyChunksChange(): void {
    if (this.onChunksChange) {
      this.onChunksChange(this.chunks.size);
    }
  }

  updateParams(noiseParams: NoiseParams, terrainParams: TerrainParams): void {
    this.noiseParams = noiseParams;
    this.terrainParams = terrainParams;
    this.lodDistances = terrainParams.lodDistances;
    this.retainDistance = terrainParams.retainDistance;
    this.heightmapReady = false;
    this.globalMin = null;
    this.globalMax = null;

    for (const [, mesh] of this.chunks) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.chunks.clear();
    this.chunkLodLevels.clear();
    this.pendingRequests.clear();
    this.requestedLod.clear();
    this.heightmapCache.clear();
    this.notifyChunksChange();
  }

  getHeightmap(): Float32Array | null {
    return this.heightmapCache.get('full') ?? null;
  }

  setHeightmap(data: Float32Array, min: number, max: number): void {
    this.heightmapCache.set('full', data);
    this.globalMin = min;
    this.globalMax = max;
    this.heightmapReady = true;

    for (const [, mesh] of this.chunks) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.chunks.clear();
    this.chunkLodLevels.clear();
    this.pendingRequests.clear();
    this.requestedLod.clear();
    this.notifyChunksChange();
  }

  getChunks(): Map<string, THREE.Mesh> {
    return this.chunks;
  }

  getChunkLodLevels(): Map<string, number> {
    return this.chunkLodLevels;
  }

  getChunkSize(): number {
    return this.terrainParams.chunkSize;
  }

  getTriangleCount(): number {
    let count = 0;
    for (const mesh of this.chunks.values()) {
      count += mesh.geometry.index ? mesh.geometry.index.count / 3 : 0;
    }
    return Math.floor(count);
  }

  combineChunkGeometry(): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null {
    const chunks = Array.from(this.chunks.entries());
    if (chunks.length === 0) return null;

    let totalVertices = 0;
    let totalIndices = 0;
    const chunkData: Array<{ pos: Float32Array; norm: Float32Array; idx: Uint32Array }> = [];

    for (const [, mesh] of chunks) {
      const pos = mesh.geometry.getAttribute('position').array as Float32Array;
      const norm = mesh.geometry.getAttribute('normal').array as Float32Array;
      const idx = mesh.geometry.index ? mesh.geometry.index.array as Uint32Array : new Uint32Array(0);

      chunkData.push({ pos, norm, idx });
      totalVertices += pos.length / 3;
      totalIndices += idx.length;
    }

    const positions = new Float32Array(totalVertices * 3);
    const normals = new Float32Array(totalVertices * 3);
    const indices = new Uint32Array(totalIndices);

    let vertexOffset = 0;
    let indexOffset = 0;

    for (const data of chunkData) {
      const vertexCount = data.pos.length / 3;
      positions.set(data.pos, vertexOffset * 3);
      normals.set(data.norm, vertexOffset * 3);

      for (let i = 0; i < data.idx.length; i++) {
        indices[indexOffset + i] = data.idx[i] + vertexOffset;
      }

      vertexOffset += vertexCount;
      indexOffset += data.idx.length;
    }

    return { positions, normals, indices };
  }

  dispose(): void {
    for (const [, mesh] of this.chunks) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.chunks.clear();
    this.chunkLodLevels.clear();
    this.pendingRequests.clear();
    this.requestedLod.clear();
    this.heightmapCache.clear();
    this.notifyChunksChange();
  }
}
