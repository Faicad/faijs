/**
 * api pattern-object — `cad.pattern(solid, rule, options?)`：实体级阵列的**统一规则入口**。
 *
 * 为什么需要它：实体级现在有四套签名——`linearPattern(solid, dir, count, spacing)`、
 * `circularPattern(solid, axis, count, step?)`、`gridPattern(solid, dx, dy, countX,
 * countY, spacingX, spacingY)`（七个位置参数）、`rectangularPattern(solid, {xDir, …})`
 * （键名又不同）。同一件事四种写法，学一种不够、错一个槽还不报错。
 *
 * 本入口接受与草图 `pattern` / `fai.repeated` **同一套规则对象**（键名契约在
 * `sketch/pattern-spec.ts`），向量升三维：
 *
 * ```js
 * cad.pattern(blade, { mode: 'polar', axis: [0, 0, 1], count: 10 })
 * cad.pattern(disc,  { mode: 'grid', x: { dir: [1, 0, 0], count: 2, spacing: 14.298 * MM },
 *                                 y: { dir: [0, 1, 0], count: 2, spacing: 14.298 * MM } })
 * ```
 *
 * 第三参选项对象（2026-12-17 布尔默认鲁棒化与阵列刀体方案）：
 * - 省略或 `{ as: 'fuse' }`：原有行为——副本融合成一个 Shape（委托既有 pattern op，
 *   融合、keep、`replica[k]` 角色表不复制）；
 * - `{ as: 'shapes' }`：返回 `Shape[]`（每份副本是独立 Shape、不融合、源 `shape` 不消费），
 *   供 `cad.boolean([base], tools, 'subtract')` 一次成组差集使用。
 *
 * `sites`（点表驱动实体阵列，对齐 SolidWorks Sketch Driven Pattern）已支持：
 * `{ mode: 'sites', sites: [[x, y, z], …] }`，实例 k 的局部原点平移到 sites[k]（绝对坐标，
 * 与草图 `fai.repeated` 的「sites 是绝对」口径一致），不旋转。
 *
 * @module
 */

import { linearPattern } from './pattern'
import { circularPattern, gridPattern } from './replicate'
import type { Shape, Vec3 } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { FaiProfileError } from '../geometry2d/profile-construct'
import { defineOp } from '../sdk'
import { getBrepApi } from '../brep/handle-bridge'
import { fuseAllInGroups } from '../brep/fuse-groups'
import { brepOf, fromBrep } from '../shape'
import { solidToShape } from '../brep/brep-ops'
import { keepHidden } from '../runtime-state'
import {
  SOLID_PATTERN_MODE_KEYS,
  SOLID_PATTERN_TAG_KEYS,
} from './pattern-spec'
import { FaijsError } from './faijs-error'

/** `cad.pattern` 第三参选项对象。 */
export interface PatternOptions {
  /** `'fuse'`（默认）返回融合后的单个 Shape；`'shapes'` 返回 N 个独立副本（不融合）。 */
  as?: 'fuse' | 'shapes'
}

/** 实体阵列实例数上限（与草图 pattern 的口径一致，防失控内存）。 */
const MAX_PATTERN_INSTANCES = 10_000

/** 三维规则里的 x/y 子规则（grid / rectangular）。 */
interface AxisRule {
  dir?: unknown
  count?: unknown
  spacing?: unknown
}

/** 归一化向量（零向量 → [0,0,1] 兜底，与 pattern/replicate 同口径）。 */
function norm(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  if (len < 1e-9) return [0, 0, 1]
  return [v[0] / len, v[1] / len, v[2] / len]
}

/**
 * 模式归一：`mode` / `kind` / `type` 三个别名都接受，但**同时出现且不一致**时报错
 * （与草图侧 `alias-conflict` 同一口径，宁可报错也不猜哪个是真意图）。
 */
