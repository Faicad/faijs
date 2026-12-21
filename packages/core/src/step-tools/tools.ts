import type { Shape } from '../shape/types'
import { sections } from '../api/sections/sections'
import { STEP_LIMITS } from './limits'
import { StepToolsError, type StepSession } from './ingest'
import type { StepAnalysisPack, StepFaceRecord, StepEdgeRecord, StepSectionLoop, Vec3 } from './types'

/** StepToolContext: exported step-tools API. */
export interface StepToolContext {
  pack: StepAnalysisPack
  session?: StepSession
}

/** StepToolErrorPayload: exported step-tools API. */
export interface StepToolErrorPayload {
  ok: false
  error: { code: string; message: string }
}

/** StepToolResultEnvelope: exported step-tools API. */
export interface StepToolResultEnvelope {
  ok: true
  result: unknown
}

function bounded<T>(value: T, maxBytes: number): { value: T; truncated?: boolean } {
  const s = JSON.stringify(value)
  if (s.length <= maxBytes) return { value }
  return { value: value as T, truncated: true }
}

function faceSummary(f: StepFaceRecord) {
  return {
    id: f.id,
    solid: f.solid,
    type: f.surfaceType,
    area: f.area,
    bbox: f.bbox,
    ...(f.normal ? { normal: f.normal } : {}),
    ...(f.axis ? { axis: f.axis } : {}),
    ...(f.axisId ? { axisId: f.axisId } : {}),
    ...(f.radius !== undefined ? { radius: f.radius } : {}),
    ...(f.location ? { location: f.location } : {}),
    edgeIds: f.edgeIds,
  }
}

function edgeSummary(e: StepEdgeRecord) {
  return {
    id: e.id,
    solid: e.solid,
    curveKind: e.curveKind,
    length: e.length,
    p1: e.p1,
    p2: e.p2,
    bbox: e.bbox,
    faceIds: e.faceIds,
  }
}

function asRecord(args: unknown): Record<string, unknown> {
  if (args === undefined) return {}
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    throw new StepToolsError('step_tool_invalid', 'tool arguments must be an object')
  }
  return args as Record<string, unknown>
}

function rejectUnknown(obj: Record<string, unknown>, allowed: string[]): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new StepToolsError('step_tool_invalid', `unknown argument: ${k}`)
  }
}

function requireInt(obj: Record<string, unknown>, key: string): number {
  const v = obj[key]
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new StepToolsError('step_tool_invalid', `${key} must be a non-negative integer`)
  }
  return v
}

function asVec3(v: unknown, name: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new StepToolsError('step_tool_invalid', `${name} must be [x,y,z] finite numbers`)
  }
  return [v[0] as number, v[1] as number, v[2] as number]
}

