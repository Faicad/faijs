/**
 * @vitest-environment node
 *
 * P1 验收：内核解析读面（L1 `curveData` / `surfaceData`）、`faceDetails` / `edgeDetails`
 * 补齐与 `cad.edgeDetails`、`cad.sections` 精确 `segments`、`sectionsToJson` 的
 * `'segments'` 档、`profileFromRings({ exact:true })`、`compareSections` 精确段比对。
 *
 * 角度字段一律为度（测试内用 toRadians 转换后做三角函数计算）。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { registerBrepkitBrepEngine } from '../../src/brep/engine/adapters/brepkit'
import { disposeBrepkit } from '../../src/brepkit-kernel/brepkitKernel'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { configureBackends, CONTRACT_VERSION } from '../../src/runtime-state'
import { brepOf, fromBrep } from '../../src/shape'
import { solidToShape } from '../../src/brep/brep-ops'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { faceDetails, edgeDetails } from '../../src/api/measure-query'
import { sections } from '../../src/api/sections/sections'
import { profileFromRings } from '../../src/api/sections/profile-from-rings'
import { sectionsToJson } from '../../src/api/sections/sections-to-json'
import { compareSections } from '../../src/api/sections/compare'
import { normalizeRings } from '../../src/api/sections/contract'
import type { SectionArcSegment, SectionOtherSegment, SectionSegment } from '../../src/api/sections/contract'
import { toRadians } from '../../src/units'

function configureWith(primitives: unknown, id: string): void {
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: id },
    kernel: { brep: primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: {} as never,
  } as never)
}

function wrap(handle: BrepHandle): Shape {
  const kernel = getBrepApi()
  return fromBrep(solidToShape(kernel, handle), { solid: handle })
}

function boxShape(w = 10, d = 10, h = 10): Shape {
  return wrap(getBrepApi().makeBox(w, d, h))
}

function cylinderShape(r: number, h: number, dx = 0, dy = 0, dz = 0): Shape {
  const kernel = getBrepApi()
  let hd = kernel.makeCylinder(r, h)
  if (dx !== 0 || dy !== 0 || dz !== 0) hd = kernel.translate(hd, dx, dy, dz)
  return wrap(hd)
}

function areaOfSegments(segs: SectionSegment[]): number {
  let s = 0
  for (const seg of segs) {
    if (seg.kind === 'line') {
      s += seg.x1 * seg.y2 - seg.x2 * seg.y1
    } else if (seg.kind === 'arc') {
      const a1 = toRadians(seg.startDeg)
      const a2 = toRadians(seg.endDeg)
      // Green's theorem: ∫(x dy − y dx)/2 for x = cx + r cos t, y = cy + r sin t
      // = 0.5 * [ r·cx (sin a2 − sin a1) − r·cy (cos a2 − cos a1) + r² (a2 − a1) ]
      s += seg.r * seg.cx * (Math.sin(a2) - Math.sin(a1)) - seg.r * seg.cy * (Math.cos(a2) - Math.cos(a1)) + seg.r * seg.r * (a2 - a1)
    } else {
      s += seg.x1 * seg.y2 - seg.x2 * seg.y1
    }
  }
  return s / 2
}

describe('occt: L1 curveData / surfaceData 与 faceDetails/edgeDetails', () => {
  beforeAll(async () => {
    await initOcctWasm()
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    configureWith((await getActiveBrepEngine()).primitives, 'occt')
  }, 120000)

  it('faceDetails: box 6 面均为 plane，朝外法向为轴对齐单位向量且两两相反', () => {
    const details = faceDetails(boxShape(10, 20, 30))
    expect(details).toHaveLength(6)
    let sum = [0, 0, 0]
    for (const d of details) {
      expect(d.surfaceType).toBe('plane')
      expect(d.params?.kind).toBe('plane')
      expect(d.normal).toBeDefined()
      const n = d.normal!
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 9)
      // axis-aligned: exactly one component is ±1
      const nonZero = n.filter((v) => Math.abs(v) > 1e-9)
      expect(nonZero).toHaveLength(1)
      expect(Math.abs(nonZero[0]!)).toBeCloseTo(1, 9)
      sum = [sum[0]! + n[0], sum[1]! + n[1], sum[2]! + n[2]]
    }
    expect(Math.hypot(sum[0]!, sum[1]!, sum[2]!)).toBeLessThan(1e-9)
    // outward normals of the 6 box faces: ±x, ±y, ±z
    const keys = details.map((d) => d.normal!.map((v) => (Math.abs(v) > 0.5 ? Math.sign(v) : 0)).join(',')).sort()
    expect(keys).toEqual(['-1,0,0', '0,-1,0', '0,0,-1', '0,0,1', '0,1,0', '1,0,0'])
  })

  it('faceDetails: cylinder 面给出 radius/axis/location/params，端盖法向 ±z', () => {
    const details = faceDetails(cylinderShape(5, 10))
    const cyl = details.find((d) => d.surfaceType === 'cylinder')!
    expect(cyl).toBeDefined()
    expect(cyl.radius).toBeCloseTo(5, 9)
    expect(cyl.axis).toEqual([0, 0, 1])
    expect(cyl.location).toEqual([0, 0, 0])
    expect(cyl.params?.kind).toBe('cylinder')
    expect(cyl.params?.radius).toBeCloseTo(5, 9)
    expect(Math.hypot(cyl.normal![0], cyl.normal![1], cyl.normal![2])).toBeCloseTo(1, 9)
    expect(Math.abs(cyl.normal![2]!)).toBeLessThan(1e-9)
    const planes = details.filter((d) => d.surfaceType === 'plane')
    expect(planes).toHaveLength(2)
    const zs = planes.map((p) => p.normal![2]).sort((a, b) => a - b)
    expect(zs[0]).toBeCloseTo(-1, 9)
    expect(zs[1]).toBeCloseTo(1, 9)
  })

  it('edgeDetails: cylinder 两条 circle 边给出圆心 z=0/10、半径 5、轴向 +z、参数域 2π', () => {
    const edges = edgeDetails(cylinderShape(5, 10))
    const circles = edges.filter((e) => e.curveKind === 'circle')
    expect(circles).toHaveLength(2)
    for (const e of circles) {
      expect(e.curve?.kind).toBe('circle')
      expect(e.curve?.radius).toBeCloseTo(5, 9)
      expect(Math.abs(e.curve!.axis![2]!)).toBeCloseTo(1, 9)
      expect(e.b - e.a).toBeCloseTo(2 * Math.PI, 9)
      expect(Math.hypot(e.p1[0] - e.curve!.center![0], e.p1[1] - e.curve!.center![1])).toBeCloseTo(5, 9)
    }
    const centers = circles.map((e) => e.curve!.center![2]!).sort((a, b) => a - b)
    expect(centers[0]).toBeCloseTo(0, 9)
    expect(centers[1]).toBeCloseTo(10, 9)
  })

  it('edgeDetails: box 12 条 line 边，端点均为顶点且长度 10/20/30', () => {
    const edges = edgeDetails(boxShape(10, 20, 30))
    expect(edges).toHaveLength(12)
    const lens: number[] = []
    for (const e of edges) {
      expect(e.curveKind).toBe('line')
      expect(e.curve?.kind).toBe('line')
      const d = e.curve!.direction!
      expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(1, 9)
      const len = Math.hypot(e.p2[0] - e.p1[0], e.p2[1] - e.p1[1], e.p2[2] - e.p1[2])
      expect(len).toBeCloseTo(Math.abs(e.b - e.a), 9)
      lens.push(Math.round(len))
    }
    expect(lens.sort((a, b) => a - b)).toEqual([10, 10, 10, 10, 20, 20, 20, 20, 30, 30, 30, 30])
  })
})

describe('occt: cad.sections 精确 segments', () => {
  beforeAll(async () => {
    await initOcctWasm()
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    configureWith((await getActiveBrepEngine()).primitives, 'occt')
  }, 120000)

  it('box 截面 → 4 个 line 段，闭环，带符号面积 = +100', () => {
    const sec = sections(boxShape(10, 10, 10), { plane: { axis: 'z' }, levels: [5] })
    const ring = sec.levels[0]!.rings[0]!
    const segs = ring.segments
    expect(segs).toBeDefined()
    expect(segs).toHaveLength(4)
    for (const s of segs!) expect(s.kind).toBe('line')
    expect(areaOfSegments(segs!)).toBeCloseTo(100, 9)
    // closed: segment i end == next start
    for (let i = 0; i < segs!.length; i++) {
      const a = segs![i]!
      const b = segs![(i + 1) % segs!.length]!
      if (a.kind === 'line' && b.kind === 'line') {
        expect(a.x2).toBeCloseTo(b.x1, 9)
        expect(a.y2).toBeCloseTo(b.y1, 9)
      }
    }
    // canonical start = lexicographic min vertex
    const starts = segs!.map((s) => (s.kind === 'line' ? [s.x1, s.y1] : [0, 0]))
    const minX = Math.min(...starts.map((p) => p[0]!))
    expect(starts[0]![0]).toBeCloseTo(minX, 9)
  })

  it('cylinder 截面 → 单个 arc 段（360°、度数、r=5、ccw=true），面积 = πr²', () => {
    const sec = sections(cylinderShape(5, 10), { plane: { axis: 'z' }, levels: [5] })
    const ring = sec.levels[0]!.rings[0]!
    expect(ring.segments).toHaveLength(1)
    const arc = ring.segments![0]! as SectionArcSegment
    expect(arc.kind).toBe('arc')
    expect(arc.cx).toBeCloseTo(0, 9)
    expect(arc.cy).toBeCloseTo(0, 9)
    expect(arc.r).toBeCloseTo(5, 9)
    expect(arc.ccw).toBe(true)
    expect(Math.abs(arc.endDeg - arc.startDeg)).toBeCloseTo(360, 9)
    expect(Math.abs(arc.startDeg)).toBeLessThan(1e-9)
    expect(areaOfSegments(ring.segments!)).toBeCloseTo(Math.PI * 25, 9)
  })

  it('带圆柱孔截面：外环 4 line + 孔环 arc（CW、负面积、扫角 −360°）', () => {
    const kernel = getBrepApi()
    const base = kernel.makeBox(10, 20, 30)
    const pin = kernel.translate(kernel.makeCylinder(2, 40), 5, 10, -5)
    const cut = kernel.cut(base, pin)
    const sec = sections(wrap(cut), { plane: { axis: 'z' }, levels: [15] })
    const rings = sec.levels[0]!.rings
    expect(rings).toHaveLength(2)
    expect(rings[0]!.isHole).toBe(false)
    expect(rings[1]!.isHole).toBe(true)
    expect(rings[0]!.segments).toHaveLength(4)
    const holeSeg = rings[1]!.segments![0]! as SectionArcSegment
    expect(holeSeg.kind).toBe('arc')
    expect(holeSeg.r).toBeCloseTo(2, 9)
    expect(holeSeg.cx).toBeCloseTo(5, 9)
    expect(holeSeg.cy).toBeCloseTo(10, 9)
    expect(holeSeg.ccw).toBe(false)
    expect(holeSeg.endDeg - holeSeg.startDeg).toBeCloseTo(-360, 9)
    expect(areaOfSegments(rings[1]!.segments!)).toBeCloseTo(-Math.PI * 4, 9)
    expect(areaOfSegments(rings[0]!.segments!)).toBeCloseTo(200, 9)
  })

  it('sectionsToJson: segments 档无 pts 有 segments；rings 档无 segments；all 档两者都有', () => {
    const sec = sections(cylinderShape(5, 10), { plane: { axis: 'z' }, levels: [5] })
    type J = { levels: Array<{ rings: Array<Record<string, unknown>> }> }
    const segJson = JSON.parse(sectionsToJson(sec, { fields: 'segments' })) as J
    const ringS = segJson.levels[0]!.rings[0]!
    expect(ringS.pts).toBeUndefined()
    expect(Array.isArray(ringS.segments)).toBe(true)
    expect((ringS.segments as Array<{ kind: string }>)[0]!.kind).toBe('arc')
    const ringsJson = JSON.parse(sectionsToJson(sec, { fields: 'rings' })) as J
    const ringR = ringsJson.levels[0]!.rings[0]!
    expect(Array.isArray(ringR.pts)).toBe(true)
    expect(ringR.segments).toBeUndefined()
    const allJson = JSON.parse(sectionsToJson(sec)) as J
    const ringA = allJson.levels[0]!.rings[0]!
    expect(Array.isArray(ringA.pts)).toBe(true)
    expect(Array.isArray(ringA.segments)).toBe(true)
  })

  it('profileFromRings exact:true：圆弧用 centerSweepArc 直接成面，面积 = πr²', () => {
    const sec = sections(cylinderShape(5, 10), { plane: { axis: 'z' }, levels: [5] })
    const profs = profileFromRings(sec, { exact: true })
    expect(profs).toHaveLength(1)
    const kernel = getBrepApi()
    const h = brepOf(profs[0]!) as BrepHandle
    expect(kernel.getSurfaceArea(h)).toBeCloseTo(Math.PI * 25, 6)
    // 整圆被拆成两段弧边（整圆构边规则）
    expect(kernel.getSubShapes(h, 'edge')).toHaveLength(2)
  })

  it('profileFromRings exact:true 带孔截面：外环线 + 孔环弧，面积 = 200 − 4π', () => {
    const kernel = getBrepApi()
    const base = kernel.makeBox(10, 20, 30)
    const pin = kernel.translate(kernel.makeCylinder(2, 40), 5, 10, -5)
    const sec = sections(wrap(kernel.cut(base, pin)), { plane: { axis: 'z' }, levels: [15] })
    const profs = profileFromRings(sec, { exact: true })
    expect(profs).toHaveLength(1)
    expect(kernel.getSurfaceArea(brepOf(profs[0]!) as BrepHandle)).toBeCloseTo(200 - Math.PI * 4, 6)
  })

  it('profileFromRings exact:true 与 resample 互斥；缺 segments 报 E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE', () => {
    const sec = sections(cylinderShape(5, 10), { plane: { axis: 'z' }, levels: [5] })
    expect(() => profileFromRings(sec, { exact: true, resample: 12 })).toThrow(/E_SECTIONS_BAD_INPUT/)
    const noSeg = structuredClone(sec)
    delete noSeg.levels[0]!.rings[0]!.segments
    expect(() => profileFromRings(noSeg, { exact: true })).toThrow(/E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE/)
  })

  it('compareSections 可选精确段比对：同件 EQUAL + segmentsMatch:true；半径微差 → segmentsMatch:false → DIFFERENT', () => {
    const a = sections(cylinderShape(5, 10), { plane: { axis: 'z' }, levels: [5] })
    const same = compareSections(a, a)
    expect(same.levels[0]!.segmentsMatch).toBe(true)
    expect(same.verdict).toBe('EQUAL')
    const b = sections(cylinderShape(5.001, 10), { plane: { axis: 'z' }, levels: [5] })
    const report = compareSections(a, b)
    expect(report.levels[0]!.segmentsMatch).toBe(false)
    expect(report.levels[0]!.pass).toBe(false)
    expect(report.verdict).toBe('DIFFERENT')
    // 不含精确段的一侧（无 segments）不受影响
    const meshLike = structuredClone(a)
    for (const r of meshLike.levels[0]!.rings) delete r.segments
    expect(compareSections(a, meshLike).levels[0]!.segmentsMatch).toBe(false)
    expect(compareSections(meshLike, meshLike).levels[0]!.segmentsMatch).toBeUndefined()
  })
})

describe('normalizeRings: segments 随环翻转/轮转', () => {
  it('CW 方环 → 翻成 CCW 且段循环序起点为字典序最小顶点', () => {
    const rawPts = [[0, 0], [0, 10], [10, 10], [10, 0]] as Array<[number, number]>
    const rawSegs: SectionSegment[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 10 },
      { kind: 'line', x1: 0, y1: 10, x2: 10, y2: 10 },
      { kind: 'line', x1: 10, y1: 10, x2: 10, y2: 0 },
      { kind: 'line', x1: 10, y1: 0, x2: 0, y2: 0 },
    ]
    const rings = normalizeRings([{ pts: rawPts, segments: rawSegs }], { digits: 4 })
    const segs = rings[0]!.segments!
    expect(segs[0]).toEqual({ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 })
    expect(segs[1]).toEqual({ kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 })
    expect(rings[0]!.area).toBeCloseTo(100, 6)
  })

  it('CW 圆弧环 → 翻转 ccw 与扫角方向；单段起点为角度换算后的起点', () => {
    const cwPts: Array<[number, number]> = [[5, 0], [0, -5], [-5, 0], [0, 5]]
    const arc: SectionArcSegment = {
      kind: 'arc', cx: 0, cy: 0, r: 5, startDeg: 0, endDeg: -360, ccw: false,
      x1: 5, y1: 0, x2: 5, y2: 0,
      xm: -5, ym: 0, sweepDeg: 360, startRad: 0, endRad: -Math.PI * 2, sweepRad: Math.PI * 2,
    }
    const rings = normalizeRings([{ pts: cwPts, segments: [arc] }], { digits: 4 })
    const out = rings[0]!.segments![0]! as SectionArcSegment
    expect(out.ccw).toBe(true)
    expect(out.endDeg - out.startDeg).toBeCloseTo(360, 9)
    expect(rings[0]!.area).toBeGreaterThan(0)
  })

  it('CW 环含 spline 段 → 翻转时控制点倒序、knots 镜像反转、weights 同步倒序', () => {
    const cwPts: Array<[number, number]> = [[0, 0], [0, 4], [4, 4], [4, 0]]
    const spline: SectionOtherSegment = {
      kind: 'other',
      curve: 'bspline',
      x1: 4,
      y1: 0,
      x2: 0,
      y2: 0,
      spline: {
        degree: 1,
        poles: [[4, 0], [2, 0], [0, 0]],
        weights: [1, 1, 1],
        knots: [0, 2],
        multiplicities: [2, 2],
        periodic: false,
        rational: true,
        first: 0,
        last: 2,
      },
    }
    const rawSegs: SectionSegment[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 4 },
      { kind: 'line', x1: 0, y1: 4, x2: 4, y2: 4 },
      spline,
    ]
    const rings = normalizeRings([{ pts: cwPts, segments: rawSegs }], { digits: 4 })
    const outSegs = rings[0]!.segments!
    // CW reversed → cyclic order reversed & each flipped: [flip(spline), flip(line2), flip(line1)]
    // then rotate to canonical start (0,0) → starts with flip(line1): (0,0)→(0,4)? check via geometry
    const splineOut = outSegs.find((s) => s.kind === 'other') as SectionOtherSegment
    expect(splineOut).toBeDefined()
    expect(splineOut.x1).toBe(0)
    expect(splineOut.y1).toBe(0)
    expect(splineOut.x2).toBe(4)
    expect(splineOut.y2).toBe(0)
    expect(splineOut.spline!.poles).toEqual([[0, 0], [2, 0], [4, 0]])
    expect(splineOut.spline!.weights).toEqual([1, 1, 1])
    expect(splineOut.spline!.knots).toEqual([0, 2])
    expect(splineOut.spline!.multiplicities).toEqual([2, 2])
  })
})

describe('brepkit: curveData / surfaceData 与 sections 精确段一致', () => {
  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    configureWith((await getActiveBrepEngine()).primitives, 'brepkit')
  }, 120000)

  afterAll(() => {
    disposeBrepkit()
  })

  it('faceDetails: cylinder 面 radius=5、轴向 ±z、location 在轴上', () => {
    const details = faceDetails(cylinderShape(5, 10))
    const cyl = details.find((d) => d.surfaceType === 'cylinder')!
    expect(cyl).toBeDefined()
    expect(cyl.radius).toBeCloseTo(5, 9)
    expect(cyl.axis).toBeDefined()
    expect(Math.abs(cyl.axis![2]!)).toBeCloseTo(1, 9)
    expect(cyl.location).toBeDefined()
    expect(Math.hypot(cyl.location![0], cyl.location![1])).toBeLessThan(1e-9)
    expect(cyl.params?.kind).toBe('cylinder')
    expect(cyl.params?.radius).toBeCloseTo(5, 9)
  })

  it('faceDetails: box 6 面 plane，朝外法向轴对齐且两两相反', () => {
    const details = faceDetails(boxShape(10, 20, 30))
    expect(details).toHaveLength(6)
    const keys = details.map((d) => d.normal!.map((v) => (Math.abs(v) > 0.5 ? Math.sign(v) : 0)).join(',')).sort()
    expect(keys).toEqual(['-1,0,0', '0,-1,0', '0,0,-1', '0,0,1', '0,1,0', '1,0,0'])
    for (const d of details) expect(d.params?.kind).toBe('plane')
  })

  it('edgeDetails: box 12 条 line 与 occt 同长度集合；cylinder 两条 circle r=5、圆心 z=0/10', () => {
    const boxEdges = edgeDetails(boxShape(10, 20, 30))
    expect(boxEdges).toHaveLength(12)
    const lens = boxEdges.map((e) =>
      Math.round(Math.hypot(e.p2[0] - e.p1[0], e.p2[1] - e.p1[1], e.p2[2] - e.p1[2])),
    )
    expect(lens.sort((a, b) => a - b)).toEqual([10, 10, 10, 10, 20, 20, 20, 20, 30, 30, 30, 30])
    for (const e of boxEdges) {
      expect(e.curveKind).toBe('line')
      expect(e.curve?.kind).toBe('line')
    }
    const circles = edgeDetails(cylinderShape(5, 10)).filter((e) => e.curveKind === 'circle')
    expect(circles).toHaveLength(2)
    for (const e of circles) {
      expect(e.curve?.kind).toBe('circle')
      expect(e.curve?.radius).toBeCloseTo(5, 6)
      expect(Math.abs(e.curve!.axis![2]!)).toBeCloseTo(1, 6)
    }
    const zs = circles.map((e) => e.curve!.center![2]!).sort((a, b) => a - b)
    expect(zs[0]).toBeCloseTo(0, 6)
    expect(zs[1]).toBeCloseTo(10, 6)
  })

  it('sections: brepkit 截面按引擎自身输出如实给段（圆柱被测成折线弦 → 全部 line，闭环面积 ≈ πr²）', () => {
    const sec = sections(cylinderShape(5, 10), { plane: { axis: 'z' }, levels: [5] })
    const ring = sec.levels[0]!.rings[0]!
    expect(ring.segments).toBeDefined()
    expect(ring.segments!.length).toBeGreaterThan(8)
    for (const s of ring.segments!) expect(s.kind).toBe('line')
    // brepkit sectionByPlane 对曲面给出的是离散弦边：如实输出 line 段，不伪称圆弧
    expect(Math.abs(areaOfSegments(ring.segments!) - Math.PI * 25)).toBeLessThan(0.3)
  })
})