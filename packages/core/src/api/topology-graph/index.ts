/**
 * K-01: read-only topology graph assembled purely from occt-wasm thin primitives.
 *
 * @platform occt — 本文件调用 occt-wasm 原生拓扑原语。
 */

import type { CurveData, OcctKernel, ShapeHandle, ShapeOrientation, SurfaceData } from 'occt-wasm'
import type { Shape, Vec3 } from '../../shape/types'
import { brepOf } from '../../shape'
import { getOcctKernel, toOcctShapeHandle } from '../../occt-kernel/occtKernel'
import { assertKernelFor } from '../internal/l3-bridge'
import { faijsError } from '../faijs-error'
import type { EdgePcurve } from '../measure-query/index'
import { collectNativePCurves } from '../measure-query/native-pcurves'
import { bsplineDomainOf } from '../measure-query/bspline-domain'
import {
  computeExtentsForHandles, normalizeExtentsDir, rotationMatrix12ForDir,
  type SubShapeExtentItem,
} from '../subshape-extents'

/** Options for `topologyGraph`. */
export interface TopologyGraphOptions {
  /** Attach `curveKind` and `CurveData` to `edges[i]`. Default false; `curveKind` is always emitted. */
  withCurveParams?: boolean
  /** Attach `surfaceType`, `nativeUvBounds`, `bsplineUvDomain` and `SurfaceData`. */
  withSurfaceParams?: boolean
  /** Attach native pcurves (`curveOnSurfaceData`). Default false. */
  withPcurves?: boolean
  /** Attach directional extents (same direction convention as `subShapeExtents`). */
  extents?: { dir: Vec3 }
}

/** One ordered edge use inside a face wire. */
export interface TopologyEdgeUse {
  wireIndex: number
  orderInWire: number
  edgeIndex: number
  orientation: 1 | -1
  orientationCode: 'forward' | 'reversed' | 'internal' | 'external'
  isSeam: boolean
  degenerated: boolean
}

/** One face boundary wire occurrence. */
export interface TopologyWireRecord {
  wireIndex: number
  faceIndex: number
  isOuter: boolean
  closed: boolean
  edgeUses: TopologyEdgeUse[]
}

/** Face record with UV bounds and ownership. */
export interface TopologyFaceRecord {
  faceIndex: number
  surfaceType: string
  nativeUvBounds: { uMin: number; uMax: number; vMin: number; vMax: number }
  bsplineUvDomain: { uMin: number; uMax: number; vMin: number; vMax: number } | null
  shellIndex: number | null
  solidIndex: number | null
  wireIndices: number[]
  outerWireIndex: number | null
  surface?: SurfaceData
  extents?: SubShapeExtentItem
}

/** Global edge record. */
export interface TopologyEdgeRecord {
  edgeIndex: number
  curveKind: string
  faceIndices: number[]
  wireIndices: number[]
  curve?: CurveData
  extents?: SubShapeExtentItem
}

/** Vertex record. */
export interface TopologyVertexRecord {
  vertexIndex: number
  position: Vec3
  faceIndices: number[]
  edgeIndices: number[]
  extents?: SubShapeExtentItem
}

/** Solid record. */
export interface TopologySolidRecord {
  solidIndex: number
  shellIndices: number[]
  faceIndices: number[]
}

/** Shell record. */
export interface TopologyShellRecord {
  shellIndex: number
  kind: 'closed' | 'open'
  solidIndex: number | null
  faceIndices: number[]
}

/** Edge adjacency record. */
export interface TopologyAdjacencyRecord {
  edgeIndex: number
  faceIndices: number[]
}

/** Native pcurve item with its global edge index. */
export interface TopologyFacePcurvesItem extends EdgePcurve {
  globalEdgeIndex: number
}

/** Per-face native pcurve set. */
export interface TopologyFacePcurves {
  faceIndex: number
  items: TopologyFacePcurvesItem[]
}

