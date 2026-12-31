/**
 * FAI-1 STEP 文本修复：球面跨周期缝裁剪域翻转。
 *
 * OCCT 10+（含 occt-wasm 5.29）的 STEP 写出器对球面（`SPHERICAL_SURFACE`）
 * 跨周期缝的裁剪面会写出一个 `EDGE_LOOP`，其中同一条 `SEAM_CURVE` 边被
 * 引用两次（一次 `.T.`、一次 `.F.`，形成缝开槽）。STEP 读入器在重建该面时
 * 会把这条重复 seam 边当退化边消掉，导致剩余的环只围出互补的小域（例如
 * 3/4 球面变 1/4 球面）。此处把该 seam 边拆成两段首尾相接的边，并在环中
 * 按原方向各引用一次，读入器即可保住开槽并恢复正确裁剪域。
 *
 * 另外，实测读入器对这类缝合边的几何容差处理受球面/圆放置点坐标影响：
 * 当球面中心（沿缝圆轴方向）距离原点较大时（例如 FAI-1 最小例 y≈-225），
 * 单纯拆边仍会被读入器丢弃；把整份几何平移使异常球面中心群居中到原点附近，
 * 再把该平移写回顶层 `*_SHAPE_REPRESENTATION` 的 AXIS2_PLACEMENT_3D 原点，
 * 读入后坐标即可保持原值且拆边生效。
 *
 * 纯字符串/文本处理：无平台依赖，只对检测到异常球面缝环的 STEP 文本生效；
 * 未命中时原样返回输入文本（逐字节不变）。
 */

import { parseP21, type P21ParseResult, type StepEntity } from './p21-parser'

/** 从参数里取引用实体 id。 */
function refId(e: StepEntity, index: number): number | undefined {
  const v = e.params[index]
  return v?.kind === 'ref' ? v.id : undefined
}

/** 取三元组数字参数（CARTESIAN_POINT / DIRECTION 的 params[1]）。 */
function numberTuple(p: P21ParseResult, id: number): number[] | undefined {
  const e = p.entities.get(id)
  if (!e) return undefined
  const list = e.params[1]
  if (!list || list.kind !== 'list') return undefined
  const out: number[] = []
  for (const item of list.items) {
    if (item.kind !== 'number') return undefined
    out.push(item.value)
  }
  return out
}

function normalize(v: number[]): number[] {
  const len = Math.hypot(v[0]!, v[1]!, v[2]!)
  return len === 0 ? [0, 0, 0] : v.map((x) => x / len)
}

function cross(a: number[], b: number[]): number[] {
  return [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ]
}

function dot(a: number[], b: number[]): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
}

/** 与既有 STEP 文本风格一致的实数格式（保证小数点/科学计数）。 */
function formatReal(n: number): string {
  if (Object.is(n, -0)) return '0.'
  const s = String(n)
  if (s.includes('e') || s.includes('E')) return s.toUpperCase()
  return s.includes('.') ? s : `${s}.`
}

function formatPointTuple(values: number[]): string {
  return `(${values.map(formatReal).join(',')})`
}

/** 沿 SEAM_CURVE/SURFACE_CURVE 链找到基础曲线；同时标记是否经过 SEAM_CURVE。 */
function unwrapCurve(p: P21ParseResult, curveId: number): { baseId: number; base: StepEntity | undefined; isSeam: boolean } {
  let cid = curveId
  let e = p.entities.get(cid)
  let isSeam = false
  const seen = new Set<number>()
  while (e && (e.type === 'SEAM_CURVE' || e.type === 'SURFACE_CURVE')) {
    if (e.type === 'SEAM_CURVE') isSeam = true
    const next = refId(e, 1)
    if (!next || next === cid || seen.has(next)) break
    seen.add(cid)
    cid = next
    e = p.entities.get(cid)
  }
  return { baseId: cid, base: e, isSeam }
}

