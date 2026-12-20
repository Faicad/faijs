/**
 * @vitest-environment node
 *
 * P-layer STEP geometry index tests (pure text, no kernel):
 * - trimmed-curve / 2D-point regression fixtures ported from faijs-step;
 * - raw index queries (face plane, sign, cap faces, cylinder radii, edge poly);
 * - `summarizeStepGeometry` matched against the frozen Python `stepgeom.py` oracle;
 * - golden `analyzeStepGeometry` / `formatAnalyzeGeometryReport` comparisons.
 */

import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { parseStepText } from '../../src/step/parse-step-text'
import type { StepGeomReport } from '../../src/step/index'
import {
  STEP_AXES,
  analyzeStepGeometry,
  buildStepGeomIndex,
  extractStepTrimmedCurves,
  formatAnalyzeGeometryReport,
  stepBasisInPlane,
  stepCapFaces,
  stepChainLoop,
  stepCylinderRadii,
  stepEdgePoly,
  stepFacePlane,
  stepFaceSign,
  stepModelOf,
  stepNumbersOf,
  stepPolyArea2,
  stepRefsOf,
  stepSurfaceInfo,
  summarizeStepGeometry,
} from '../../src/step/index'
import {
  STEP_REVERSE_FIXTURES,
  assertJsonClose,
  expectNumberMultisetMatch,
  expectTupleMultisetMatch,
  readOracle,
  readStepFixture,
} from './step-oracle-helpers'