function ruleMode(obj: Record<string, unknown>): string {
  const seen: string[] = []
  for (const key of ['mode', 'kind', 'type'] as const) {
    const v = obj[key]
    if (v === undefined) continue
    if (typeof v !== 'string') {
      throw new FaiProfileError('E_PATTERN_MODE', `pattern.${key} must be a string, got ${JSON.stringify(v)}`, { hint: "pattern 的字符串字段（如 mode/kind）必须传字符串，例如 mode: 'linear'。" })
    }
    seen.push(v.toLowerCase())
  }
  if (seen.length === 0) {
    throw new FaiProfileError('E_PATTERN_MODE', 'pattern rule needs { mode: "linear" | "polar" | "grid" | "sites", … }', { hint: "pattern 规则必须是对象并声明 mode: 'linear' | 'polar' | 'grid' | 'sites'。" })
  }
  if (new Set(seen).size > 1) {
    throw new FaiProfileError(
      'E_ARGS_CONFLICT',
      `pattern mode alias conflict: ${seen.join(' vs ')} — use one of mode/kind/type only (give one alias, or the same value twice)`,
    { hint: 'pattern 的 mode/kind/type 是同一字段的别名，只保留其中一个，不要同时传。' })
  }
  return seen[0] as string
}

/** 拒绝实体阵列规则中的未知键（与草图侧同一口径，文案列出合法集合）。 */
function assertSolidRuleKeys(obj: Record<string, unknown>, mode: string): void {
  const modeKeys = SOLID_PATTERN_MODE_KEYS[mode]
  if (!modeKeys) return // 未知模式交给模式分派报 E_PATTERN_MODE
  const allowed = new Set<string>([...SOLID_PATTERN_TAG_KEYS, ...modeKeys])
  const unknown = Object.keys(obj).filter((k) => !allowed.has(k))
  if (unknown.length === 0) return
  throw new FaiProfileError(
    'E_ARGS_UNKNOWN_KEY',
    `pattern.${unknown.join(', pattern.')} is not a key of a ${mode} pattern — allowed keys: ${[...allowed].join(', ')}. Fix the spelling, or drop the key.`,
  { hint: 'pattern 规则含未定义字段：删除多余 key，只保留该 mode 支持的字段。' })
}

/** 取三维方向向量（缺省给主轴），长度归一由使用方负责。 */
function dirOf(value: unknown, fallback: Vec3, what = 'dir'): Vec3 {
  if (value === undefined) return fallback
  const ok =
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v))
  if (!ok) {
    throw new FaiProfileError(
      'E_PATTERN_INVALID_STEP',
      `pattern.${what} must be [x, y, z], got ${JSON.stringify(value)}`,
    { hint: 'pattern 的向量字段必须是 [x,y,z] 有限数字三元组。' })
  }
  return value as Vec3
}

function assertCount(value: unknown, what = 'count'): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) {
    throw new FaiProfileError('E_PATTERN_INVALID_COUNT', `pattern.${what} must be a positive integer, got ${String(value)}`, { hint: 'pattern 的数量字段必须是正整数。' })
  }
  if (n > MAX_PATTERN_INSTANCES) {
    throw new FaiProfileError(
      'E_PATTERN_TOO_LARGE',
      `pattern.${what}=${n} exceeds the limit ${MAX_PATTERN_INSTANCES} instances`,
    { hint: 'pattern 实例数超过上限：减小 count，或改用 sites 分批建模。' })
  }
  return n
}

function assertSpacing(value: unknown, what = 'spacing'): number {
  const n = Number(value)
  if (!Number.isFinite(n)) {
    throw new FaiProfileError('E_PATTERN_INVALID_STEP', `pattern.${what} must be a finite number, got ${String(value)}`, { hint: 'pattern 的步距/角度等字段必须是有限数字（角度用弧度或 DEGREE(x)）。' })
  }
  return n
}

/** 解析第三参选项对象。 */
function optionsAs(options: unknown): 'fuse' | 'shapes' {
  if (options === undefined) return 'fuse'
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new FaiProfileError('E_PATTERN_INVALID_AS', 'pattern options must be an object, e.g. { as: "shapes" }', { hint: "pattern 的第二个选项参数必须是对象，例如 { as: 'shapes' }。" })
  }
  const unknown = Object.keys(options as Record<string, unknown>).filter((k) => k !== 'as')
  if (unknown.length > 0) {
    throw new FaiProfileError(
      'E_ARGS_UNKNOWN_KEY',
      `pattern option${unknown.length === 1 ? '' : 's'} ${unknown.join(', ')} is not supported — allowed keys: as. Fix the spelling, or drop the key.`,
    { hint: 'pattern 选项只支持 as，去掉未支持字段。' })
  }
  const as = (options as { as?: unknown }).as
  if (as === undefined || as === 'fuse') return 'fuse'
  if (as === 'shapes') return 'shapes'
  throw new FaiProfileError('E_PATTERN_INVALID_AS', `pattern option "as" must be "fuse" or "shapes", got ${JSON.stringify(as)}`, { hint: "pattern 的 as 只能是 'fuse' 或 'shapes'。" })
}