/** Complete topology graph result. */
export interface TopologyGraph {
  schemaVersion: 1
  counts: { solids: number; shells: number; faces: number; wires: number; edges: number; vertices: number }
  solids: TopologySolidRecord[]
  shells: TopologyShellRecord[]
  faces: TopologyFaceRecord[]
  wires: TopologyWireRecord[]
  edges: TopologyEdgeRecord[]
  vertices: TopologyVertexRecord[]
  adjacency: TopologyAdjacencyRecord[]
  facePcurves?: TopologyFacePcurves[]
  diagnostics: { codes: string[]; notes: string[] }
}

function internalError(detail: string, details?: Record<string, unknown>): never {
  throw faijsError('E_TOPOLOGY_GRAPH_INTERNAL', detail, {
    hint: 'The kernel topology data was internally inconsistent.',
    ...(details ? { details } : {}),
  })
}

function transposeAncestors(count: number, anc: { offsets: Int32Array; values: Int32Array }): number[][] {
  const out: number[][] = Array.from({ length: count }, () => [])
  for (let i = 0; i < count; i++) {
    const start = anc.offsets[i] ?? 0
    const end = anc.offsets[i + 1] ?? start
    const list: number[] = []
    for (let k = start; k < end; k++) list.push(anc.values[k]!)
    out[i] = list
  }
  return out
}

/**
 * Build a topology graph from an existing kernel root handle.
 *
 * Does not validate the engine or acquire/release `root`; callers own the root
 * handle across this call.
 *
 * @param raw - Active OCCT kernel facade.
 * @param root - Root shape handle.
 * @param options - Graph options.
 * @returns Topology graph data (no handles).
 */
