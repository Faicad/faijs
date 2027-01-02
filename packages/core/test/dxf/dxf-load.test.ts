/**
 * @vitest-environment node
 *
 * `cad.load` SVG/DXF routing (integration plan D6 route A): vector assets load
 * through the pure 2D contour layer + `cad.profile` face pipeline, returning a
 * planar profile Shape that plugs into the shared `cad.extrude` pipeline.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { asPartName } from '../../src/identity'

beforeAll(async () => {
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep!.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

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

const SQUARE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">' +
  '<path d="M 10 10 L 90 10 L 90 90 L 10 90 Z"/></svg>'

const OPEN_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'X', '10', '0', '20', '0', '11', '10', '21', '0',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n')

function makeRuntime(files: Record<string, string>): ReturnType<typeof createRuntime> {
  const encoder = new TextEncoder()
  const ports = {
    events: { emit: () => undefined },
    assets: {
      async resolveByKey(key: string) {
        const text = files[key]
        if (text === undefined) throw new Error(`missing fixture asset ${key}`)
        const bytes = encoder.encode(text)
        return { bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }
      },
      async resolveFile() { throw new Error('resolveFile not used') },
      async resolveUrl() { throw new Error('resolveUrl not used') },
    },
  } as unknown as HostPorts
  return createRuntime(ports)
}

describe('cad.load SVG/DXF vector profile routing', () => {
  it('loads DXF contours (including hole) as a face and extrudes via cad.extrude', async () => {
    const rt = makeRuntime({ 'part.dxf': SQUARE_WITH_HOLE_DXF })
    try {
      const res = await rt.execute(
        "const p = cad.load({ file: 'part.dxf' })\n" +
        'const s = cad.extrude(p, { length: 5 })\n' +
        'const v = cad.volume(s)\n',
      )
      expect(res.failedAt).toBeUndefined()
      expect(res.activeValues?.get(asPartName('v'))).toBeCloseTo((1600 - Math.PI * 100) * 5, 2)
    } finally {
      rt.dispose()
    }
  }, 120000)

  it('loads SVG paths as a face and extrudes via cad.extrude', async () => {
    const rt = makeRuntime({ 'part.svg': SQUARE_SVG })
    try {
      const res = await rt.execute(
        "const p = cad.load({ file: 'part.svg' })\n" +
        'const s = cad.extrude(p, { length: 2 })\n' +
        'const v = cad.volume(s)\n',
      )
      expect(res.failedAt).toBeUndefined()
      expect(res.activeValues?.get(asPartName('v'))).toBeCloseTo(80 * 80 * 2, 2)
    } finally {
      rt.dispose()
    }
  }, 120000)

  it('rejects vector units and reports empty DXF contours explicitly', async () => {
    const rt = makeRuntime({ 'part.dxf': SQUARE_WITH_HOLE_DXF, 'open.dxf': OPEN_DXF })
    try {
      const unit = await rt.execute("const p = cad.load({ file: 'part.dxf', unit: 'mm' })")
      expect(unit.failedAt?.code).toBe('E_ARGS_FORM')
      const empty = await rt.execute("const p = cad.load({ file: 'open.dxf' })")
      expect(empty.failedAt?.code).toBe('E_LOAD_VECTOR_NO_CONTOURS')
    } finally {
      rt.dispose()
    }
  }, 120000)
})