/** 解析 `sites` 三维位置表。 */
function parseSites(raw: unknown): Vec3[] {
  if (!Array.isArray(raw)) {
    throw new FaiProfileError('E_PATTERN_INVALID_COUNT', `pattern.sites must be an array of [x, y, z] points, got ${JSON.stringify(raw)}`, { hint: 'pattern.sites 必须是 [x,y,z] 点组成的数组。' })
  }
  if (raw.length === 0) {
    throw new FaiProfileError('E_PATTERN_INVALID_COUNT', 'pattern.sites must contain at least one [x, y, z] point', { hint: 'pattern.sites 至少需要一个点。' })
  }
  if (raw.length > MAX_PATTERN_INSTANCES) {
    throw new FaiProfileError(
      'E_PATTERN_TOO_LARGE',
      `pattern.sites has ${raw.length} points, exceeds the limit ${MAX_PATTERN_INSTANCES}`,
    { hint: 'pattern.sites 点数超过上限：分几次 pattern 建模。' })
  }
  return raw.map((p, i) => {
    if (
      !Array.isArray(p) ||
      p.length !== 3 ||
      !p.every((v) => typeof v === 'number' && Number.isFinite(v))
    ) {
      throw new FaiProfileError(
        'E_PATTERN_INVALID_COUNT',
        `pattern.sites[${i}] must be [x, y, z] finite numbers, got ${JSON.stringify(p)}`,
      { hint: 'pattern.sites 每项必须是有限 [x,y,z] 三元组。' })
    }
    return p as Vec3
  })
}

/** op 的返回类型是 `Shape | Record<string, Shape>`（多输出 op 才用后者），pattern op 恒单输出。 */
async function asShape(p: Promise<Shape | Record<string, Shape>>): Promise<Shape> {
  return (await (p)) as Shape
}

/** 取输入的 BREP 句柄；非 BREP 报错（与既有 pattern op 的 'input is not BREP' 一致）。 */
function inputSolid(input: Shape): BrepHandle {
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw new FaijsError("E_PATTERN_NO_BREP", '[api/pattern] input is not BREP', { hint: 'pattern 需要 BREP 输入形状；不要对纯网格 shape 调用 pattern。' })
  return solid
}

/** 把一批新句柄包成独立 Shape 数组。 */
function wrapCopies(handles: BrepHandle[]): Shape[] {
  const kernel = getBrepApi()
  const shapes: Shape[] = []
  try {
    for (const h of handles) shapes.push(fromBrep(solidToShape(kernel, h), { solid: h }))
  } catch (err) {
    for (const h of handles) {
      try { kernel.release(h) } catch { /* 已释放 */ }
    }
    throw err
  }
  return shapes
}

