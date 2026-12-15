/**
 * locations — 阵列规则 → 实例位置表（**三层唯一的规则求值实现**）。
 *
 * 为什么要有它：同一个「两向等距网格」在仓里曾有三套写法（草图 `pattern` 对象、
 * `gridPattern` 七个位置参数、`rectangularPattern` 选项对象），实例序与键名各不相同。
 * 本模块把「规则 → 实例清单」收成一处：草图展开（`sketch/shapes.ts#planInstances`）、
 * profile 级阵列（`fai.repeated`）、实体级 `cad.pattern` 三处都调它，规则词汇表只有
 * 一份（键名契约仍在 `sketch/pattern-spec.ts`，静态面引同一张表）。
 *
 * 语义（与 2026-12-04 草图阵列方案一致）：
 * - 规则形态（`mode`/`kind`/`type` 三别名 + linear/grid/polar）是**增量**语义：
 *   以调用方给的基准点为第 0 个实例，其余实例由规则算出的刚体变换得到；
 * - `sites` 形态是**绝对**语义：基准点被搬到 `sites[k]`（平移量即 `sites[k] - base`）；
 * - `overrides` 逐实例例外：`skip` 删行（序号不回收）、`angle` 叠加朝向；
 * - grid 的实例序为 **x 内层（行优先）**：`(0,0),(1,0),(0,1),(1,1)…`。
 *
 * 实例是一**刚体变换**而不只是坐标：polar 要把源几何绕 `center` 转 `place`，
 * 只给 `(x, y)` 会让 profile 级的 loop / 草图里的槽朝向算错。所以本模块输出
 * {@link RuleInstance}（place/spin/center/offset），坐标由 {@link instancePoints}
 * 从基准点算出来——同一条规则因此同时服务「要坐标的草图」与「要变换的 profile」。
 *
 * 叶子模块：只 import `./pattern-spec`，`lang/` 与 `sketch/` 都能引它而不带出依赖图。
 *
 * @module
 */

import { PATTERN_TAG_KEYS, PATTERN_MODE_KEYS, PATTERN_MODES } from '../sketch/pattern-spec.js'

/** 二维点（mm）。 */
export type Pt2 = [number, number]

/** `sites` 位置表键名（绝对语义）。 */
export const RULE_SITES_KEY = 'sites'

/** 逐实例例外键名。 */
export const RULE_OVERRIDES_KEY = 'overrides'

/** 默认实例数上限（一个声明最多能展开多少份；防 UI 场景误用炸内存）。 */
export const DEFAULT_MAX_INSTANCES = 10_000

/**
 * 规则求值失败的分类。调用方把它映射成自己的错误码（草图 `E_SKETCH_PATTERN_*`、
 * `fai` 面 `E_PATTERN_*`），错误**文案**由本模块统一产出——两处文案漂移会让同一个
 * 错误看起来是两件事。
 */
export type RuleIssueKind =
  | 'conflict'
  | 'mode'
  | 'alias-conflict'
  | 'unknown-key'
  | 'count'
  | 'spacing'
  | 'dir'
  | 'sites-empty'
  | 'sites-bad'
  | 'override-index'
  | 'override-shape'
  | 'rotate-instances'
  | 'rotate-override'
  | 'too-large'

/** 一条规则求值失败（`message` 已是给用户看的完整句子）。 */
export interface RuleIssue {
  kind: RuleIssueKind
  message: string
}

/** 错误出口：调用方必须抛（返回类型 `never`，保证控制流不会继续）。 */
export type RuleErrorSink = (issue: RuleIssue) => never

/** 一个实例的刚体变换：`p ↦ R(place)·(p − center) + center + offset`。 */
export interface RuleInstance {
  /** 本条目内的实例序号（0 基，按生成顺序；`skip` 之前的编号）。 */
  instance: number
  /** 摆放角（弧度）：位置映射用它（polar 才有，其它为 0）。 */
  place: number
  /** 朝向角（弧度）：实例自身要转多少（`rotate:false` / 非 polar 时为 0）。 */
  spin: number
  /** 摆放旋转中心（polar 的 `center`；其它为 `[0, 0]`）。 */
  center: Pt2
  /** 先转后平移的平移量（mm）。 */
  offset: Pt2
}

