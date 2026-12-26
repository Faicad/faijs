import type { Shape } from '../shape/types'
import { getActiveExecutionContext, getBackends, BrepUnsupportedError, getCurrentStmt, withExecutionContext } from '../runtime-state'
import { getBrepApi } from '../brep/handle-bridge'
import { OpError } from './internal/result-unwrap'
import { loadBrep, solidToShape, importAssemblyFromStep } from '../brep/brep-ops'
import { fromBrep, compound, ensureSlot, type CompoundShape } from '../shape'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'
import type { BrepEngineApi, OcctBrepEngineApi } from '../brep/engine/primitives'
import { parseStepPartMeta } from '../step/stepMetaParser'
import type { ShapeMeta } from './meta'
import { reportRuntimeNotice } from '../runtime-state'
import { inspectShapeHealth, inspectTolerances, inspectTopologyCounts, type ToleranceReport } from './internal/shape-health'
import { pickAliasedOption } from './internal/option-normalize'
import { FaijsError } from './faijs-error'

/** Self-heal options accepted by `cad.import_step({ heal })`. */
export interface StepHealOptions {
  /** Maximum allowed tolerance (mm) or `'auto'`. Default 0.01. */
  maxTolerance?: number | 'auto'
  /** Sew sheet faces before healing (default false). */
  sew?: boolean
  /** Unify same-domain faces after healing (default false). */
  unifySameDomain?: boolean
  /** Fix face orientations (default true). */
  fixOrientation?: boolean
}

interface StepHealRecord {
  requested: 'auto' | 'force'
  executed: boolean
  skipped: boolean
  reason?: string
  maxTolerance: number | 'auto'
  before: {
    maxVertexTolerance: number | null
    maxEdgeTolerance: number | null
    outlierVertices: number
    outlierEdges: number
    outlierCount: number
    isValid: boolean | null
  }
  after: {
    maxVertexTolerance: number | null
    maxEdgeTolerance: number | null
    outlierVertices: number
    outlierEdges: number
    outlierCount: number
    isValid: boolean | null
  }
  operations: string[]
}

function tolSummary(t: ToleranceReport, healthValid: boolean | null): StepHealRecord['before'] {
  return {
    maxVertexTolerance: t.max_vertex,
    maxEdgeTolerance: t.max_edge,
    outlierVertices: t.outlier_vertices,
    outlierEdges: t.outlier_edges,
    outlierCount: t.outlier_vertices + t.outlier_edges,
    isValid: healthValid,
  }
}

function parseHealRequest(raw: unknown):
  | { requested: 'auto'; config: StepHealOptions }
  | { requested: 'force'; config: StepHealOptions }
  | undefined {
  if (raw === undefined || raw === false) return undefined
  if (raw === 'auto') return { requested: 'auto', config: {} }
  if (raw === true) return { requested: 'force', config: {} }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { requested: 'force', config: raw as StepHealOptions }
  }
  throw new OpError('import_step', 'E_ARGS', '[api/import_step] heal must be "auto" | boolean | { maxTolerance?, sew?, unifySameDomain?, fixOrientation? }', { hint: '参数校验未通过：检查必填字段、取值范围与类型，并核对当前 op 的参数说明。' })
}

function emitToleranceOutlier(diag: ToleranceReport, op: string): void {
  reportRuntimeNotice(
    `[faijs] import_step: tolerance outlier detected (vertices=${diag.outlier_vertices}, edges=${diag.outlier_edges}, ` +
      `maxVertex=${diag.max_vertex ?? 'n/a'}, maxEdge=${diag.max_edge ?? 'n/a'}); re-import with { heal: 'auto' } to align tolerances`,
    {
      code: 'W_STEP_TOLERANCE_OUTLIER',
      severity: 'warn',
      op,
      details: {
        outlierVertices: diag.outlier_vertices,
        outlierEdges: diag.outlier_edges,
        maxVertexTolerance: diag.max_vertex,
        maxEdgeTolerance: diag.max_edge,
      },
    },
  )
}

