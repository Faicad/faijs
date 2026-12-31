import { describe, it, expect } from 'vitest'
import {
  resolveEntityFaceGeometry,
  resolveSolverEntity,
  resolveFaceGeometryOfRef,
  type EntityResolutionEnv,
} from '../../../src/api/assembly/entities'
import { lowerStructuralConstraint } from '../../../src/api/assembly/lower'
import { asPartName } from '../../../src/identity'

const P = (s: string) => asPartName(s)

/**
 * Kernel-free coverage for the assembly entity-extraction + lowering surface.
 *
 * These functions rely on an `EntityResolutionEnv` whose `kernel` may be
 * `null` (mesh / primitive row-snapshot path). Using snapshot references
 * (`{ center, normal }` faces, `{ axis }` edges, points) we exercise every
 * branch without booting OCCT — this file is intentionally pure.
 */

function makeEnv(...knownParts: string[]): EntityResolutionEnv {
  return {
    kernel: null,
    memberOf: (part: string) => (knownParts.includes(part) ? ({} as never) : undefined),
  }
}

describe('resolveEntityFaceGeometry (validation order, no kernel)', () => {
  const env = makeEnv('bracket')

  it('rejects a non-face EntityRef before touching the kernel', () => {
    expect(() =>
      resolveEntityFaceGeometry(
        { shape: {} as never, kind: 'edge', ordinal: 0 },
        env,
        P('bracket'),
      ),
    ).toThrow(/expected face EntityRef/)
  })

  it('rejects a face EntityRef without a BREP kernel environment', () => {
    expect(() =>
      resolveEntityFaceGeometry(
        { shape: {} as never, kind: 'face', ordinal: 0 },
        env,
        P('bracket'),
      ),
    ).toThrow(/BREP shape/)
  })
})

describe('resolveFaceGeometryOfRef (snapshot path, no kernel)', () => {
  const env = makeEnv('bracket')

  it('resolves a plane face snapshot to center + normal geometry', () => {
    const geom = resolveFaceGeometryOfRef(
      { part: P('bracket'), face: { surfaceType: 'plane', center: [1, 2, 3], normal: [0, 0, 1] } },
      env,
    )
    expect(geom.surfaceType).toBe('plane')
    expect(geom.center).toEqual([1, 2, 3])
    expect(geom.normal).toEqual([0, 0, 1])
  })

  it('throws when the ref is not a face reference', () => {
    expect(() =>
      resolveFaceGeometryOfRef({ part: P('bracket'), point: [0, 0, 0] } as never, env),
    ).toThrow(/require face references/)
  })

  it('throws when the snapshot lacks center and normal', () => {
    expect(() =>
      resolveFaceGeometryOfRef({ part: P('bracket'), face: { center: [0, 0, 0] } } as never, env),
    ).toThrow(/snapshot requires center and normal/)
  })

  it('throws when the member part is unknown', () => {
    expect(() =>
      resolveFaceGeometryOfRef({ part: P('ghost'), face: { center: [0, 0, 0], normal: [0, 0, 1] } }, env),
    ).toThrow(/unknown part/)
  })
})

describe('resolveSolverEntity (kernel-null paths)', () => {
  const env = makeEnv('bracket')

  it('maps a point ref to a point solver entity', () => {
    expect(resolveSolverEntity({ part: P('bracket'), point: [4, 5, 6] }, env)).toEqual({
      type: 'point',
      origin: [4, 5, 6],
    })
  })

  it('maps a face snapshot to a plane solver entity', () => {
    const e = resolveSolverEntity(
      { part: P('bracket'), face: { surfaceType: 'plane', center: [0, 0, 0], normal: [0, 1, 0] } },
      env,
    )
    expect(e.type).toBe('plane')
  })

  it('maps an edge axis snapshot to an axis solver entity', () => {
    const e = resolveSolverEntity(
      {
        part: P('bracket'),
        edge: { axis: { origin: [0, 0, 0], direction: [0, 0, 1] } },
      },
      env,
    )
    expect(e).toEqual({ type: 'axis', origin: [0, 0, 0], direction: [0, 0, 1] })
  })

  it('throws for an unknown member part', () => {
    expect(() => resolveSolverEntity({ part: P('ghost'), point: [0, 0, 0] }, env)).toThrow(/unknown part/)
  })

  it('edge selector without a BREP shape throws E_TOPO_MESH_UNSUPPORTED', () => {
    expect(() =>
      resolveSolverEntity({ part: P('bracket'), edge: { selector: { kind: 'edge', selector: '|Z' } } }, env),
    ).toThrow(/BREP-only/)
  })
})