/** 实例 → 平面点（把刚体变换作用到基准点上）。 */
export interface RulePoint {
  /** 实例序号（`skip` 之前的编号，与 {@link RuleInstance.instance} 同源）。 */
  instance: number
  /** 实例位置（mm）。 */
  x: number
  y: number
  /** 实例朝向（弧度；`0` = 原样）。 */
  angle: number
}

/** 规则求值选项（错误出口必填，其余有缺省）。 */
export interface PlanRuleOptions {
  /** 错误出口（映射成本层错误码后抛出）。 */
  onError: RuleErrorSink
  /** 源对象标签，只用于 `overrides` / `sites` 的报错文案（草图传 `shape.kind`）。 */
  label?: string
  /** 源对象能否承受朝向（缺省 true；草图的 rect/roundedRect 传 false）。 */
  rotatable?: boolean
  /**
   * 基准点（缺省 `[0, 0]`）：增量规则的"第 0 个实例"，也是 `sites` 的参照点
   * （`sites[k]` 表示"基准点落到这里"，与草图一致）。默认值是原点，所以只写规则
   * 的调用方（`fai.locations`）不需要关心它。
   */
  base?: Pt2
  /** 实例数上限（缺省 {@link DEFAULT_MAX_INSTANCES}）。 */
  maxInstances?: number
}

/**
 * 把 {@link RuleInstance} 作用到点上（先绕 `center` 转 `place`，再平移 `offset`）。
 *
 * @param inst - 单个实例的变换（规则求值器产出）。
 * @param p - 源点（通常是轮廓基准点）。
 * @returns 变换后的点。
 */
export function applyRuleInstance(inst: RuleInstance, p: Pt2): Pt2 {
  const dx = p[0] - inst.center[0]
  const dy = p[1] - inst.center[1]
  const cos = Math.cos(inst.place)
  const sin = Math.sin(inst.place)
  return [
    inst.center[0] + dx * cos - dy * sin + inst.offset[0],
    inst.center[1] + dx * sin + dy * cos + inst.offset[1],
  ]
}

/**
 * 实例清单 → 坐标清单（草图与 `fai.locations` 的对外形态）。
 *
 * @param list - 规则求值器产出的实例表。
 * @param base - 源点（缺省原点）；`sites` 规则下它就是被搬去的那个点。
 * @returns 每个实例的 `{ instance, x, y, angle }`；`angle` 是朝向北（弧度）。
 */
export function instancePoints(list: readonly RuleInstance[], base: Pt2 = [0, 0]): RulePoint[] {
  return list.map((inst) => {
    const [x, y] = applyRuleInstance(inst, base)
    return { instance: inst.instance, x, y, angle: inst.spin }
  })
}

/** 数组判定（`sites` / `overrides` 的形态检查共用）。 */
function isArray(v: unknown): v is unknown[] {
  return Array.isArray(v)
}

/**
 * 解出规则模式名：接受 `mode` / `kind` / `type` 三个别名（大小写不敏感）。
 *
 * 三条判据都是「无歧义处宽容、有歧义处报错」：只给一个别名用它；多个且同值放行；
 * 多个且不同值报 `alias-conflict`（不猜哪个优先）。
 */
function resolveMode(rule: Record<string, unknown>, onError: RuleErrorSink): string {
  const given = PATTERN_TAG_KEYS.filter((k) => rule[k] !== undefined)
  const values = given.map((k) => String(rule[k]).toLowerCase())
  if (new Set(values).size > 1) {
    onError({
      kind: 'alias-conflict',
      message:
        `pattern: ${given.map((k) => `${k}=${JSON.stringify(rule[k])}`).join(' / ')} disagree — ` +
        'mode / kind / type are the same slot; give one of them (or the same value twice)',
    })
  }
  if (given.length === 0) {
    onError({
      kind: 'mode',
      message:
        'pattern has no mode — write pattern: { mode: "polar", count: 6 } ' +
        `(mode / kind / type are aliases; supported: ${PATTERN_MODES.join(' | ')})`,
    })
  }
  const value = values[0] as string
  if (!(value in PATTERN_MODE_KEYS)) {
    onError({
      kind: 'mode',
      message:
        `unknown pattern mode ${JSON.stringify(value)} — use one of: ${PATTERN_MODES.join(' | ')} ` +
        '(e.g. pattern: { mode: "polar", count: 6 }); mode / kind / type are the same slot',
    })
  }
  return value
}