export function topologyGraphFromHandle(
  raw: OcctKernel,
  root: ShapeHandle,
  options: TopologyGraphOptions = {},
): TopologyGraph {
  if (options === null || typeof options !== 'object') {
    throw faijsError('E_TOPOLOGY_GRAPH_BAD_OPTIONS', 'options must be an object', {
      hint: 'Pass an options object or omit it to use defaults.' })
  }
  const allowed = new Set(['withCurveParams', 'withSurfaceParams', 'withPcurves', 'extents'])
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) {
      throw faijsError('E_TOPOLOGY_GRAPH_BAD_OPTIONS', `unknown topologyGraph option ${JSON.stringify(key)}`, {
        hint: 'Supported options: withCurveParams, withSurfaceParams, withPcurves, extents.',
      })
    }
  }
  for (const key of ['withCurveParams', 'withSurfaceParams', 'withPcurves'] as const) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') {
      throw faijsError('E_TOPOLOGY_GRAPH_BAD_OPTIONS', `${key} must be a boolean`, {
        hint: 'Set withCurveParams, withSurfaceParams and withPcurves to true or false.' })
    }
  }
  let dir: Vec3 | null = null
  if (options.extents !== undefined) {
    if (options.extents === null || typeof options.extents !== 'object' || Array.isArray(options.extents)) {
      throw faijsError('E_TOPOLOGY_GRAPH_BAD_OPTIONS', 'extents must be an object with a dir field', {
        hint: 'Pass extents as { dir: [x, y, z] }.' })
    }
    dir = normalizeExtentsDir(options.extents.dir)
  }

  const codes = new Set<string>()
  const notes: string[] = []
  const mark = raw.checkpoint()
  try {
    const solidsH = raw.getSubShapes(root, 'solid')
    const shellsH = raw.getSubShapes(root, 'shell')
    const facesH = raw.getSubShapes(root, 'face')
    const edgesH = raw.getSubShapes(root, 'edge')
    const verticesH = raw.getSubShapes(root, 'vertex')
    if (solidsH.length + shellsH.length + facesH.length + edgesH.length + verticesH.length === 0) {
      codes.add('TOPOLOGY_GRAPH_EMPTY')
    }

    const faceShells = transposeAncestors(facesH.length, raw.ancestorsIndexed(root, 'face', 'shell'))
    const faceSolids = transposeAncestors(facesH.length, raw.ancestorsIndexed(root, 'face', 'solid'))
    const shellSolids = transposeAncestors(shellsH.length, raw.ancestorsIndexed(root, 'shell', 'solid'))
    const edgeAncestorFaces = transposeAncestors(edgesH.length, raw.ancestorsIndexed(root, 'edge', 'face'))
    const vertexAncestorFaces = transposeAncestors(verticesH.length, raw.ancestorsIndexed(root, 'vertex', 'face'))
    const vertexAncestorEdges = transposeAncestors(verticesH.length, raw.ancestorsIndexed(root, 'vertex', 'edge'))

    const degE: boolean[] = edgesH.map((eh) => raw.isDegenerate(eh))

    const wires: TopologyWireRecord[] = []
    const wireFace: number[] = []
    const wireClosed: boolean[] = []
    const faceWireIndices: number[][] = facesH.map(() => [])
    const faceOuterWireIndex: (number | null)[] = facesH.map(() => null)
    const faceDirectWireIndices: number[][] = facesH.map(() => [])
    const faceSurfaceTypes: string[] = []
    const faceSurfaceData: (SurfaceData | undefined)[] = []
    const faceUvBounds: { uMin: number; uMax: number; vMin: number; vMax: number }[] = []
    const edgeWireSets: Set<number>[] = edgesH.map(() => new Set<number>())
    const edgeFaceSets: Set<number>[] = edgesH.map(() => new Set<number>())
    const faceEdgeSets: Set<number>[] = facesH.map(() => new Set<number>())

    for (let f = 0; f < facesH.length; f++) {
      const faceH = facesH[f]!
      let st = String(raw.surfaceType(faceH))
      const ub = raw.uvBounds(faceH)
      faceUvBounds.push({ uMin: ub.uMin, uMax: ub.uMax, vMin: ub.vMin, vMax: ub.vMax })
      let sd: SurfaceData | undefined
      if (options.withSurfaceParams === true || st.toLowerCase() === 'bspline') {
        sd = raw.surfaceData(faceH)
        if (options.withSurfaceParams === true) st = String(sd.kind)
      }
      faceSurfaceTypes.push(st)
      faceSurfaceData.push(sd)

      const wireHs = raw.getSubShapes(faceH, 'wire')
      let outerH: ShapeHandle | null = null
      try {
        outerH = raw.outerWire(faceH)
      } catch {
        outerH = null
        codes.add('TOPOLOGY_GRAPH_NO_OUTER_WIRE')
        notes.push(`face ${f}: outerWire failed`)
      }
      if (wireHs.length === 0) {
        codes.add('TOPOLOGY_GRAPH_NO_OUTER_WIRE')
        notes.push(`face ${f}: no direct wires`)
      }
      const tempUseInfos: Array<{ wireIndex: number; orderInWire: number; edgeIndex: number; orientation: 1 | -1; orientationCode: TopologyEdgeUse['orientationCode']; degenerated: boolean }> = []
      const faceUseCount = new Map<number, number>()
      for (let w = 0; w < wireHs.length; w++) {
        const wireH = wireHs[w]!
        const wireIndex = wires.length
        faceDirectWireIndices[f]!.push(wireIndex)
        wireFace.push(f)
        let closed = false
        try {
          closed = raw.curveIsClosed(wireH)
        } catch {
          closed = false
        }
        wireClosed.push(closed)
        let useHs: ShapeHandle[]
        try {
          useHs = raw.wireEdgesOnFace(wireH, faceH)
        } catch (err) {
          const kernelMessage = err instanceof Error ? err.message : String(err)
          internalError(`face ${f} wire ${w}: ${kernelMessage}`, { kernelMessage, faceIndex: f, wireIndex: wireIndex })
        }
        const unique = raw.getSubShapes(wireH, 'edge')
        const pos = raw.subShapesIndexed(root, wireH, 'edge')
        if (pos.length !== unique.length) {
          internalError(`face ${f} wire ${w}: indexed edge count mismatch`, { faceIndex: f, wireIndex: wireIndex })
        }
        const uses: TopologyEdgeUse[] = []
        for (let o = 0; o < useHs.length; o++) {
          const useH = useHs[o]!
          let localIdx = -1
          for (let j = 0; j < unique.length; j++) {
            if (raw.isSame(useH, unique[j]!)) { localIdx = j; break }
          }
          if (localIdx < 0) {
            internalError(`face ${f} wire ${w}: edge use ${o} not found in wire edges`, { faceIndex: f, wireIndex: wireIndex, orderInWire: o })
          }
          const edgeIndex = pos[localIdx]!
          if (edgeIndex < 0 || edgeIndex >= edgesH.length) {
            internalError(`face ${f} wire ${w}: edge ordinal ${edgeIndex} out of range`, { faceIndex: f, wireIndex: wireIndex, orderInWire: o })
          }
          const oc = raw.shapeOrientation(useH) as ShapeOrientation
          const orientationCode = oc as TopologyEdgeUse['orientationCode']
          const orientation: 1 | -1 = orientationCode === 'forward' ? 1 : -1
          const degenerated = degE[edgeIndex]!
          uses.push({
            wireIndex, orderInWire: o, edgeIndex, orientation, orientationCode,
            isSeam: false, degenerated,
          })
          tempUseInfos.push({ wireIndex, orderInWire: o, edgeIndex, orientation, orientationCode, degenerated })
          if (!degenerated) faceUseCount.set(edgeIndex, (faceUseCount.get(edgeIndex) ?? 0) + 1)
          edgeFaceSets[edgeIndex]!.add(f)
          edgeWireSets[edgeIndex]!.add(wireIndex)
          faceEdgeSets[f]!.add(edgeIndex)
        }
        const isOuter = outerH !== null && raw.isSame(wireH, outerH)
        if (isOuter && faceOuterWireIndex[f] === null) faceOuterWireIndex[f] = wireIndex
        wires.push({ wireIndex, faceIndex: f, isOuter, closed, edgeUses: uses })
        faceWireIndices[f]!.push(wireIndex)
      }
      for (const ti of tempUseInfos) {
        if (ti.degenerated) continue
        if ((faceUseCount.get(ti.edgeIndex) ?? 0) > 1) {
          const rec = wires.find((wr) => wr.wireIndex === ti.wireIndex)!
          const u = rec.edgeUses[ti.orderInWire]!
          u.isSeam = true
        }
      }
      // ancestorsIndexed may include INTERNAL/EXTERNAL edge associations not present in edgeUses.
      for (let e = 0; e < edgesH.length; e++) {
        if (!edgeAncestorFaces[e]!.includes(f)) continue
        if (edgeFaceSets[e]!.has(f)) continue
        const oc = raw.shapeOrientation(edgesH[e]!)
        if (oc === 'forward' || oc === 'reversed') {
          edgeFaceSets[e]!.add(f)
          codes.add('TOPOLOGY_GRAPH_SKIPPED_NONMANIFOLD_EDGE')
          notes.push(`edge ${e}: face ${f} present in ancestorsIndexed but not in wire edgeUses`)
        }
      }
      if (outerH !== null) {
        try { raw.release(outerH) } catch { /* best-effort */ }
      }
    }

    // Edges
    const edges: TopologyEdgeRecord[] = []
    for (let e = 0; e < edgesH.length; e++) {
      const eh = edgesH[e]!
      let curve: CurveData | undefined
      let curveKind: string
      if (degE[e]) {
        curveKind = 'degenerated'
      } else if (options.withCurveParams === true) {
        curve = raw.curveData(eh)
        curveKind = String(curve.kind)
      } else {
        curveKind = String(raw.curveType(eh))
      }
      edges.push({
        edgeIndex: e,
        curveKind,
        faceIndices: [...edgeFaceSets[e]!].sort((a, b) => a - b),
        wireIndices: [...edgeWireSets[e]!].sort((a, b) => a - b),
        ...(curve !== undefined ? { curve } : {}),
      })
    }

    // Vertices
    const vertices: TopologyVertexRecord[] = []
    for (let v = 0; v < verticesH.length; v++) {
      const vp = raw.vertexPosition(verticesH[v]!)
      const position: Vec3 = [vp.x === 0 ? 0 : vp.x, vp.y === 0 ? 0 : vp.y, vp.z === 0 ? 0 : vp.z]
      vertices.push({
        vertexIndex: v,
        position,
        faceIndices: [...vertexAncestorFaces[v]!].sort((a, b) => a - b),
        edgeIndices: [...vertexAncestorEdges[v]!].sort((a, b) => a - b),
      })
    }

    // Faces
    const faces: TopologyFaceRecord[] = facesH.map((_, f) => {
      const st = faceSurfaceTypes[f]!
      let bsplineUvDomain: TopologyFaceRecord['bsplineUvDomain'] = null
      const sd = faceSurfaceData[f]
      if (sd !== undefined && String(sd.kind).toLowerCase() === 'bspline' && 'bspline' in sd && sd.bspline !== undefined) {
        bsplineUvDomain = bsplineDomainOf(sd.bspline) ?? null
      }
      return {
        faceIndex: f,
        surfaceType: st,
        nativeUvBounds: faceUvBounds[f]!,
        bsplineUvDomain,
        shellIndex: faceShells[f]![0] ?? null,
        solidIndex: faceSolids[f]![0] ?? null,
        wireIndices: faceWireIndices[f]!,
        outerWireIndex: faceOuterWireIndex[f]!,
        ...(options.withSurfaceParams === true && sd !== undefined ? { surface: sd } : {}),
      }
    })

    // Shells / solids
    const shells: TopologyShellRecord[] = shellsH.map((_, s) => {
      const sFaces: number[] = []
      for (let f = 0; f < facesH.length; f++) if (faceShells[f]!.includes(s)) sFaces.push(f)
      const edgeCounts = new Map<number, number>()
      let allClosed = sFaces.length > 0
      for (const f of sFaces) {
        for (const wi of faceDirectWireIndices[f]!) {
          if (!wireClosed[wi]) allClosed = false
        }
        for (const wi of faceDirectWireIndices[f]!) {
          for (const u of wires[wi]!.edgeUses) {
            if (u.degenerated) continue
            edgeCounts.set(u.edgeIndex, (edgeCounts.get(u.edgeIndex) ?? 0) + 1)
          }
        }
      }
      let closed = allClosed
      if (closed) {
        for (const cnt of edgeCounts.values()) {
          if (cnt < 2 || cnt % 2 !== 0) { closed = false; break }
        }
      }
      return {
        shellIndex: s,
        kind: closed ? 'closed' : 'open',
        solidIndex: shellSolids[s]![0] ?? null,
        faceIndices: sFaces,
      }
    })
    const solids: TopologySolidRecord[] = solidsH.map((_, s) => {
      const sShells: number[] = []
      for (let i = 0; i < shellsH.length; i++) if (shellSolids[i]!.includes(s)) sShells.push(i)
      const sFaces: number[] = []
      for (let f = 0; f < facesH.length; f++) if (faceSolids[f]!.includes(s)) sFaces.push(f)
      return { solidIndex: s, shellIndices: sShells, faceIndices: sFaces }
    })

    const adjacency: TopologyAdjacencyRecord[] = edges.map((e) => ({
      edgeIndex: e.edgeIndex,
      faceIndices: e.faceIndices,
    }))

    let facePcurves: TopologyFacePcurves[] | undefined
    if (options.withPcurves === true) {
      const collected = collectNativePCurves(raw, root, facesH)
      facePcurves = collected.map((set, f) => {
        const posFace = raw.subShapesIndexed(root, facesH[f]!, 'edge')
        if (posFace.length !== set.pcurves.length) {
          internalError(`face ${f}: pcurves length mismatch`, { faceIndex: f })
        }
        const items = set.pcurves.map((it, i) => {
          const ge = posFace[i]!
          if (ge < 0 || ge >= edgesH.length) internalError(`face ${f} pcurve ${i}: invalid global edge index ${ge}`, { faceIndex: f, edgeIndex: i })
          return { ...it, globalEdgeIndex: ge }
        })
        return { faceIndex: f, items }
      })
    }

    if (dir !== null) {
      const matrix12 = rotationMatrix12ForDir(dir)
      const typeCache = new Map<ShapeHandle, string>()
      facesH.forEach((h, i) => typeCache.set(h, faceSurfaceTypes[i]!))
      const surfaceTypeOf = (h: ShapeHandle): string => {
        const cached = typeCache.get(h)
        if (cached !== undefined) return cached
        const st = String(raw.surfaceType(h))
        typeCache.set(h, st)
        return st
      }
      const faceExt = computeExtentsForHandles(raw, facesH.map((h, i) => ({ kind: 'face' as const, index: i, handle: h })), dir, matrix12, surfaceTypeOf)
      const edgeExt = computeExtentsForHandles(raw, edgesH.map((h, i) => ({ kind: 'edge' as const, index: i, handle: h })), dir, matrix12, surfaceTypeOf)
      const vertExt = computeExtentsForHandles(raw, verticesH.map((h, i) => ({ kind: 'vertex' as const, index: i, handle: h })), dir, matrix12, surfaceTypeOf)
      for (let i = 0; i < faceExt.length; i++) faces[i]!.extents = faceExt[i]
      for (let i = 0; i < edgeExt.length; i++) edges[i]!.extents = edgeExt[i]
      for (let i = 0; i < vertExt.length; i++) vertices[i]!.extents = vertExt[i]
    }

    return {
      schemaVersion: 1,
      counts: {
        solids: solidsH.length,
        shells: shellsH.length,
        faces: facesH.length,
        wires: wires.length,
        edges: edgesH.length,
        vertices: verticesH.length,
      },
      solids,
      shells,
      faces,
      wires,
      edges,
      vertices,
      adjacency,
      ...(facePcurves !== undefined ? { facePcurves } : {}),
      diagnostics: { codes: [...codes], notes },
    }
  } finally {
    raw.releaseSince(mark)
  }
}

/**
 * Read-only topology graph of a shape (solids/shells/faces/wires/edges/vertices + adjacency).
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name topologyGraph
 * @note Platform op: OCCT only. Indices match `getSubShapes` ordinals.
 * @returns object Topology graph with counts, records, adjacency and diagnostics.
 * @param shape - Shape to inspect. type:Shape required:true
 * @param options - Optional flags (`withCurveParams`, `withSurfaceParams`, `withPcurves`, `extents`). type:object required:false
 * @example
 * const g = cad.topologyGraph(part0, { withPcurves: true })
 * console.log(g.counts.faces, g.wires[0]?.edgeUses)
 */
export function topologyGraph(shape: Shape, options?: TopologyGraphOptions): TopologyGraph {
  assertKernelFor('topologyGraph', 'occt')
  const h = brepOf(shape) as import('../../brep/engine/types').BrepHandle | undefined
  if (h === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'topologyGraph requires a BREP handle (mesh-only shape has none)', {
      hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape。',
    })
  }
  return topologyGraphFromHandle(getOcctKernel(), toOcctShapeHandle(h), options)
}