/** 生成实例副本句柄（含原位置 k=0；调用方负责句柄生命周期）。 */
function buildInstanceHandles(input: Shape, rule: Record<string, unknown>, mode: string): BrepHandle[] {
  const kernel = getBrepApi()
  const solid = inputSolid(input)

  if (mode === 'linear') {
    const count = assertCount(rule.count)
    const spacing = assertSpacing(rule.spacing)
    const dir = norm(dirOf(rule.dir, [1, 0, 0]))
    return kernel.linearPattern(solid, { x: dir[0], y: dir[1], z: dir[2] }, spacing, count)
  }

  if (mode === 'polar') {
    const count = assertCount(rule.count)
    const axis = norm(dirOf(rule.axis, [0, 0, 1], 'axis'))
    const center = dirOf(rule.center, [0, 0, 0], 'center')
    const FULL_TURN = 2 * Math.PI
    const stepRaw = rule.step === undefined ? FULL_TURN / count : Number(rule.step)
    if (count > 1 && (!Number.isFinite(stepRaw) || stepRaw === 0 || Math.abs(stepRaw) >= FULL_TURN - 1e-12)) {
      throw new FaiProfileError(
        'E_PATTERN_INVALID_STEP',
        `pattern.step must be a non-zero angle with |step| < 2π when count > 1, got ${String(stepRaw)}`,
      { hint: 'pattern.step 必须是弧度非零角且 |step| < 2π（count > 1 时）；按度写用 DEGREE(x)。' })
    }
    const step = stepRaw
    const handles: BrepHandle[] = []
    try {
      for (let k = 0; k < count; k++) {
        if (k === 0) {
          handles.push(kernel.copyShape(solid) as BrepHandle)
        } else {
          const theta = k * step
          handles.push(
            kernel.rotate(solid, {
              point: { x: center[0], y: center[1], z: center[2] },
              direction: { x: axis[0], y: axis[1], z: axis[2] },
            }, theta) as BrepHandle,
          )
        }
      }
    } catch (err) {
      for (const h of handles) {
        try { kernel.release(h) } catch { /* 已释放 */ }
      }
      throw err
    }
    return handles
  }

  if (mode === 'grid' || mode === 'rectangular') {
    const x = (rule.x ?? {}) as AxisRule
    const y = (rule.y ?? {}) as AxisRule
    const xCount = assertCount(x.count, 'x.count')
    const yCount = assertCount(y.count, 'y.count')
    if (xCount * yCount > MAX_PATTERN_INSTANCES) {
      throw new FaiProfileError(
        'E_PATTERN_TOO_LARGE',
        `pattern grid ${xCount}x${yCount} exceeds the limit ${MAX_PATTERN_INSTANCES} instances`,
      { hint: 'grid 阵列总实例数超过上限：减小两个方向的 count。' })
    }
    const xSpacing = assertSpacing(x.spacing, 'x.spacing')
    const ySpacing = assertSpacing(y.spacing, 'y.spacing')
    const dx = norm(dirOf(x.dir, [1, 0, 0], 'x.dir'))
    const dy = norm(dirOf(y.dir, [0, 1, 0], 'y.dir'))
    const handles: BrepHandle[] = []
    try {
      for (let ix = 0; ix < xCount; ix++) {
        for (let iy = 0; iy < yCount; iy++) {
          const ox = ix * xSpacing
          const oy = iy * ySpacing
          if (ix === 0 && iy === 0) {
            handles.push(kernel.copyShape(solid) as BrepHandle)
          } else {
            handles.push(
              kernel.translate(
                solid,
                ox * dx[0] + oy * dy[0],
                ox * dx[1] + oy * dy[1],
                ox * dx[2] + oy * dy[2],
              ) as BrepHandle,
            )
          }
        }
      }
    } catch (err) {
      for (const h of handles) {
        try { kernel.release(h) } catch { /* 已释放 */ }
      }
      throw err
    }
    return handles
  }

  if (mode === 'sites') {
    const sites = parseSites(rule.sites)
    const handles: BrepHandle[] = []
    try {
      for (let i = 0; i < sites.length; i++) {
        const p = sites[i]!
        if (p[0] === 0 && p[1] === 0 && p[2] === 0) {
          handles.push(kernel.copyShape(solid) as BrepHandle)
        } else {
          handles.push(kernel.translate(solid, p[0], p[1], p[2]) as BrepHandle)
        }
      }
    } catch (err) {
      for (const h of handles) {
        try { kernel.release(h) } catch { /* 已释放 */ }
      }
      throw err
    }
    return handles
  }

  throw new FaiProfileError('E_PATTERN_MODE', `unsupported pattern mode ${JSON.stringify(mode)} for solids`, { hint: '实体 pattern 不支持该 mode：改用 linear/polar/grid/sites 中受支持的之一。' })
}

/** 按规则生成一批独立副本 Shape（`as: 'shapes'` 的公共实现）。 */
function buildInstanceShapes(input: Shape, rule: Record<string, unknown>, mode: string): Shape[] {
  keepHidden(input)
  const handles = buildInstanceHandles(input, rule, mode)
  return wrapCopies(handles)
}