/** 顶层 shape representation 的 AXIS2_PLACEMENT_3D 原点 CARTESIAN_POINT id 集合。 */
function findTopPlacementPointIds(p: P21ParseResult): Set<number> | undefined {
  const ids = new Set<number>()
  for (const e of p.entities.values()) {
    if (!e.type.endsWith('SHAPE_REPRESENTATION')) continue
    // 单实体/装配表示：params[1] 为 representation items 列表。
    const items = e.params[1]
    if (!items || items.kind !== 'list') continue
    for (const it of items.items) {
      if (it.kind !== 'ref') continue
      const item = p.entities.get(it.id)
      if (item?.type !== 'AXIS2_PLACEMENT_3D') continue
      const pt = refId(item, 1)
      if (pt !== undefined && p.entities.get(pt)?.type === 'CARTESIAN_POINT') ids.add(pt)
    }
  }
  if (ids.size === 0) return undefined
  // 只有全部顶层 placement 都是恒等姿态（仅平移）时才能用“平移几何 + 平移原点”还原。
  for (const e of p.entities.values()) {
    if (!e.type.endsWith('SHAPE_REPRESENTATION')) continue
    const items = e.params[1]
    if (!items || items.kind !== 'list') continue
    for (const it of items.items) {
      if (it.kind !== 'ref') continue
      const ap = p.entities.get(it.id)
      if (ap?.type !== 'AXIS2_PLACEMENT_3D') continue
      const zId = refId(ap, 2)
      const xId = refId(ap, 3)
      if (zId !== undefined) {
        const z = numberTuple(p, zId)
        if (z && (Math.abs(z[0]!) > 1e-9 || Math.abs(z[1]!) > 1e-9 || Math.abs(z[2]! - 1) > 1e-9)) return undefined
      }
      if (xId !== undefined) {
        const x = numberTuple(p, xId)
        if (x && (Math.abs(x[0]! - 1) > 1e-9 || Math.abs(x[1]!) > 1e-9 || Math.abs(x[2]!) > 1e-9)) return undefined
      }
    }
  }
  return ids
}

interface SeamSplit {
  edgeId: number
  v0: number
  v1: number
  half1: number
  half2: number
}

/**
 * 修复 STEP 文本里的球面跨缝裁剪面。
 *
 * @param text STEP P21 文本
 * @returns 修复后的文本；没有命中异常球面缝环时返回原字符串引用。
 */
