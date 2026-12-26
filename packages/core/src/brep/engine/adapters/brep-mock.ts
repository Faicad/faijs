/**
 * engine/adapters/memory — 内存模拟 BREP 引擎（第二引擎，引擎切换验证用）
 *
 *
 * 目的：证明「引擎可切换」——不是生产内核，是注册表机制的验证载体。
 * 与 occt 适配器（adapters/occt.ts）同构注册；同一段 faijs 代码在
 * occt / memory 两个引擎下都能执行（构造 → 变换 → 布尔 → 三角化 → 导出），
 * 通过 mock STEP 文本标记区分当前引擎。
 *
 * 实现形态：句柄为自增 number；每条形状记录 { kind, bbox, tag }。
 * 只实现引擎切换测试所需的方法面（原语/变换/布尔/网格化/导出），
 * 其余方法抛「not implemented」——缺失即暴露，绝不伪造（§7.5 语义）。
 */

import { registerBrepEngine, type BrepEngine } from '../registry'
import type {
  BrepBoundingBox,
  BrepCurveParameters,
  BrepEdgeData,
  BrepEvolutionData,
  BrepHandle,
  BrepMeshResult,
  BrepUvBounds,

} from '../types'
import type { BrepEngineApi, AssertSatisfiesBrepEngineApi } from '../primitives'
import { FaijsError } from '../../../api/faijs-error'

/** brep-mock engine registration id. */
export const BREP_MOCK_ENGINE_ID = 'brep_mock'

/** Internal shape record (the "solid" of an in-memory mock BREP). */
interface MemShape {
  kind: 'box' | 'sphere' | 'cylinder' | 'cone' | 'edge' | 'wire' | 'face' | 'solid' | 'compound'
  /** 轴对齐包围盒（近似真实几何，供 getBoundingBox / 导出用）。 */
  bbox: BrepBoundingBox
  /** 人类可读描述（导出标记用）。 */
  tag: string
  /**
   * 解析体积（mock 近似值；缺省时 getVolume 退回 bbox 体积）。
   *
   * 为什么需要：`getVolume` 原先只返回 bbox 体积——对**不相交**的两盒做 fuse 时
   * 合并 bbox 的体积 > 两体积之和，触发 api 层布尔体检的「结果 > 输入总和」不变量
   * （engine-switch 实测）。体积是布尔体检的核心证据，mock 既已声称覆盖布尔路径，
   * 就应在图元/布尔处给出不违反该不变量的近似值。
   */
  vol?: number
}

function bboxOf(_kind: MemShape['kind'], size: [number, number, number]): BrepBoundingBox {
  const [x, y, z] = size
  return { xmin: -x / 2, ymin: -y / 2, zmin: -z / 2, xmax: x / 2, ymax: y / 2, zmax: z / 2 }
}

/** 图元的解析体积（mock 近似；size 为 bbox 三边，回转体按对应半径换算）。 */
function primitiveVolume(kind: MemShape['kind'], size: [number, number, number]): number | undefined {
  const [x, y, z] = size
  switch (kind) {
    case 'box': return x * y * z
    case 'sphere': return (4 / 3) * Math.PI * Math.pow(x / 2, 3)
    case 'cylinder': return Math.PI * Math.pow(x / 2, 2) * z
    case 'cone': return (Math.PI * z / 3) * (Math.pow(x / 2, 2) + Math.pow(y / 2, 2) + (x / 2) * (y / 2))
    default: return undefined // face/edge/wire：无体积语义
  }
}

/** bbox 体积（vol 缺省时的回退口径）。 */
function bboxVol(b: BrepBoundingBox): number {
  return Math.max(0, b.xmax - b.xmin) * Math.max(0, b.ymax - b.ymin) * Math.max(0, b.zmax - b.zmin)
}

/** 1×1×1 单位盒三角化（8 顶点 / 12 三角形；memory 引擎的 meshShape 输出）。 */
const UNIT_BOX_POSITIONS = new Float32Array([
  -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
  -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
])
const UNIT_BOX_INDICES = new Uint32Array([
  0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
  1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
])

function unitBoxMesh(): BrepMeshResult {
  return {
    positions: new Float32Array(UNIT_BOX_POSITIONS),
    normals: new Float32Array(24), // 占位法线（切换测试不校验法线）
    indices: new Uint32Array(UNIT_BOX_INDICES),
    vertexCount: 8,
    triangleCount: 12,
  }
}