/** 尽力把 ArrayBuffer 当 UTF-8 文本解出；非文本（如 .brp 二进制）返回 undefined。 */
function decodeStepText(buffer: ArrayBuffer): string | undefined {
  if (!(buffer?.byteLength)) return undefined
  try {
    const s = new TextDecoder('utf-8', { fatal: false }).decode(buffer)
    // STEP 是纯文本 ISO-10303-21；首段要出现 `ISO-10303-21;` 才算。
    return s.includes('ISO-10303-21') ? s : undefined
  } catch {
    return undefined
  }
}

/** XCAF 装配导入（OCCT）：成员名 / 颜色 / 位姿保留在 compound 元数据与成员子形状中。 */
async function importStepAssembly(kernel: BrepEngineApi, buffer: ArrayBuffer): Promise<Shape | CompoundShape> {
  const entryCtx = getActiveExecutionContext()
  if (typeof kernel.makeCompound !== 'function') {
    throw new BrepUnsupportedError(
      'E_BREP_UNSUPPORTED: import_step assembly requires an OCCT kernel with XCAF',
      undefined,
      'import_step 的装配（XCAF）需要带 XCAF 的 OCCT 内核：切换 OCCT 引擎，或关闭 assembly 选项按普通实体导入。',
    )
  }
  const nodes = await (importAssemblyFromStep(buffer))
  const buildAssembly = (): Shape | CompoundShape => {
  type Member = {
    name: string
    color: [number, number, number] | null
    location?: number[]
    path: string
    handle: number
    bbox: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number } | null
    volume: number | null
    centerOfMass: { x: number; y: number; z: number } | null
    faceCount: number | null
  }
  const measureMember = (handle: number): Pick<Member, 'bbox' | 'volume' | 'centerOfMass' | 'faceCount'> => {
    const h = handle as never
    let bbox: Member['bbox'] = null
    let volume: number | null = null
    let centerOfMass: Member['centerOfMass'] = null
    let faceCount: number | null = null
    try { bbox = kernel.getBoundingBox(h) } catch { /* optional */ }
    try { const v = kernel.getVolume(h); if (Number.isFinite(v)) volume = v } catch { /* optional */ }
    try { centerOfMass = kernel.getCenterOfMass(h) } catch { /* optional */ }
    try {
      const faces = kernel.getSubShapes(h, 'face')
      faceCount = faces.length
      for (const f of faces) kernel.release(f)
    } catch { /* optional */ }
    return { bbox, volume, centerOfMass, faceCount }
  }
  const members: Member[] = []
  const walk = (node: (typeof nodes)[number]): void => {
    if (node.isAssembly || !node.shapeHandle) {
      if (node.isAssembly) {
        for (const c of node.children) walk(c)
      } else if (node.shapeHandle) {
        kernel.release(node.shapeHandle as never)
      }
      return
    }
    const solids = kernel.getSubShapes(node.shapeHandle as never, 'solid')
    for (const s of solids) kernel.release(s)
    if (solids.length === 0) { kernel.release(node.shapeHandle as never); return }
    const handle = node.shapeHandle as unknown as number
    members.push({
      name: node.name,
      color: node.color,
      ...(node.location ? { location: node.location } : {}),
      path: node.labelPath,
      handle,
      ...measureMember(handle),
    })
  }
  for (const n of nodes) walk(n)
  if (members.length === 0) {
    throw new OpError('import_step', 'E_OP_FAILED', '[api/import_step] STEP assembly contains no solid members', { hint: '操作未成功：先确认输入几何有效（cad.isValid）且参数在可行范围内；必要时拆分步骤或简化几何。' })
  }
  // 修正成员索引：serialize 在收集前执行会得到错误的 member 序号，单独重建。
  const rebuild = (node: (typeof nodes)[number]): Record<string, unknown> => {
    const idx = members.findIndex((m) => m.path === node.labelPath)
    return {
      name: node.name,
      path: node.labelPath,
      ...(idx >= 0 ? { member: idx } : {}),
      ...(node.color ? { color: node.color } : {}),
      ...(node.location ? { location: node.location } : {}),
      ...(node.children.length > 0 ? { children: node.children.map(rebuild) } : {}),
    }
  }
  const assemblyTree = nodes.map(rebuild)

  // 逐成员建子形状（保留名 / 色 / 已烘焙位姿）；exportMembersOf 直接按 children +
  // behavior 导出，成员数、名称、颜色与几何位置因此可在 exportStep 往返中保留。
  const children: Shape[] = []
  for (let i = 0; i < members.length; i++) {
    const m = members[i]!
    const handle = m.handle as never
    const mesh = solidToShape(kernel, handle)
    const child = fromBrep(mesh, { solid: handle })
    child.meta = {
      name: m.name,
      metadata: {
        'faijs:assemblyMember': JSON.stringify({
          index: i,
          path: m.path,
          ...(m.color ? { color: m.color } : {}),
          ...(m.location ? { location: m.location } : {}),
        }),
      },
    }
    children.push(child)
  }
  const comp = compound(children)
  const memberNames = members.map((m) => m.name)
  const memberColors: Record<string, [number, number, number]> = {}
  for (const m of members) {
    if (m.color) memberColors[m.name] = m.color
  }
  ensureSlot(comp).behavior = {
    memberNames,
    ...(Object.keys(memberColors).length > 0 ? { memberColors } : {}),
  }
  comp.meta = {
    ...(nodes.length === 1 && !nodes[0]!.isAssembly ? { name: nodes[0]!.name } : { name: 'imported' }),
    metadata: {
      'faijs:assembly': JSON.stringify(assemblyTree),
      'faijs:assemblyMembers': JSON.stringify(members.map(({ handle: _h, ...rest }) => rest)),
    },
  }
  return comp
  }
  return entryCtx ? withExecutionContext(entryCtx, buildAssembly) : buildAssembly()
}