/** 规则翻译 + 分派（`pattern` op 的实现体；拆出来便于单测直接调用）。 */
async function planSolidPattern(
  input: Shape,
  rule: unknown,
  options?: PatternOptions,
): Promise<Shape | Shape[]> {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new FaiProfileError('E_PATTERN_MODE', 'pattern rule must be an object, e.g. { mode: "polar", axis: [0,0,1], count: 10 }', { hint: "pattern 规则必须是对象，例如 { mode: 'polar', axis: [0,0,1], count: 10 }。" })
  }
  const obj = rule as Record<string, unknown>
  const as = optionsAs(options)

  // `sites`（点表驱动）：可只写 sites 不写 mode；若同时写模式则必须一致。
  const hasSites = obj.sites !== undefined
  const hasModeKey = obj.mode !== undefined || obj.kind !== undefined || obj.type !== undefined
  let mode: string
  if (hasSites && !hasModeKey) {
    mode = 'sites'
  } else {
    const declared = ruleMode(obj)
    if (hasSites && declared !== 'sites') {
      throw new FaiProfileError(
        'E_PATTERN_CONFLICT',
        `pattern rule has both sites and mode ${JSON.stringify(declared)} — use mode: "sites" for point-driven solids`,
      { hint: "同时给了 sites 与 mode：点阵布局请写 mode: 'sites' 并删除其他 mode。" })
    }
    mode = hasSites ? 'sites' : declared
  }

  assertSolidRuleKeys(obj, mode)

  if (as === 'shapes') {
    if (mode === 'sites') parseSites(obj.sites)
    return buildInstanceShapes(input, obj, mode)
  }

  // as:'fuse'：linear/polar/grid 仍委托既有 op（保留融合、keep、replica[k] 角色表）。
  if (mode === 'linear') {
    return asShape(linearPattern(input, dirOf(obj.dir, [1, 0, 0]), Number(obj.count), Number(obj.spacing)))
  }
  if (mode === 'polar') {
    // `circularPattern` 的夹角单位是**弧度**（2026-12-18 统一），规则里的 `step` 同口径。
    return asShape(
      circularPattern(
        input,
        dirOf(obj.axis, [0, 0, 1], 'axis'),
        Number(obj.count),
        obj.step === undefined ? undefined : Number(obj.step),
        dirOf(obj.center, [0, 0, 0], 'center'),
      ),
    )
  }
  if (mode === 'grid' || mode === 'rectangular') {
    const x = (obj.x ?? {}) as AxisRule
    const y = (obj.y ?? {}) as AxisRule
    const xCount = Number(x.count)
    const yCount = Number(y.count)
    const xSpacing = Number(x.spacing)
    const ySpacing = Number(y.spacing)
    if (xCount * yCount > MAX_PATTERN_INSTANCES) {
      throw new FaiProfileError(
        'E_PATTERN_TOO_LARGE',
        `pattern grid ${xCount}x${yCount} exceeds the limit ${MAX_PATTERN_INSTANCES} instances`,
      { hint: 'grid 阵列实例数超过上限：减小 count。' })
    }
    // 单轴 → 退化成 linear（`gridPattern` 的单向副本与 linear 同一几何，但角色表标签
    // 会变成 replica[ix]/replica[iy]，与 linear 的 replica[k] 不同；退让给 linear 保持标签稳定）。
    if (yCount === 1) return asShape(linearPattern(input, dirOf(x.dir, [1, 0, 0], 'x.dir'), xCount, xSpacing))
    if (xCount === 1) return asShape(linearPattern(input, dirOf(y.dir, [0, 1, 0], 'y.dir'), yCount, ySpacing))
    return asShape(
      gridPattern(
        input,
        dirOf(x.dir, [1, 0, 0], 'x.dir'),
        dirOf(y.dir, [0, 1, 0], 'y.dir'),
        xCount,
        yCount,
        xSpacing,
        ySpacing,
      ),
    )
  }
  if (mode === 'sites') {
    // fuse 模式：逐点平移副本后一次 fuseAll（plan 2026-12-15 §9 预留路径）。
    keepHidden(input)
    const handles = buildInstanceHandles(input, obj, mode)
    const kernel = getBrepApi()
    let merged: BrepHandle
    try {
      // 分组分层归并（大 sites 阵列一次 fuseAll 的内存风险同 pattern 家族）。
      merged = fuseAllInGroups(kernel, handles) as BrepHandle
    } finally {
      for (const h of handles) {
        try { kernel.release(h) } catch { /* 已释放 */ }
      }
    }
    return fromBrep(solidToShape(kernel, merged), { solid: merged })
  }
  throw new FaiProfileError('E_PATTERN_MODE', `unsupported pattern mode ${JSON.stringify(mode)} for solids`, { hint: '实体 pattern 不支持该 mode：改用 linear/polar/grid/sites。' })
}

