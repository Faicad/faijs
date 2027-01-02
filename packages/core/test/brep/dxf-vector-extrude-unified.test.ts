/**
 * @vitest-environment node
 *
 * M3 regression: DXF/SVG solid creators share the cad.profile + cad.extrude
 * pipeline, preserve legacy error codes where documented, and surface profile
 * self-intersection as `E_PROFILE_SELF_INTERSECT`.
 */
const occtOrigLog = console.log
console.log = (...args: unknown[]) => {
  const msg = args.map(String).join(' ')
  const isOcctNoise =
    msg.includes('Statistics on Transfer') ||
    msg.includes('Transfer Mode =') ||
    msg.includes('Transferring Shape') ||
    msg.includes('WorkSession') ||
    /^\*{4,}/.test(msg) ||
    msg.startsWith(' Step File Name')
  if (isOcctNoise || msg.trim() === '') return
  occtOrigLog(...args)
}

import { describe, it, expect, beforeAll } from 'vitest'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import { getSolidBoundingBox } from '../../src/brep/brep-utils'
import { dxfToSolid } from '../../src/brep/dxf/dxf-to-solid'
import { svgToSolid, parseSvgNaturalSize } from '../../src/brep/svg/svg-to-solid'
import { extractSvgContours } from '../../src/geometry2d/svg-to-curves'
import { readDXF } from '../../src/dxf/read'
import { dxfDocumentToContours } from '../../src/dxf/contours'
import { loopsToBlueprints } from '../../src/geometry2d/contours'
import { buildProfileShapeWithKernel } from '../../src/api/profile'
import { buildExtrudeShapeWithKernel } from '../../src/api/extrude'
import { brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'

let kernel: BrepEngineApi

beforeAll(async () => {
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
  kernel = getBrepApi()
}, 120000)

function faijsCode(fn: () => unknown): string | undefined {
  try {
    fn()
    return undefined
  } catch (e) {
    return (e as { code?: string }).code
  }
}

const SQUARE_WITH_HOLE_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'OUTLINE', '90', '4', '70', '1',
  '10', '0', '20', '0',
  '10', '40', '20', '0',
  '10', '40', '20', '40',
  '10', '0', '20', '40',
  '0', 'CIRCLE', '8', 'HOLES',
  '10', '20', '20', '20', '40', '10',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n')

const BOWTIE_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'X', '90', '4', '70', '1',
  '10', '0', '20', '0',
  '10', '30', '20', '0',
  '10', '0', '20', '20',
  '10', '10', '20', '25',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n')

const OPEN_ONLY_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'X', '10', '0', '20', '0', '11', '10', '21', '0',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n')

describe('M3 unified vector-to-solid pipeline', () => {
  it('dxfToSolid matches cad.profile + cad.extrude geometry (square with circular hole)', () => {
    const depth = 5
    const targetLongSide = 20
    const legacy = dxfToSolid(kernel, SQUARE_WITH_HOLE_DXF, { depth, targetLongSide })
    const legacyBb = getSolidBoundingBox(kernel, legacy)
    const legacyVolume = kernel.getVolume(legacy)
    const legacyFaces = kernel.getSubShapes(legacy, 'face').length

    // Manual reference: same 2D scaling, then cad.profile + cad.extrude cores.
    const doc = readDXF(SQUARE_WITH_HOLE_DXF)
    const loops = dxfDocumentToContours(doc).loops
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (const l of loops) {
      minX = Math.min(minX, l.bbox.minX)
      maxX = Math.max(maxX, l.bbox.maxX)
      minY = Math.min(minY, l.bbox.minY)
      maxY = Math.max(maxY, l.bbox.maxY)
    }
    const scale = targetLongSide / Math.max(maxX - minX, maxY - minY)
    const scaled = loopsToBlueprints(loops).map((bp) => bp.scale(scale, [0, 0]))
    const face = buildProfileShapeWithKernel({ contours: scaled, plane: 'XY' }, kernel)
    const extruded = buildExtrudeShapeWithKernel(face, { length: depth }, kernel)
    const rawHandle = brepOf(extruded) as BrepHandle
    const rawBb = getSolidBoundingBox(kernel, rawHandle)

    expect(legacyVolume).toBeCloseTo(kernel.getVolume(rawHandle), 6)
    // Uniform scale only: size matches; legacy creator additionally centers XY.
    expect(legacyBb.max[0] - legacyBb.min[0]).toBeCloseTo(rawBb.max[0] - rawBb.min[0], 6)
    expect(legacyBb.max[1] - legacyBb.min[1]).toBeCloseTo(rawBb.max[1] - rawBb.min[1], 6)
    expect(legacyBb.max[2] - legacyBb.min[2]).toBeCloseTo(depth, 6)
    expect(legacyFaces).toBe(kernel.getSubShapes(rawHandle, 'face').length)
    // Legacy centering contract.
    expect((legacyBb.min[0] + legacyBb.max[0]) / 2).toBeCloseTo(0, 6)
    expect((legacyBb.min[1] + legacyBb.max[1]) / 2).toBeCloseTo(0, 6)
    expect(legacyBb.min[2]).toBeCloseTo(0, 6)

    kernel.release(legacy)
    kernel.release(rawHandle)
    kernel.release(brepOf(face) as BrepHandle)
  })

  it('svgToSolid matches cad.profile + cad.extrude geometry (outer square + hole)', () => {
    const depth = 4
    const targetLongSide = 20
    const svg = '<svg width="100" height="100" viewBox="0 0 100 100">' +
      '<path d="M 10 10 L 90 10 L 90 90 L 10 90 Z M 40 40 L 40 60 L 60 60 L 60 40 Z"/></svg>'
    const legacy = svgToSolid(kernel, svg, { depth, targetLongSide })
    const legacyBb = getSolidBoundingBox(kernel, legacy)

    const contours = extractSvgContours(svg)
    const { naturalWidth, naturalHeight } = parseSvgNaturalSize(svg)
    const scale = targetLongSide / Math.max(naturalWidth, naturalHeight)
    const scaled = loopsToBlueprints(contours.loops).map((bp) => bp.scale(scale, [0, 0]))
    const face = buildProfileShapeWithKernel({ contours: scaled, plane: 'XY' }, kernel)
    const extruded = buildExtrudeShapeWithKernel(face, { length: depth }, kernel)
    const rawHandle = brepOf(extruded) as BrepHandle
    const rawBb = getSolidBoundingBox(kernel, rawHandle)

    expect(kernel.getVolume(legacy)).toBeCloseTo(kernel.getVolume(rawHandle), 6)
    expect(legacyBb.max[0] - legacyBb.min[0]).toBeCloseTo(rawBb.max[0] - rawBb.min[0], 6)
    expect(legacyBb.max[1] - legacyBb.min[1]).toBeCloseTo(rawBb.max[1] - rawBb.min[1], 6)
    expect(legacyBb.max[2] - legacyBb.min[2]).toBeCloseTo(depth, 6)

    kernel.release(legacy)
    kernel.release(rawHandle)
    kernel.release(brepOf(face) as BrepHandle)
  })

  it('dxfToSolid preserves legacy error codes and surfaces E_PROFILE_SELF_INTERSECT', () => {
    expect(faijsCode(() => dxfToSolid(kernel, OPEN_ONLY_DXF, { depth: 5 }))).toBe('E_DXF_TO_SOLID_NO_CONTOURS')
    expect(faijsCode(() => dxfToSolid(kernel, BOWTIE_DXF, { depth: 5 }))).toBe('E_PROFILE_SELF_INTERSECT')
    expect(faijsCode(() => dxfToSolid(kernel, 'not a dxf', { depth: 5 }))).toBe('E_DXF_TO_SOLID_IMPORT_FAILED')
    expect(faijsCode(() => dxfToSolid(kernel, SQUARE_WITH_HOLE_DXF, { depth: 0 }))).toBe('E_DXF_TO_SOLID_BAD_DEPTH')
  })

  it('cad.dxfExtrude surfaces E_PROFILE_SELF_INTERSECT from the shared profile check', async () => {
    const runtime = createRuntime({ events: { emit: () => {} } } as HostPorts)
    const result = await runtime.execute(`const s = cad.dxfExtrude({ dxf: ${JSON.stringify(BOWTIE_DXF)}, depth: 5 })`)
    expect(result.failedAt).toBeDefined()
    expect(JSON.stringify(result.failedAt)).toMatch(/E_PROFILE_SELF_INTERSECT/)
  }, 120_000)
})