/**
 * 裸实现：契约层测试直调（不经 defineOp 的 dispatch 拦截）。
 *
 * @param params - op 参数对象；`path` 为 STEP 文件路径，`normalize` 可选。
 * @returns 持 OCCT 句柄的几何（非实体亦可）。
 */
export async function importStepImpl(params: Record<string, unknown>): Promise<Shape | CompoundShape> {
  const entryCtx = getActiveExecutionContext()
  const inEntryCtx = <T>(fn: () => T): T => (entryCtx ? withExecutionContext(entryCtx, fn) : fn())
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    if (typeof params === 'string') {
      throw new OpError(
        'import_step',
        'E_ARGS',
        `[api/import_step] expects a single options object, not a path string. ` +
          `Use cad.import_step({ path: ${JSON.stringify(params)} }) instead — the string form is ` +
          'incompatible because options (assembly / normalize / heal / diagnose) must travel with the path. ' +
          `Example: cad.import_step({ path: ${JSON.stringify(params)}, normalize: true }); ` +
          `the export counterpart keeps its historical camelCase name: cad.exportStep(shape, { path: 'out.step' })`,
      { hint: '参数校验未通过：检查必填字段、取值范围与类型，并核对当前 op 的参数说明。' })
    }
    const got = params === null ? 'null' : Array.isArray(params) ? 'array' : typeof params
    throw new OpError(
      'import_step',
      'E_ARGS',
      `[api/import_step] expects an options object like { path: 'model.step' }, got ${got}. ` +
        `Use cad.import_step({ path: 'model.step' })`,
    { hint: '参数校验未通过：检查必填字段、取值范围与类型，并核对当前 op 的参数说明。' })
  }
  const path = params.path
  if (typeof path !== 'string' || path.length === 0) {
    throw new OpError('import_step', 'E_ARGS', '[api/import_step] path (string) is required', { hint: '参数校验未通过：检查必填字段、取值范围与类型，并核对当前 op 的参数说明。' })
  }
  const normalize = params.normalize === true
  // Runtime alias: CadQuery-style `as: 'assembly'` == `assembly: true`.
  const assemblyRaw = pickAliasedOption(
    params,
    'assembly',
    ['as'],
    'import_step',
    'cad.import_step({ path, assembly: true })',
  )
  const wantsAssembly = assemblyRaw === true || assemblyRaw === 'assembly'
  if (assemblyRaw !== undefined && assemblyRaw !== false && assemblyRaw !== true && assemblyRaw !== 'assembly') {
    throw new OpError('import_step', 'E_ARGS', "[api/import_step] assembly must be boolean (or runtime alias as:'assembly')", { hint: '参数校验未通过：检查必填字段、取值范围与类型，并核对当前 op 的参数说明。' })
  }

  const assets = getBackends().assets as {
    resolveFile?(path: string): Promise<ArrayBuffer>
  } | undefined
  if (!assets || !assets.resolveFile) {
    throw new OpError(
      'import_step',
      'E_OP_FAILED',
      '[api/import_step] assets backend (resolveFile) is required',
    { hint: '操作未成功：先确认输入几何有效（cad.isValid）且参数在可行范围内；必要时拆分步骤或简化几何。' })
  }

  const buffer = await (assets.resolveFile(path))

  // P1-4：await 后续体没有 ALS 级上下文，回到发起本次导入的执行上下文执行，
  // 保证 fromBrep / roleTable / pending 元数据 / runtime notices 落在本 runtime。
  const runAfterBuffer = (): Shape | CompoundShape | Promise<Shape | CompoundShape> => {
  let kernel: BrepEngineApi
  try { kernel = getBrepApi() } catch { throw new BrepUnsupportedError(
      'E_BREP_UNSUPPORTED: import_step requires a BREP engine (STEP has no mesh parser)',
      undefined,
      'import_step 需要 BREP 引擎（STEP 没有网格解析器）：初始化并注册 OCCT/BREP 引擎后再调用。',
    )
  }

  if (wantsAssembly) {
    return importStepAssembly(kernel, buffer)
  }

  // C6：非实体一等公民（对齐 import_brep）。loadBrep 自适应：CASCADE Topology
  // 文本走 kernel.fromBREP，其余（STEP/STP）走 kernel.importStep。
  const { solid: solidHandle, shape, multiSolidCount } = loadBrep(kernel, buffer, { allowNonSolid: true, multiSolid: 'all' })
  if (multiSolidCount !== undefined && multiSolidCount > 1) {
    reportRuntimeNotice(
      `[faijs] import_step: imported ${multiSolidCount} solids as one compound (no longer truncated to the first solid)`,
      { code: 'W_IMPORT_MULTI_SOLID', severity: 'info', op: 'import_step', details: { solidCount: multiSolidCount } },
    )
  }
  let solid = solidHandle
  const diagnose = params.diagnose === true
  const healReq = parseHealRequest(params.heal)
  if (healReq !== undefined) {
    if (params.maxTolerance !== undefined) healReq.config = { ...healReq.config, maxTolerance: params.maxTolerance as number | 'auto' }
    if (params.sew !== undefined) healReq.config = { ...healReq.config, sew: params.sew === true }
    if (params.unifySameDomain !== undefined) healReq.config = { ...healReq.config, unifySameDomain: params.unifySameDomain === true }
    if (params.fixOrientation !== undefined) healReq.config = { ...healReq.config, fixOrientation: params.fixOrientation === true }
  }
  let healRecord: StepHealRecord | undefined

  // ── P1-7: optional tolerance self-heal (never moves geometry points) ──
  const beforeTol = inspectTolerances(kernel, solid)
  const beforeHealth = inspectShapeHealth(kernel, solid)
  if (healReq === undefined) {
    if (diagnose && (beforeTol.outlier_vertices > 0 || beforeTol.outlier_edges > 0)) {
      emitToleranceOutlier(beforeTol, 'import_step')
    }
  } else {
    const cfg = healReq.config
    const maxTolerance: number | 'auto' = cfg.maxTolerance ?? 0.01
    if (maxTolerance !== 'auto' && (typeof maxTolerance !== 'number' || !Number.isFinite(maxTolerance) || maxTolerance < 0)) {
      throw new OpError('import_step', 'E_ARGS', `[api/import_step] heal.maxTolerance must be a number >= 0 or 'auto', got ${String(cfg.maxTolerance)}`, { hint: '参数校验未通过：检查必填字段、取值范围与类型，并核对当前 op 的参数说明。' })
    }
    const fixOrientation = cfg.fixOrientation ?? true
    const sew = cfg.sew === true
    const unifySameDomain = cfg.unifySameDomain === true
    const beforeSummary = tolSummary(beforeTol, beforeHealth.is_valid)
    const hasAnomaly =
      beforeTol.outlier_vertices > 0 ||
      beforeTol.outlier_edges > 0 ||
      beforeHealth.is_valid === false
    const maxObserved = Math.max(beforeTol.max_vertex ?? 0, beforeTol.max_edge ?? 0)
    const effectiveTol = maxTolerance === 'auto'
      ? Math.max(0.01, maxObserved * 2)
      : maxTolerance

    const record: StepHealRecord = {
      requested: healReq.requested,
      executed: false,
      skipped: false,
      maxTolerance,
      before: beforeSummary,
      after: { ...beforeSummary },
      operations: [],
    }
    healRecord = record

    const shouldRun = healReq.requested === 'force' || hasAnomaly
    let skipReason: string | undefined
    if (!shouldRun) {
      skipReason = 'no tolerance/orientation anomalies detected'
    } else if (maxTolerance !== 'auto' && maxObserved > maxTolerance + 1e-12) {
      skipReason = `max observed tolerance ${maxObserved} exceeds heal.maxTolerance ${maxTolerance}`
    }
    if (skipReason !== undefined) {
      record.skipped = true
      record.reason = skipReason
      if (healReq.requested === 'force') {
        throw new OpError(
          'import_step',
          'E_STEP_HEAL_FAILED',
          `[api/import_step] E_STEP_HEAL_FAILED: ${skipReason}`,
        { hint: 'STEP 导入后的修复失败：可尝试调整 heal 选项（如关闭/放宽容差）或检查源 STEP 几何是否有效。' })
      }
      const noAnomalies = skipReason === 'no tolerance/orientation anomalies detected'
      if (diagnose || !noAnomalies) {
        reportRuntimeNotice(
          `[faijs] import_step: STEP heal skipped (${skipReason}); keeping the original shape`,
          { code: 'W_STEP_HEAL_SKIPPED', severity: 'warn', op: 'import_step', details: { reason: skipReason } },
        )
      }
    } else {
      let current = solid
      const originalSolid = solid
      const operations: string[] = []
      const adopt = (next: ReturnType<BrepEngineApi['healSolid']>): void => {
        if (next === current) return
        const prev = current
        current = next
        if (prev !== originalSolid) {
          try { kernel.release(prev) } catch { /* ignore */ }
        }
      }
      try {
        // 1) tolerance alignment (ShapeFix_Shape via healSolid) — tolerances only
        if (typeof kernel.healSolid === 'function') {
          const repaired = kernel.healSolid(current, effectiveTol)
          adopt(repaired)
          operations.push('healSolid')
        }
        // 2) face orientation fix
        if (fixOrientation && typeof kernel.fixFaceOrientations === 'function') {
          const fixed = kernel.fixFaceOrientations(current)
          adopt(fixed)
          operations.push('fixFaceOrientations')
        }
        // 3) explicit sew (faces → sewn solid/shell)
        if (sew) {
          let faces: ReturnType<BrepEngineApi['getSubShapes']> = []
          try { faces = kernel.getSubShapes(current, 'face') } catch { faces = [] }
          if (faces.length > 0) {
            let sewn: ReturnType<OcctBrepEngineApi['sewAndSolidify']> | undefined
            const ok = kernel as unknown as OcctBrepEngineApi
            if (typeof ok.sewAndSolidify === 'function') sewn = ok.sewAndSolidify(faces, effectiveTol)
            else if (typeof ok.sew === 'function') sewn = ok.sew(faces, effectiveTol)
            for (const f of faces) { try { kernel.release(f) } catch { /* ignore */ } }
            if (sewn !== undefined && sewn !== current) {
              adopt(sewn)
              operations.push('sew')
            }
          }
        }
        // 4) explicit unifySameDomain
        if (unifySameDomain && typeof (kernel as unknown as OcctBrepEngineApi).unifySameDomain === 'function') {
          const unified = (kernel as unknown as OcctBrepEngineApi).unifySameDomain(current)
          adopt(unified)
          operations.push('unifySameDomain')
        }
        const afterHealth = inspectShapeHealth(kernel, current)
        const afterTol = inspectTolerances(kernel, current)
        if (afterHealth.is_valid === false) {
          throw new FaijsError("E_IMPORT_STEP_HEAL_FAILED", 'result shape is still invalid after healing', { hint: 'heal 后形状仍无效：调整 heal 容差或关闭 normalize/heal 保留原几何，或修复源 STEP 文件。' })
        }
        if (current !== originalSolid) {
          solid = current
          try { kernel.release(originalSolid) } catch { /* ignore */ }
        }
        record.executed = operations.length > 0
        record.operations = operations
        record.after = tolSummary(afterTol, afterHealth.is_valid)
        if (diagnose) {
          reportRuntimeNotice(
            `[faijs] import_step: STEP heal executed (${operations.join(', ') || 'no-op'}); ` +
              `maxVertex ${record.before.maxVertexTolerance ?? 'n/a'} → ${record.after.maxVertexTolerance ?? 'n/a'}, ` +
              `maxEdge ${record.before.maxEdgeTolerance ?? 'n/a'} → ${record.after.maxEdgeTolerance ?? 'n/a'}, ` +
              `outliers ${record.before.outlierCount} → ${record.after.outlierCount}`,
            {
              code: 'I_STEP_HEAL',
              severity: 'info',
              op: 'import_step',
              details: { ...record },
            },
          )
        }
      } catch (err) {
        if (current !== originalSolid) {
          try { kernel.release(current) } catch { /* ignore */ }
        }
        if (healReq.requested === 'force') {
          throw new OpError(
            'import_step',
            'E_STEP_HEAL_FAILED',
            `[api/import_step] E_STEP_HEAL_FAILED: STEP heal failed: ${err instanceof Error ? err.message : String(err)}`,
          { hint: 'STEP 导入后的修复失败：可尝试调整 heal 选项（如关闭/放宽容差）或检查源 STEP 几何是否有效。' })
        }
        // auto: keep the original shape and report the skip
        record.executed = false
        record.skipped = true
        record.reason = err instanceof Error ? err.message : String(err)
        reportRuntimeNotice(
          `[faijs] import_step: STEP heal skipped (${record.reason}); keeping the original shape`,
          { code: 'W_STEP_HEAL_SKIPPED', severity: 'warn', op: 'import_step', details: { reason: record.reason } },
        )
        if (diagnose) emitToleranceOutlier(beforeTol, 'import_step')
      }
    }
  }
  // P2（设计文档 2026-10-05-meta §5.2 读）：从 STEP (P21) 文本捞伙伴级描述/属性
  // 挂 `shape.meta`（name 已由 OCCT label 提供，description/UDA 由纯文本补充）。
  // 非文本/非 STEP 内容跳过，绝不抛。
  const stepText = decodeStepText(buffer)
  if (stepText && shape.meta == null) {
    const partMeta = parseStepPartMeta(stepText)
    const shapeMeta: ShapeMeta = { ...(shape.meta ?? {}) }
    if (partMeta.description) shapeMeta.description = partMeta.description
    if (partMeta.metadata && Object.keys(partMeta.metadata).length > 0) shapeMeta.metadata = partMeta.metadata
    if (Object.keys(shapeMeta).length > 0) shape.meta = shapeMeta
  }
  // A3（建模实测问题整改）：normalize 选项——把导入几何平移到包围盒最小角
  // （即 xmin/ymin/zmin → 0），消除大坐标偏移导致的跨坐标系比较错位。
  // 原始 placement（平移量）记录在 shape.meta.metadata 中，供后续还原。
  if (normalize) {
    const bbox = kernel.getBoundingBox(solid)
    const dx = -bbox.xmin
    const dy = -bbox.ymin
    const dz = -bbox.zmin
    // 只有存在非零偏移时才平移（避免无谓的句柄拷贝）
    if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9 || Math.abs(dz) > 1e-9) {
      const translated = kernel.translate(solid, dx, dy, dz)
      kernel.release(solid)
      solid = translated
      // 记录原始 placement（供导出或比较时还原坐标系）
      const placementMeta: Record<string, string> = {
        'faijs:originalPlacement': JSON.stringify({ dx: -dx, dy: -dy, dz: -dz }),
        'faijs:normalized': 'true',
      }
      const shapeMeta: ShapeMeta = { ...(shape.meta ?? {}), metadata: { ...(shape.meta?.metadata ?? {}), ...placementMeta } }
      shape.meta = shapeMeta
    }
  }
  const topo = inspectTopologyCounts(kernel, solid)
  if (diagnose) {
    if (topo.open_edges > 0) {
      reportRuntimeNotice(
        `[faijs] import_step: open shell detected — ${topo.open_edges} edge(s) belong to a single face`,
        {
          code: 'W_STEP_OPEN_EDGES',
          severity: 'warn',
          op: 'import_step',
          details: { open_edges: topo.open_edges, free_edges: topo.free_edges, face_count: topo.face_count, edge_count: topo.edge_count },
        },
      )
    }
    if (topo.non_manifold_edges > 0) {
      reportRuntimeNotice(
        `[faijs] import_step: non-manifold topology detected — ${topo.non_manifold_edges} edge(s) shared by more than two faces`,
        {
          code: 'W_STEP_NONMANIFOLD_EDGES',
          severity: 'warn',
          op: 'import_step',
          details: { non_manifold_edges: topo.non_manifold_edges, face_count: topo.face_count, edge_count: topo.edge_count },
        },
      )
    }
  }
  const stepHealth = { ...topo, solid_count: beforeHealth.solid_count, is_valid: beforeHealth.is_valid }
  if (healRecord !== undefined) {
    const shapeMeta: ShapeMeta = {
      ...(shape.meta ?? {}),
      metadata: {
        ...(shape.meta?.metadata ?? {}),
        'faijs:stepHeal': JSON.stringify(healRecord),
        ...(diagnose ? { 'faijs:stepHealth': JSON.stringify(stepHealth) } : {}),
      },
    }
    shape.meta = shapeMeta
  } else if (diagnose) {
    shape.meta = {
      ...(shape.meta ?? {}),
      metadata: { ...(shape.meta?.metadata ?? {}), 'faijs:stepHealth': JSON.stringify(stepHealth) },
    }
  }
  // E3（H12）：链根建 roleTable——导入文件的面没有语义名，按枚举序命名
  // imported:<i>（同一文件重复导入，枚举序稳定，role 名跨次导入保持一致）。
  const stmtId = String(getCurrentStmt()?.id ?? '')
  const hashes = kernel.subShapeHashes(solid, 'face', 2147483647)
  const roles = new Map<string, number[]>()
  for (let i = 0; i < hashes.length; i++) {
    roles.set(`imported:${i}`, [hashes[i]!])
  }
  return fromBrep(shape, { solid, roleTable: new Map([[stmtId, roles]]) })
  }
  return inEntryCtx(runAfterBuffer)
}