describe('lowerStructuralConstraint (kernel-null paths)', () => {
  const env = makeEnv('a', 'b')

  it('lowers a fixed constraint to a fixed solver constraint', () => {
    const out = lowerStructuralConstraint({ type: 'fixed', part: P('bracket') }, env)
    expect(out.constraint.type).toBe('fixed')
    expect(out.constraint.entityA!.node).toBe('bracket')
    expect(out.depOrigin).toBeUndefined()
  })

  it('lowers a coincident point ref pair', () => {
    const out = lowerStructuralConstraint(
      { type: 'coincident', a: { part: P('a'), point: [0, 0, 0] }, b: { part: P('b'), point: [1, 1, 1] } },
      env,
    )
    expect(out.constraint.type).toBe('coincident')
    expect(out.depOrigin).toEqual([1, 1, 1])
  })

  it('lowers a parallel constraint to an angle-0 pair via face snapshots', () => {
    const out = lowerStructuralConstraint(
      {
        type: 'parallel',
        a: { part: P('a'), face: { center: [0, 0, 0], normal: [0, 0, 1] } },
        b: { part: P('b'), face: { center: [0, 0, 2], normal: [0, 0, 1] } },
      } as never,
      env,
    )
    expect(out.constraint.type).toBe('angle')
    expect(out.depOrigin).toEqual([0, 0, 2])
  })

  it('lowers a mate pair, flipping the dependent normal into an axis', () => {
    const out = lowerStructuralConstraint(
      {
        type: 'mate',
        a: { part: P('a'), face: { center: [0, 0, 0], normal: [0, 0, 1] } },
        b: { part: P('b'), face: { center: [0, 0, 2], normal: [0, 0, 1] } },
      } as never,
      env,
    )
    expect(out.constraint.type).toBe('concentric')
    // mate flips the dependent-side normal, so direction = [0,0,-1] (in-plane
    // components are ±0; compare numerically so -0 === 0)
    const dep = (out.constraint as unknown as { entityB: { entity: { direction: number[] } } }).entityB.entity.direction
    expect(Math.abs(dep[0])).toBe(0)
    expect(Math.abs(dep[1])).toBe(0)
    expect(dep[2]).toBe(-1)
    expect(out.depOrigin).toEqual([0, 0, 2])
  })
})
// ── P5: qualified name 子实体寻址（嵌套成员 qualified name 下的实体解析） ──

describe('resolveSolverEntity — qualified name (P5)', () => {
  const env = makeEnv('subassy.partA', 'subassy.partB', 'root.sub.deep.partC')

  it('resolves a point ref with qualified name', () => {
    const e = resolveSolverEntity(
      { part: P('subassy.partA'), point: [1, 2, 3] },
      env,
    )
    expect(e).toEqual({ type: 'point', origin: [1, 2, 3] })
  })

  it('resolves a face snapshot with qualified name', () => {
    const e = resolveSolverEntity(
      { part: P('subassy.partB'), face: { surfaceType: 'plane', center: [0, 0, 0], normal: [0, 1, 0] } },
      env,
    )
    expect(e.type).toBe('plane')
  })

  it('resolves an edge axis snapshot with qualified name', () => {
    const e = resolveSolverEntity(
      { part: P('subassy.partB'), edge: { axis: { origin: [0, 0, 0], direction: [1, 0, 0] } } },
      env,
    )
    expect(e).toEqual({ type: 'axis', origin: [0, 0, 0], direction: [1, 0, 0] })
  })

  it('resolves a deeply nested qualified name (3 levels)', () => {
    const e = resolveSolverEntity(
      { part: P('root.sub.deep.partC'), point: [5, 5, 5] },
      env,
    )
    expect(e).toEqual({ type: 'point', origin: [5, 5, 5] })
  })

  it('throws for an unknown qualified name part', () => {
    expect(() =>
      resolveSolverEntity({ part: P('subassy.ghost'), point: [0, 0, 0] }, env),
    ).toThrow(/unknown part/)
  })
})

describe('resolveFaceGeometryOfRef — qualified name (P5)', () => {
  const env = makeEnv('subassy.partA', 'subassy.partB')

  it('resolves a face snapshot with qualified name', () => {
    const geom = resolveFaceGeometryOfRef(
      { part: P('subassy.partA'), face: { surfaceType: 'plane', center: [1, 0, 0], normal: [0, 0, 1] } },
      env,
    )
    expect(geom.center).toEqual([1, 0, 0])
    expect(geom.normal).toEqual([0, 0, 1])
  })

  it('throws for an unknown qualified name part', () => {
    expect(() =>
      resolveFaceGeometryOfRef(
        { part: P('subassy.ghost'), face: { center: [0, 0, 0], normal: [0, 0, 1] } },
        env,
      ),
    ).toThrow(/unknown part/)
  })
})

describe('resolveSolverEntity — faceIndex error path (P5)', () => {
  const env = makeEnv('partA')

  it('faceIndex without kernel throws E_TOPO_NOT_FOUND', () => {
    expect(() =>
      resolveSolverEntity({ part: P('partA'), faceIndex: 1 }, env),
    ).toThrow(/BREP shape/)
  })

  it('faceIndex with qualified name without kernel throws E_TOPO_NOT_FOUND', () => {
    const env2 = makeEnv('subassy.partA')
    expect(() =>
      resolveSolverEntity({ part: P('subassy.partA'), faceIndex: 1 }, env2),
    ).toThrow(/BREP shape/)
  })
})