/**
 * 拒绝规则里的未知键。
 *
 * 为什么必须报：`{ mode: 'polar', cnt: 6 }` 若被静默忽略，阵列会退回 1 个实例——
 * 用户拿到「只有一个圆」的模型且没有任何提示。键名打错必须响亮。
 */
function assertRuleKeys(rule: Record<string, unknown>, mode: string, onError: RuleErrorSink): void {
  const allowed = new Set<string>([...PATTERN_TAG_KEYS, ...(PATTERN_MODE_KEYS[mode] ?? []), RULE_OVERRIDES_KEY])
  const unknown = Object.keys(rule).filter((k) => !allowed.has(k))
  if (unknown.length === 0) return
  onError({
    kind: 'unknown-key',
    message:
      `pattern.${unknown.join(', pattern.')} is not a key of a ${mode} pattern — ` +
      `allowed keys: ${[...allowed].join(', ')}. Fix the spelling, or drop the key.`,
  })
}

/** `count`：整数且 ≥ 1。 */
function countAtLeastOne(value: unknown, what: string, onError: RuleErrorSink): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    onError({ kind: 'count', message: `${what} must be an integer >= 1, got ${String(value)}` })
  }
  return value as number
}

/** 间距/步距：必须有限；`count > 1` 时不许为 0（零间距 = 想写 1 个实例，不是阵列）。 */
function spacingValue(value: unknown, what: string, count: number, onError: RuleErrorSink): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    onError({ kind: 'spacing', message: `${what} must be a finite number, got ${String(value)}` })
  }
  if (count > 1 && value === 0) {
    onError({
      kind: 'spacing',
      message: `${what} must be non-zero when count > 1 (write count:1 if you meant a single instance)`,
    })
  }
  return value as number
}

/** 方向向量归一化（`dir` 的长度不参与间距计算，写 [1,0] 与 [3,0] 等价）。 */
function unitDirection(dir: unknown, onError: RuleErrorSink): Pt2 {
  const pair = isArray(dir) && dir.length === 2 && typeof dir[0] === 'number' && typeof dir[1] === 'number'
    ? ([dir[0], dir[1]] as Pt2)
    : undefined
  if (!pair) {
    onError({ kind: 'dir', message: `pattern.dir must be a [x, y] pair, got ${JSON.stringify(dir)}` })
  }
  const length = Math.hypot(pair![0], pair![1])
  if (!(length > 0)) {
    onError({ kind: 'dir', message: `pattern.dir must be a non-zero vector, got ${JSON.stringify(dir)}` })
  }
  return [pair![0] / length, pair![1] / length]
}

/** 逐实例例外条目（`value` 已在调用方保证是对象）。 */
interface OverrideEntry {
  index: number
  skip?: boolean
  angle?: number
}

/** `overrides` 形态校验（列表而非以序号为键的 map——键序在 JS 里不稳定）。 */
function readOverrides(raw: unknown, onError: RuleErrorSink): OverrideEntry[] {
  if (raw === undefined) return []
  if (!isArray(raw)) {
    onError({
      kind: 'override-shape',
      message: `pattern.overrides must be an array of { index, skip?, angle? }, got ${typeof raw}`,
    })
  }
  const out: OverrideEntry[] = []
  for (const [i, entry] of (raw as unknown[]).entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      onError({
        kind: 'override-shape',
        message: `pattern.overrides[${i}] must be an object like { index: 3, skip: true }, got ${JSON.stringify(entry)}`,
      })
    }
    const o = entry as Record<string, unknown>
    if (typeof o.index !== 'number' || !Number.isInteger(o.index)) {
      onError({
        kind: 'override-shape',
        message: `pattern.overrides[${i}].index must be an integer, got ${JSON.stringify(o.index)}`,
      })
    }
    if (o.skip !== undefined && typeof o.skip !== 'boolean') {
      onError({
        kind: 'override-shape',
        message: `pattern.overrides[${i}].skip must be a boolean, got ${JSON.stringify(o.skip)}`,
      })
    }
    if (o.angle !== undefined && (typeof o.angle !== 'number' || !Number.isFinite(o.angle))) {
      onError({
        kind: 'override-shape',
        message: `pattern.overrides[${i}].angle must be a finite number (radians), got ${JSON.stringify(o.angle)}`,
      })
    }
    out.push({ index: o.index as number, ...(o.skip === undefined ? {} : { skip: o.skip as boolean }), ...(o.angle === undefined ? {} : { angle: o.angle as number }) })
  }
  return out
}

