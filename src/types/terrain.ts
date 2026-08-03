export interface NoiseParams {
  seed: number;
  amplitude: number;
  frequency: number;
  octaves: number;
  lacunarity: number;
  persistence: number;
  noiseType: 'perlin' | 'simplex';
  fractalType: 'fbm' | 'ridged';
}

export interface ErosionParams {
  droplets: number;
  erosionRate: number;
  depositionRate: number;
  lifetime: number;
}

export interface TerrainParams {
  heightScale: number;
  waterLevel: number;
  chunkSize: number;
  worldSize: number;
  lodDistances: [number, number, number];
  retainDistance: number;
}

export interface ChunkId {
  x: number;
  z: number;
}

export interface ChunkMeshData {
  id: ChunkId;
  lodLevel: number;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
}

export type WorkerMessageType = 'GENERATE_HEIGHTMAP' | 'GENERATE_MESH' | 'EXPORT_HEIGHTMAP' | 'RUN_EROSION';

export interface WorkerGenerateHeightmap {
  type: 'GENERATE_HEIGHTMAP';
  noiseParams: NoiseParams;
  terrainParams: TerrainParams;
  taskId?: number;
}

export interface WorkerGenerateMesh {
  type: 'GENERATE_MESH';
  taskId?: number;
  chunkId: ChunkId;
  lodLevel: number;
  noiseParams: NoiseParams;
  terrainParams: TerrainParams;
  globalMin?: number;
  globalMax?: number;
}

export interface WorkerExportHeightmap {
  type: 'EXPORT_HEIGHTMAP';
  noiseParams: NoiseParams;
  terrainParams: TerrainParams;
  width: number;
  height: number;
}

export interface WorkerRunErosion {
  type: 'RUN_EROSION';
  heightmap: Float32Array;
  width: number;
  height: number;
  erosionParams: ErosionParams;
}

export type WorkerMessage = WorkerGenerateHeightmap | WorkerGenerateMesh | WorkerExportHeightmap | WorkerRunErosion;

export interface WorkerHeightmapResult {
  type: 'HEIGHTMAP_READY';
  data: Float32Array;
  width: number;
  height: number;
  min: number;
  max: number;
  taskId?: number;
}

export interface WorkerMeshResult {
  type: 'MESH_READY';
  meshData: ChunkMeshData;
  taskId?: number;
}

export interface WorkerProgressResult {
  type: 'PROGRESS';
  percent: number;
  taskId?: number;
}

export interface WorkerErosionResult {
  type: 'EROSION_READY';
  data: Float32Array;
  width: number;
  height: number;
}

export type WorkerResult = WorkerHeightmapResult | WorkerMeshResult | WorkerProgressResult | WorkerErosionResult;