interface PatternFn {
  (input: Shape, rule: unknown): Promise<Shape>
  (input: Shape, rule: unknown, options: PatternOptions): Promise<Shape | Shape[]>
}

/**
 * 实体级阵列（统一规则入口）。
 *
 * 与草图 `cad.pattern` / `fai.repeated` **同一套规则对象**，向量升到三维。
 *
 * 支持的规则（其余模式显式报错，不猜）：
 * - `{ mode: 'linear', dir?: [x,y,z], count, spacing }`
 * - `{ mode: 'polar', axis?: [x,y,z], count, step?, center? }`（`step` 缺省 2π/count，单位弧度）
 * - `{ mode: 'grid', x: { dir?, count, spacing }, y: { dir?, count?, spacing } }`
 * - `{ mode: 'sites', sites: [[x,y,z], …] }`（三维绝对位置表，实例原点平移到各点）
 *
 * 第三参选项（默认 `{ as: 'fuse' }`，保持原有融合行为与 `replica[k]` 角色表）：
 * - `{ as: 'shapes' }`：返回 `Shape[]`，每份副本独立、不融合、不消费源 `shape`；
 *   常与 `cad.boolean([base], tools, 'subtract')` 组合成一次成组差集。
 * `cad.pattern` 不接收逐项回调；`sites` 点表可由纯数据箭头 `.map` 生成（如 `angles.map(a => [Math.cos(a) * R, Math.sin(a) * R, 0])`），
 * 回调内可写白名单同步纯调用（`Math.cos` / `DEGREE` 等），也可写受控块体与简单解构形参，
 * 但禁止 `cad.*` / 用户函数 / 原生方法调用（分别报 `E_CONTROL_FLOW` / `E_VALUE`）。
 *
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name pattern
 * @note BREP-only。keep 语义：默认 `as:'fuse'` 由被委托 op 负责（`replica[k]` 命名照旧）；
 *       `as:'shapes'` 不融合、不产 `replica[k]` 角色表，源 `shape` 保留，返回的每个副本是独立 Shape。
 * @returns 默认返回融合后的 Shape；`{ as: 'shapes' }` 返回 `Shape[]` 副本数组。
 * @param input - 目标几何。type:Shape required:true
 * @param rule - 阵列规则对象（与草图 pattern 同名同义）。type:object required:true
 * @param options.as - 取值 fuse（缺省，融合为单实体）或 shapes（返回独立副本数组）。type:string required:false
 * @example
 * const ring = cad.pattern(blade, { mode: 'polar', axis: [0, 0, 1], count: 10 })
 * const mat = cad.pattern(cell, { mode: 'grid', x: { count: 3, spacing: 20 }, y: { count: 2, spacing: 20 } })
 * const holes = cad.pattern(drill, { mode: 'sites', sites: [[10, 10, 0], [30, 10, 0]] }, { as: 'shapes' })
 * const plate2 = cad.boolean([plate], holes, 'subtract')
 */
export const pattern = defineOp({
  name: 'pattern',
  paramDims: { input: 'plain', rule: 'plain' },
  brep: (input: Shape, rule: unknown, options?: PatternOptions) => planSolidPattern(input, rule, options),
  argKeySpec: {
    positional: {
      1: {
        tagged: {
          tagKeys: SOLID_PATTERN_TAG_KEYS,
          modes: SOLID_PATTERN_MODE_KEYS,
          taglessModes: { sites: { whenKey: 'sites' } },
        },
      },
      2: { keys: ['as'] },
    },
  },
  // 与被委托的 pattern op 同一来源类型：副本语义、命名族都归 replicate。
  naming: { kind: 'replicate', k: 0 } as Parameters<typeof defineOp>[0]['naming'],
}) as unknown as PatternFn