/**
 * 应用 `overrides`：`skip` 删行（序号不回收）、`angle` 叠加。越界即报错，不静默忽略。
 *
 * @param list - 原始实例清单（含被跳过的）。
 * @param overrides - 例外条目。
 * @param label - 报错文案里的源名（`circle` / `loop`…）。
 * @param rotatable - 源能否承受朝向（不能则 `angle` 例外直接报错）。
 * @param onError - 错误出口。
 * @returns 存活的实例（保持原序）。
 */
function applyOverrides(
  list: RuleInstance[],
  overrides: readonly OverrideEntry[],
  label: string,
  rotatable: boolean,
  onError: RuleErrorSink,
): RuleInstance[] {
  if (overrides.length === 0) return list
  const live = new Map<number, RuleInstance>()
  for (const inst of list) live.set(inst.instance, inst)
  for (const o of overrides) {
    if (o.index < 0 || o.index >= list.length) {
      onError({
        kind: 'override-index',
        message: `overrides index ${String(o.index)} out of range for ${label} (${list.length} instance(s))`,
      })
    }
    const inst = live.get(o.index)
    if (!inst) continue // 已被前一条 override 跳过
    if (o.skip === true) {
      live.delete(o.index)
      continue
    }
    if (o.angle !== undefined) {
      if (!rotatable) {
        onError({
          kind: 'rotate-override',
          message: `${label} has no angle parameter — overrides[].angle is not supported on it`,
        })
      }
      inst.spin += o.angle
    }
  }
  return list.filter((inst) => live.has(inst.instance))
}

/**
 * 规则 → 实例清单（本模块的唯一入口）。
 *
 * 接受两种互斥形态：模式规则（`mode`/`kind`/`type` + 该模式的键）与位置表
 * （`sites: [[x, y], …]`）；两者都可带 `overrides`。同给两者报 `conflict`。
 *
 * @param rule - 规则对象（脚本面原样传进来；键名契约见 `pattern-spec.ts`）。
 * @param opts - 错误出口与上下文标签。
 * @returns 实例的刚体变换清单（`skip` 之后；序号不回收）。
 * @throws 经 `opts.onError` 抛出的调用方错误（本函数自身不定义错误类）。
 */
