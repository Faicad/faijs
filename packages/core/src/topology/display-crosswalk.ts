/**
 * Display crosswalk — maps kernel display-mesh face groups back to BREP faces.
 *
 * In handle display mode the JS side never sees triangle arrays; `Shape.faceRanges` and
 * native display topology layouts are addressed by native face-group rows. This module
 * builds a derived lookup for a given `(mesh.id, mesh.generation)`:
 *
 *   native face-group row → faceHash → BREP face (`faceIndex1` + BREP face handle)
 *
 * The mapping uses the same口径 as `PartTopology.faces[].hash` / `triangleStart` /
 * `triangleCount` (`subShapeHashes(solid,'face',HASH_UPPER_BOUND)`), so hit results agree
 * between handle mode and legacy topology.
 *
 * Limitation: this is NOT a persistent `EntityRef` identity. Rows belong to one mesh
 * generation; stale hits (mesh replaced) resolve to `undefined`.
 */

import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'
import { HASH_UPPER_BOUND } from '../brep/face-evolution'
import type { KernelHandle, KernelMeshHandlePort, MeshFaceRange } from '../cad-runtime/kernel-mesh-handles'
import { DISPLAY_CROSSWALK, type Shape } from '../shape/types'

/** A display pick hit emitted by the host renderer. */
export interface DisplayFaceHit {
  mesh: { id: number; generation: number }
  /** Index into the mesh's face-group table (native faceGroups buffer row). */
  faceGroupIndex: number
}

/** One mapped face-group row → BREP face. */
export interface DisplayCrosswalkFace {
  /** Index into the port's `meshFaceRanges(mesh)` array (host faceGroupIndex). */
  faceGroupIndex: number
  /** Native face-group row index (preserves gaps when a face is not tessellated). */
  faceGroupRow: number
  faceHash: string
  /** First triangle index (triangle units). */
  triangleStart: number
  /** Triangle count. */
  triangleCount: number
  /** 1-based BREP face ordinal (`PartTopology.faces[ordinal-1]`). */
  faceIndex1: number
  /** BREP face handle (owned by the BREP solid, not retained by the crosswalk). */
  brepHandle: BrepHandle
}

/** One BREP face row (crosswalk view matching PartTopology.faces[] fields). */
export interface DisplayCrosswalkRow {
  faceIndex1: number
  faceHash: string
  triangleStart: number
  triangleCount: number
  brepHandle: BrepHandle
  /** All face-group indices mapped to this BREP face (normally one). */
  faceGroupIndices: number[]
}

/** Resolution of a display hit against the crosswalk. */
export interface DisplayFaceHitResolution {
  faceIndex1: number
  faceHash: string
  brepHandle: BrepHandle
  triangleStart: number
  triangleCount: number
  faceGroupIndex: number
}

/** Derived, per-(mesh id, generation) display crosswalk. */
export class DisplayCrosswalk {
  /** Mesh identity `(id, generation)` this crosswalk is bound to. */
  readonly meshKey: { id: number; generation: number }
  /** BREP solid handle the mesh was tessellated from. */
  readonly solid: BrepHandle
  /** Group-index-ordered entries (index === faceGroupIndex; undefined when unmapped). */
  readonly groups: ReadonlyArray<DisplayCrosswalkFace | undefined>
  /** BREP-face-ordered rows (index === faceIndex1 - 1). */
  readonly rows: ReadonlyArray<DisplayCrosswalkRow>

  private constructor(meshKey: { id: number; generation: number }, solid: BrepHandle, groups: Array<DisplayCrosswalkFace | undefined>, rows: DisplayCrosswalkRow[]) {
    this.meshKey = meshKey
    this.solid = solid
    this.groups = groups
    this.rows = rows
  }