function customSection(ctx: StepToolContext, point: Vec3, normal: Vec3, maxLoops: number): Record<string, unknown> {
  if (!ctx.session) throw new StepToolsError('step_pack_missing', 'session shapes unavailable for custom section')
  const nLen = Math.hypot(normal[0], normal[1], normal[2])
  if (nLen <= 1e-12) throw new StepToolsError('step_tool_invalid', 'normal must be non-zero')
  const unitNormal: Vec3 = [normal[0] / nLen, normal[1] / nLen, normal[2] / nLen]
  const loops: StepSectionLoop[] = []
  let truncated = false
  const shapes: Shape[] = ctx.session.solidShapes
  for (const shape of shapes) {
    try {
      const set = sections(shape, { plane: { point, normal: unitNormal }, levels: [0], tol: 1e-3 })
      const lvl = set.levels[0]
      if (!lvl) continue
      const pl = set.plane
      for (const ring of lvl.rings) {
        if (loops.length >= maxLoops) {
          truncated = true
          break
        }
        const pts: Vec3[] = ring.pts.map(([u, v]) => [
          pl.point[0] + pl.u[0] * u + pl.v[0] * v,
          pl.point[1] + pl.u[1] * u + pl.v[1] * v,
          pl.point[2] + pl.u[2] * u + pl.v[2] * v,
        ])
        loops.push({ points: pts, isHole: ring.isHole, area: ring.area })
      }
    } catch (err) {
      throw new StepToolsError('step_tool_failed', `section failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (truncated) break
  }
  return { plane: { point, normal: unitNormal }, loops, ...(truncated ? { truncated: true } : {}) }
}

const FAIJS_LOOKUP: Record<string, { signature: string; example: string; note?: string }> = {
  box: { signature: 'cad.box(width, depth, height, opts?)', example: 'const b = cad.box(40, 30, 20)' },
  cylinder: { signature: 'cad.cylinder(radius, height, opts?)', example: 'const c = cad.cylinder(20, 50)' },
  cone: { signature: 'cad.cone(radiusBottom, radiusTop, height, opts?)', example: 'const c = cad.cone(20, 0, 30)', note: 'radiusTop 必须不等于 radiusBottom（0 表示尖锥）' },
  sphere: { signature: 'cad.sphere(radius, opts?)', example: 'const s = cad.sphere(10)' },
  beginSketch: {
    signature: "cad.beginSketch('XY' | 'XZ' | 'YZ' | { origin, normal }) → sketch builder",
    example: "const face = cad.beginSketch('XY').rect(40, 20).build()",
    note: '草图链入口：XY(u=X,v=Y,法向+Z)、XZ(u=X,v=Z,法向-Y)、YZ(u=Y,v=Z,法向+X)；链末 .extrude/.revolve 直接成体，.build() 只得到轮廓面',
  },
  rect: {
    signature: 'cad.beginSketch(plane).rect(width, depth, opts?)',
    example: "const part = cad.beginSketch('XY').rect(40, 20).extrude(10)",
    note: 'rect 以草图原点为中心（spans u∈[-w/2,w/2], v∈[-d/2,d/2]）；opts.at=[u,v] 平移，opts.hole=true 表示孔',
  },
  circle: {
    signature: 'cad.beginSketch(plane).circle(radius, opts?)',
    example: "const face = cad.beginSketch('XY').circle(10).build()",
    note: 'opts.at=[u,v]、opts.hole=true、opts.pattern 可建阵列',
  },
  polyline: {
    signature: 'cad.beginSketch(plane).polyline([[u, v], ...]).close()',
    example: "const face = cad.beginSketch('XZ').polyline([[0, 0], [20, 0], [20, 50], [0, 50]]).close().build()",
    note: '按点顺序连接；折线默认开放，必须 .close() 闭合后再 .build() 得到轮廓面，.extrude()/.revolve() 直接成体',
  },
  line: {
    signature: 'cad.beginSketch(plane).line(from, to)',
    example: "const face = cad.beginSketch('XY').polyline([[0, 0], [10, 0], [10, 10], [0, 10]]).close().build()",
    note: '自定义轮廓首选 polyline(pts).close()；逐段笔可用 .moveTo/.lineTo/.arcTo 后 .close().build()',
  },
  build: {
    signature: '<sketchBuilder>.build() → face',
    example: "const face = cad.beginSketch('XZ').rect(20, 50).build()",
    note: '返回 2D 轮廓面，供 cad.extrude / cad.revolve / cad.sweep 使用；polyline 等开放链需先 .close()',
  },
  close: {
    signature: '<sketchBuilder>.close() → sketchBuilder',
    example: "const face = cad.beginSketch('XY').polyline([[0, 0], [10, 0], [10, 10], [0, 10]]).close().build()",
  },
  extrude: {
    signature: 'cad.extrude(face, { length } | [dx, dy, dz])',
    example: "const part = cad.extrude(cad.beginSketch('XY').rect(40, 20).build(), { length: 10 })",
    note: '也有草图终端写法 cad.beginSketch(...).rect(...).extrude(height)；默认沿草图面法向拉伸',
  },
  revolve: {
    signature: 'cad.revolve(face, { axis?, angle? })',
    example: "const profile = cad.beginSketch('XZ').polyline([[0, 0], [20, 0], [20, 50], [0, 50]]).close().build()\nconst part = cad.revolve(profile, { axis: [0, 0, 1], angle: Math.PI * 2 })",
    note: 'face 必须是 2D 轮廓面（不是点数组）；角度为弧度，默认整圈 2π；轮廓所在草图平面必须包含旋转轴（绕 Z 轴回转用 XZ 或 YZ 草图）',
  },
  fillet: { signature: 'cad.fillet(shape, { edges?, radius })', example: "const f = part.fillet({ edges: '|Z', radius: 2 })" },
  shell: { signature: 'cad.shell(shape, { openFaces?, thickness })', example: "const s = part.shell({ openFaces: '>Z', thickness: 2 })" },
  union: { signature: 'cad.union(a, b)', example: 'const u = cad.union(body, boss)' },
  cut: { signature: 'cad.cut(a, b)', example: 'const c = cad.cut(body, hole)' },
  translate: { signature: 'cad.translate(shape, [dx, dy, dz] | { x, y, z } | opts)', example: 'const t = cad.translate(part, [0, 0, 10])' },
  rotate: { signature: 'cad.rotate(shape, angleRad, { axis?, at? })', example: "const r = cad.rotate(part, DEGREE(90), { axis: [0, 0, 1], at: [0, 0, 0] })" },
  exportStep: { signature: 'cad.exportStep(shape)', example: 'const s = cad.exportStep(part)', note: '仅测试/导出使用；模型脚本内禁止调用' },
}

/**
 * runStepTool: exported step-tools API.
 * @param name parameter.
 * @param rawArgs parameter.
 * @param ctx parameter.
 * @returns return value (Record<string, unknown>).
 */
export function runStepTool(name: string, rawArgs: unknown, ctx: StepToolContext): Record<string, unknown> {
  const args = asRecord(rawArgs)
  const pack = ctx.pack
  let result: Record<string, unknown>

  switch (name) {
    case 'step_overview': {
      rejectUnknown(args, ['solid'])
      if (args.solid !== undefined) {
        const idx = requireInt(args, 'solid')
        const solid = pack.overview.solids.find((s) => s.index === idx)
        if (!solid) throw new StepToolsError('step_tool_invalid', `unknown solid: ${idx}`)
        result = { overview: { ...pack.overview, solids: [solid] } }
      } else {
        result = { overview: pack.overview }
      }
      break
    }
    case 'step_list_faces': {
      rejectUnknown(args, ['solid', 'surface_type', 'axis_id', 'bbox', 'limit', 'offset', 'sort'])
      let list = pack.faces
      if (args.solid !== undefined) {
        const idx = requireInt(args, 'solid')
        list = list.filter((f) => f.solid === idx)
      }
      if (args.surface_type !== undefined) {
        const st = String(args.surface_type).toLowerCase()
        list = list.filter((f) => f.surfaceType.toLowerCase() === st)
      }
      if (args.axis_id !== undefined) list = list.filter((f) => f.axisId === String(args.axis_id))
      if (args.bbox !== undefined) {
        const b = asVec3LikeBBox(args.bbox)
        list = list.filter((f) => bboxOverlaps(f.bbox, b))
      }
      if (args.sort === 'area') list = [...list].sort((a, b) => b.area - a.area || a.id - b.id)
      else if (args.sort === 'type') list = [...list].sort((a, b) => a.surfaceType.localeCompare(b.surfaceType) || a.id - b.id)
      else list = [...list].sort((a, b) => a.id - b.id)
      const offset = args.offset === undefined ? 0 : requireInt(args, 'offset')
      const limit = args.limit === undefined ? 20 : Math.min(40, Math.max(1, requireInt(args, 'limit')))
      const page = list.slice(offset, offset + limit)
      result = {
        total: list.length,
        offset,
        limit,
        truncated: offset + page.length < list.length,
        faces: page.map(faceSummary),
      }
      break
    }
    case 'step_get_face': {
      rejectUnknown(args, ['id', 'include_control_points'])
      const id = requireInt(args, 'id')
      const f = pack.faces.find((x) => x.id === id)
      if (!f) throw new StepToolsError('step_tool_invalid', `unknown face id: ${id}`)
      result = { face: f }
      break
    }
    case 'step_list_edges': {
      rejectUnknown(args, ['solid', 'curve_type', 'face_id', 'bbox', 'limit', 'offset'])
      let list = pack.edges
      if (args.solid !== undefined) {
        const idx = requireInt(args, 'solid')
        list = list.filter((e) => e.solid === idx)
      }
      if (args.curve_type !== undefined) {
        const k = String(args.curve_type).toLowerCase()
        list = list.filter((e) => e.curveKind.toLowerCase() === k)
      }
      if (args.face_id !== undefined) {
        const fid = requireInt(args, 'face_id')
        list = list.filter((e) => e.faceIds.includes(fid))
      }
      if (args.bbox !== undefined) {
        const b = asVec3LikeBBox(args.bbox)
        list = list.filter((e) => bboxOverlaps(e.bbox, b))
      }
      list = [...list].sort((a, b) => a.id - b.id)
      const offset = args.offset === undefined ? 0 : requireInt(args, 'offset')
      const limit = args.limit === undefined ? 30 : Math.min(60, Math.max(1, requireInt(args, 'limit')))
      const page = list.slice(offset, offset + limit)
      result = {
        total: list.length,
        offset,
        limit,
        truncated: offset + page.length < list.length,
        edges: page.map(edgeSummary),
      }
      break
    }
    case 'step_get_edge': {
      rejectUnknown(args, ['id'])
      const id = requireInt(args, 'id')
      const e = pack.edges.find((x) => x.id === id)
      if (!e) throw new StepToolsError('step_tool_invalid', `unknown edge id: ${id}`)
      result = { edge: e }
      break
    }
    case 'step_section': {
      rejectUnknown(args, ['preset', 'point', 'normal', 'solid', 'max_loops'])
      const maxLoops = args.max_loops === undefined ? STEP_LIMITS.STEP_SECTION_MAX_LOOPS : Math.min(STEP_LIMITS.STEP_SECTION_MAX_LOOPS, requireInt(args, 'max_loops'))
      if (typeof args.preset === 'string') {
        if (args.point !== undefined || args.normal !== undefined) throw new StepToolsError('step_tool_invalid', 'preset and point/normal are mutually exclusive')
        const rec = pack.sections[args.preset]
        if (!rec) throw new StepToolsError('step_tool_invalid', `unknown section preset: ${args.preset}`)
        result = { section: { ...rec, loops: rec.loops.slice(0, maxLoops), truncated: rec.loops.length > maxLoops } }
      } else {
        if (args.preset !== undefined || args.point === undefined || args.normal === undefined) {
          throw new StepToolsError('step_tool_invalid', 'provide either preset or point+normal')
        }
        const point = asVec3(args.point, 'point')
        const normal = asVec3(args.normal, 'normal')
        result = { section: customSection(ctx, point, normal, maxLoops) }
      }
      break
    }
    case 'step_band_profiles': {
      rejectUnknown(args, ['axis', 'solid'])
      if (args.axis === undefined) {
        result = { availableAxes: pack.overview.capabilities.bandAxes, bands: pack.bands }
      } else {
        const axis = String(args.axis)
        if (!pack.overview.capabilities.bandAxes.includes(axis)) {
          throw new StepToolsError('step_tool_invalid', `batch axis not available: ${axis}`)
        }
        result = { axis, bands: pack.bands[axis] ?? [] }
      }
      break
    }
    case 'step_find_patterns': {
      rejectUnknown(args, ['axis', 'solid', 'kind'])
      result = { patterns: pack.patterns }
      break
    }
    case 'step_surface_groups': {
      rejectUnknown(args, ['kind', 'solid'])
      const kind = String(args.kind)
      if (kind === 'coaxial') result = { kind, groups: pack.surfaceGroups.coaxial }
      else if (kind === 'parallel_pairs') result = { kind, pairs: pack.surfaceGroups.parallelPairs }
      else if (kind === 'mirror') result = { kind, planes: pack.surfaceGroups.mirror }
      else throw new StepToolsError('step_tool_invalid', `invalid surface_groups kind: ${kind}`)
      break
    }
    case 'faijs_lookup': {
      rejectUnknown(args, ['ops', 'section'])
      const ops = args.ops
      if (!Array.isArray(ops) || ops.length < 1 || ops.length > 4) {
        throw new StepToolsError('step_tool_invalid', 'ops must be 1..4 strings')
      }
      const found: Record<string, unknown> = {}
      const missing: string[] = []
      for (const op of ops) {
        const key = String(op)
        if (FAIJS_LOOKUP[key]) found[key] = FAIJS_LOOKUP[key]
        else missing.push(key)
      }
      result = missing.length > 0
        ? { ops: found, missing, available: Object.keys(FAIJS_LOOKUP) }
        : { ops: found }
      break
    }
    default:
      throw new StepToolsError('step_tool_unknown', `unknown step tool: ${name}`)
  }

  const boundedResult = bounded(result, STEP_LIMITS.STEP_TOOL_RESULT_MAX_BYTES)
  return { ...boundedResult.value, ...(boundedResult.truncated ? { outputTruncated: true } : {}) }
}

function asVec3LikeBBox(v: unknown): [number, number, number, number, number, number] {
  if (!Array.isArray(v) || v.length !== 6 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new StepToolsError('step_tool_invalid', 'bbox must be [xmin,ymin,zmin,xmax,ymax,zmax]')
  }
  return [v[0], v[1], v[2], v[3], v[4], v[5]] as [number, number, number, number, number, number]
}

function bboxOverlaps(a: [number, number, number, number, number, number], b: [number, number, number, number, number, number]): boolean {
  return a[0] <= b[3] && a[3] >= b[0] && a[1] <= b[4] && a[4] >= b[1] && a[2] <= b[5] && a[5] >= b[2]
}

/** StepToolCall: exported step-tools API. */
export interface StepToolCall {
  id?: string
  name: string
  arguments?: unknown
}

/**
 * runStepToolsBatch: exported step-tools API.
 * @param calls parameter.
 * @param ctx parameter.
 * @returns return value (Array<Record<string, unknown>>).
 */
export function runStepToolsBatch(calls: StepToolCall[], ctx: StepToolContext): Array<Record<string, unknown>> {
  if (!Array.isArray(calls)) throw new StepToolsError('step_tool_invalid', 'calls must be an array')
  if (calls.length > STEP_LIMITS.STEP_TOOL_BATCH_MAX_CALLS) {
    throw new StepToolsError('step_tool_invalid', `too many calls in batch (max ${STEP_LIMITS.STEP_TOOL_BATCH_MAX_CALLS})`)
  }
  const out: Array<Record<string, unknown>> = []
  for (const call of calls) {
    const id: string | undefined = call.id
    try {
      const result = runStepTool(call.name, call.arguments ?? {}, ctx)
      const entry: Record<string, unknown> = { ok: true, result }
      if (id !== undefined) entry.id = id
      out.push(entry)
    } catch (err) {
      const code = err instanceof StepToolsError ? err.code : 'step_tool_failed'
      const message = err instanceof Error ? err.message : String(err)
      const entry: Record<string, unknown> = { ok: false, error: { code, message } }
      if (id !== undefined) entry.id = id
      out.push(entry)
    }
  }
  const s = JSON.stringify(out)
  if (s.length > STEP_LIMITS.STEP_TOOL_BATCH_RESULT_MAX_BYTES) {
    return out.map((e) => (e.ok === true ? { ...e, outputTruncated: true } : e))
  }
  return out
}