const TWO_D_POINTS_FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('regression fixture'),'2;1');
FILE_NAME('regression.step','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#10=CARTESIAN_POINT('',(0.,0.,0.));
#11=CARTESIAN_POINT('',(4.,0.,1.));
#12=CARTESIAN_POINT('',(0.,9.,2.));
#13=CARTESIAN_POINT('',(0.25,0.5));
#14=CARTESIAN_POINT('',(0.75,0.5));
#20=DIRECTION('',(0.,0.,1.));
#21=AXIS2_PLACEMENT_3D('',#10,#20,#20);
#30=VECTOR('',#20,1.);
#31=LINE('',#10,#30);
#32=SURFACE_CURVE('',#31,(#13),.PCURVE_S1.);
#33=CIRCLE('',#21,2.);
#40=VERTEX_POINT('',#10);
#41=VERTEX_POINT('',#11);
#42=EDGE_CURVE('',#40,#41,#32,.T.);
#43=EDGE_CURVE('',#40,#41,#33,.T.);
#44=ORIENTED_EDGE('',*,*,#42,.T.);
#45=ORIENTED_EDGE('',*,*,#43,.F.);
#46=EDGE_LOOP('',(#44,#45));
#47=FACE_OUTER_BOUND('',#46,.T.);
#48=PLANE('',#21);
#49=ADVANCED_FACE('',(#47),#48,.T.);
ENDSEC;
END-ISO-10303-21;
`

const PLANE_FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('plane frame'),'2;1');
FILE_NAME('frame.step','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(1.,2.,3.));
#2=DIRECTION('',(0.,0.,1.));
#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
#5=PLANE('',#4);
#6=FACE_OUTER_BOUND('',#9,.T.);
#7=EDGE_LOOP('',());
#8=ADVANCED_FACE('',(#6),#5,.F.);
#9=EDGE_LOOP('',());
#10=CYLINDRICAL_SURFACE('',#4,4.5);
ENDSEC;
END-ISO-10303-21;
`

const SQUARE_LOOP_FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('square loop'),'2;1');
FILE_NAME('square.step','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(10.,0.,0.));
#3=CARTESIAN_POINT('',(10.,0.,5.));
#4=CARTESIAN_POINT('',(0.,0.,5.));
#10=DIRECTION('',(1.,0.,0.));
#11=VECTOR('',#10,10.);
#12=LINE('',#1,#11);
#20=DIRECTION('',(0.,0.,1.));
#21=VECTOR('',#20,5.);
#22=LINE('',#2,#21);
#30=DIRECTION('',(-1.,0.,0.));
#31=VECTOR('',#30,10.);
#32=LINE('',#3,#31);
#40=DIRECTION('',(0.,0.,-1.));
#41=VECTOR('',#40,5.);
#42=LINE('',#4,#41);
#50=VERTEX_POINT('',#1);
#51=VERTEX_POINT('',#2);
#52=VERTEX_POINT('',#3);
#53=VERTEX_POINT('',#4);
#60=EDGE_CURVE('',#50,#51,#12,.T.);
#61=EDGE_CURVE('',#51,#52,#22,.T.);
#62=EDGE_CURVE('',#52,#53,#32,.T.);
#63=EDGE_CURVE('',#53,#50,#42,.T.);
#70=ORIENTED_EDGE('',*,*,#60,.T.);
#71=ORIENTED_EDGE('',*,*,#61,.T.);
#72=ORIENTED_EDGE('',*,*,#62,.T.);
#73=ORIENTED_EDGE('',*,*,#63,.T.);
#80=EDGE_LOOP('',(#70,#73,#72,#71));
ENDSEC;
END-ISO-10303-21;
`

describe('step-geom: raw index queries', () => {
  it('collects only 3D CARTESIAN_POINTs and resolves SURFACE_CURVE wrappers', () => {
    const index = buildStepGeomIndex(parseStepText(TWO_D_POINTS_FIXTURE))
    expect([...index.points.keys()].sort((a, b) => a - b)).toEqual([10, 11, 12])
    expect(index.points.get(11)).toEqual([4, 0, 1])
    expect(index.curves.get(32)?.kind).toBe('line')
    expect(index.curves.get(33)?.kind).toBe('circle')
    expect(stepEdgePoly(index, 42)).toEqual([
      [0, 0, 0],
      [4, 0, 1],
    ])
    expect(stepEdgePoly(index, 43).length).toBeGreaterThan(2)
    // Degenerate ref direction (parallel to axis) collapses the circle basis to a
    // zero sweep, but the subdivision floor still emits 8 segments + 1 point.
    expect(stepEdgePoly(index, 43).length).toBe(9)
    expect(stepEdgePoly(index, 43, { samples: 16 }).length).toBe(9)
  })

  it('summarizes the 2D-point regression fixture without crashing', () => {
    const summary = summarizeStepGeometry(TWO_D_POINTS_FIXTURE)
    expect(summary.points).toBe(3)
    expect(summary.bboxTextPoints).toEqual({ x: [0, 4], y: [0, 9], z: [0, 2] })
    expect(summary.bboxNote).toBe(
      'approximate: only CARTESIAN_POINT vertices, arc extremes not included; use kernel bbox for exact bounds',
    )
    expect(summary.faceTypes).toEqual({ PLANE: 1 })
    expect(summary.solids).toBe(0)
    expect(summary.warnings).toEqual([])
  })

  it('accepts empty-fraction STEP reals such as -1.E-01', () => {
    const fixture = TWO_D_POINTS_FIXTURE.replace('(0.,9.,2.)', '(0.,9.,-1.E-01)')
    const index = buildStepGeomIndex(parseStepText(fixture))
    expect([...index.points.keys()].sort((a, b) => a - b)).toEqual([10, 11, 12])
    expect(index.points.get(12)).toEqual([0, 9, -0.1])
    const summary = summarizeStepGeometry(fixture)
    expect(summary.bboxTextPoints?.z).toEqual([-0.1, 1])
  })

  it('resolves face planes, signs and surface info', () => {
    const index = buildStepGeomIndex(parseStepText(PLANE_FIXTURE))
    const face = index.faces[0]!
    expect(face.id).toBe(8)
    expect(face.orientation).toBe(false)
    expect(stepFaceSign(index, 8)).toBe(false)
    expect(stepFacePlane(index, face.surfaceRef)).toEqual({
      origin: [1, 2, 3],
      normal: [0, 0, 1],
      u: [1, 0, 0],
      v: [0, 1, 0],
    })
    expect(stepSurfaceInfo(index, face.surfaceRef)).toEqual({
      type: 'PLANE',
      surface: 5,
      origin: [1, 2, 3],
      axis: [0, 0, 1],
    })
    expect(stepSurfaceInfo(index, 10)).toEqual({
      type: 'CYLINDRICAL_SURFACE',
      surface: 10,
      origin: [1, 2, 3],
      axis: [0, 0, 1],
      radius: 4.5,
    })
    expect(stepSurfaceInfo(index, 999)).toEqual({ type: '?' })
    expect(stepFacePlane(index, 10)).toBeUndefined()
  })

  it('computes an in-plane basis with the axis fallback', () => {
    // ref parallel to normal falls back via projection to a zero vector; explicit ref wins
    expect(stepBasisInPlane([0, 0, 2], [1, 0, 0])).toEqual({
      n: [0, 0, 1],
      u: [1, 0, 0],
      v: [0, 1, 0],
    })
    const fallback = stepBasisInPlane([0, 0, 1])
    expect(fallback.n).toEqual([0, 0, 1])
    expect(fallback.u).toEqual([1, 0, 0])
    expect(fallback.v).toEqual([0, 1, 0])
    const xAxis = stepBasisInPlane([1, 0, 0])
    expect(xAxis.u).toEqual([0, 0, 1])
    expect(xAxis.v).toEqual([0, -1, 0])
  })

  it('reports cap faces and cylinder radii on prismatic fixtures', () => {
    const box = parseStepText(readStepFixture('box_boss.step'))
    const boxIndex = buildStepGeomIndex(box)
    const caps = stepCapFaces(boxIndex, { axis: 'z' })
    expect(caps.map((c) => [c.faceId, c.level, c.sign, c.outer.length, c.holes.map((h) => h.length)])).toEqual([
      [213, 40, 1, 5, [129]],
      [342, 0, -1, 5, []],
      [431, 90, 1, 129, []],
    ])
    expect(stepCylinderRadii(boxIndex, { axis: 'z' })).toEqual([30])
    // x caps exist for box_boss too (two rectangular ends of the prism) and are axis-specific
    const xCaps = stepCapFaces(boxIndex, { axis: 'x' })
    expect(xCaps.map((c) => [c.faceId, c.level, c.sign, c.holes.map((h) => h.length)])).toEqual([
      [17, 0, -1, []],
      [369, 150, 1, []],
    ])

    const pneu = buildStepGeomIndex(parseStepText(readStepFixture('Pneu_rebuilt.step')))
    expect(stepCylinderRadii(pneu, { axis: 'x' })).toEqual([3.45, 3.7, 6])
    expect(stepCylinderRadii(pneu, { axis: 'z' })).toEqual([])
    const pneuCaps = stepCapFaces(pneu, { axis: 'x' })
    expect(pneuCaps.map((c) => [c.faceId, Math.round(c.level * 100) / 100, c.sign, c.holes.length])).toEqual([
      [105, 1.15, 1, 1],
      [195, 0.2, -1, 1],
      [285, -0.2, 1, 1],
      [375, -1.15, -1, 1],
      [465, -1.65, -1, 1],
      [662, 1.65, 1, 1],
    ])
  })

  it('chains closed loops and computes polygon areas', () => {
    expect(stepPolyArea2([[0, 0], [2, 0], [2, 3], [0, 3]])).toBe(6)
    expect(STEP_AXES).toEqual({
      x: { ai: 0, iu: 1, iv: 2 },
      y: { ai: 1, iu: 0, iv: 2 },
      z: { ai: 2, iu: 0, iv: 1 },
    })
    const index = buildStepGeomIndex(parseStepText(SQUARE_LOOP_FIXTURE))
    // loop #80 lists edges out of order and reversed: chaining must reorder and orient them
    expect(stepChainLoop(index, 80)).toEqual([
      [0, 0, 0],
      [10, 0, 0],
      [10, 0, 5],
      [0, 0, 5],
      [0, 0, 0],
    ])
    expect(stepChainLoop(index, 999)).toEqual([])
  })

  it('analyzeStepGeometry uses the clean point table and resolves edge curves', () => {
    const data = analyzeStepGeometry(TWO_D_POINTS_FIXTURE)
    expect(data.point_count_3d).toBe(3)
    expect(data.bbox.z).toEqual([0, 2])
    expect(data.faces.length).toBe(1)
    const edges = data.faces[0]!.loops[0]!.edges
    expect(new Set(edges.map((e) => e.type))).toEqual(new Set(['LINE', 'CIRCLE']))
    const circle = edges.find((e) => e.type === 'CIRCLE')!
    expect(circle.radius).toBe(2)
    expect(circle.ccw_sweep_deg).not.toBeUndefined()
    // LINE #31 points along #20 = (0,0,1), not along p1->p2: the vector wins, like Python
    expect(edges.find((e) => e.type === 'LINE')!.direction).toEqual([0, 0, 1])
  })

  it('extracts refs from value trees in source order', () => {
    expect(stepRefsOf({ kind: 'list', items: [{ kind: 'ref', id: 3 }, { kind: 'typed', name: 'X', items: [{ kind: 'ref', id: 7 }] }] })).toEqual([3, 7])
    expect(stepRefsOf({ kind: 'string', value: 'a' })).toEqual([])
  })

  it('accepts models/bytes via stepModelOf and flattens numbers via stepNumbersOf', () => {
    const text = readStepFixture('box_boss.step')
    const parsed = parseStepText(text)
    const model = stepModelOf(parsed)
    expect(model).toBe(parsed)
    expect(stepModelOf(text).entities.size).toBe(parsed.entities.size)
    expect(stepModelOf(new TextEncoder().encode(text)).entities.size).toBe(parsed.entities.size)
    expect(
      stepNumbersOf({
        kind: 'typed',
        name: 'X',
        items: [
          { kind: 'number', value: 1.5, raw: '1.5' },
          { kind: 'list', items: [{ kind: 'number', value: -2, raw: '-2' }] },
        ],
      }),
    ).toEqual([1.5, -2])
    expect(stepNumbersOf(undefined)).toEqual([])
  })

  it('honors origin and samples options on cap faces, chains, radii and edge polylines', () => {
    const index = buildStepGeomIndex(parseStepText(SQUARE_LOOP_FIXTURE))
    const origin: [number, number, number] = [1, 2, 3]
    expect(stepEdgePoly(index, 60, { samples: 2, origin })).toEqual([
      [1, 2, 3],
      [11, 2, 3],
    ])
    expect(stepChainLoop(index, 80, { samples: 2, origin })[0]).toEqual([1, 2, 3])
    // A plane whose normal is z has no x-axis caps, and its cylinder is z-aligned too.
    const plane = buildStepGeomIndex(parseStepText(PLANE_FIXTURE))
    expect(stepCapFaces(plane, { axis: 'x', origin, samples: 8 })).toEqual([])
    expect(stepCylinderRadii(plane, { axis: 'x', origin })).toEqual([])
    expect(stepCylinderRadii(plane, { axis: 'z' })).toEqual([4.5])
  })
})

const FIXTURE_NAMES = ['box_boss', 'cube5', 'Dir_A', 'Pneu_rebuilt'] as const

/**
 * The frozen Python oracle `analyze_geom.py` only dereferences SURFACE_CURVE wrappers,
 * not SEAM_CURVE ones, so edges whose EDGE_CURVE points at a SEAM_CURVE come out as
 * `type: null` without analytic fields. Faijs resolves those wrappers too (a strict
 * improvement, matching `extractStepGeometry`); project the report back to the oracle's
 * shape so the rest of the JSON is still compared field for field.
 */
function projectSeamCurvesForOracle(report: StepGeomReport, text: string): StepGeomReport {
  const entities = parseStepText(text).entities
  const { bboxTextApprox: _bboxTextApprox, ...reportBase } = report
  return {
    ...reportBase,
    faces: report.faces.map((face) => ({
      ...face,
      loops: face.loops.map((loop) => {
        // `orderedEdges` / `points` / `closed` are additive faijs fields; the
        // frozen Python oracle only carries the original loop shape.
        const { orderedEdges: _orderedEdges, points: _points, closed: _closed, ...loopBase } = loop
        return {
          ...loopBase,
          edges: loop.edges.map((edge) => {
            // Angle radian mirrors are additive faijs fields; the frozen Python
            // oracle only carries the original degree fields.
            const {
              start_angle_rad: _startAngleRad,
              end_angle_rad: _endAngleRad,
              ccw_sweep_rad: _ccwSweepRad,
              ...edgeBase
            } = edge
            if (edge.curve === null) return edgeBase
            if (entities.get(edge.curve)?.type !== 'SEAM_CURVE') return edgeBase
            return {
              edge: edge.edge,
              curve: edge.curve,
              type: null,
              v1: edge.v1,
              v2: edge.v2,
              p1: edge.p1,
              p2: edge.p2,
              ...(edge.oriented === undefined ? {} : { oriented: edge.oriented }),
            }
          }),
        }
      }),
    })),
  }
}

describe.each(FIXTURE_NAMES)('step-geom golden: %s', (name) => {
  const text = readStepFixture(`${name}.step`)

  it('summary matches the Python stepgeom.py oracle', () => {
    const oracle = readOracle<{
      entities: number
      points: number
      edges: number
      loops: number
      faces: number
      solids: number
      bbox_textpoints_approx: { x: [number, number]; y: [number, number]; z: [number, number] }
      bbox_note: string
      face_surface_types: Record<string, number>
      plane_normals: Record<string, number>
      cyl_radii: Record<string, number>
      cyl_axes: Record<string, number>
    }>(`${name}.stepgeom.json`)
    const summary = summarizeStepGeometry(text)
    expect(summary.entities).toBe(oracle.entities)
    expect(summary.points).toBe(oracle.points)
    expect(summary.edges).toBe(oracle.edges)
    expect(summary.loops).toBe(oracle.loops)
    expect(summary.faces).toBe(oracle.faces)
    expect(summary.solids).toBe(oracle.solids)
    expect(summary.bboxTextPoints).toEqual(oracle.bbox_textpoints_approx)
    expect(summary.bboxNote).toBe(oracle.bbox_note)
    expect(summary.faceTypes).toEqual(oracle.face_surface_types)
    expectTupleMultisetMatch(
      summary.planeNormals.map((e) => ({ vec: e.normal, count: e.count })),
      oracle.plane_normals,
    )
    expectNumberMultisetMatch(
      summary.cylinderRadii.map((e) => ({ value: e.radius, count: e.count })),
      oracle.cyl_radii,
    )
    expectTupleMultisetMatch(
      summary.cylinderAxes.map((e) => ({ vec: e.axis, count: e.count })),
      oracle.cyl_axes,
    )
    expect(summary.units.length).toBeGreaterThan(0)
    expect(summary.warnings).toEqual([])
    // parsed-model input must give the same summary
    expect(summarizeStepGeometry(parseStepText(text)).faces).toBe(summary.faces)
  })

  it('analyzeStepGeometry matches the Python analyze_geom.py oracle', () => {
    const oracle = readOracle(`${name}.geom.json`)
    const report = analyzeStepGeometry(text, { file: `${name}.step` })
    assertJsonClose(projectSeamCurvesForOracle(report, text), oracle)
  })

  it('analyzeStepGeometry honors the face filter and local origin', () => {
    const oracle = readOracle<{ faces: Array<{ id: number }>; bbox: { x: [number, number]; y: [number, number]; z: [number, number] }; trimmed_curves: unknown[] }>(`${name}.geom.json`)
    const firstFaceId = oracle.faces[0]!.id
    const filtered = analyzeStepGeometry(text, { faces: [firstFaceId] })
    expect(filtered.faces.map((f) => f.id)).toEqual([firstFaceId])
    assertJsonClose(projectSeamCurvesForOracle(filtered, text).faces[0], oracle.faces[0])

    const offset: [number, number, number] = [10, -20, 30]
    const shifted = analyzeStepGeometry(text, { origin: offset })
    expect(shifted.bbox.x[0]).toBeCloseTo(oracle.bbox.x[0] + offset[0], 6)
    expect(shifted.bbox.x[1]).toBeCloseTo(oracle.bbox.x[1] + offset[0], 6)
    expect(shifted.bbox.y[0]).toBeCloseTo(oracle.bbox.y[0] + offset[1], 6)
    expect(shifted.bbox.z[1]).toBeCloseTo(oracle.bbox.z[1] + offset[2], 6)
    expect(shifted.faces.length).toBe(oracle.faces.length)
  })
})

describe('step-geom golden report text', () => {
  it('formatAnalyzeGeometryReport matches analyze_geom.py output (box_boss)', () => {
    const textFile = `${STEP_REVERSE_FIXTURES}box_boss.step`
    const text = readStepFixture('box_boss.step')
    const report = projectSeamCurvesForOracle(analyzeStepGeometry(text, { file: textFile }), text)
    const oracleText = readFileSync(`${STEP_REVERSE_FIXTURES}box_boss.geom.txt`, 'utf8').replace(/\r\n/g, '\n')
    const actualLines = formatAnalyzeGeometryReport(report).split('\n')
    const oracleLines = oracleText.split('\n')
    const normalizeBboxLabel = (line: string) => line.replace(/^bbox \(text approx\):/, 'bbox:')
    expect(actualLines[0]).toBe(`file: ${textFile}`)
    expect(actualLines.slice(1).map(normalizeBboxLabel)).toEqual(oracleLines.slice(1))
  })

  it('formatAnalyzeGeometryReport matches analyze_geom.py output (Pneu_rebuilt)', () => {
    const textFile = `${STEP_REVERSE_FIXTURES}Pneu_rebuilt.step`
    const text = readStepFixture('Pneu_rebuilt.step')
    const report = projectSeamCurvesForOracle(analyzeStepGeometry(text, { file: textFile }), text)
    const oracleText = readFileSync(`${STEP_REVERSE_FIXTURES}Pneu_rebuilt.geom.txt`, 'utf8').replace(/\r\n/g, '\n')
    const actualLines = formatAnalyzeGeometryReport(report).split('\n')
    const oracleLines = oracleText.split('\n')
    const normalizeBboxLabel = (line: string) => line.replace(/^bbox \(text approx\):/, 'bbox:')
    expect(actualLines[0]).toBe(`file: ${textFile}`)
    expect(actualLines.slice(1).map(normalizeBboxLabel)).toEqual(oracleLines.slice(1))
  })

  it('resolves SEAM_CURVE edges that the Python oracle leaves untyped', () => {
    const text = readStepFixture('Pneu_rebuilt.step')
    const report = analyzeStepGeometry(text)
    const edges = report.faces.flatMap((f) => f.loops.flatMap((l) => l.edges))
    const seamLine = edges.find((e) => e.edge === 55)
    expect(seamLine?.type).toBe('LINE')
    expect(seamLine?.direction).toEqual([-1, 0, 0])
    // two CIRCLE edges are wrapped in SEAM_CURVE in this fixture
    const seamCircles = edges.filter((e) => e.type === 'CIRCLE' && e.curve !== null)
    expect(seamCircles.length).toBeGreaterThan(0)
    expect(seamCircles.some((e) => e.center !== null && e.radius === 0.4)).toBe(true)
  })
})

describe('trimmed curves and 2D section STEP parsing', () => {
  const TRIMMED_FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('trimmed fixture'),'2;1');
FILE_NAME('trimmed.step','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#10=CARTESIAN_POINT('',(0.,0.,0.));
#11=CARTESIAN_POINT('',(10.,0.,0.));
#12=CARTESIAN_POINT('',(0.,0.,0.));
#13=CARTESIAN_POINT('',(5.,0.,0.));
#14=CARTESIAN_POINT('',(0.,5.,0.));
#20=DIRECTION('',(1.,0.,0.));
#21=VECTOR('',#20,1.);
#22=LINE('',#12,#21);
#23=TRIMMED_CURVE('',#22,(#10),(#11),.T.,.CARTESIAN.);
#30=DIRECTION('',(0.,0.,1.));
#31=DIRECTION('',(1.,0.,0.));
#32=AXIS2_PLACEMENT_3D('',#12,#30,#31);
#33=CIRCLE('',#32,5.);
#34=TRIMMED_CURVE('',#33,(#13),(#14),.T.,.CARTESIAN.);
#40=GEOMETRIC_SET('',(#23,#34));
#41=GEOMETRIC_CURVE_SET('',(#40));
ENDSEC;
END-ISO-10303-21;
`

  it('parses trimmed line and arc exactly', () => {
    const res = extractStepTrimmedCurves(TRIMMED_FIXTURE)
    expect(res.warnings).toEqual([])
    expect(res.curves.length).toBe(2)
    const [line, arc] = res.curves
    if (line?.kind !== 'line' || arc?.kind !== 'arc') throw new Error('unexpected curve kinds')
    expect(line.start).toEqual([0, 0, 0])
    expect(line.end).toEqual([10, 0, 0])
    expect(arc.radius).toBeCloseTo(5)
    expect(arc.startAngle).toBeCloseTo(0, 6)
    expect(arc.endAngle).toBeCloseTo(90, 6)
    expect(arc.start[0]).toBeCloseTo(5, 6)
    expect(arc.end[1]).toBeCloseTo(5, 6)
    expect(arc.ccw).toBe(true)
    expect(arc.normal).toEqual([0, 0, 1])
  })

  it('warns on unsupported trimmed-curve bases', () => {
    const bad = TRIMMED_FIXTURE.replace(
      "#22=LINE('',#12,#21);",
      "#22=B_SPLINE_CURVE('',1,(#10,#11),.UNSPECIFIED.,.F.,.F.);",
    )
    const res = extractStepTrimmedCurves(bad)
    expect(res.warnings.some((w) => w.startsWith('unsupported-basis:'))).toBe(true)
    expect(res.curves.length).toBe(1)
  })

  it('supports parameter trims and origin offset', () => {
    const paramTrim = TRIMMED_FIXTURE.replace(
      "#23=TRIMMED_CURVE('',#22,(#10),(#11),.T.,.CARTESIAN.);",
      "#24=PARAMETER_VALUE(2.5);\n#23=TRIMMED_CURVE('',#22,(PARAMETER_VALUE(1.0)),(#24),.T.,.PARAMETER.);",
    )
    const res = extractStepTrimmedCurves(paramTrim)
    const line = res.curves[0]
    if (!line || line.kind !== 'line') throw new Error('expected line')
    expect(line.start).toEqual([1, 0, 0])
    expect(line.end).toEqual([2.5, 0, 0])

    const shifted = extractStepTrimmedCurves(TRIMMED_FIXTURE, { origin: [1, 2, 3] })
    const shiftedLine = shifted.curves[0]
    const shiftedArc = shifted.curves[1]
    if (!shiftedLine || shiftedLine.kind !== 'line' || !shiftedArc || shiftedArc.kind !== 'arc') {
      throw new Error('expected line and arc')
    }
    expect(shiftedLine.start).toEqual([1, 2, 3])
    expect(shiftedLine.end).toEqual([11, 2, 3])
    expect(shiftedArc.center).toEqual([1, 2, 3])
    expect(shiftedArc.start[0]).toBeCloseTo(6, 6)
    expect(shiftedArc.end[1]).toBeCloseTo(7, 6)

    // clockwise arc: sense flag reverses ccw
    const cw = TRIMMED_FIXTURE.replace(
      "#34=TRIMMED_CURVE('',#33,(#13),(#14),.T.,.CARTESIAN.);",
      "#34=TRIMMED_CURVE('',#33,(#13),(#14),.F.,.CARTESIAN.);",
    )
    const cwRes = extractStepTrimmedCurves(cw)
    const cwArc = cwRes.curves[1]
    if (!cwArc || cwArc.kind !== 'arc') throw new Error('expected arc')
    expect(cwArc.ccw).toBe(false)
    expect(cwArc.startAngle).toBeCloseTo(0, 6)
    expect(cwArc.endAngle).toBeCloseTo(90, 6)
  })

  it('warns when a STEP has neither curve sets nor edge curves', () => {
    const bare = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('empty'),'2;1');
FILE_NAME('empty.step','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));
ENDSEC;
END-ISO-10303-21;
`
    const res = extractStepTrimmedCurves(bare)
    expect(res.curves).toEqual([])
    expect(res.warnings).toEqual(['no-geometric-curve-set'])
  })

  it('accepts bytes and parsed models as input', () => {
    const bytes = new TextEncoder().encode(TRIMMED_FIXTURE)
    expect(extractStepTrimmedCurves(bytes).curves).toEqual(extractStepTrimmedCurves(TRIMMED_FIXTURE).curves)
    expect(extractStepTrimmedCurves(parseStepText(TRIMMED_FIXTURE)).curves.length).toBe(2)
    const summaryFromText = summarizeStepGeometry(TWO_D_POINTS_FIXTURE)
    const summaryFromBytes = summarizeStepGeometry(new TextEncoder().encode(TWO_D_POINTS_FIXTURE).buffer)
    expect(summaryFromBytes).toEqual(summaryFromText)
    const reportFromModel = analyzeStepGeometry(parseStepText(TWO_D_POINTS_FIXTURE))
    expect(reportFromModel.faces.length).toBe(1)
    expect(() => summarizeStepGeometry(42 as unknown as string)).toThrow(TypeError)
  })
})