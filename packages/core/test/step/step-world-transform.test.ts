/**
 * Self-contained tests for STEP text world-coordinate transforms.
 *
 * Synthetic STEP text carries one planar face + line edge and a 90-degree
 * rotation + translation via `CONTEXT_DEPENDENT_SHAPE_REPRESENTATION` /
 * `ITEM_DEFINED_TRANSFORMATION`; no external library STEP files are needed.
 */

import { describe, expect, it } from 'vitest'
import { analyzeStepGeometry } from '../../src/step/analyze-geometry'
import {
  applyStepWorldTransforms,
  computeStepWorldTransforms,
} from '../../src/step/step-world-transform'

const STEP = `
ISO-10303-21;
HEADER;
ENDSEC;
DATA;
#1 = CARTESIAN_POINT('',(1.,2.,3.));
#2 = DIRECTION('',(0.,0.,1.));
#3 = DIRECTION('',(1.,0.,0.));
#4 = AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5 = PLANE('',#4);
#10 = CARTESIAN_POINT('',(1.,2.,3.));
#11 = CARTESIAN_POINT('',(2.,2.,3.));
#12 = VERTEX_POINT('',#10);
#13 = VERTEX_POINT('',#11);
#14 = DIRECTION('',(1.,0.,0.));
#15 = VECTOR('',#14,1.);
#16 = LINE('',#10,#15);
#17 = EDGE_CURVE('',#12,#13,#16,.T.);
#18 = ORIENTED_EDGE('',*,*,#17,.T.);
#19 = EDGE_LOOP('',(#18));
#20 = FACE_OUTER_BOUND('',#19,.T.);
#21 = ADVANCED_FACE('',(#20),#5,.T.);
#30 = CLOSED_SHELL('',(#21));
#31 = MANIFOLD_SOLID_BREP('',#30);
#32 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#31),#4);
#40 = CARTESIAN_POINT('',(0.,0.,0.));
#41 = DIRECTION('',(0.,0.,1.));
#42 = DIRECTION('',(1.,0.,0.));
#43 = AXIS2_PLACEMENT_3D('',#40,#41,#42);
#44 = CARTESIAN_POINT('',(10.,20.,30.));
#45 = DIRECTION('',(0.,0.,1.));
#46 = DIRECTION('',(0.,1.,0.));
#47 = AXIS2_PLACEMENT_3D('',#44,#45,#46);
#48 = ITEM_DEFINED_TRANSFORMATION('','',#43,#47);
#49 = ( REPRESENTATION_RELATIONSHIP('','',#32,#32) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#48) SHAPE_REPRESENTATION_RELATIONSHIP() );
#50 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#49,#4);
ENDSEC;
END-ISO-10303-21;
`

function expectVec(actual: readonly number[] | null | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined()
  for (let i = 0; i < expected.length; i++) expect(actual![i]).toBeCloseTo(expected[i]!, 9)
}

describe('STEP world transform', () => {
  it('resolves solid transform and face ownership from CONTEXT_DEPENDENT placement', () => {
    const { solidTransforms, faceSolid } = computeStepWorldTransforms(STEP)
    expect(solidTransforms.get(31)?.[0]?.[0]).toBeCloseTo(0, 9)
    expect(solidTransforms.get(31)?.[0]?.[1]).toBeCloseTo(-1, 9)
    expect(solidTransforms.get(31)?.[0]?.[3]).toBeCloseTo(10, 9)
    expect(solidTransforms.get(31)?.[1]?.[0]).toBeCloseTo(1, 9)
    expect(solidTransforms.get(31)?.[1]?.[3]).toBeCloseTo(20, 9)
    expect(solidTransforms.get(31)?.[2]?.[3]).toBeCloseTo(30, 9)
    expect(faceSolid.get(21)).toBe(31)
  })

  it('moves face surface and edge geometry to world coordinates, directions only rotate', () => {
    const report = analyzeStepGeometry(STEP, { world: true })
    const face = report.faces.find((f) => f.id === 21)
    expect(face).toBeDefined()
    expectVec(face?.surface.origin, [8, 21, 33])
    expectVec(face?.surface.axis, [0, 0, 1])
    const edge = face?.loops[0]?.edges[0]
    expect(edge?.type).toBe('LINE')
    expectVec(edge?.p1, [8, 21, 33])
    expectVec(edge?.p2, [8, 22, 33])
    expectVec(edge?.direction, [0, 1, 0])
    // Shared edge object between `edges` and `orderedEdges` must transform once.
    const ordered = face?.loops[0]?.orderedEdges?.[0]
    expectVec(ordered?.p1, [8, 21, 33])
    expectVec(ordered?.p2, [8, 22, 33])
    expectVec(face?.loops[0]?.points?.[0], [8, 21, 33])
  })

  it('leaves local coordinates unchanged without world:true and keeps unmapped faces untouched', () => {
    const local = analyzeStepGeometry(STEP)
    const localFace = local.faces.find((f) => f.id === 21)
    expectVec(localFace?.surface.origin, [1, 2, 3])
    expectVec(localFace?.loops[0]?.edges[0]?.p1, [1, 2, 3])

    const report = analyzeStepGeometry(STEP)
    const unmapped = {
      id: 999,
      orient: 'T' as const,
      surface: { type: 'PLANE', origin: [1, 2, 3] as [number, number, number], axis: [0, 0, 1] as [number, number, number] },
      loops: [],
    }
    report.faces.push(unmapped)
    applyStepWorldTransforms(STEP, report)
    expectVec(unmapped.surface.origin, [1, 2, 3])
    expectVec(report.faces.find((f) => f.id === 21)?.surface.origin, [8, 21, 33])
  })

  it('applies identity placement for solids without a transform relation', () => {
    const plain = STEP.replace('#50 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#49,#4);', '')
    const report = analyzeStepGeometry(plain, { world: true })
    expectVec(report.faces.find((f) => f.id === 21)?.surface.origin, [1, 2, 3])
  })
})