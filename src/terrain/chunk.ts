import { generateHeightmap } from './heightmap';
import { generateMesh } from './mesh';
import { generateColors } from './coloring';
import type { ChunkId, ChunkMeshData, NoiseParams, TerrainParams } from '../types/terrain';

export function getChunkResolution(chunkSize: number, lodLevel: number): number {
  const lodScale = Math.pow(2, lodLevel);
  return Math.max(1, Math.floor(chunkSize / lodScale));
}

export function generateChunkMeshData(
  chunkId: ChunkId,
  lodLevel: number,
  noiseParams: NoiseParams,
  terrainParams: TerrainParams,
  globalMin?: number,
  globalMax?: number,
): ChunkMeshData {
  const { chunkSize, heightScale, waterLevel } = terrainParams;

  const resolution = getChunkResolution(chunkSize, lodLevel);
  const offsetX = chunkId.x * chunkSize;
  const offsetZ = chunkId.z * chunkSize;
  // Height sampling step must equal the mesh cell size so that every vertex's
  // noise coordinate matches its world position (offset + i * cellSize).
  const sampleStep = chunkSize / resolution;

  const { data: heightmap } = generateHeightmap(
    noiseParams,
    resolution + 1,
    resolution + 1,
    offsetX,
    offsetZ,
    globalMin,
    globalMax,
    sampleStep,
  );

  const mesh = generateMesh(
    heightmap,
    resolution + 1,
    resolution + 1,
    heightScale,
    chunkSize,
    offsetX,
    offsetZ,
  );

  const vertexCount = (resolution + 1) * (resolution + 1);
  const colors = generateColors(heightmap, mesh.normals, vertexCount, waterLevel);

  return {
    id: chunkId,
    lodLevel,
    positions: mesh.positions,
    normals: mesh.normals,
    colors,
    indices: mesh.indices,
  };
}
