import { generateHeightmap } from './heightmap';
import { generateMesh } from './mesh';
import { generateColors } from './coloring';
import type {
  NoiseParams,
  TerrainParams,
  ChunkId,
  ChunkMeshData,
} from '../types/terrain';

/**
 * Generates the mesh data for a single terrain chunk.
 *
 * Unifies the world origin, the noise sampling coordinate, and the mesh cell
 * size so that any two chunks (regardless of horizontal/vertical adjacency)
 * sharing an edge sample the exact same world positions and therefore the
 * exact same heights. This removes both the LOD-independent misalignment and
 * the shared-edge cracks.
 *
 * The chunk always spans `chunkSize` world units. At LOD level `l` the grid
 * has `chunkSize / 2^l` cells, so each cell covers `sampleStep` world units.
 * The noise is sampled at `worldOrigin + gridIndex * sampleStep`, which is
 * identical to the vertex world coordinate produced by `generateMesh`.
 */
export function generateChunkMeshData(
  chunkId: ChunkId,
  lodLevel: number,
  noiseParams: NoiseParams,
  terrainParams: TerrainParams,
  globalMin: number | undefined,
  globalMax: number | undefined,
  onProgress?: (percent: number) => void,
): ChunkMeshData {
  const { chunkSize, heightScale, waterLevel } = terrainParams;

  const lodScale = Math.pow(2, lodLevel);
  const segments = Math.max(1, Math.floor(chunkSize / lodScale));
  const grid = segments + 1;

  // World origin of this chunk (shared with neighbours on the seam).
  const offsetX = chunkId.x * chunkSize;
  const offsetZ = chunkId.z * chunkSize;

  // World units per grid cell — used identically for noise sampling and mesh
  // vertex placement so the two coordinate systems stay unified.
  const sampleStep = chunkSize / segments;

  onProgress?.(20);
  const { data: heightmap } = generateHeightmap(
    noiseParams,
    grid,
    grid,
    offsetX,
    offsetZ,
    globalMin,
    globalMax,
    sampleStep,
  );

  onProgress?.(50);
  const mesh = generateMesh(
    heightmap,
    grid,
    grid,
    heightScale,
    chunkSize,
    offsetX,
    offsetZ,
  );

  onProgress?.(75);
  const vertexCount = grid * grid;
  const colors = generateColors(heightmap, mesh.normals, vertexCount, waterLevel);

  onProgress?.(100);
  return {
    id: chunkId,
    lodLevel,
    positions: mesh.positions,
    normals: mesh.normals,
    colors,
    indices: mesh.indices,
  };
}