export function planRuleInstances(rule: Record<string, unknown>, opts: PlanRuleOptions): RuleInstance[] {
  const { onError } = opts
  const label = opts.label ?? 'shape'
  const rotatable = opts.rotatable !== false
  const maxInstances = opts.maxInstances ?? DEFAULT_MAX_INSTANCES
  const base = opts.base ?? [0, 0]
  const overrides = readOverrides(rule[RULE_OVERRIDES_KEY], onError)
  const sites = rule[RULE_SITES_KEY]
  const hasTag = PATTERN_TAG_KEYS.some((k) => rule[k] !== undefined)

  if (sites !== undefined && hasTag) {
    onError({
      kind: 'conflict',
      message: `${label}: pattern and sites are mutually exclusive — give the rule or the table, not both`,
    })
  }

  let list: RuleInstance[]

  if (sites !== undefined) {
    if (!isArray(sites)) {
      onError({ kind: 'sites-bad', message: `sites on ${label} must be an array of [x, y], got ${typeof sites}` })
    }
    const points = sites as unknown[]
    if (points.length === 0) {
      onError({ kind: 'sites-empty', message: `sites on ${label} is empty — remove the key if you meant one instance` })
    }
    if (points.length > maxInstances) {
      onError({
        kind: 'too-large',
        message: `${label}: ${points.length} instances exceed the limit of ${maxInstances} — split the declaration`,
      })
    }
    list = points.map((point, i) => {
      const pair = isArray(point) ? point : undefined
      if (!pair || pair.length !== 2 || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1])) {
        onError({ kind: 'sites-bad', message: `sites[${i}] on ${label} must be [x, y], got ${JSON.stringify(point)}` })
      }
      return {
        instance: i,
        place: 0,
        spin: 0,
        center: [0, 0] as Pt2,
        // 绝对语义：`sites[k]` 是"基准点落到这里"，所以平移 = site − base。
        offset: [(pair![0] as number) - base[0], (pair![1] as number) - base[1]] as Pt2,
      }
    })
  } else {
    const mode = resolveMode(rule, onError)
    assertRuleKeys(rule, mode, onError)
    list = []
    if (mode === 'linear') {
      const count = countAtLeastOne(rule.count, 'pattern.count', onError)
      const spacing = spacingValue(rule.spacing, 'pattern.spacing', count, onError)
      const [dx, dy] = unitDirection(rule.dir ?? [1, 0], onError)
      for (let k = 0; k < count; k++) {
        list.push({ instance: k, place: 0, spin: 0, center: [0, 0], offset: [dx * spacing * k, dy * spacing * k] })
      }
    } else if (mode === 'grid') {
      const x = (rule.x ?? {}) as Record<string, unknown>
      const y = (rule.y ?? {}) as Record<string, unknown>
      const xCount = countAtLeastOne(x.count, 'pattern.x.count', onError)
      const yCount = countAtLeastOne(y.count, 'pattern.y.count', onError)
      const xSpacing = spacingValue(x.spacing, 'pattern.x.spacing', xCount, onError)
      const ySpacing = spacingValue(y.spacing, 'pattern.y.spacing', yCount, onError)
      // x 为内层：实例序 = (0,0),(1,0),…,(0,1),(1,1)…（UI 的实例行依赖这个顺序）
      let k = 0
      for (let j = 0; j < yCount; j++) {
        for (let i = 0; i < xCount; i++) {
          list.push({ instance: k++, place: 0, spin: 0, center: [0, 0], offset: [i * xSpacing, j * ySpacing] })
        }
      }
    } else {
      // polar
      const count = countAtLeastOne(rule.count, 'pattern.count', onError)
      const center: Pt2 = isArray(rule.center) && rule.center.length === 2 &&
        typeof rule.center[0] === 'number' && typeof rule.center[1] === 'number'
        ? [rule.center[0], rule.center[1]]
        : (rule.center === undefined
          ? [0, 0]
          : (() => {
            onError({ kind: 'dir', message: `pattern.center must be a [x, y] pair, got ${JSON.stringify(rule.center)}` })
            return [0, 0] as Pt2
          })())
      const step = spacingValue(rule.step ?? (Math.PI * 2) / count, 'pattern.step', count, onError)
      const rotate = rule.rotate !== false
      for (let k = 0; k < count; k++) {
        const place = step * k
        list.push({ instance: k, place, spin: rotate ? place : 0, center, offset: [0, 0] })
      }
    }
    if (list.length > maxInstances) {
      onError({
        kind: 'too-large',
        message: `${label}: ${list.length} instances exceed the limit of ${maxInstances} — split the declaration`,
      })
    }
  }

  const survivors = applyOverrides(list, overrides, label, rotatable, onError)
  if (!rotatable) {
    const turned = survivors.find((inst) => inst.spin !== 0)
    if (turned) {
      onError({
        kind: 'rotate-instances',
        message: `${label} has no angle parameter — pass rotate:false (or pattern a shape that can turn)`,
      })
    }
  }
  return survivors
}

/**
 * 规则 → 坐标清单（草图与 `fai.locations` 的直接消费品）。
 *
 * @param rule - 规则对象。
 * @param opts - 错误出口与上下文标签，外加基准点 `base`（增量语义的第 0 个实例）。
 * @returns 实例坐标与朝向（`skip` 之后；序号不回收）。
 */
export function planRulePositions(
  rule: Record<string, unknown>,
  opts: PlanRuleOptions & { base?: Pt2 },
): RulePoint[] {
  const base = opts.base ?? [0, 0]
  return instancePoints(planRuleInstances(rule, { ...opts, base }), base)
}