import { generateHeightmap } from '../../src/terrain/heightmap';
import { generateMesh } from '../../src/terrain/mesh';
import { generateColors } from '../../src/terrain/coloring';
import type {
  NoiseParams,
  TerrainParams,
  WorkerMessage,
  WorkerResult,
  ChunkMeshData,
} from '../../src/types/terrain';

type MessagePredicate = (msg: WorkerMessage) => boolean;
type WorkerMessageHandler = (event: { data: WorkerResult }) => void;

interface QueuedRequest {
  msg: WorkerMessage;
}

export class ControllableWorker {
  public onmessage: WorkerMessageHandler | null = null;
  public meshRequestCount = 0;
  private queue: QueuedRequest[] = [];

  postMessage(msg: WorkerMessage): void {
    this.queue.push({ msg });
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  findIndex(predicate: MessagePredicate): number {
    return this.queue.findIndex((q) => predicate(q.msg));
  }

  hasPending(predicate: MessagePredicate): boolean {
    return this.findIndex(predicate) !== -1;
  }

  deliver(index: number): void {
    if (index < 0 || index >= this.queue.length) return;
    const [{ msg }] = this.queue.splice(index, 1);
    const result = this.compute(msg);
    if (result && this.onmessage) {
      this.onmessage({ data: result });
    }
  }

  deliverAllWhere(predicate: MessagePredicate): number {
    let delivered = 0;
    for (let i = 0; i < this.queue.length; ) {
      if (predicate(this.queue[i].msg)) {
        this.deliver(i);
        delivered++;
        i = 0;
      } else {
        i++;
      }
    }
    return delivered;
  }

  deliverAll(): number {
    return this.deliverAllWhere(() => true);
  }

  pendingTaskIds(): number[] {
    const ids = new Set<number>();
    for (const q of this.queue) {
      const m = q.msg;
      if (
        (m.type === 'GENERATE_HEIGHTMAP' || m.type === 'GENERATE_MESH') &&
        typeof m.taskId === 'number'
      ) {
        ids.add(m.taskId);
      }
    }
    return Array.from(ids).sort((a, b) => a - b);
  }

  terminate(): void {
    this.onmessage = null;
    this.queue = [];
  }

  private compute(msg: WorkerMessage): WorkerResult | null {
    switch (msg.type) {
      case 'GENERATE_HEIGHTMAP':
        return this.computeHeightmap(msg.taskId, msg.noiseParams, msg.terrainParams);
      case 'GENERATE_MESH':
        this.meshRequestCount++;
        return this.computeMesh(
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

  private computeHeightmap(
    taskId: number,
    noiseParams: NoiseParams,
    terrainParams: TerrainParams,
  ): WorkerResult {
    const size = terrainParams.worldSize;
    const { data, min, max } = generateHeightmap(noiseParams, size, size);
    return { type: 'HEIGHTMAP_READY', taskId, data, width: size, height: size, min, max };
  }

  private computeMesh(
    taskId: number,
    chunkX: number,
    chunkZ: number,
    lodLevel: number,
    noiseParams: NoiseParams,
    terrainParams: TerrainParams,
    globalMin?: number,
    globalMax?: number,
  ): WorkerResult {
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

    return { type: 'MESH_READY', taskId, meshData };
  }
}