  /**
   * Build a crosswalk from kernel face groups and BREP face hashes.
   *
   * @param port - kernel mesh handle port providing `meshFaceRanges`.
   * @param kernel - active BREP engine API (`getSubShapes` / `subShapeHashes`).
   * @param solid - BREP solid handle the mesh was tessellated from.
   * @param mesh - display mesh handle.
   * @returns crosswalk bound to `(mesh.id, mesh.generation)`.
   */
  static build(port: KernelMeshHandlePort, kernel: BrepEngineApi, solid: BrepHandle, mesh: KernelHandle): DisplayCrosswalk {
    const ranges: ReadonlyArray<MeshFaceRange> = port.meshFaceRanges(mesh)
    const faceHandles = kernel.getSubShapes(solid, 'face')
    const faceHashes = kernel.subShapeHashes(solid, 'face', HASH_UPPER_BOUND)
    const faceCount = Math.min(faceHandles.length, faceHashes.length)
    // Same-hash groups are consumed in emission order (identical to topologyExt).
    const groupsByHash = new Map<string, number[]>()
    for (let gi = 0; gi < ranges.length; gi++) {
      const h = String(ranges[gi]!.faceHash)
      const list = groupsByHash.get(h)
      if (list) list.push(gi)
      else groupsByHash.set(h, [gi])
    }
    const groupToFace = new Array<number>(ranges.length).fill(-1)
    for (let fi = 0; fi < faceCount; fi++) {
      const h = String(faceHashes[fi]!)
      const list = groupsByHash.get(h)
      if (!list || list.length === 0) continue
      groupToFace[list.shift()!] = fi
    }
    const groups: Array<DisplayCrosswalkFace | undefined> = []
    const rows: DisplayCrosswalkRow[] = []
    for (let fi = 0; fi < faceCount; fi++) {
      rows.push({
        faceIndex1: fi + 1,
        faceHash: String(faceHashes[fi]!),
        triangleStart: 0,
        triangleCount: 0,
        brepHandle: faceHandles[fi]!,
        faceGroupIndices: [],
      })
    }
    for (let gi = 0; gi < ranges.length; gi++) {
      const r = ranges[gi]!
      const fi = groupToFace[gi]!
      if (fi < 0) continue
      const row = rows[fi]!
      row.faceGroupIndices.push(gi)
      row.triangleStart = row.faceGroupIndices.length === 1 ? r.start : Math.min(row.triangleStart, r.start)
      row.triangleCount = row.triangleCount === 0 ? r.count : Math.max(row.triangleStart + row.triangleCount, r.start + r.count) - row.triangleStart
      groups[gi] = {
        faceGroupIndex: gi,
        faceGroupRow: r.faceGroupRow,
        faceHash: String(r.faceHash),
        triangleStart: r.start,
        triangleCount: r.count,
        faceIndex1: fi + 1,
        brepHandle: faceHandles[fi]!,
      }
    }
    return new DisplayCrosswalk({ id: mesh.id, generation: mesh.generation }, solid, groups, rows)
  }

  /**
   * Face hashes in BREP face order (`PartTopology.faces[].hash`口径).
   * @returns face hash strings indexed by `faceIndex1 - 1`.
   */
  faceHashes(): string[] {
    return this.rows.map((r) => r.faceHash)
  }

  /**
   * Resolve a display pick hit to a BREP face.
   * @param hit - renderer hit (`mesh` identity + `faceGroupIndex`).
   * @returns resolved face or undefined when the hit is stale/unmapped/out of range.
   */
  resolve(hit: DisplayFaceHit): DisplayFaceHitResolution | undefined {
    if (!hit || !hit.mesh) return undefined
    if (hit.mesh.id !== this.meshKey.id || hit.mesh.generation !== this.meshKey.generation) return undefined
    if (!Number.isInteger(hit.faceGroupIndex) || hit.faceGroupIndex < 0 || hit.faceGroupIndex >= this.groups.length) return undefined
    const g = this.groups[hit.faceGroupIndex]
    if (!g) return undefined
    return {
      faceIndex1: g.faceIndex1,
      faceHash: g.faceHash,
      brepHandle: g.brepHandle,
      triangleStart: g.triangleStart,
      triangleCount: g.triangleCount,
      faceGroupIndex: g.faceGroupIndex,
    }
  }
}

/**
 * Resolve a display pick hit against the crosswalk attached to `shape` (runtime
 * `getDisplayCrosswalk(shape)`). Validates that the hit's mesh is the shape's current mesh and
 * that the crosswalk belongs to the same generation.
 *
 * @param shape - shape carrying a derived display crosswalk (internal slot).
 * @param hit - display hit `{ mesh: { id, generation }, faceGroupIndex }`.
 * @returns `{ faceIndex1, faceHash, brepHandle, triangleStart, triangleCount, faceGroupIndex }`
 *          or undefined for stale hits / missing crosswalk.
 */
export function resolveDisplayFaceHit(shape: Shape, hit: DisplayFaceHit): DisplayFaceHitResolution | undefined {
  const cw = shape[DISPLAY_CROSSWALK] as DisplayCrosswalk | undefined
  if (!cw) return undefined
  const mesh = shape.mesh
  if (!mesh || mesh.id !== hit.mesh?.id || mesh.generation !== hit.mesh?.generation) return undefined
  return cw.resolve(hit)
}