export function fixStepSphericalSeam(text: string): string {
  const p = parseP21(text, { includeRaw: true, strict: false })
  let maxId = 0
  for (const id of p.entities.keys()) if (id > maxId) maxId = id
  let nextId = maxId + 1

  interface LoopEdit { loopId: number; newList: number[] }
  const loopEdits: LoopEdit[] = []
  const splitEdges = new Map<number, SeamSplit>()
  const anomalousSphereCenters: number[][] = []
  // 需要生成的额外实体（按最终坐标计算；延后等 recenter 偏移确定后再格式化）。
  interface AddedEntity { id: number; text: string }
  const added: AddedEntity[] = []
  const addedPoints: { id: number; values: number[] }[] = []

  for (const face of p.entities.values()) {
    if (face.type !== 'ADVANCED_FACE') continue
    const surfId = refId(face, 2)
    const surf = surfId !== undefined ? p.entities.get(surfId) : undefined
    if (!surf || surf.type !== 'SPHERICAL_SURFACE') continue
    const bounds = face.params[1]
    if (!bounds || bounds.kind !== 'list') continue

    let faceHasAnomaly = false
    for (const bref of bounds.items) {
      if (bref.kind !== 'ref') continue
      const bound = p.entities.get(bref.id)
      if (!bound) continue
      const loopId = refId(bound, 1)
      if (loopId === undefined) continue
      const loop = p.entities.get(loopId)
      if (!loop || loop.type !== 'EDGE_LOOP') continue
      const oeRefs = loop.params[1]
      if (!oeRefs || oeRefs.kind !== 'list') continue

      const counts = new Map<number, number>()
      for (const oer of oeRefs.items) {
        if (oer.kind !== 'ref') continue
        const oe = p.entities.get(oer.id)
        if (!oe || oe.type !== 'ORIENTED_EDGE') continue
        const eid = refId(oe, 3)
        if (eid !== undefined) counts.set(eid, (counts.get(eid) ?? 0) + 1)
      }

      let changed = false
      const newList: number[] = []
      for (const oer of oeRefs.items) {
        if (oer.kind !== 'ref') continue
        const oe = p.entities.get(oer.id)
        if (!oe || oe.type !== 'ORIENTED_EDGE') {
          newList.push(oer.id)
          continue
        }
        const eid = refId(oe, 3)
        let target = false
        if (eid !== undefined && (counts.get(eid) ?? 0) >= 2) {
          const edge = p.entities.get(eid)
          if (edge?.type === 'EDGE_CURVE') {
            const curveId = refId(edge, 3)
            if (curveId !== undefined && unwrapCurve(p, curveId).isSeam) target = true
          }
        }
        if (!target || eid === undefined) {
          newList.push(oer.id)
          continue
        }

        let split = splitEdges.get(eid)
        if (!split) {
          const edge = p.entities.get(eid)!
          const v0 = refId(edge, 1)
          const v1 = refId(edge, 2)
          const curveId = refId(edge, 3)
          if (v0 === undefined || v1 === undefined || curveId === undefined) {
            newList.push(oer.id)
            continue
          }
          const sameSense = edge.params[4]?.kind === 'enum' ? edge.params[4].value : 'T'
          const curve = unwrapCurve(p, curveId)
          if (!curve.base || curve.base.type !== 'CIRCLE') {
            newList.push(oer.id)
            continue
          }
          const axId = refId(curve.base, 1)
          const radiusVal = curve.base.params[2]
          if (axId === undefined || radiusVal?.kind !== 'number') {
            newList.push(oer.id)
            continue
          }
          const ax = p.entities.get(axId)
          if (!ax || ax.type !== 'AXIS2_PLACEMENT_3D') {
            newList.push(oer.id)
            continue
          }
          const centerId = refId(ax, 1)
          const zDirId = refId(ax, 2)
          const xDirId = refId(ax, 3)
          if (centerId === undefined || zDirId === undefined || xDirId === undefined) {
            newList.push(oer.id)
            continue
          }
          const center = numberTuple(p, centerId)
          const zRaw = numberTuple(p, zDirId)
          const xRaw = numberTuple(p, xDirId)
          if (!center || center.length !== 3 || !zRaw || zRaw.length !== 3 || !xRaw || xRaw.length !== 3) {
            newList.push(oer.id)
            continue
          }
          const zdir = normalize(zRaw)
          const xdir = normalize(xRaw)
          const ydir = cross(zdir, xdir)
          const v0Entity = p.entities.get(v0)
          const v1Entity = p.entities.get(v1)
          if (!v0Entity || !v1Entity) {
            newList.push(oer.id)
            continue
          }
          const p0Id = refId(v0Entity, 1)
          const p1Id = refId(v1Entity, 1)
          if (p0Id === undefined || p1Id === undefined) {
            newList.push(oer.id)
            continue
          }
          const p0 = numberTuple(p, p0Id)
          const p1 = numberTuple(p, p1Id)
          if (!p0 || p0.length !== 3 || !p1 || p1.length !== 3) {
            newList.push(oer.id)
            continue
          }
          const v0v = p0.map((x, i) => x - center[i]!)
          const v1v = p1.map((x, i) => x - center[i]!)
          const a0 = Math.atan2(dot(v0v, ydir), dot(v0v, xdir))
          const a1 = Math.atan2(dot(v1v, ydir), dot(v1v, xdir))
          let delta = a1 - a0
          while (delta <= 1e-12) delta += 2 * Math.PI
          while (delta > 2 * Math.PI + 1e-12) delta -= 2 * Math.PI
          const am = a0 + delta / 2
          const radius = radiusVal.value
          const pm = center.map((c, i) => c + radius * (Math.cos(am) * xdir[i]! + Math.sin(am) * ydir[i]!))

          const midPointId = nextId++
          const midVertexId = nextId++
          const half1 = nextId++
          const half2 = nextId++
          addedPoints.push({ id: midPointId, values: pm })
          added.push({ id: midVertexId, text: `#${midVertexId} = VERTEX_POINT('',#${midPointId});` })
          added.push({ id: half1, text: `#${half1} = EDGE_CURVE('',#${v0},#${midVertexId},#${curve.baseId},.${sameSense}.);` })
          added.push({ id: half2, text: `#${half2} = EDGE_CURVE('',#${midVertexId},#${v1},#${curve.baseId},.${sameSense}.);` })
          split = { edgeId: eid, v0, v1, half1, half2 }
          splitEdges.set(eid, split)
        }
        changed = true
        faceHasAnomaly = true

        const sense = oe.params[4]?.kind === 'enum' ? oe.params[4].value : 'T'
        const o1 = nextId++
        const o2 = nextId++
        if (sense === 'T') {
          added.push({ id: o1, text: `#${o1} = ORIENTED_EDGE('',*,*,#${split.half1},.T.);` })
          added.push({ id: o2, text: `#${o2} = ORIENTED_EDGE('',*,*,#${split.half2},.T.);` })
        } else {
          added.push({ id: o1, text: `#${o1} = ORIENTED_EDGE('',*,*,#${split.half2},.F.);` })
          added.push({ id: o2, text: `#${o2} = ORIENTED_EDGE('',*,*,#${split.half1},.F.);` })
        }
        newList.push(o1, o2)
      }
      if (changed) loopEdits.push({ loopId, newList })
    }

    if (faceHasAnomaly) {
      const axisId = refId(surf, 1)
      const axis = axisId !== undefined ? p.entities.get(axisId) : undefined
      const locId = axis ? refId(axis, 1) : undefined
      const center = locId !== undefined ? numberTuple(p, locId) : undefined
      if (center && center.length === 3) anomalousSphereCenters.push(center)
    }
  }

  if (loopEdits.length === 0) return text

  // 异常球面中心群的平均值作为重定心平移量 T。
  const recenter = [0, 0, 0]
  for (const c of anomalousSphereCenters) {
    recenter[0]! += c[0]! / anomalousSphereCenters.length
    recenter[1]! += c[1]! / anomalousSphereCenters.length
    recenter[2]! += c[2]! / anomalousSphereCenters.length
  }
  const topPointIds = findTopPlacementPointIds(p)
  const recentering = topPointIds !== undefined && topPointIds.size > 0 && anomalousSphereCenters.length > 0
  const shift = (v: number[]): number[] => recentering ? [v[0]! - recenter[0]!, v[1]! - recenter[1]!, v[2]! - recenter[2]!] : v

  interface SpanEdit { start: number; end: number; text: string }
  const edits: SpanEdit[] = []

  if (recentering) {
    for (const e of p.entities.values()) {
      if (e.type !== 'CARTESIAN_POINT') continue
      const tuple = numberTuple(p, e.id)
      if (!tuple || tuple.length !== 3) continue // 跳过 2D pcurve 参数点
      const span = e.span
      if (!span) continue
      const isTop = topPointIds!.has(e.id)
      const values = isTop
        ? [tuple[0]! + recenter[0]!, tuple[1]! + recenter[1]!, tuple[2]! + recenter[2]!]
        : shift(tuple)
      edits.push({
        start: span.start,
        end: span.end,
        text: `#${e.id} = CARTESIAN_POINT('',${formatPointTuple(values)});`,
      })
    }
  }

  for (const le of loopEdits) {
    const loop = p.entities.get(le.loopId)!
    const span = loop.span
    if (!span) continue
    edits.push({
      start: span.start,
      end: span.end,
      text: `#${le.loopId} = EDGE_LOOP('',(${le.newList.map((id) => `#${id}`).join(',')}));`,
    })
  }

  let out = text
  edits.sort((a, b) => b.start - a.start)
  for (const ed of edits) out = out.slice(0, ed.start) + ed.text + out.slice(ed.end)

  const addedLines: string[] = []
  for (const pt of addedPoints) addedLines.push(`#${pt.id} = CARTESIAN_POINT('',${formatPointTuple(shift(pt.values))});`)
  for (const a of added) addedLines.push(a.text)
  const endSec = out.lastIndexOf('ENDSEC;')
  if (endSec < 0) return out
  return out.slice(0, endSec) + addedLines.join('\n') + '\n' + out.slice(endSec)
}
