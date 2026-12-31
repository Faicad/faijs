/**
 * topology/evolution/capture — 内部捕获栈、原生 `*Indexed` 纯解码与 `byInput`/`generated` 计算。
 *
 * 中立层约束：只接收纯数据 `BrepEvolutionData` 与 `trackedInputs`，不 import `occt-kernel`、
 * `brep/face-evolution` 或 `api/*`。捕获/解码阶段的任何内部异常只降级为 `unavailable`
 * 并累加诊断计数，绝不向建模调用方抛错。
 *
 * 句柄安全：op 执行过程中可能释放中间顶层句柄（如布尔链 `prev`），因此投递 `recordRawHistory`
 * 与压栈时**同步快照**各输入/输出的子句柄数组；后续解码与链接只用子句柄 `isSame` 与数值句柄
 * 相等判断，不再触碰可能已释放的顶层句柄。
 */

import type { Shape } from '../../shape/types'
import { isShape, hasBrep, brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import { getActiveBrepEngineId } from '../../brep/engine/registry'
import { decodeIndexedLists, SubShapeDecodeError, type TrackedSubShapeInput } from '../../brep/subshape-evolution'
import type { BrepHandle, BrepEvolutionData } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import { isEntityRef } from '../entity/ref'
import type { EntityKind } from '../entity/types'
import { lineageOfShape, recordLineage } from './lineage'
import { hasEvolutionSupport } from './capability'
import type { EvolutionEdge, KindEvolutionMap, ShapeLineage } from './types'

type FaceOrEdge = 'face' | 'edge'

const UNAVAILABLE: KindEvolutionMap = { status: 'unavailable' }

interface CapturedInputRecord {
  readonly shape: Shape
  readonly handle: BrepHandle
  readonly faceSubs: readonly BrepHandle[]
  readonly edgeSubs: readonly BrepHandle[]
}

interface TrackedInputSnapshot {
  readonly inputIndex: number
  readonly inputHandle: BrepHandle
  readonly inputShapes: readonly Shape[]
  readonly faceSubs: readonly BrepHandle[]
  readonly edgeSubs: readonly BrepHandle[]
}

interface CapturedDelivery {
  readonly resultHandle: BrepHandle
  readonly tracked: readonly TrackedInputSnapshot[]
  readonly outFaceSubs: readonly BrepHandle[]
  readonly outEdgeSubs: readonly BrepHandle[]
  readonly outCounts: Readonly<Record<EntityKind, number>>
  readonly evo: Pick<
    BrepEvolutionData,
    'modifiedIndexed' | 'deletedIndexed' | 'edgeModifiedIndexed' | 'edgeDeletedIndexed'
  >
  readonly mapCache: Map<string, KindEvolutionMap>
}

/** 单个 op 调用对应的演化捕获 frame（在 defineOp 中 push/pop 成对配对）。 */
export interface EvolutionCaptureFrame {
  /** 本 op 的公共名称（写入 lineage.op 与 EvolutionEdge.op）。 */
  readonly opName: string
  /** 本 op 收集到的 BREP 输入 Shape（按对象身份去重）。 */
  readonly inputShapes: readonly Shape[]
  /** 压栈时同步快照的输入子句柄表（用于 ordinal 对齐）。 */
  readonly inputRecords: readonly CapturedInputRecord[]
  /** 当前 frame 收集到的 `recordRawHistory` 投递列表。 */
  readonly deliveries: CapturedDelivery[]
  /** 压栈时的 lineage 单调时间戳（用于嵌套 op 写入保护）。 */
  readonly startLineageTick: number
  /** 压栈时使用的引擎句柄 API（用于 pop 时统一释放子句柄快照）。 */
  readonly kernel: BrepEngineApi | undefined
  /** 已释放标记（pop 幂等保护）。 */
  released: boolean
}

const captureStack: EvolutionCaptureFrame[] = []
const lineageTicks = new WeakMap<object, number>()
let lineageTickCounter = 0

/** 演化捕获内部降级计数（不向外抛错，仅累加计数并落 unavailable）。 */
export interface EvolutionCaptureDiagnostics {
  /** `*Indexed` 严格解码失败而降级 unavailable 的次数。 */
  decodeFailures: number
  /** 压栈/投递时子句柄快照异常次数。 */
  captureErrors: number
  /** finalize 写 lineage 异常次数。 */
  lineageErrors: number
  /** 多跳链出现多条候选简单链而保守降级 unavailable 的次数。 */
  ambiguousChainFallbacks: number
}

const diagnostics: EvolutionCaptureDiagnostics = {
  decodeFailures: 0,
  captureErrors: 0,
  lineageErrors: 0,
  ambiguousChainFallbacks: 0,
}

/**
 * 读取内部捕获降级诊断计数副本（供测试断言降级路径真实发生）。
 * @returns 四个计数器的当前值浅拷贝。
 */
export function getEvolutionCaptureDiagnostics(): EvolutionCaptureDiagnostics {
  return { ...diagnostics }
}

/**
 * 清零内部捕获降级诊断计数（供测试隔离计数）。
 * @returns 无返回值。
 */
export function resetEvolutionCaptureDiagnostics(): void {
  diagnostics.decodeFailures = 0
  diagnostics.captureErrors = 0
  diagnostics.lineageErrors = 0
  diagnostics.ambiguousChainFallbacks = 0
}

function isPlainRecord(v: object): boolean {
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function isBrepShape(v: unknown): v is Shape {
  return isShape(v) && hasBrep(v) && brepOf(v) !== undefined
}

/**
 * 递归收集 `callArgs` 中的 BREP 输入 Shape（跳过 Shape 内部字段、EntityRef 与非普通对象实例）。
 * @param callArgs - 归一化后的 op 实参数组。
 * @returns 按对象身份去重的输入 Shape 列表。
 */
export function collectBrepInputShapes(callArgs: unknown): Shape[] {
  const out: Shape[] = []
  const seen = new Set<Shape>()
  const visited = new Set<object>()
  const walk = (v: unknown): void => {
    if (isShape(v)) {
      if (hasBrep(v) && brepOf(v) !== undefined && !seen.has(v)) {
        seen.add(v)
        out.push(v)
      }
      return
    }
    if (v === null || typeof v !== 'object' || isEntityRef(v)) return
    if (visited.has(v)) return
    visited.add(v)
    if (Array.isArray(v)) {
      for (const item of v) walk(item)
    } else if (isPlainRecord(v)) {
      for (const value of Object.values(v)) walk(value)
    }
  }
  walk(callArgs)
  return out
}

function collectBrepOutputShapes(out: unknown): Shape[] {
  const outList: Shape[] = []
  const seen = new Set<Shape>()
  const visited = new Set<object>()
  const walk = (v: unknown): void => {
    if (isBrepShape(v)) {
      if (!seen.has(v)) {
        seen.add(v)
        outList.push(v)
      }
      return
    }
    if (v === null || typeof v !== 'object' || isEntityRef(v)) return
    if (visited.has(v)) return
    visited.add(v)
    if (Array.isArray(v)) {
      for (const item of v) walk(item)
    } else if (isPlainRecord(v)) {
      for (const value of Object.values(v)) walk(value)
    }
  }
  walk(out)
  return outList
}

/**
 * 压入一个 op 的演化捕获 frame（嵌套 op 各自独立 frame，投递只进最内层 frame）。
 * @param inputShapes - 本 op 收集到的输入 Shape 列表。
 * @param opName - 本 op 名称。
 * @returns 新压入的 frame（供 pop/writeOutputLineages 配对使用）。
 */
export function pushEvolutionCapture(inputShapes: readonly Shape[], opName: string): EvolutionCaptureFrame {
  const records: CapturedInputRecord[] = []
  let kernel: BrepEngineApi | undefined
  try {
    kernel = getBrepApi()
    for (const s of inputShapes) {
      if (!isBrepShape(s)) continue
      const handle = brepOf(s) as BrepHandle
      let faceSubs: readonly BrepHandle[] = []
      let edgeSubs: readonly BrepHandle[] = []
      try {
        faceSubs = kernel.getSubShapes(handle, 'face')
        edgeSubs = kernel.getSubShapes(handle, 'edge')
        records.push({ shape: s, handle, faceSubs, edgeSubs })
      } catch {
        for (const h of faceSubs) try { kernel.release(h) } catch { /* ignore */ }
        for (const h of edgeSubs) try { kernel.release(h) } catch { /* ignore */ }
        records.push({ shape: s, handle, faceSubs: [], edgeSubs: [] })
      }
    }
  } catch {
    diagnostics.captureErrors += 1
  }
  const frame: EvolutionCaptureFrame = {
    opName,
    inputShapes: inputShapes.filter(isBrepShape),
    inputRecords: records,
    deliveries: [],
    startLineageTick: lineageTickCounter,
    kernel,
    released: false,
  }
  captureStack.push(frame)
  return frame
}

/**
 * 弹出指定 frame（与 pushEvolutionCapture 成对，保证 cleanup 幂等）。
 * @param frame - pushEvolutionCapture 返回的 frame。
 */
export function popEvolutionCapture(frame: EvolutionCaptureFrame): void {
  const idx = captureStack.lastIndexOf(frame)
  if (idx >= 0) captureStack.splice(idx, 1)
  if (frame.released) return
  frame.released = true
  // 子句柄快照只服务本 op 的 lineage 解码；finalize 后必须归还内核 arena，
  // 否则每次 execute 都会累积 getSubShapes 产生的临时句柄。
  const kernel = frame.kernel
  if (kernel === undefined) return
  const handles = new Set<BrepHandle>()
  const add = (list: readonly BrepHandle[] | undefined): void => {
    if (!list) return
    for (const h of list) handles.add(h)
  }
  for (const rec of frame.inputRecords) {
    add(rec.faceSubs)
    add(rec.edgeSubs)
  }
  for (const d of frame.deliveries) {
    add(d.outFaceSubs)
    add(d.outEdgeSubs)
    for (const t of d.tracked) {
      add(t.faceSubs)
      add(t.edgeSubs)
    }
  }
  for (const h of handles) {
    try { kernel.release(h) } catch { /* 已释放 */ }
  }
}

function safeIsSame(kernel: BrepEngineApi, a: BrepHandle | undefined, b: BrepHandle | undefined): boolean {
  if (a === undefined || b === undefined) return false
  try {
    return kernel.isSame(a, b)
  } catch {
    return false
  }
}

function subsAligned(kernel: BrepEngineApi, a: readonly BrepHandle[], b: readonly BrepHandle[]): boolean {
  if (a.length !== b.length || a.length === 0) return a.length === b.length && a.length > 0
  for (let i = 0; i < a.length; i++) {
    if (!safeIsSame(kernel, a[i], b[i])) return false
  }
  return true
}

function subsOf(record: { faceSubs: readonly BrepHandle[]; edgeSubs: readonly BrepHandle[] }, kind: FaceOrEdge): readonly BrepHandle[] {
  return kind === 'face' ? record.faceSubs : record.edgeSubs
}

function findIsSameOrdinals(kernel: BrepEngineApi, src: BrepHandle, toSubs: readonly BrepHandle[]): number[] {
  const out: number[] = []
  for (let j = 0; j < toSubs.length; j++) {
    if (safeIsSame(kernel, src, toSubs[j])) out.push(j)
  }
  return out
}

function uniqueSorted(values: Iterable<number>): number[] {
  return [...new Set(values)].sort((a, b) => a - b)
}

/**
 * 严格预扫描 `*Indexed` 列表中不属于 trackedInputs 的其它 input 槽位，给出其源 ordinal 上界，
 * 让 `decodeIndexedLists` 能严格校验全部条目而不要求调用方知道所有内部槽位的子形状数。
 */
function untrackedInputBounds(
  lists: ReadonlyArray<{ readonly list: readonly number[] | undefined; readonly pair: boolean }>,
  trackedIndices: ReadonlySet<number>,
): Map<number, number> {
  const maxOrd = new Map<number, number>()
  const bump = (input: number, ordinal: number): void => {
    if (trackedIndices.has(input)) return
    const prev = maxOrd.get(input)
    if (prev === undefined || ordinal + 1 > prev) maxOrd.set(input, ordinal + 1)
  }
  for (const { list, pair } of lists) {
    if (!list || list.length === 0) continue
    if (pair) {
      if (list.length % 2 !== 0) throw new SubShapeDecodeError(`deleted list odd length ${list.length}`)
      for (let i = 0; i < list.length; i += 2) {
        const input = list[i]!
        const ordinal = list[i + 1]!
        if (!Number.isInteger(input) || input < 0 || !Number.isInteger(ordinal) || ordinal < 0) {
          throw new SubShapeDecodeError('deleted pair has non-integer or negative value')
        }
        bump(input, ordinal)
      }
      continue
    }
    let i = 0
    while (i < list.length) {
      if (i + 3 > list.length) throw new SubShapeDecodeError(`truncated entry header at ${i}`)
      const input = list[i]!
      const ordinal = list[i + 1]!
      const count = list[i + 2]!
      if (!Number.isInteger(input) || input < 0 || !Number.isInteger(ordinal) || ordinal < 0 || !Number.isInteger(count) || count < 0) {
        throw new SubShapeDecodeError(`invalid entry header at ${i}`)
      }
      const next = i + 3 + count * 2
      if (next > list.length) throw new SubShapeDecodeError(`count ${count} exceeds remaining slots at ${i}`)
      for (let c = 0; c < count; c++) {
        const kNum = list[i + 3 + c * 2]!
        const pos = list[i + 4 + c * 2]!
        if (!Number.isInteger(kNum) || kNum < 0 || !Number.isInteger(pos) || pos < 0) {
          throw new SubShapeDecodeError(`invalid target at ${i + 3 + c * 2}`)
        }
      }
      bump(input, ordinal)
      i = next
    }
  }
  return maxOrd
}

function buildKindMapFor(
  delivery: CapturedDelivery,
  inputIndex: number,
  kind: FaceOrEdge,
  opName: string,
  engineId: string,
): KindEvolutionMap {
  if (!hasEvolutionSupport(opName, engineId, kind)) return UNAVAILABLE
  const t = delivery.tracked.find((x) => x.inputIndex === inputIndex)
  if (!t) return UNAVAILABLE
  const fromSubs = kind === 'face' ? t.faceSubs : t.edgeSubs
  const toSubs = kind === 'face' ? delivery.outFaceSubs : delivery.outEdgeSubs
  const nFrom = fromSubs.length
  const mOut = toSubs.length
  const modList = kind === 'face' ? delivery.evo.modifiedIndexed : delivery.evo.edgeModifiedIndexed
  const delList = kind === 'face' ? delivery.evo.deletedIndexed : delivery.evo.edgeDeletedIndexed
  const hasChannel = (modList !== undefined && modList.length > 0) || (delList !== undefined && delList.length > 0)

  try {
    const kernel = getBrepApi()
    if (!hasChannel) {
      // 通道缺失时的纯 isSame 全量核验兜底：全部输入 ordinal 都能命中才判 available。
      const byInput = new Map<number, readonly number[]>()
      for (let i = 0; i < nFrom; i++) {
        const hit = findIsSameOrdinals(kernel, fromSubs[i]!, toSubs)
        if (hit.length === 0) return UNAVAILABLE
        byInput.set(i, hit)
      }
      return postCheckKindMap({ status: 'available', byInput }, nFrom, mOut)
    }

    const inputCounts = new Map<number, number>()
    const trackedIndices = new Set<number>()
    for (const tr of delivery.tracked) {
      inputCounts.set(tr.inputIndex, subsOf(tr, kind).length)
      trackedIndices.add(tr.inputIndex)
    }
    const extra = untrackedInputBounds(
      [
        { list: modList, pair: false },
        { list: delList, pair: true },
      ],
      trackedIndices,
    )
    for (const [k, v] of extra) inputCounts.set(k, v)

    const decoded = decodeIndexedLists(
      { modifiedIndexed: modList, deletedIndexed: delList },
      { targetKind: kind === 'face' ? 4 : 6, sourceKind: kind },
      { inputCounts, outputCounts: { face: delivery.outCounts.face, edge: delivery.outCounts.edge, vertex: delivery.outCounts.vertex } },
    )
    const modMap = decoded.modified.get(inputIndex) ?? new Map<number, readonly { position: number }[]>()
    const delSet = decoded.deleted.get(inputIndex) ?? new Set<number>()

    const byInput = new Map<number, readonly number[]>()
    for (let i = 0; i < nFrom; i++) {
      if (delSet.has(i)) {
        byInput.set(i, [])
      } else if (modMap.has(i)) {
        const positions = modMap.get(i)!
        byInput.set(i, uniqueSorted(positions.map((p) => p.position)))
      } else {
        byInput.set(i, findIsSameOrdinals(kernel, fromSubs[i]!, toSubs))
      }
    }
    return postCheckKindMap({ status: 'available', byInput }, nFrom, mOut)
  } catch {
    diagnostics.decodeFailures += 1
    return UNAVAILABLE
  }
}

function postCheckKindMap(map: KindEvolutionMap, nFrom: number, mOut: number): KindEvolutionMap {
  if (map.status !== 'available') return map
  if (map.byInput.size !== nFrom) return UNAVAILABLE
  for (let i = 0; i < nFrom; i++) {
    if (!map.byInput.has(i)) return UNAVAILABLE
    const val = map.byInput.get(i)
    if (!Array.isArray(val)) return UNAVAILABLE
    for (let k = 0; k < val.length; k++) {
      const v = val[k]!
      if (!Number.isInteger(v) || v < 0 || v >= mOut) return UNAVAILABLE
      if (k > 0 && val[k - 1]! >= v) return UNAVAILABLE
    }
  }
  return map
}

function cachedKindMap(delivery: CapturedDelivery, inputIndex: number, kind: FaceOrEdge, opName: string, engineId: string): KindEvolutionMap {
  const key = `${inputIndex}:${kind}`
  const cached = delivery.mapCache.get(key)
  if (cached !== undefined) return cached
  const km = buildKindMapFor(delivery, inputIndex, kind, opName, engineId)
  delivery.mapCache.set(key, km)
  return km
}

/**
 * 把原生 `BrepEvolutionData` 投递到当前最内层捕获 frame；栈为空时为 no-op。
 * 同步快照所有输入/输出子句柄，后续不在 finalize 触碰已释放的顶层句柄。
 * @param trackedInputs - 内核被追踪的入参句柄与槽位序号。
 * @param evo - 内核 `*WithHistory` 返回的原始演化数据。
 */
export function recordRawHistory(trackedInputs: readonly TrackedSubShapeInput[], evo: BrepEvolutionData): void {
  const frame = captureStack[captureStack.length - 1]
  if (frame === undefined) return
  try {
    const kernel = getBrepApi()
    const tracked: TrackedInputSnapshot[] = []
    for (const t of trackedInputs) {
      const faceSubs = kernel.getSubShapes(t.shape, 'face')
      const edgeSubs = kernel.getSubShapes(t.shape, 'edge')
      const matchedShapes: Shape[] = []
      for (const rec of frame.inputRecords) {
        const handleHit = rec.handle === t.shape
        const subsHit = subsAligned(kernel, rec.faceSubs, faceSubs) && subsAligned(kernel, rec.edgeSubs, edgeSubs)
        if (handleHit || subsHit) matchedShapes.push(rec.shape)
      }
      tracked.push({
        inputIndex: t.inputIndex,
        inputHandle: t.shape,
        inputShapes: matchedShapes,
        faceSubs,
        edgeSubs,
      })
    }
    const outFaceSubs = kernel.getSubShapes(evo.result, 'face')
    const outEdgeSubs = kernel.getSubShapes(evo.result, 'edge')
    const outVertexSubs = kernel.getSubShapes(evo.result, 'vertex')
    for (const v of outVertexSubs) {
      try { kernel.release(v) } catch { /* 已释放 */ }
    }
    frame.deliveries.push({
      resultHandle: evo.result,
      tracked,
      outFaceSubs,
      outEdgeSubs,
      outCounts: { face: outFaceSubs.length, edge: outEdgeSubs.length, vertex: outVertexSubs.length },
      evo: {
        modifiedIndexed: evo.modifiedIndexed ? [...evo.modifiedIndexed] : undefined,
        deletedIndexed: evo.deletedIndexed ? [...evo.deletedIndexed] : undefined,
        edgeModifiedIndexed: evo.edgeModifiedIndexed ? [...evo.edgeModifiedIndexed] : undefined,
        edgeDeletedIndexed: evo.edgeDeletedIndexed ? [...evo.edgeDeletedIndexed] : undefined,
      },
      mapCache: new Map(),
    })
  } catch {
    diagnostics.captureErrors += 1
  }
}

interface ChainStep {
  readonly deliveryIndex: number
  readonly inputIndex: number
}

function linksToNext(prev: CapturedDelivery, tNext: TrackedInputSnapshot, kernel: BrepEngineApi): boolean {
  if (prev.resultHandle === tNext.inputHandle) return true
  return subsAligned(kernel, prev.outFaceSubs, tNext.faceSubs) && subsAligned(kernel, prev.outEdgeSubs, tNext.edgeSubs)
}

function isTerminalDelivery(d: CapturedDelivery, outHandle: BrepHandle, outFaceSubs: readonly BrepHandle[], outEdgeSubs: readonly BrepHandle[]): boolean {
  if (d.resultHandle === outHandle) return true
  const kernel = getBrepApi()
  return subsAligned(kernel, d.outFaceSubs, outFaceSubs) && subsAligned(kernel, d.outEdgeSubs, outEdgeSubs)
}

function findChainsFor(
  frame: EvolutionCaptureFrame,
  input: CapturedInputRecord,
  inputIndex: number,
  outHandle: BrepHandle,
  outFaceSubs: readonly BrepHandle[],
  outEdgeSubs: readonly BrepHandle[],
): ChainStep[][] {
  const kernel = getBrepApi()
  const found = new Map<string, ChainStep[]>()
  let budget = 512

  const dfs = (dIdx: number, path: ChainStep[]): void => {
    if (budget-- <= 0) return
    const d = frame.deliveries[dIdx]!
    if (isTerminalDelivery(d, outHandle, outFaceSubs, outEdgeSubs)) {
      const key = path.map((s) => `${s.deliveryIndex}:${s.inputIndex}`).join('>')
      found.set(key, path)
      return
    }
    for (let nd = dIdx + 1; nd < frame.deliveries.length; nd++) {
      const next = frame.deliveries[nd]!
      for (const tNext of next.tracked) {
        if (linksToNext(d, tNext, kernel)) {
          dfs(nd, [...path, { deliveryIndex: nd, inputIndex: tNext.inputIndex }])
        }
      }
    }
  }

  for (let di = 0; di < frame.deliveries.length; di++) {
    const d = frame.deliveries[di]!
    for (const t of d.tracked) {
      if (t.inputIndex !== inputIndex || !t.inputShapes.includes(input.shape)) continue
      if (t.faceSubs.length !== input.faceSubs.length || t.edgeSubs.length !== input.edgeSubs.length) continue
      dfs(di, [{ deliveryIndex: di, inputIndex: t.inputIndex }])
    }
  }
  return [...found.values()]
}

function composeChainKindMap(
  frame: EvolutionCaptureFrame,
  steps: readonly ChainStep[],
  kind: EntityKind,
  inputRecord: CapturedInputRecord,
  outM: number,
  opName: string,
  engineId: string,
): KindEvolutionMap {
  if (kind === 'vertex') return UNAVAILABLE
  if (steps.length === 0) return UNAVAILABLE
  const firstDel = frame.deliveries[steps[0]!.deliveryIndex]!
  const firstT = firstDel.tracked.find((t) => t.inputIndex === steps[0]!.inputIndex)
  if (!firstT) return UNAVAILABLE
  const kernel = getBrepApi()
  const fromSubs = kind === 'face' ? inputRecord.faceSubs : inputRecord.edgeSubs
  const tSubs = kind === 'face' ? firstT.faceSubs : firstT.edgeSubs
  if (tSubs.length !== fromSubs.length) return UNAVAILABLE
  if (firstT.inputHandle !== inputRecord.handle && !subsAligned(kernel, tSubs, fromSubs)) return UNAVAILABLE

  let acc: number[][] = fromSubs.map((_, i) => [i])
  for (const step of steps) {
    const d = frame.deliveries[step.deliveryIndex]!
    const km = cachedKindMap(d, step.inputIndex, kind as FaceOrEdge, opName, engineId)
    if (km.status !== 'available') return UNAVAILABLE
    const nextAcc: number[][] = []
    for (const ords of acc) {
      const union = new Set<number>()
      for (const o of ords) {
        const vals = km.byInput.get(o)
        if (vals === undefined) return UNAVAILABLE
        for (const v of vals) union.add(v)
      }
      nextAcc.push([...union].sort((a, b) => a - b))
    }
    acc = nextAcc
  }
  const byInput = new Map<number, readonly number[]>()
  acc.forEach((vals, i) => byInput.set(i, vals))
  return postCheckKindMap({ status: 'available', byInput }, fromSubs.length, outM)
}

function allUnavailableMaps(): Record<EntityKind, KindEvolutionMap> {
  return { face: UNAVAILABLE, edge: UNAVAILABLE, vertex: UNAVAILABLE }
}

function computeGenerated(
  frame: EvolutionCaptureFrame,
  incoming: readonly EvolutionEdge[],
  outCounts: Readonly<Record<EntityKind, number>>,
): ShapeLineage['generated'] {
  const hasInputs = frame.inputShapes.length > 0
  const result: Record<EntityKind, readonly number[] | null> = { face: null, edge: null, vertex: null }
  for (const kind of ['face', 'edge', 'vertex'] as const) {
    const nOut = outCounts[kind]
    if (!hasInputs) {
      result[kind] = Array.from({ length: nOut }, (_, i) => i)
      continue
    }
    if (incoming.length === 0) {
      result[kind] = null
      continue
    }
    let anyUnavailable = false
    const union = new Set<number>()
    for (const e of incoming) {
      const km = e.kindMaps[kind]
      if (km.status !== 'available') {
        anyUnavailable = true
        break
      }
      for (const vals of km.byInput.values()) {
        for (const v of vals) union.add(v)
      }
    }
    if (anyUnavailable) {
      result[kind] = null
    } else {
      const comp: number[] = []
      for (let i = 0; i < nOut; i++) if (!union.has(i)) comp.push(i)
      result[kind] = comp
    }
  }
  return result
}

function buildLineageForOutput(
  frame: EvolutionCaptureFrame,
  to: Shape,
  opName: string,
  engineId: string,
  outHandle: BrepHandle,
  outFaceSubs: readonly BrepHandle[],
  outEdgeSubs: readonly BrepHandle[],
  outCounts: Readonly<Record<EntityKind, number>>,
): ShapeLineage {
  const edges: EvolutionEdge[] = []
  const coveredInputs = new Set<Shape>()
  const inputPairs: Array<{ rec: CapturedInputRecord; inputIndex: number }> = []
  const pairKeys = new Set<string>()

  for (const rec of frame.inputRecords) {
    for (const d of frame.deliveries) {
      for (const t of d.tracked) {
        if (!t.inputShapes.includes(rec.shape)) continue
        const key = `${frame.inputRecords.indexOf(rec)}:${t.inputIndex}`
        if (pairKeys.has(key)) continue
        pairKeys.add(key)
        inputPairs.push({ rec, inputIndex: t.inputIndex })
      }
    }
  }

  for (const { rec, inputIndex } of inputPairs) {
    if (rec.shape === to) continue
    const chains = findChainsFor(frame, rec, inputIndex, outHandle, outFaceSubs, outEdgeSubs)
    const kindMaps: Record<EntityKind, KindEvolutionMap> = allUnavailableMaps()
    if (chains.length === 1) {
      for (const kind of ['face', 'edge', 'vertex'] as const) {
        kindMaps[kind] = composeChainKindMap(frame, chains[0]!, kind, rec, outCounts[kind], opName, engineId)
      }
    } else if (chains.length > 1) {
      diagnostics.ambiguousChainFallbacks += 1
    }
    edges.push({
      from: rec.shape,
      to,
      op: opName,
      inputIndex,
      kindMaps: {
        face: postCheckKindMap(kindMaps.face, rec.faceSubs.length, outCounts.face),
        edge: postCheckKindMap(kindMaps.edge, rec.edgeSubs.length, outCounts.edge),
        vertex: kindMaps.vertex,
      },
    })
    coveredInputs.add(rec.shape)
  }

  for (const rec of frame.inputRecords) {
    if (rec.shape === to || coveredInputs.has(rec.shape)) continue
    edges.push({ from: rec.shape, to, op: opName, inputIndex: 0, kindMaps: allUnavailableMaps() })
  }

  return { op: opName, incoming: edges, generated: computeGenerated(frame, edges, outCounts) }
}

/**
 * 在 `defineOp` finalize 为所有输出 BREP Shape 写 lineage（含数组 / record 多输出）。
 * @param opName - 本 op 名称。
 * @param frame - 当前 op 的捕获 frame。
 * @param out - op 输出（Shape / Shape[] / Record<string, Shape> 等）。
 * @param engineId - 引擎 id（缺省取当前活动 BREP 引擎 id）。
 */
export function writeOutputLineages(
  opName: string,
  frame: EvolutionCaptureFrame,
  out: unknown,
  engineId?: string,
): void {
  const outShapes = collectBrepOutputShapes(out)
  if (outShapes.length === 0) return
  const activeEngine = engineId ?? getActiveBrepEngineId() ?? ''
  for (const to of outShapes) {
    try {
      const existing = lineageOfShape(to)
      if (
        frame.deliveries.length === 0 &&
        existing !== undefined &&
        ((lineageTicks.get(to) ?? 0) > frame.startLineageTick || frame.inputShapes.includes(to))
      ) {
        continue
      }
      const outHandle = brepOf(to) as BrepHandle
      const kernel = getBrepApi()
      const outFaceSubs = kernel.getSubShapes(outHandle, 'face')
      const outEdgeSubs = kernel.getSubShapes(outHandle, 'edge')
      const outVertexSubs = kernel.getSubShapes(outHandle, 'vertex')
      let lineage: ShapeLineage
      try {
        const outCounts = { face: outFaceSubs.length, edge: outEdgeSubs.length, vertex: outVertexSubs.length }
        lineage = buildLineageForOutput(frame, to, opName, activeEngine, outHandle, outFaceSubs, outEdgeSubs, outCounts)
      } finally {
        for (const h of [...outFaceSubs, ...outEdgeSubs, ...outVertexSubs]) {
          try { kernel.release(h) } catch { /* 已释放 */ }
        }
      }
      lineageTickCounter += 1
      lineageTicks.set(to, lineageTickCounter)
      recordLineage(to, lineage)
    } catch {
      diagnostics.lineageErrors += 1
      try {
        const fallbackEdges: EvolutionEdge[] = []
        for (const s of frame.inputShapes) {
          if (s === to) continue
          fallbackEdges.push({ from: s, to, op: opName, inputIndex: 0, kindMaps: allUnavailableMaps() })
        }
        lineageTickCounter += 1
        lineageTicks.set(to, lineageTickCounter)
        recordLineage(to, {
          op: opName,
          incoming: fallbackEdges,
          generated: { face: null, edge: null, vertex: null },
        })
      } catch {
        diagnostics.lineageErrors += 1
      }
    }
  }
}
