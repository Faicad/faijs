/**
 * Topology evolution snapshot data types (public, JSON-safe).
 *
 * These types describe the shape-level and sub-shape-level history captured
 * after an op finishes. Public query surfaces (`cad.evolution`) re-export them
 * from `topology/evolution-query.ts` and `api/evolution.ts`.
 */

import type { FaceTopoRef, EdgeTopoRef, VertexTopoRef } from './naming/types'

/**
 * Hash-keyed face evolution: input face hash → output face hashes.
 * `deleted` holds input face hashes that no longer exist in the result.
 */
export interface HashEvolution {
  /** Input face hash → output face hash list (1→N when split). */
  readonly modified: ReadonlyMap<number, readonly number[]>
  /** Input face hashes that no longer exist in the result. */
  readonly deleted: ReadonlySet<number>
}

/** Sub-shape kind used by indexed evolution targets. */
export type SubShapeKind = 'face' | 'edge' | 'vertex'

/** Result-side sub-shape reference: ordinal/type always present, TopoRef optional. */
export interface SubShapeTarget {
  /** Target kind from the native TopAbs kind (4→face, 6→edge, 7→vertex). */
  kind: SubShapeKind
  /** 0-based ordinal among the result's sub-shapes of this kind. */
  outputOrdinal: number
  /** Kernel hash with the same subShapeHashes bound, for handle-free comparison. */
  hash?: number
  /** Public TopoRef when one can be constructed. */
  ref?: FaceTopoRef | EdgeTopoRef | VertexTopoRef
}

/** Input-side sub-shape reference: inputIndex + kind + inputOrdinal identifies it. */
export interface SubShapeSource {
  /** Index into the op's top-level geometry inputs (0=A, 1=B, …). */
  inputIndex: number
  /** Source sub-shape kind (edges for edgeGenerated sources). */
  kind: 'face' | 'edge'
  /** 0-based ordinal among this input shape's sub-shapes of this kind. */
  inputOrdinal: number
  /** Kernel hash of the source sub-shape when available. */
  hash?: number
  /** Public TopoRef when one can be constructed. */
  ref?: FaceTopoRef | EdgeTopoRef | VertexTopoRef
}

/** One sub-shape evolution item (source → targets). */
export interface SubShapeEvolutionItem {
  input: SubShapeSource
  relation: 'modified' | 'generated' | 'deleted' | 'unchanged'
  /** Empty for deleted items. `generated` from an edge may include face sides. */
  targets: SubShapeTarget[]
}

/** Edge-level view consumed by CadQuery History.generated(edges) etc. */
export interface EdgeSubShapeEvolution {
  generated: SubShapeEvolutionItem[]
  modified: SubShapeEvolutionItem[]
  deleted: SubShapeEvolutionItem[]
  unchanged: SubShapeEvolutionItem[]
}

/** Sweep start/end cap face ordinals (0-based result face positions). */
export interface CapsEvolution {
  first: number[]
  last: number[]
}

/**
 * Faces swept jointly from a spine edge and a profile edge (`spineGenerated`).
 * Positions are local 0-based ordinals: `spineEdgePos` in the spine shape,
 * `profileEdgePos` in the profile shape, `facePositions` in the result.
 */
export interface SpineGeneratedFaces {
  spineEdgePos: number
  profileEdgePos: number
  facePositions: number[]
}

/**
 * Structured evolution source attached by an op implementation via fromBrep
 * (`holder.evolutionSource`). The snapshot builder prefers it over the legacy
 * ordinal `faceEvolution` map.
 */
export interface EvolutionSource {
  /** Hash-keyed face evolution (single/multi-input). */
  hash?: HashEvolution
  /** Edge-level evolution view decoded from native history. */
  edges?: EdgeSubShapeEvolution
  /** Sweep cap face positions. */
  caps?: CapsEvolution
  /** Faces generated jointly by a spine edge and a profile edge. */
  spineFaces?: SpineGeneratedFaces[]
}

/** One face-level evolution relation record. */
export interface EvolutionRecord {
  relation: 'modified' | 'generated' | 'deleted' | 'unchanged'
  /** Parent side faces (empty for generated without a known parent). */
  from: EvolutionRef[]
  /** Result faces inside this shape (empty for deleted). */
  to: FaceTopoRef[]
  /** Source role name when coverage is role-based (e.g. `wall:3`). */
  fromRole?: string
  /** Index of the input Shape (in the op's inputs) that owns the parent face. */
  inputIndex?: number
  /** 0-based face ordinal of the parent face inside that input Shape. */
  inputOrdinal?: number
}

/** TopoRef subset used as evolution endpoint (faces; edges/vertices reserved). */
export type EvolutionRef = FaceTopoRef | EdgeTopoRef | VertexTopoRef

/** Public shape-evolution report returned by `cad.evolution(shape)`. */
export interface ShapeEvolution {
  /** Op name that produced this shape (`subtract` / `fillet` / `extrude` …), or null. */
  op: string | null
  /** Coverage: exact = kernel history face map; roles = role table only; none = no record. */
  coverage: 'exact' | 'roles' | 'none'
  records: EvolutionRecord[]
  /** Result faces with no predecessor record. */
  unattributed: FaceTopoRef[]
  /** Derived views grouped by relation (CadQuery History intuition). */
  generated: EvolutionRecord[]
  modified: EvolutionRecord[]
  deleted: EvolutionRecord[]
  unchanged: EvolutionRecord[]
  /** Edge-level evolution; omitted when the native edge history had no data. */
  edges?: EdgeSubShapeEvolution
  /** Sweep start/end cap face positions; omitted when absent. */
  caps?: CapsEvolution
  /** Faces generated jointly by a spine edge and a profile edge; omitted when absent. */
  spineFaces?: SpineGeneratedFaces[]
}