/**
 * api import_step — 任意路径 STEP 文件导入 op
 *
 * 与 `import_brep`（容器资产）和 `cad.load`（编辑器 FileRef）的职责切分：
 * - `cad.import_step` 是 faijs **平台**几何 op：单一本地路径（宿主 `resolveFile`），
 *   OCCT STEPControl_Reader 读入，返回持 OCCT 句柄 + roleTable 的 Shape。
 * - `import_brep` 读的是容器 `assets/` 里的冻结 BREP 资产（key，去扩展名）；
 *   `cad.load` 是 `../3d_editor` 的「文件导入 Feature」（key/path/url 三键分流、
 *   画布语句位置语义），平台侧不要复用它（C7）。
 *
 * 非实体（wire/face/shell）一等公民（C6，对齐 import_brep）：始终 allowNonSolid。
 * STEP 是 BREP 专属格式：mesh / 无内核模式抛 E_BREP_UNSUPPORTED。
 *
 * @group 创建
 * @inputs 0
 * @async true
 * @qual ok
 * @name import_step
 * @param params.path - 本地绝对路径（宿主 resolveFile 解析）。type:string required:true
 * @param params.normalize - `true` 时平移几何使包围盒最小角对齐原点（xmin/ymin/zmin → 0），消除大坐标偏移；原始 placement 记录在 `shape.meta.metadata['faijs:originalPlacement']`。type:boolean required:false
 * @param params.heal - 容差自愈：'auto' 检测到异常才修（不改坐标），true/对象强制修复；默认不修。type:'auto'|boolean|{maxTolerance?:number|'auto',sew?:boolean,unifySameDomain?:boolean,fixOrientation?:boolean} required:false
 * @param params.maxTolerance - heal 的最大容差（mm），默认 0.01；可写 'auto'。type:number|'auto' required:false
 * @param params.diagnose - true 时输出 W_STEP_TOLERANCE_OUTLIER（未修时）、W_STEP_OPEN_EDGES / W_STEP_NONMANIFOLD_EDGES 与 I_STEP_HEAL / W_STEP_HEAL_SKIPPED；拓扑摘要写入 shape.meta.metadata['faijs:stepHealth']。type:boolean required:false
 * @param params.assembly - `true` 时走 XCAF 装配读入，保留成员层级、名字、颜色与实例位姿（缺省 false 保持单 Shape 展平）。type:boolean required:false
 * @returns Promise<Shape> 持 OCCT 句柄的几何（非实体亦可）。
 * @example
 * const a = cad.import_step({ path: 'D:/models/box.step' })
 * // 归一化坐标（平移到原点附近，消除大坐标偏移）
 * const b = cad.import_step({ path: 'D:/models/clamp.step', normalize: true })
 * @note 平台 STEP 导入 op。读文件经宿主资产解析器（`assets.resolveFile`），与 `cad.load` 同一通道；语义为「任意路径 STEP → OCCT 读入的 Shape」。
 * @note 非实体一等（C6）：wire/face/shell 一律可导入。需要实体的 op（布尔、up-to 目标面）在**使用点**报错。
 * @note GOTCHA（2026-09-30）：与 import_brep 同——必须经 defineOp 包装进入 cad 命名空间，不能是裸 async 函数。part 键 roleTable（outputTablesByPart）只在 define-op.ts 包装层的 brep 分支登记；裸 async 函数产物没有 part 键表，下游 place/edgeRef 报 "input shape has no role table (nameless shape)"。
 */
export const import_step = defineOp({
  name: 'import_step',
  brep: importStepImpl,
  // 方案 docs/plans/2026-10-11-brepkit-step-io.md：不做引擎门禁。实现体走
  // getBrepApi() 的 L1 契约（kernel.importStep / fromBREP），brepkit 适配器已实现，
  // 各引擎行为同构；不支持的实体类型按 reader 自身行为处理，faijs 侧不抛错。
  // `imported:0` 是 <i> 采样值（同 extrude 的 `wall:0`），与 import-brep 同构。
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'imported', index: 0 }] } } as Provenance,

  paramDims: { heal: 'plain', maxTolerance: 'length' },
})
