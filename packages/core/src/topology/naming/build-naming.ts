/**
 * topology/naming/build-naming — build hint-only `ExecutionResult.naming` rows.
 *
 * Rows are pure geometry summaries indexed by owner Shape ordinal; identity is
 * represented by `EntityRef` + `ShapeLineage`, never by naming rows.
 */

import type { FaceNaming, EdgeNaming, PartNaming, VertexHint, VertexNaming } from './types'
import { faceRowToHint, edgeRowToHint } from './geom-hint'

/** Face source row subset used to derive a hint. */
export interface NamingFaceRow {
  readonly surfaceType?: string
  readonly normal?: readonly number[] | null
  readonly center?: readonly number[] | null
  readonly area?: number
  readonly axis?: { readonly origin?: readonly number[] | null; readonly direction?: readonly number[] | null } | null
}

/** Edge source row subset used to derive a hint. */
export interface NamingEdgeRow {
  readonly length?: number
  readonly center?: readonly number[] | null
  readonly axis?: { readonly origin?: readonly number[] | null; readonly direction?: readonly number[] | null } | null
}

/** Vertex source row subset used to derive a hint. */
export interface NamingVertexRow {
  readonly position?: readonly number[] | null
}

/** Input topology rows for building a hint-only PartNaming snapshot. */
export interface PartNamingInput {
  readonly source: 'brep' | 'primitive' | 'mesh'
  /** Face rows (array index == 0-based ordinal). */
  readonly faces: readonly NamingFaceRow[]
  /** Edge rows (array index == 0-based ordinal). */
  readonly edges: readonly NamingEdgeRow[]
  /** Vertex rows (array index == 0-based ordinal). */
  readonly vertices?: readonly NamingVertexRow[]
}

/**
 * Build hint-only naming rows for one part.
 * @param input - topology hint source rows.
 * @returns PartNaming snapshot with hint rows only.
 */
export function buildPartNaming(input: PartNamingInput): PartNaming {
  const faceNaming: FaceNaming[] = input.faces.map((row) => ({ hint: faceRowToHint(row) }))
  const edgeNaming: EdgeNaming[] = input.edges.map((row) => ({ hint: edgeRowToHint(row) }))
  const vertexNaming: VertexNaming[] = (input.vertices ?? []).map((row) => {
    const hint: VertexHint = {
      kind: 'vertex',
      ...(row.position && row.position.length >= 3
        ? { position: [row.position[0]!, row.position[1]!, row.position[2]!] }
        : {}),
    }
    return { hint }
  })
  return { source: input.source, faceNaming, edgeNaming, vertexNaming }
}
