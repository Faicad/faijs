/**
 * @vitest-environment node
 *
 * Kernel tags, engine-unique namespaces and static engine preflight.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { createApiNamespace } from '../../src/api/api-namespace'
import { cadKernelOf, CAD_KERNEL_MAP, CAD_OCCT_ONLY_MEMBERS, CAD_PARTIAL_MEMBERS } from '../../src/api/cad-kernel-map'
import {
  createOcctNamespace,
  createSmlibNamespace,
  OCCT_NAMESPACE_METHOD_NAMES,
  SMLIB_NAMESPACE_METHOD_NAMES,
} from '../../src/api/engine-namespaces'
import { filletVariable } from '../../src/api/fillet-variable'
import { dualOpMetaOf } from '../../src/define-op'
import { analyzeEngineCompatibility } from '../../src/cad-runtime/engine-check'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'

function makeRuntime() {
  const ports: HostPorts = { events: { emit: () => undefined } } as HostPorts
  return createRuntime(ports)
}

beforeAll(async () => {
  await initOcctWasm()
  await getActiveBrepEngine()
}, 120_000)

describe('cad kernel map', () => {
  it('tags every cad namespace member explicitly (no untagged member)', () => {
    const ns = createApiNamespace() as Record<string, unknown>
    const members = Object.keys(ns).filter((k) => k !== 'contractVersion')
    expect(members.length).toBeGreaterThan(150)
    const untagged = members.filter((name) => cadKernelOf(name) === undefined)
    expect(untagged).toEqual([])
    for (const name of members) {
      const entry = CAD_KERNEL_MAP[name]
      expect(['common', 'occt', 'smlib']).toContain(entry.kernel)
    }
  })

  it('marks single-engine members occt-only and filletVariable deprecated', () => {
    expect(cadKernelOf('filletVariable')).toEqual({ kernel: 'occt' })
    expect(cadKernelOf('ellipsoid')).toEqual({ kernel: 'occt' })
    expect(cadKernelOf('fillet')).toEqual({ kernel: 'common' })
    expect(CAD_OCCT_ONLY_MEMBERS).toContain('filletVariable')
    expect(CAD_OCCT_ONLY_MEMBERS).toContain('sew')
    const meta = dualOpMetaOf(filletVariable)
    expect(meta?.kernel).toBe('occt')
    expect(meta?.deprecated).toMatch(/OCCT-only/)
  })

  it('marks smlib partial-support ops with partial flag', () => {
    expect(cadKernelOf('chamfer')).toEqual({ kernel: 'common', partial: true })
    expect(cadKernelOf('loft')).toEqual({ kernel: 'common', partial: true })
    expect(CAD_PARTIAL_MEMBERS).toEqual(['chamfer', 'loft'])
  })
})

describe('engine-unique namespaces', () => {
  it('occt exposes only OCCT-unique methods, never common capabilities or lifecycle methods', () => {
    const occt = createOcctNamespace()
    expect(typeof occt.fillet).toBe('function')
    expect(typeof occt.makeEllipsoid).toBe('function')
    // common modelling capabilities stay in cad: reaching one through the
    // engine namespace is refused with a pointer to cad, not a bare undefined
    expect(() => occt.makeBox).toThrow(/E_USE_CAD_OP/)
    expect(() => occt.extrude).toThrow(/E_USE_CAD_OP/)
    expect(() => occt.fuse).toThrow(/E_USE_CAD_OP/)
    // lifecycle / internal methods are never exposed
    expect(occt.release).toBeUndefined()
    expect(occt.releaseAll).toBeUndefined()
    expect(occt.checkpoint).toBeUndefined()
    expect(occt.getRawKernel).toBeUndefined()
    // 149 个 occt-wasm 原生独有方法 + 3 个 faijs Shape 级序号查询（edgeN/faceN/vertexN）
    expect(OCCT_NAMESPACE_METHOD_NAMES.length).toBe(152)
    for (const name of ['edgeN', 'faceN', 'vertexN']) {
      expect(typeof occt[name as 'edgeN']).toBe('function')
      expect(OCCT_NAMESPACE_METHOD_NAMES).toContain(name)
    }
    expect(OCCT_NAMESPACE_METHOD_NAMES).not.toContain('makeBox')
    expect(OCCT_NAMESPACE_METHOD_NAMES).not.toContain('release')
  })

  it('smlib exposes only smlib-unique methods and no lifecycle methods', () => {
    const smlib = createSmlibNamespace()
    expect([...SMLIB_NAMESPACE_METHOD_NAMES].sort()).toEqual(['isManifold', 'meshCounts'])
    expect(typeof smlib.isManifold).toBe('function')
    expect(() => smlib.makeBox).toThrow(/E_USE_CAD_OP/)
    expect(smlib.release).toBeUndefined()
    expect(smlib.scope).toBeUndefined()
    expect(SMLIB_NAMESPACE_METHOD_NAMES).not.toContain('release')
  })

  it('reserves occt/smlib bindings against host override', () => {
    expect(() => createRuntime({ events: { emit: () => undefined } } as HostPorts, { occt: {} })).toThrow(/E_CAD_RESERVED/)
    expect(() => createRuntime({ events: { emit: () => undefined } } as HostPorts, { smlib: {} })).toThrow(/E_CAD_RESERVED/)
  })

  it('exposes OCCT methods added after the previous engine version (no silent drop)', () => {
    // occt-wasm 5.29.0 added classifyPoint; 5.33.0 added closestPoints and the
    // five topology/curve primitives; a method missing from the classification
    // ledger must never disappear from the namespace silently (the generator
    // refuses to run in that case).
    for (const name of [
      'makeHyperbolaArc', 'makeParabolaArc', 'offsetFaces', 'stretch', 'castRays', 'classifyPoint',
      'closestPoints', 'curveOnSurfaceData', 'interpolateUVCurveOnSurface', 'wireEdgesOnFace',
      'shapeTolerance', 'isDegenerate',
    ]) {
      expect(OCCT_NAMESPACE_METHOD_NAMES).toContain(name)
    }
    expect(OCCT_NAMESPACE_METHOD_NAMES).toContain('fillet')
  })

  it('executes an OCCT-unique method through the occt namespace and wraps the result as a Shape', async () => {
    const rt = makeRuntime()
    const out = await rt.execute('const el = occt.makeEllipsoid(10, 8, 6)')
    expect(out.failedAt).toBeUndefined()
  })
})

describe('engine preflight', () => {
  it('classifies cad members per target engine', () => {
    const smlib = analyzeEngineCompatibility(
      [{ callee: 'box' }, { callee: 'ellipsoid' }, { callee: 'chamfer' }],
      'smlib',
    )
    expect(smlib.statements.map((s) => s.status)).toEqual(['ok', 'unsupported', 'partial'])
    expect(smlib.verdict).toBe('blocked')

    const occt = analyzeEngineCompatibility(
      [{ callee: 'box' }, { callee: 'ellipsoid' }, { callee: 'chamfer' }],
      'occt',
    )
    expect(occt.statements.map((s) => s.status)).toEqual(['ok', 'ok', 'ok'])
    expect(occt.verdict).toBe('ok')
  })

  it('classifies occt/smlib namespace calls and rejects cross-engine use', () => {
    const onSmlib = analyzeEngineCompatibility(
      [{ callee: 'fillet', namespace: 'occt' }, { callee: 'isManifold', namespace: 'smlib' }],
      'smlib',
    )
    expect(onSmlib.statements.map((s) => s.status)).toEqual(['unsupported', 'ok'])
    expect(onSmlib.verdict).toBe('blocked')

    const onOcct = analyzeEngineCompatibility(
      [{ callee: 'fillet', namespace: 'occt' }, { callee: 'isManifold', namespace: 'smlib' }],
      'occt',
    )
    expect(onOcct.statements.map((s) => s.status)).toEqual(['ok', 'unsupported'])
  })

  it('runtime.check reports engine verdict and statuses for the target engine', () => {
    const code = `// apiVersion: 1
export default async (cad) => {
  const a = cad.box(10 * MM, 10 * MM, 10 * MM)
  const b = cad.ellipsoid(5 * MM, 4 * MM, 3 * MM)
  return { shape: b }
}`
    const rt = makeRuntime()
    const smlib = rt.check(code, { engine: 'smlib' })
    expect(smlib.ok).toBe(true)
    expect(smlib.engine?.engine).toBe('smlib')
    expect(smlib.engine?.verdict).toBe('blocked')
    expect(smlib.engine?.summary.unsupported).toBe(1)

    const occt = rt.check(code, { engine: 'occt' })
    expect(occt.engine?.verdict).toBe('ok')
  })

  it('runtime.check accepts occt namespace calls and marks partial ops', () => {
    const code = `// apiVersion: 1
export default async (cad) => {
  const a = cad.chamfer(cad.box(10 * MM, 10 * MM, 10 * MM), { radius: 1 * MM })
  const e = occt.makeEllipsoid(10, 8, 6)
  return { shape: a }
}`
    const rt = makeRuntime()
    const smlib = rt.check(code, { engine: 'smlib' })
    expect(smlib.ok).toBe(true)
    expect(smlib.engine?.statements.map((s) => s.status)).toEqual(['partial', 'unsupported'])
    expect(smlib.engine?.verdict).toBe('blocked')

    const occt = rt.check(code, { engine: 'occt' })
    expect(occt.engine?.statements.map((s) => s.status)).toEqual(['ok', 'ok'])
    expect(occt.engine?.verdict).toBe('ok')
  })
})