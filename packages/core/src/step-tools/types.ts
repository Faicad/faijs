/** Vec3: exported step-tools API. */
export type Vec3 = [number, number, number]
/** BBox6: exported step-tools API. */
export type BBox6 = [number, number, number, number, number, number]

/** StepMetricsSummary: exported step-tools API. */
export interface StepMetricsSummary {
  volume: number
  area?: number
  bbox: BBox6
  centerOfMass: Vec3
  isValid?: boolean
  faceCount?: number
  edgeCount?: number
  vertexCount?: number
  perSolid?: StepMetricsSummary[]
}

/** StepFaceRecord: exported step-tools API. */
export interface StepFaceRecord {
  id: number
  solid: number
  localIndex: number
  surfaceType: string
  area: number
  bbox: BBox6
  normal?: Vec3
  axis?: Vec3
  axisId?: string | null
  location?: Vec3
  radius?: number
  params?: Record<string, unknown>
  edgeIds: number[]
}

/** StepEdgeRecord: exported step-tools API. */
export interface StepEdgeRecord {
  id: number
  solid: number
  localIndex: number
  curveKind: string
  length: number
  p1: Vec3
  p2: Vec3
  bbox: BBox6
  faceIds: number[]
  curve?: Record<string, unknown>
}

/** StepSolidOverview: exported step-tools API. */
export interface StepSolidOverview {
  index: number
  bbox: BBox6
  volume: number
  area: number
  com: Vec3
  isValid: boolean
  faceCount: number
  edgeCount: number
  vertexCount: number
  faceIdRange: [number, number]
  edgeIdRange: [number, number]
}

/** StepCandidateAxis: exported step-tools API. */
export interface StepCandidateAxis {
  id: string
  origin: Vec3
  direction: Vec3
  score: number
  source: string
}

/** StepOverview: exported step-tools API. */
export interface StepOverview {
  schemaVersion: 'step-overview@1'
  units: 'mm'
  source: {
    filename: string
    bytes: number
    sha256: string
    sourceUnits: string
    solidCount: number
  }
  solids: StepSolidOverview[]
  totals: { bbox: BBox6; volume: number; area: number }
  faceTypes: Array<{ type: string; count: number; area: number }>
  vocabulary: {
    planeNormals: Vec3[]
    cylinderAxes: Vec3[]
    radii: number[]
    coneHalfAnglesDeg: number[]
  }
  candidateAxes: StepCandidateAxis[]
  capabilities: {
    bandAxes: string[]
    sectionPresets: string[]
    groups: string[]
    views: string[]
  }
  warnings: string[]
}

/** StepSectionLoop: exported step-tools API. */
export interface StepSectionLoop {
  points: Vec3[]
  isHole: boolean
  area: number
}

/** StepSectionRecord: exported step-tools API. */
export interface StepSectionRecord {
  preset?: string
  plane: { point: Vec3; normal: Vec3 }
  loops: StepSectionLoop[]
}

/** StepBandRecord: exported step-tools API. */
export interface StepBandRecord {
  axis: string
  zMin: number
  zMax: number
  constantCrossSection: boolean
  area: number
  maxRelAreaDeviation: number
  segments: Array<Record<string, unknown>>
}

/** StepAnalysisPack: exported step-tools API. */
export interface StepAnalysisPack {
  schemaVersion: 'step-pack@1'
  overview: StepOverview
  faces: StepFaceRecord[]
  edges: StepEdgeRecord[]
  sections: Record<string, StepSectionRecord>
  bands: Record<string, StepBandRecord[]>
  patterns: Array<Record<string, unknown>>
  surfaceGroups: Record<string, unknown>
  warnings: string[]
}

/** VerificationStatus: exported step-tools API. */
export type VerificationStatus =
  | 'STATIC_GATE_FAILED'
  | 'CHECK_FAILED'
  | 'RUN_FAILED'
  | 'EXPORT_FAILED'
  | 'INVALID_SOLID'
  | 'DIFFERENT'
  | 'GEOMETRY_EQUIVALENT_UNVERIFIED'
  | 'EQUIVALENT'

/** StepDeviationSolidComponent: exported step-tools API. */
export interface StepDeviationSolidComponent {
  aIndex: number
  bIndex: number
  relVolumeDiff: number
  bboxMaxDiff: number
  bboxDiag: number
  bboxRatio: number
  comDist: number
  comRatio: number
}

/** StepDeviationComponents: exported step-tools API. */
export interface StepDeviationComponents {
  global: {
    relVolumeDiff: number
    bboxMaxDiff: number
    bboxDiag: number
    bboxRatio: number
    comDist: number
    comRatio: number
  }
  solids: StepDeviationSolidComponent[]
}

/** StepDeviationResult: exported step-tools API. */
export interface StepDeviationResult {
  stepDeviation: number | null
  components: StepDeviationComponents | null
  reason?: string
}

/** StepVerificationSummary: exported step-tools API. */
export interface StepVerificationSummary {
  status: VerificationStatus
  runOk: boolean
  exportOk: boolean
  allSolidsValid: boolean
  solidCountA: number
  solidCountB: number
  stepDeviation: number | null
}