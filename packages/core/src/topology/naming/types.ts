/**
 * topology/naming/types — topology hint rows exposed through `ExecutionResult.naming`.
 *
 * Naming rows are geometry summaries only. They are indexed by the owner Shape's
 * 0-based ordinal and never carry identity, history or legacy topology-key state.
 */

// ── Geometry hints ──

/**
 * Directed axis snapshot (cylinder/cone face axis or straight/circular edge axis).
 * `origin` is one point on the axis; `direction` is the unit axis direction.
 */
export interface AxisHint {
  readonly origin: [number, number, number]
  readonly direction: [number, number, number]
}

/** Face geometry hint (same source as SelectorRuntime FaceRow fields). */
export interface FaceHint {
  readonly kind: 'face'
  readonly surfaceType?: string
  readonly normal?: [number, number, number]
  readonly center?: [number, number, number]
  readonly area?: number
  /** Cylinder/revolved face axis (assembly concentric constraints). */
  readonly axis?: AxisHint
}

/** Edge geometry hint. */
export interface EdgeHint {
  readonly kind: 'edge'
  readonly length?: number
  readonly midpoint?: [number, number, number]
  /** Straight edge (start + direction) or circular edge (center + plane normal) axis. */
  readonly axis?: AxisHint
}

/** Vertex geometry hint. */
export interface VertexHint {
  readonly kind: 'vertex'
  readonly position?: [number, number, number]
}

/** Fillet/chamfer generated face hint. */
export interface DerivedFaceHint {
  readonly kind: 'derived-face'
  readonly normalA: [number, number, number]
  readonly normalB: [number, number, number]
  readonly edgeMidpoint?: [number, number, number]
}

// ── Naming rows (array index == 0-based owner ordinal) ──

/** Face naming row; no persistent identity field. */
export interface FaceNaming {
  readonly hint: FaceHint
}

/** Edge naming row; no persistent identity field. */
export interface EdgeNaming {
  readonly hint: EdgeHint
}

/** Vertex naming row; no persistent identity field. */
export interface VertexNaming {
  readonly hint: VertexHint
}

/** Per-part naming snapshot (`ExecutionResult.naming` value). */
export interface PartNaming {
  readonly source: 'brep' | 'primitive' | 'mesh'
  /** Face naming rows; array index == 0-based ordinal. */
  readonly faceNaming: ReadonlyArray<FaceNaming>
  /** Edge naming rows; array index == 0-based ordinal. */
  readonly edgeNaming: ReadonlyArray<EdgeNaming>
  /** Vertex naming rows; array index == 0-based ordinal. */
  readonly vertexNaming: ReadonlyArray<VertexNaming>
}