/**
 * Build an in-memory mock BREP engine (a BrepEngineApi subset).
 * @returns the mock in-memory BREP engine API.
 */
export function createBrepMockApi(): BrepEngineApi {
  const shapes = new Map<number, MemShape>()
  let nextHandle = 1

  const alloc = (shape: MemShape): BrepHandle => {
    const h = nextHandle as BrepHandle
    nextHandle += 1
    shapes.set(h, shape)
    return h
  }

  const need = (h: BrepHandle, method: string): MemShape => {
    const s = shapes.get(h)
    if (!s) throw new FaijsError('E_BREP_MOCK_UNKNOWN_HANDLE', `[brep-mock-engine] ${method}: unknown handle ${h}`, { hint: 'mock 引擎句柄未知（仅测试替身）：确认句柄由同一 mock 引擎创建且未提前释放。' })
    return s
  }

  const unsupported = (method: string): never => {
    throw new FaijsError('E_BREP_MOCK_UNIMPLEMENTED', `[brep-mock-engine] ${method}() not implemented — engine-switch test only`, { hint: 'mock 引擎未实现该方法（仅用于引擎切换测试），请改用真实引擎。' })
  }

  /** 布尔合并 bbox（fuse/cut/common 的近似包围盒）。 */
  const mergeBbox = (a: BrepBoundingBox, b: BrepBoundingBox): BrepBoundingBox => ({
    xmin: Math.min(a.xmin, b.xmin),
    ymin: Math.min(a.ymin, b.ymin),
    zmin: Math.min(a.zmin, b.zmin),
    xmax: Math.max(a.xmax, b.xmax),
    ymax: Math.max(a.ymax, b.ymax),
    zmax: Math.max(a.zmax, b.zmax),
  })

  /** 记录体积：优先解析值，缺省退回 bbox 体积。 */
  const volOfRec = (rec: MemShape): number => rec.vol ?? bboxVol(rec.bbox)


  const primitive = (
    kind: MemShape['kind'],
    size: [number, number, number],
    tag: string,
  ): BrepHandle => alloc({ kind, bbox: bboxOf(kind, size), vol: primitiveVolume(kind, size), tag })

  const primitives: import('../primitives').OcctBrepEngineApi = {
    // ── 生命周期 ──
    release: () => undefined,

    // ── 实体图元 ──
    makeBox: (dx, dy, dz) => primitive('box', [dx, dy, dz], `box ${dx}x${dy}x${dz}`),
    makeBoxFromCorners: (c1, c2) => primitive('box',
      [Math.abs(c2.x - c1.x), Math.abs(c2.y - c1.y), Math.abs(c2.z - c1.z)],
      `box (${c1.x},${c1.y},${c1.z})→(${c2.x},${c2.y},${c2.z})`),
    makeCylinder: (radius, height) => primitive('cylinder', [radius * 2, radius * 2, height], `cylinder r=${radius} h=${height}`),
    makeSphere: (radius) => primitive('sphere', [radius * 2, radius * 2, radius * 2], `sphere r=${radius}`),
    makeCone: (r1, r2, height) => primitive('cone', [Math.max(r1, r2) * 2, Math.max(r1, r2) * 2, height], `cone r1=${r1} r2=${r2} h=${height}`),
    makeRectangle: (width, height) => primitive('face', [width, height, 0], `rectangle ${width}x${height}`),

    // ── 造型运算 ──
    extrude: (shape, dx, dy, dz) => {
      const s = need(shape, 'extrude')
      return alloc({ kind: 'solid', bbox: { ...s.bbox, xmax: s.bbox.xmax + dx, ymax: s.bbox.ymax + dy, zmax: s.bbox.zmax + dz }, tag: `extrude(${s.tag})` })
    },
    revolveVec: (shape, _center, direction, angleRad) => {
      // Mock approximation: revolve grows the bbox by sweeping the profile's
      // extent around the axis — approximate with the direction-scaled extent
      // (signature-level coverage only, like extrude above).
      const s = need(shape, 'revolveVec')
      const grow = (Math.abs(angleRad) / (2 * Math.PI)) * Math.hypot(direction.x, direction.y, direction.z) * 2
      return alloc({
        kind: 'solid',
        bbox: {
          xmin: s.bbox.xmin - grow, ymin: s.bbox.ymin - grow, zmin: s.bbox.zmin,
          xmax: s.bbox.xmax + grow, ymax: s.bbox.ymax + grow, zmax: s.bbox.zmax,
        },
        tag: `revolveVec(${s.tag},a=${angleRad})`,
      })
    },
    sweep: (profile, spine) => {
      // Mock approximation: the swept body spans the profile and the spine's
      // bbox (signature-level coverage only, like extrude/revolveVec above).
      const p = need(profile, 'sweep')
      const sp = need(spine, 'sweep')
      return alloc({
        kind: 'solid',
        bbox: mergeBbox({ ...p.bbox }, sp.bbox),
        tag: `sweep(${p.tag},${sp.tag})`,
      })
    },
    loft: (sections, ruled, endPoint) => {
      let bbox: BrepBoundingBox | null = null
      for (const h of sections) {
        const rec = need(h, 'loft')
        bbox = bbox ? mergeBbox(bbox, rec.bbox) : { ...rec.bbox }
      }
      if (bbox === null) return unsupported('loft: empty sections')
      if (endPoint !== undefined) {
        bbox = mergeBbox(bbox, { xmin: endPoint.x, ymin: endPoint.y, zmin: endPoint.z, xmax: endPoint.x, ymax: endPoint.y, zmax: endPoint.z })
      }
      return alloc({ kind: 'solid', bbox, tag: `loft(n=${sections.length},ruled=${ruled})` })
    },
    projectPointOnFace: (_face, point) => point,
    loftShell: (sections, ruled) => {
      let bbox: BrepBoundingBox | null = null
      for (const h of sections) {
        const rec = need(h, 'loftShell')
        bbox = bbox ? mergeBbox(bbox, rec.bbox) : { ...rec.bbox }
      }
      if (bbox === null) return unsupported('loftShell: empty sections')
      return alloc({ kind: 'solid', bbox, tag: `loftShell(n=${sections.length},ruled=${ruled})` })
    },
    sew: (shapesIn, _tolerance) => {
      // Mock approximation: merge the parts' bboxes into one shell-ish solid.
      let bbox: BrepBoundingBox | null = null
      let tag = 'sew('
      for (const h of shapesIn) {
        const rec = need(h, 'sew')
        bbox = bbox ? mergeBbox(bbox, rec.bbox) : { ...rec.bbox }
        tag += `${rec.tag},`
      }
      return alloc({ kind: 'solid', bbox: bbox ?? bboxOf('solid', [0, 0, 0]), tag: `${tag})` })
    },
    sewAndSolidify: () => alloc({ kind: 'solid', bbox: bboxOf('solid', [1, 1, 1]), tag: 'sewAndSolidify' }),
    shell: (solid, _facesToRemove, thickness, _tolerance) => {
      // Mock approximation: shelling keeps the outer bbox and marks it hollow.
      const s = need(solid, 'shell')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `shell(${s.tag},t=${thickness})` })
    },
    hullFromPoints: (points, _tolerance) => {
      // Mock approximation: bbox of the point set as a solid.
      if (points.length === 0) return unsupported('hullFromPoints: empty point set')
      let xmin = Infinity, ymin = Infinity, zmin = Infinity
      let xmax = -Infinity, ymax = -Infinity, zmax = -Infinity
      for (const p of points) {
        xmin = Math.min(xmin, p.x); ymin = Math.min(ymin, p.y); zmin = Math.min(zmin, p.z)
        xmax = Math.max(xmax, p.x); ymax = Math.max(ymax, p.y); zmax = Math.max(zmax, p.z)
      }
      return alloc({ kind: 'solid', bbox: { xmin, ymin, zmin, xmax, ymax, zmax }, tag: `hullFromPoints(n=${points.length})` })
    },
    bsplineSurface: (points) => {
      // Mock approximation: bbox of the point grid as a face (同 hullFromPoints 口径)。
      if (points.length === 0) return unsupported('bsplineSurface: empty point grid')
      let xmin = Infinity, ymin = Infinity, zmin = Infinity
      let xmax = -Infinity, ymax = -Infinity, zmax = -Infinity
      for (const p of points) {
        xmin = Math.min(xmin, p.x); ymin = Math.min(ymin, p.y); zmin = Math.min(zmin, p.z)
        xmax = Math.max(xmax, p.x); ymax = Math.max(ymax, p.y); zmax = Math.max(zmax, p.z)
      }
      return alloc({ kind: 'face', bbox: { xmin, ymin, zmin, xmax, ymax, zmax }, tag: `bsplineSurface(n=${points.length})` })
    },
    makeSolid: (shell) => alloc({ kind: 'solid', bbox: { ...need(shell, 'makeSolid').bbox }, tag: `solid(#${shell})` }),
    thicken: (shape, thickness) => {
      const s = need(shape, 'thicken')
      // 沿三轴各外扩 thickness（mock 近似：不区分正负厚度方向）。
      return alloc({
        kind: 'solid',
        bbox: {
          xmin: s.bbox.xmin - thickness, ymin: s.bbox.ymin - thickness, zmin: s.bbox.zmin - thickness,
          xmax: s.bbox.xmax + thickness, ymax: s.bbox.ymax + thickness, zmax: s.bbox.zmax + thickness,
        },
        tag: `thicken(${s.tag},t=${thickness})`,
      })
    },

    // ── 倒角与圆角（mock：只重打标签/复制，不做真几何；引擎切换测试覆盖签名面） ──
    chamfer: (solid, edges, distance) => {
      const s = need(solid, 'chamfer')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `chamfer(${s.tag},d=${distance},e=${edges.length})` })
    },
    chamferDistAngle: (solid, edges, distance, angleRad) => {
      const s = need(solid, 'chamferDistAngle')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `chamferDA(${s.tag},d=${distance},a=${angleRad},e=${edges.length})` })
    },
    fillet: (solid, edges, radius) => {
      const s = need(solid, 'fillet')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `fillet(${s.tag},r=${radius},e=${edges.length})` })
    },
    filletVariable: (solid, _edge, startRadius, endRadius) => {
      const s = need(solid, 'filletVariable')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `filletVar(${s.tag},r=${startRadius}-${endRadius},e=1)` })
    },
    filletWithHistory: (solid, edges, radius, _hashes, _upper) => {
      const s = need(solid, 'filletWithHistory')
      const result = alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `filletWH(${s.tag},r=${radius},e=${edges.length})` })
      const evo: BrepEvolutionData = { result, modified: [], generated: [], deleted: [] }
      return evo
    },

    // ── 布尔与分割 ──
    fuse: (a, b) => {
      const sa = need(a, 'fuse')
      const sb = need(b, 'fuse')
      // 近似：体积相加（mock 不建真几何，重叠部分不裁；引擎切换验证只要求
      // 「结果不小于任一输入且不大于总和」这条体检不变量成立）。
      return alloc({ kind: 'solid', bbox: mergeBbox(sa.bbox, sb.bbox), vol: volOfRec(sa) + volOfRec(sb), tag: `fuse(${sa.tag},${sb.tag})` })
    },
    cut: (a, b) => {
      const sa = need(a, 'cut')
      const sb = need(b, 'cut')
      return alloc({ kind: 'solid', bbox: { ...sa.bbox }, vol: Math.max(volOfRec(sa) - volOfRec(sb), 0), tag: `cut(${sa.tag},#${b})` })
    },
    common: (a, b) => {
      const sa = need(a, 'common')
      const sb = need(b, 'common')
      return alloc({ kind: 'solid', bbox: mergeBbox(sa.bbox, sb.bbox), vol: Math.min(volOfRec(sa), volOfRec(sb)), tag: `common(${sa.tag},${sb.tag})` })
    },
    intersect: (a, b) => {
      const sa = need(a, 'intersect')
      const sb = need(b, 'intersect')
      return alloc({ kind: 'solid', bbox: mergeBbox(sa.bbox, sb.bbox), vol: Math.min(volOfRec(sa), volOfRec(sb)), tag: `intersect(${sa.tag},${sb.tag})` })
    },
    sectionByPlane: (shape, _point, _normal) => {
      // Mock approximation: section curves keep the input bbox as a wire-ish record.
      const s = need(shape, 'sectionByPlane')
      return [alloc({ kind: 'wire', bbox: { ...s.bbox }, tag: `sectionByPlane(${s.tag})` })]
    },
    splitByPlane: (shape, _point, _normal) => {
      // Mock approximation: two halves share the input bbox (no real cut).
      const s = need(shape, 'splitByPlane')
      return {
        positive: alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `splitByPlane+(${s.tag})` }),
        negative: alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `splitByPlane-(${s.tag})` }),
      }
    },
    fuseAll: (shapesIn) => {
      let bbox: BrepBoundingBox | null = null
      let vol = 0
      let tag = 'fuseAll('
      for (const s of shapesIn) {
        const rec = need(s, 'fuseAll')
        bbox = bbox ? mergeBbox(bbox, rec.bbox) : { ...rec.bbox }
        vol += volOfRec(rec)
        tag += `${rec.tag},`
      }
      return alloc({ kind: 'solid', bbox: bbox ?? bboxOf('solid', [0, 0, 0]), vol, tag: `${tag})` })
    },

    // ── 变换 ──
    translate: (shape, dx, dy, dz) => {
      const s = need(shape, 'translate')
      return alloc({
        kind: 'solid',
        bbox: {
          xmin: s.bbox.xmin + dx, ymin: s.bbox.ymin + dy, zmin: s.bbox.zmin + dz,
          xmax: s.bbox.xmax + dx, ymax: s.bbox.ymax + dy, zmax: s.bbox.zmax + dz,
        },
        vol: s.vol,
        tag: `translate(${s.tag},${dx},${dy},${dz})`,
      })
    },
    scale: (shape, _center, factor) => {
      const s = need(shape, 'scale')
      const k3 = Math.abs(factor) ** 3
      return alloc({ kind: 'solid', bbox: {
        xmin: s.bbox.xmin * factor, ymin: s.bbox.ymin * factor, zmin: s.bbox.zmin * factor,
        xmax: s.bbox.xmax * factor, ymax: s.bbox.ymax * factor, zmax: s.bbox.zmax * factor,
      }, vol: s.vol === undefined ? undefined : s.vol * k3, tag: `scale(${s.tag},${factor})` })
    },
    transform: (shape, _matrix) => {
      const s = need(shape, 'transform')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, vol: s.vol, tag: `transform(${s.tag})` })
    },
    located: (shape, _matrix) => {
      const s = need(shape, 'located')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, vol: s.vol, tag: `located(${s.tag})` })
    },
    generalTransform: (shape, _matrix) => {
      const s = need(shape, 'generalTransform')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, vol: s.vol, tag: `generalTransform(${s.tag})` })
    },
    copy: (shape) => {
      const s = need(shape, 'copy')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, vol: s.vol, tag: `copy(${s.tag})` })
    },

    // ── 阵列（Phase 2 接口新增；mock 只重打标签/复制，不做真几何） ──
    linearPattern: (shape, direction, spacing, count) => {
      const s = need(shape, 'linearPattern')
      const list: BrepHandle[] = []
      for (let i = 0; i < count; i++) {
        list.push(alloc({
          kind: 'solid',
          bbox: {
            xmin: s.bbox.xmin + direction.x * spacing * i, ymin: s.bbox.ymin + direction.y * spacing * i, zmin: s.bbox.zmin + direction.z * spacing * i,
            xmax: s.bbox.xmax + direction.x * spacing * i, ymax: s.bbox.ymax + direction.y * spacing * i, zmax: s.bbox.zmax + direction.z * spacing * i,
          },
          tag: `linearPattern(${s.tag},${i})`,
        }))
      }
      return list
    },
    circularPattern: (shape, _center, _axis, _angleStep, _count) => {
      const s = need(shape, 'circularPattern')
      return [alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `circularPattern(${s.tag})` })]
    },
    gridPattern: (shape, _directionX, _directionY, _spacingX, _spacingY, countX, countY) => {
      const s = need(shape, 'gridPattern')
      return alloc({ kind: 'solid', bbox: { ...s.bbox }, tag: `gridPattern(${s.tag},${countX}x${countY})` })
    },

    // ── 曲线构造 ──
    makeLineEdge: (start, end) => alloc({ kind: 'edge',
      bbox: {
        xmin: Math.min(start.x, end.x), ymin: Math.min(start.y, end.y), zmin: Math.min(start.z, end.z),
        xmax: Math.max(start.x, end.x), ymax: Math.max(start.y, end.y), zmax: Math.max(start.z, end.z),
      },
      tag: `line(${start.x},${start.y},${start.z})→(${end.x},${end.y},${end.z})` }),
    makeArcEdge: (start, mid, end) => {
      const xs = [start.x, mid.x, end.x]
      const ys = [start.y, mid.y, end.y]
      const zs = [start.z, mid.z, end.z]
      return alloc({ kind: 'edge', bbox: {
        xmin: Math.min(...xs), ymin: Math.min(...ys), zmin: Math.min(...zs),
        xmax: Math.max(...xs), ymax: Math.max(...ys), zmax: Math.max(...zs),
      }, tag: `arc` })
    },
    makeBezierEdge: () => alloc({ kind: 'edge', bbox: bboxOf('edge', [1, 1, 1]), tag: 'bezier' }),
    makeBSplineEdge: (poles) => {
      // Bbox from the control polygon (a superset of a Bézier's hull; exact for
      // the shape's own bbox purposes and good enough for the mock's role as a
      // call-sequence recorder).
      const xs: number[] = []
      const ys: number[] = []
      const zs: number[] = []
      for (let i = 0; i + 2 < poles.length; i += 3) {
        xs.push(poles[i]!)
        ys.push(poles[i + 1]!)
        zs.push(poles[i + 2]!)
      }
      return alloc({
        kind: 'edge',
        bbox: xs.length > 0
          ? { xmin: Math.min(...xs), ymin: Math.min(...ys), zmin: Math.min(...zs), xmax: Math.max(...xs), ymax: Math.max(...ys), zmax: Math.max(...zs) }
          : bboxOf('edge', [1, 1, 1]),
        tag: 'bspline',
      })
    },
    curveSplit: (edge) => {
      const e = need(edge, 'curveSplit')
      return [
        alloc({ kind: 'edge', bbox: { ...e.bbox }, tag: `splitA(#${edge})` }),
        alloc({ kind: 'edge', bbox: { ...e.bbox }, tag: `splitB(#${edge})` }),
      ]
    },
    makeCircleEdge: (center, _normal, radius) => alloc({ kind: 'edge', bbox: bboxOf('edge', [radius * 2, radius * 2, 0]), tag: `circle(${center.x},${center.y},${center.z},r=${radius})` }),
    makeCircleArc: (center, _normal, radius, a0, a1) => alloc({ kind: 'edge', bbox: bboxOf('edge', [radius * 2, radius * 2, 0]), tag: `arc(${center.x},${center.y},${center.z},r=${radius},${a0}..${a1})` }),
    makeEllipseEdge: (center, _normal, a, b) => alloc({ kind: 'edge', bbox: bboxOf('edge', [a * 2, b * 2, 0]), tag: `ellipse(${center.x},${center.y},${center.z},a=${a},b=${b})` }),
    makeEllipseArc: (center, _normal, a, b, a0, a1) => alloc({ kind: 'edge', bbox: bboxOf('edge', [a * 2, b * 2, 0]), tag: `ellipseArc(${center.x},${center.y},${center.z},a=${a},b=${b},${a0}..${a1})` }),
    makeHyperbolaArc: (center, _normal, majorR, minorR, u0, u1) => alloc({ kind: 'edge', bbox: bboxOf('edge', [majorR * 2, minorR * 2, 0]), tag: `hyperbolaArc(${center.x},${center.y},${center.z},a=${majorR},b=${minorR},${u0}..${u1})` }),
    makeParabolaArc: (vertex, _normal, focal, u0, u1) => alloc({ kind: 'edge', bbox: bboxOf('edge', [Math.abs(u1 - u0) * 2, focal * 2, 0]), tag: `parabolaArc(${vertex.x},${vertex.y},${vertex.z},f=${focal},${u0}..${u1})` }),
    makeHelixWire: (_origin, _axis, pitch, height, radius, leftHanded) => {
      // 每圈沿轴推进 pitch → 圈数 = height/pitch；轴向跨度取总高的绝对值。
      const turns = pitch !== 0 ? Math.abs(height / pitch) : 0
      return alloc({
        kind: 'wire',
        bbox: bboxOf('wire', [radius * 2, radius * 2, Math.abs(height)]),
        // 手性只入 tag（替身不做几何，但参数不许被静默吞掉）。
        tag: `helix(r=${radius},h=${height},p=${pitch},turns=${turns},handed=${leftHanded ? 'left' : 'right'})`,
      })
    },
    approximatePoints: (points) => alloc({ kind: 'edge', bbox: bboxOf('edge', [1, 1, 1]), tag: `approximatePoints(n=${points.length})` }),
    interpolatePointsWithTangents: (points) => alloc({ kind: 'edge', bbox: bboxOf('edge', [1, 1, 1]), tag: `interpolatePointsWithTangents(n=${points.length})` }),

    // ── 拓扑构造 ──
    makeWire: (edges) => alloc({ kind: 'wire', bbox: edges.length > 0 ? { ...need(edges[0], 'makeWire').bbox } : bboxOf('wire', [0, 0, 0]), tag: `wire(${edges.length})` }),
    makeFace: (wire) => alloc({ kind: 'face', bbox: { ...need(wire, 'makeFace').bbox }, tag: `face(#${wire})` }),
    makeCompound: (parts) => {
      let bbox: BrepBoundingBox | null = null
      for (const p of parts) {
        const rec = need(p, 'makeCompound')
        bbox = bbox ? mergeBbox(bbox, rec.bbox) : { ...rec.bbox }
      }
      return alloc({ kind: 'compound', bbox: bbox ?? bboxOf('compound', [0, 0, 0]), tag: `compound(${parts.length})` })
    },

    buildTriFace: () => alloc({ kind: 'face', bbox: bboxOf('face', [1, 1, 0]), tag: 'triFace' }),
    makeNonPlanarFace: (wire) => alloc({ kind: 'face', bbox: { ...need(wire, 'makeNonPlanarFace').bbox }, tag: `nonPlanarFace(#${wire})` }),
    addHolesInFace: (face) => alloc({ kind: 'face', bbox: { ...need(face, 'addHolesInFace').bbox }, tag: `holedFace(#${face})` }),

    // ── 三角化（BREP→mesh 唯一出口） ──
    meshShape: () => unitBoxMesh(),
    wireframe: (): BrepEdgeData => ({ points: new Float32Array(0), edgeGroups: new Int32Array(0), pointCount: 0, edgeCount: 0 }),

    // ── 拓扑查询 ──
    getSubShapes: () => [],
    subShapeHashes: () => [],
    hashCode: (shape) => shape % 2147483647,
    isSame: (a, b) => a === b,
    isSolid: () => true,
    subShapeCount: () => 0,
    shapeType: () => 'solid',
    shapeOrientation: () => 'forward',
    edgeToFaceMap: () => ({}),
    adjacentFaces: () => [],
    sharedEdges: () => [],

    // ── 几何求值 ──
    curveType: () => 'line',
    curvePointAtParam: () => ({ x: 0, y: 0, z: 0 }),
    curveTangent: () => ({ x: 1, y: 0, z: 0 }),
    curveParameters: (): BrepCurveParameters => ({ first: 0, last: 1 }),
    curveIsClosed: () => false,
    curveLength: () => 0,
    surfaceType: () => 'plane',
    surfaceNormal: () => ({ x: 0, y: 0, z: 1 }),
    pointOnSurface: () => ({ x: 0, y: 0, z: 0 }),
    uvBounds: (): BrepUvBounds => ({ uMin: 0, uMax: 1, vMin: 0, vMax: 1 }),
    vertexPosition: (shape) => { const b = need(shape, 'vertexPosition').bbox; return { x: (b.xmin + b.xmax) / 2, y: (b.ymin + b.ymax) / 2, z: (b.zmin + b.zmax) / 2 } },
    containsPoint: () => false,
    getFaceCylinderData: () => null,
    getNurbsCurveData: () => null,
    interpolatePoints: () => alloc({ kind: 'edge', bbox: bboxOf('edge', [1, 1, 1]), tag: 'interpolatePoints' }),
    defeature: (shape) => { need(shape, 'defeature'); return shape },
    draft: (shape) => { need(shape, 'draft'); return shape },
    removeHolesFromFace: (face) => { need(face, 'removeHolesFromFace'); return face },
    reverseShape: (shape) => { need(shape, 'reverseShape'); return shape },
    projectEdges: () => unsupported('projectEdges'),

    // ── 测量 ──
    getBoundingBox: (shape) => ({ ...need(shape, 'getBoundingBox').bbox }),
    getVolume: (shape) => {
      const s = need(shape, 'getVolume')
      return s.vol ?? bboxVol(s.bbox)
    },
    getCenterOfMass: (shape) => {
      const b = need(shape, 'getCenterOfMass').bbox
      return { x: (b.xmin + b.xmax) / 2, y: (b.ymin + b.ymax) / 2, z: (b.zmin + b.zmax) / 2 }
    },
    getSurfaceArea: () => 0,
    getLength: () => 0,

    // ── 校验与修复 ──
    isValid: () => true,
    unifySameDomain: (shape) => shape,
    healSolid: (shape) => shape,
    fixShape: (shape) => shape,
    fixFaceOrientations: (shape) => shape,
    removeDegenerateEdges: (shape) => shape,

    // ── IO ──
    importStep: () => alloc({ kind: 'solid', bbox: bboxOf('solid', [10, 10, 10]), tag: 'importStep(mock)' }),
    exportStep: (shape) => {
      const s = need(shape, 'exportStep')
      return `brep-mock-engine STEP (mock)\nshape #${shape}: ${s.tag}\nFILE_DESCRIPTION(("brep-mock-engine"), "2;1");`
    },
    importStl: () => alloc({ kind: 'solid', bbox: bboxOf('solid', [10, 10, 10]), tag: 'importStl(mock)' }),
    fromBREP: () => alloc({ kind: 'solid', bbox: bboxOf('solid', [10, 10, 10]), tag: 'fromBREP(mock)' }),

    // ── 面演化（L1 三员：mock 用底层布尔 + 空 evo） ──
    cutWithHistory: (a, b, _hashes, _upper) => {
      const result = primitives.cut(a, b)
      const evo: BrepEvolutionData = { result, modified: [], generated: [], deleted: [] }
      return evo
    },
    fuseWithHistory: (a, b, _hashes, _upper) => {
      const result = primitives.fuse(a, b)
      const evo: BrepEvolutionData = { result, modified: [], generated: [], deleted: [] }
      return evo
    },
    intersectWithHistory: (a, b, _hashes, _upper) => {
      const result = primitives.intersect(a, b)
      const evo: BrepEvolutionData = { result, modified: [], generated: [], deleted: [] }
      return evo
    },

    // ── L1 补齐方法（mock 验证载体——查询类给简单实现，其余明确缺失暴露） ──
    dispose: () => undefined,
    composeTransform: () => unsupported('composeTransform'),
    makeEllipsoid: () => unsupported('makeEllipsoid'),
    makeTorus: () => unsupported('makeTorus'),
    makeVertex: (x, y, z) => alloc({ kind: 'edge', bbox: { xmin: x, ymin: y, zmin: z, xmax: x, ymax: y, zmax: z }, tag: `vertex(${x},${y},${z})` }),
    mirror: (shape) => alloc({ kind: need(shape, 'mirror').kind, bbox: { ...need(shape, 'mirror').bbox }, tag: `mirror(#${shape})` }),
    rotate: (shape, axis, angleRad) => alloc({ kind: need(shape, 'rotate').kind, bbox: { ...need(shape, 'rotate').bbox }, tag: `rotate(#${shape},${axis.direction.x},${axis.direction.y},${axis.direction.z},${angleRad})` }),
    surfaceCenterOfMass: (shape) => { const b = need(shape, 'surfaceCenterOfMass').bbox; return { x: (b.xmin + b.xmax) / 2, y: (b.ymin + b.ymax) / 2, z: (b.zmin + b.zmax) / 2 } },
    locate: (shape) => alloc({ kind: need(shape, 'locate').kind, bbox: { ...need(shape, 'locate').bbox }, tag: `locate(#${shape})` }),
    copyShape: (shape) => alloc({ kind: need(shape, 'copyShape').kind, bbox: { ...need(shape, 'copyShape').bbox }, tag: `copy(#${shape})` }),
  }
  return primitives
}

/** Assemble the brep-mock engine (sync registration — no async init). */
export function registerBrepMockEngine(): void {
  registerBrepEngine(BREP_MOCK_ENGINE_ID, async (): Promise<BrepEngine> => ({
    id: BREP_MOCK_ENGINE_ID,
    primitives: createBrepMockApi(),
  }))
}

// §7.8 compile-time guard: createBrepMockApi's return type must satisfy BrepEngineApi.
type _AssertBrepMockApi = AssertSatisfiesBrepEngineApi<ReturnType<typeof createBrepMockApi>>
void (undefined as _AssertBrepMockApi | undefined)
