import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { solidToShape } from '../brep/brep-ops'
import { validateSolid } from '../api/validate-solid'
import { compareStepBuffers } from '../step/step-compare'
import { STEP_LIMITS } from './limits'
import { computeStepDeviation } from './deviation'
import { StepToolsError } from './ingest'
import type {
  StepAnalysisPack,
  StepMetricsSummary,
  StepVerificationSummary,
  StepDeviationComponents,
  VerificationStatus,
} from './types'

const BANNED_IDENTIFIERS = new Set([
  'import_step',
  'importStep',
  'exportStep',
  'exportStl',
  'import_stl',
  'readFile',
  'writeFile',
  'fetch',
  'eval',
  'Function',
  'require',
  'process',
  'globalThis',
])

/**
 * 剥离注释与字符串字面量（保留换行/长度无关），返回仅含代码 token 的文本。
 * @param code parameter.
 * @returns return value (string).
 */
export function stripCommentsAndStrings(code: string): string {
  let out = ''
  let i = 0
  const n = code.length
  while (i < n) {
    const c = code[i]!
    const d = code[i + 1]
    if (c === '/' && d === '/') {
      i += 2
      while (i < n && code[i] !== '\n') i++
      out += ' '
      continue
    }
    if (c === '/' && d === '*') {
      i += 2
      while (i + 1 < n && !(code[i] === '*' && code[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      out += ' '
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      i++
      while (i < n) {
        const ch = code[i]!
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === q) {
          i++
          break
        }
        i++
      }
      out += ' '
      continue
    }
    out += c
    i++
  }
  return out
}

/** StaticGateResult: exported step-tools API. */
export interface StaticGateResult {
  ok: boolean
  violations: string[]
}

/**
 * checkStaticGate: exported step-tools API.
 * @param code parameter.
 * @returns return value (StaticGateResult).
 */
export function checkStaticGate(code: string): StaticGateResult {
  const codeBytes = new TextEncoder().encode(code).byteLength
  const violations: string[] = []
  if (codeBytes < 1) violations.push('empty_code')
  if (codeBytes > STEP_LIMITS.STEP_COMMIT_MAX_CODE_BYTES) violations.push('code_too_long')
  const stripped = stripCommentsAndStrings(code)
  // dynamic import(...)
  if (/\bimport\s*\(/.test(stripped)) violations.push('dynamic_import')
  const identRe = /[A-Za-z_$][A-Za-z0-9_$]*/g
  let m: RegExpExecArray | null
  while ((m = identRe.exec(stripped)) !== null) {
    if (BANNED_IDENTIFIERS.has(m[0])) {
      if (!violations.includes(m[0])) violations.push(m[0])
    }
  }
  // 顶层静态 import/export 语句：禁止模块导入；export 关键字本身不禁止（faijs 脚本不使用），
  // 但 plan 列表中的 exportStep/exportStl 已被标识符捕获。
  if (/^\s*import\s+/m.test(stripped)) violations.push('static_import')
  return { ok: violations.length === 0, violations }
}

/** StepVerifyRuntimeResult: exported step-tools API. */
export interface StepVerifyRuntimeResult {
  ok: boolean
  shape?: Shape
  error?: string
}

/** StepVerifyContext: exported step-tools API. */
export interface StepVerifyContext {
  pack: StepAnalysisPack
  referenceBytes: Uint8Array | ArrayBuffer
  /** 由宿主 faijs runtime 提供：执行 .fai.js 并返回顶层 part / compound 形状。 */
  runCode: (code: string) => StepVerifyRuntimeResult | Promise<StepVerifyRuntimeResult>
}

/** StepVerifyOutput: exported step-tools API. */
export interface StepVerifyOutput {
  status: VerificationStatus
  verification: StepVerificationSummary
  metrics: {
    stepDeviation: number | null
    components: StepDeviationComponents | null
  }
  compare?: unknown
  feedback: Record<string, unknown>
  exportedStep?: Uint8Array
  warnings: string[]
}

function toBytes(input: Uint8Array | ArrayBuffer): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input)
}

function solidMetricsFromShape(shape: Shape): { metrics: StepMetricsSummary; solidCount: number; allValid: boolean; warnings: string[] } {
  const kernel = getBrepApi()
  const handle = brepOf(shape) as BrepHandle | undefined
  if (handle === undefined) throw new StepToolsError('step_verify_failed', 'output shape has no BREP handle')
  let solidHandles: BrepHandle[]
  try {
    solidHandles = kernel.getSubShapes(handle, 'solid')
  } catch {
    solidHandles = []
  }
  if (solidHandles.length === 0) solidHandles = [handle]
  const perSolid: StepMetricsSummary[] = []
  let volumeSum = 0
  let areaSum = 0
  let comSum: [number, number, number] = [0, 0, 0]
  let allValid = true
  const warnings: string[] = []
  let globalBBox: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (const sh of solidHandles) {
    const bb = kernel.getBoundingBox(sh)
    const bbox: [number, number, number, number, number, number] = [bb.xmin, bb.ymin, bb.zmin, bb.xmax, bb.ymax, bb.zmax]
    const volume = kernel.getVolume(sh)
    const c = kernel.getCenterOfMass(sh)
    const area = kernel.getSurfaceArea(sh)
    let valid: boolean
    try {
      const s = fromBrep(solidToShape(kernel, sh), { solid: sh })
      valid = validateSolid(s).is_valid === true
    } catch (err) {
      warnings.push(`validate_failed:${err instanceof Error ? err.message : String(err)}`)
      valid = false
    }
    if (!valid) allValid = false
    perSolid.push({ volume, area, bbox, centerOfMass: [c.x, c.y, c.z], isValid: valid })
    volumeSum += volume
    areaSum += area
    comSum = [comSum[0] + c.x * volume, comSum[1] + c.y * volume, comSum[2] + c.z * volume]
    globalBBox = [
      Math.min(globalBBox[0], bbox[0]), Math.min(globalBBox[1], bbox[1]), Math.min(globalBBox[2], bbox[2]),
      Math.max(globalBBox[3], bbox[3]), Math.max(globalBBox[4], bbox[4]), Math.max(globalBBox[5], bbox[5]),
    ]
  }
  const com: [number, number, number] = volumeSum > 0
    ? [comSum[0] / volumeSum, comSum[1] / volumeSum, comSum[2] / volumeSum]
    : [0, 0, 0]
  return {
    metrics: {
      volume: volumeSum,
      area: areaSum,
      bbox: globalBBox,
      centerOfMass: com,
      isValid: allValid,
      perSolid,
    },
    solidCount: solidHandles.length,
    allValid,
    warnings,
  }
}

function referenceMetrics(pack: StepAnalysisPack): StepMetricsSummary {
  const ov = pack.overview
  let volumeSum = 0
  let comSum: [number, number, number] = [0, 0, 0]
  for (const s of ov.solids) {
    volumeSum += s.volume
    comSum = [comSum[0] + s.com[0] * s.volume, comSum[1] + s.com[1] * s.volume, comSum[2] + s.com[2] * s.volume]
  }
  const com: [number, number, number] = volumeSum > 0 ? [comSum[0] / volumeSum, comSum[1] / volumeSum, comSum[2] / volumeSum] : [0, 0, 0]
  return {
    volume: ov.totals.volume,
    area: ov.totals.area,
    bbox: ov.totals.bbox,
    centerOfMass: com,
    isValid: ov.solids.every((s) => s.isValid),
    perSolid: ov.solids.map((s) => ({
      volume: s.volume,
      area: s.area,
      bbox: s.bbox,
      centerOfMass: s.com,
      isValid: s.isValid,
    })),
  }
}

function compactFeedback(out: StepVerifyOutput): Record<string, unknown> {
  const fb: Record<string, unknown> = {
    status: out.status,
    runOk: out.verification.runOk,
    exportOk: out.verification.exportOk,
    allSolidsValid: out.verification.allSolidsValid,
    solidCountA: out.verification.solidCountA,
    solidCountB: out.verification.solidCountB,
    stepDeviation: out.verification.stepDeviation,
  }
  if (out.metrics.components) fb.components = out.metrics.components
  if (out.warnings.length > 0) fb.warnings = out.warnings.slice(0, 6)
  return fb
}

function fitFeedback(fb: Record<string, unknown>): Record<string, unknown> {
  let s = JSON.stringify(fb)
  if (s.length <= STEP_LIMITS.STEP_FEEDBACK_MAX_BYTES) return fb
  const minimal: Record<string, unknown> = {
    status: fb.status,
    runOk: fb.runOk,
    exportOk: fb.exportOk,
    allSolidsValid: fb.allSolidsValid,
    solidCountA: fb.solidCountA,
    solidCountB: fb.solidCountB,
    stepDeviation: fb.stepDeviation,
  }
  s = JSON.stringify(minimal)
  if (s.length <= STEP_LIMITS.STEP_FEEDBACK_MAX_BYTES) return minimal
  return { ...minimal, truncated: true }
}

/**
 * 客户端候选验证流水线（§4.5-B / §13.4）：静态门 → 执行 → 导出 → 校验 → 指标/deviation → compare → 紧凑反馈。
 * @param input parameter.
 * @param ctx parameter.
 * @returns return value (Promise<StepVerifyOutput>).
 */
export async function verifyCandidate(input: { code: string; attempt?: number }, ctx: StepVerifyContext): Promise<StepVerifyOutput> {
  const warnings: string[] = []
  const ref = referenceMetrics(ctx.pack)
  const solidCountA = ctx.pack.overview.solids.length
  const staticGate = checkStaticGate(input.code)
  if (!staticGate.ok) {
    const verification: StepVerificationSummary = {
      status: 'STATIC_GATE_FAILED',
      runOk: false,
      exportOk: false,
      allSolidsValid: false,
      solidCountA,
      solidCountB: 0,
      stepDeviation: null,
    }
    const out: StepVerifyOutput = {
      status: 'STATIC_GATE_FAILED',
      verification,
      metrics: { stepDeviation: null, components: null },
      feedback: {},
      warnings: [...warnings, ...staticGate.violations.map((v) => `static_gate:${v}`)],
    }
    out.feedback = fitFeedback({ ...compactFeedback(out), violations: staticGate.violations })
    return out
  }

  let runRes: StepVerifyRuntimeResult
  try {
    runRes = await ctx.runCode(input.code)
  } catch (err) {
    runRes = { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (!runRes.ok || !runRes.shape) {
    const verification: StepVerificationSummary = {
      status: 'RUN_FAILED',
      runOk: false,
      exportOk: false,
      allSolidsValid: false,
      solidCountA,
      solidCountB: 0,
      stepDeviation: null,
    }
    const out: StepVerifyOutput = {
      status: 'RUN_FAILED',
      verification,
      metrics: { stepDeviation: null, components: null },
      feedback: {},
      warnings,
    }
    out.feedback = fitFeedback({ ...compactFeedback(out), error: runRes.error ?? 'run failed' })
    return out
  }

  const kernel = getBrepApi()
  let exportedText = ''
  let exportOk = false
  try {
    const h = brepOf(runRes.shape) as BrepHandle | undefined
    if (h !== undefined) {
      const t = kernel.exportStep(h)
      if (typeof t === 'string' && t.includes('ISO-10303-21')) {
        exportedText = t
        exportOk = true
      }
    }
  } catch (err) {
    warnings.push(`export_failed:${err instanceof Error ? err.message : String(err)}`)
  }
  const exportedStep = exportOk ? new TextEncoder().encode(exportedText) : undefined

  let candMetrics: StepMetricsSummary | null = null
  let solidCountB = 0
  let allSolidsValid = false
  try {
    const m = solidMetricsFromShape(runRes.shape)
    candMetrics = m.metrics
    solidCountB = m.solidCount
    allSolidsValid = m.allValid
    warnings.push(...m.warnings)
  } catch (err) {
    warnings.push(`metrics_failed:${err instanceof Error ? err.message : String(err)}`)
  }

  let status: VerificationStatus
  let dev: ReturnType<typeof computeStepDeviation> = { stepDeviation: null, components: null }
  let compare: unknown
  if (!exportOk) {
    status = 'EXPORT_FAILED'
  } else if (!candMetrics || !allSolidsValid) {
    status = 'INVALID_SOLID'
  } else {
    dev = computeStepDeviation(ref, candMetrics)
    try {
      const cmp = await compareStepBuffers({ data: toBytes(ctx.referenceBytes) }, { data: exportedStep! })
      compare = cmp
      if (cmp.equivalent) {
        status = 'EQUIVALENT'
      } else {
        const metricsAllMatch = cmp.bbox.match && cmp.volume.match && cmp.centerOfMass.match
        const boolUnavailable = cmp.booleanDiff && typeof cmp.booleanDiff === 'object' && (cmp.booleanDiff as { status?: string }).status === 'unavailable'
        if (metricsAllMatch && boolUnavailable) status = 'GEOMETRY_EQUIVALENT_UNVERIFIED'
        else status = 'DIFFERENT'
      }
    } catch (err) {
      warnings.push(`compare_failed:${err instanceof Error ? err.message : String(err)}`)
      status = 'DIFFERENT'
    }
  }

  const verification: StepVerificationSummary = {
    status,
    runOk: true,
    exportOk,
    allSolidsValid,
    solidCountA,
    solidCountB,
    stepDeviation: dev.stepDeviation,
  }
  const out: StepVerifyOutput = {
    status,
    verification,
    metrics: { stepDeviation: dev.stepDeviation, components: dev.components },
    compare,
    feedback: {},
    exportedStep,
    warnings,
  }
  out.feedback = fitFeedback(compactFeedback(out))
  return out
}