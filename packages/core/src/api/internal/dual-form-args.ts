/**
 * dual-form-args — D11 参数双形态归一化判别器
 *
 * 本文件实现参数双形态归一化（D11）：
 * - A 类（明显可区分）：单名双形态，函数内部按参数形态切换实现
 * - B1 类（人类看来不明显）：单名单形态，brepjs options 对象即唯一对象形态
 * - B2 类（人类看来不明显）：双名，brepjs 形态占正名，faijs 对象形态加描述性后缀
 *
 * 判别规则：
 * 1. 首参是 plain object（Object.getPrototypeOf(a) === Object.prototype）
 *    且非 Shape、非句柄、非数组 → 对象形态
 * 2. 否则 → 位置形态
 *
 * 对象形态映射：
 * - 按 params 表（机器参数名）将对象键映射为位置数组
 * - 缺省键 → undefined
 * - 对象形态含 params 外未知键 → 抛 E_ARGS_FORM
 *
 * B2 条目不走判别器（两个名字各自固定形态）。
 */

import { isShape } from '../../shape'
import { FaijsError } from '../faijs-error'

/** 形态分类。 */
export type FormClass = 'A' | 'B1' | 'B2'

/**
 * 槽位类型（闸一：槽位类型校验，方案 2026-12-14-common-sense-gaps §5.3）。
 *
 * - `shape`  : 几何输入（Shape / 内核句柄）
 * - `number` : 有限数值
 * - `angle`  : 有限数值，单位由 op 自己定（faijs 契约面用度）
 * - `vec3`   : 三个有限数值组成的数组
 * - `object` : options（plain object）
 */
export type SlotType = 'shape' | 'number' | 'angle' | 'vec3' | 'object'

/** 带类型的槽位声明。 */
export interface TypedParam {
  /** 参数名（对象形态的键名 + 错误文案用）。 */
  name: string
  /** 槽位类型；声明后该槽收错型会报 `E_ARGS_FORM`。 */
  type: SlotType
}

/**
 * 槽位声明：纯字符串 = 只表名字不校验（保持既有 `params: string[]` 兼容）；
 * 带类型对象 = 额外做槽位类型校验。
 */
export type ParamSlot = string | TypedParam

/** 参数规格。 */
export interface ArgSpec {
  /** op 名（错误信息用）。 */
  name: string
  /** 机器参数名表（按位置顺序），用于对象形态→位置数组映射；可带槽位类型。 */
  params?: ParamSlot[]
  /**
   * 正确写法（一段可直接抄的调用示例）。槽位类型校验失败时原样贴在文案末尾——
   * 只说"expects a number"不够，作者要的是"那我该怎么写"。
   */
  usage?: string
  /** 形态分类。 */
  formClass: FormClass
}

/**
 * 槽位名（字符串槽位 = 无类型声明）。
 *
 * @param slot 槽位声明：字符串或带类型的对象
 * @returns 槽位的机器名，供对象形态→位置数组映射使用
 */
export function paramSlotName(slot: ParamSlot): string {
  return typeof slot === 'string' ? slot : slot.name
}

/**
 * 槽位类型（字符串槽位 = undefined，不校验）。
 *
 * @param slot 槽位声明：字符串或带类型的对象
 * @returns 声明的槽位类型；字符串槽位返回 undefined 表示不校验
 */
export function paramSlotType(slot: ParamSlot): SlotType | undefined {
  return typeof slot === 'string' ? undefined : slot.type
}

/** 句柄类型守卫（compat 句柄有 .wrapped 属性）。 */
function isHandleLike(v: unknown): boolean {
  return typeof v === 'object' && v !== null && 'wrapped' in v
}

/**
 * 参数形状错误（`E_ARGS_FORM` / `E_ARGS_NOT_FINITE`）。
 *
 * 携带 `code` 是必需的，不是风格：`define-op.ts#runImpl` 经 `toOpFailure` 把
 * impl 抛出的异常转成 `OpError`，而 code 只从 `err.code` 读——不带 code 的话
 * 语句失败会报成 `E_OP_FAILED`，宿主和测试就分不清"参数写错了"和"op 崩了"。
 */
export class ArgsError extends Error {
  /** `E_ARGS_FORM`（形状/类型不符）或 `E_ARGS_NOT_FINITE`（非有限数）。 */
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ArgsError'
    this.code = code
  }
}

/** 值的简短人读描述（错误文案用；不打印内部属性）。 */
function describeValue(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return `an array of ${v.length} item(s)`
  const t = typeof v
  if (t === 'number') return `the number ${String(v)}`
  if (t === 'string') return `the string ${JSON.stringify(v)}`
  if (t === 'boolean') return `the boolean ${String(v)}`
  if (t === 'function') return 'a function'
  if (t === 'object') {
    const keys = Object.keys(v as Record<string, unknown>)
    const head = keys.slice(0, 4).join(', ')
    const more = keys.length > 4 ? ', …' : ''
    return keys.length === 0 ? 'an empty object' : `an object {${head}${more}}`
  }
  return `a ${t}`
}

/** 槽位类型的人读描述。 */
function describeSlotType(type: SlotType): string {
  switch (type) {
    case 'shape':
      return 'a Shape'
    case 'number':
      return 'a number'
    case 'angle':
      return 'a number of radians'
    case 'vec3':
      return 'an [x, y, z] array of three numbers'
    case 'object':
      return 'an options object'
  }
}

/**
 * 闸一：按声明的槽位类型校验位置实参（方案 §5.3）。
 *
 * 为什么必须在这里：`params` 表原本只描述"名字与顺序"，所以
 * `rotate(p, { axis, angle })` 的对象一路进到数值槽，`Number(obj)` = `NaN`，
 * 再喂给 OCCT 就把进程挂死（报错都没有）。**对象进数值槽，必须在进内核之前
 * 被拒**，并且文案要给出正确写法（`usage`）。
 *
 * 缺省（`undefined` / `null`）不在这里判：必填性由各 op 自己的断言负责，
 * 这里只判"给了但类型不对"。
 *
 * @param args - 归一化后的位置实参
 * @param spec - 参数规格（读 `params` / `usage` / `name`）
 * @throws {ArgsError} `E_ARGS_FORM`（槽位类型不符）或 `E_ARGS_NOT_FINITE`（非有限数）
 */
export function validateSlotTypes(args: unknown[], spec: ArgSpec): void {
  const params = spec.params
  if (!params) return
  const suffix = spec.usage ? ` Write it as: ${spec.usage}` : ''
  for (let i = 0; i < params.length; i += 1) {
    const type = paramSlotType(params[i])
    if (type === undefined) continue
    const v = args[i]
    if (v === undefined || v === null) continue
    const name = paramSlotName(params[i])
    const bad = (what: string): ArgsError => new ArgsError(
      'E_ARGS_FORM',
      `[faijs/args] ${spec.name}: E_ARGS_FORM: parameter ${i + 1} (${name}) expects `
        + `${describeSlotType(type)}, got ${what}.${suffix}`,
    )
    if (type === 'shape') {
      if (!isShape(v) && !isHandleLike(v)) throw bad(describeValue(v))
      continue
    }
    if (type === 'object') {
      if (typeof v !== 'object' || Array.isArray(v) || isShape(v) || isHandleLike(v)) {
        throw bad(describeValue(v))
      }
      continue
    }
    if (type === 'vec3') {
      if (!Array.isArray(v) || v.length !== 3) throw bad(describeValue(v))
      for (const n of v) {
        if (typeof n !== 'number' || !Number.isFinite(n)) {
          throw new ArgsError(
            'E_ARGS_NOT_FINITE',
            `[faijs/args] ${spec.name}: E_ARGS_NOT_FINITE: parameter ${i + 1} (${name}) `
              + `contains a non-finite component (${describeValue(n)}). Non-finite values `
              + `(NaN / Infinity) hang the geometry kernel — fix the value before calling `
              + `${spec.name}.${suffix}`,
          )
        }
      }
      continue
    }
    // number / angle
    if (typeof v !== 'number') throw bad(describeValue(v))
    if (!Number.isFinite(v)) {
      throw new ArgsError(
        'E_ARGS_NOT_FINITE',
        `[faijs/args] ${spec.name}: E_ARGS_NOT_FINITE: parameter ${i + 1} (${name}) is `
          + `${String(v)}. Non-finite values (NaN / Infinity) hang the geometry kernel — `
          + `fix the value before calling ${spec.name}.${suffix}`,
      )
    }
  }
}

/**
 * 判定参数是否为对象形态。
 *
 * 判别式（全仓统一）：
 * - 首参是 plain object（Object.getPrototypeOf(a) === Object.prototype）
 * - 且非 Shape、非句柄、非数组
 *
 * @param args - 调用参数数组
 * @returns 是否为对象形态
 */
export function isObjectForm(args: unknown[]): boolean {
  if (args.length === 0) return false
  const first = args[0]
  if (first === null || typeof first !== 'object') return false
  if (Array.isArray(first)) return false
  if (isShape(first)) return false
  if (isHandleLike(first)) return false
  return Object.getPrototypeOf(first) === Object.prototype
}

/**
 * 将对象形态参数归一化为位置数组。
 *
 * @param obj - 对象形态参数
 * @param params - 机器参数名表
 * @param opName - op 名（错误信息用）
 * @returns 位置数组（缺省键 → undefined）
 * @throws E_ARGS_FORM 对象含 params 外未知键时
 */
export function normalizeObjectForm(
  obj: Record<string, unknown>,
  params: ParamSlot[],
  opName: string,
): unknown[] {
  const names = params.map(paramSlotName)
  const keys = Object.keys(obj)
  const unknownKeys = keys.filter(k => !names.includes(k))
  if (unknownKeys.length > 0) {
    throw new FaijsError("E_ARGS_FORM",
      `[faijs/args] ${opName}: E_ARGS_FORM: unexpected parameter(s): ${unknownKeys.join(', ')}. ` +
      `Expected: ${names.join(', ')}`,
      { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }
  return names.map(k => obj[k])
}

/**
 * 参数双形态归一化判别器。
 *
 * 根据 args 和 spec 归一化参数：
 * - B2 条目：直接返回原样（两个名字各自固定形态）
 * - B1 条目：直接返回原样（brepjs options 对象即唯一对象形态，§4.2「无需判别」）
 * - 对象形态：按 params 表映射为位置数组
 * - 位置形态：直接返回原样
 *
 * B1 为何原样返回：B1 的 brepjs 位置形态首参本身就是配置对象（如
 * `thread(options: ThreadOptions)`），对象形态与它在首参上撞型，判别式失效；
 * 方案 §4.2 B1 的定义即「faijs 侧无独立对象 schema 时，直接以 brepjs options
 * 对象为唯一对象形态（单名单形态，无需判别）」。若在此处按 params 表归一，
 * 任何 options 键都会因不在 params 表里而误抛 E_ARGS_FORM。
 *
 * @param args - 调用参数数组
 * @param spec - 参数规格
 * @returns 归一化后的参数数组
 * @throws E_ARGS_FORM 形态无法匹配或对象含未知键时
 */
export function resolveArgs(args: unknown[], spec: ArgSpec): unknown[] {
  // B2 条目不走判别器（两个名字各自固定形态）
  if (spec.formClass === 'B2') {
    return args
  }
  // B1 条目：brepjs options 对象即唯一对象形态，无需判别（§4.2）
  if (spec.formClass === 'B1') {
    return args
  }

  // 无 params 表时无法归一化对象形态，只能接受位置形态
  if (!spec.params) {
    if (isObjectForm(args)) {
      throw new FaijsError("E_ARGS_FORM",
        `[faijs/args] ${spec.name}: E_ARGS_FORM: object form requires params specification`,
        { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
    }
    return args
  }

  // 判定形态
  if (isObjectForm(args)) {
    // 对象形态 → 位置数组（闸一：槽位类型校验同样作用于对象形态的取值）
    const normalized = normalizeObjectForm(
      args[0] as Record<string, unknown>,
      spec.params,
      spec.name,
    )
    validateSlotTypes(normalized, spec)
    return normalized
  }

  // 位置形态 → 原样返回（闸一）
  validateSlotTypes(args, spec)
  return args
}

/**
 * 双形态归一化结果。
 *
 * 包含归一化后的参数和是否为对象形态的标记。
 */
export interface ResolvedArgs {
  /** 归一化后的参数数组。 */
  args: unknown[]
  /** 是否为对象形态。 */
  isObjectForm: boolean
}

/**
 * 参数双形态归一化判别器（带形态信息）。
 *
 * 与 resolveArgs 相同，但返回形态信息。
 *
 * @param args - 调用参数数组
 * @param spec - 参数规格
 * @returns 归一化结果
 */
export function resolveArgsWithInfo(args: unknown[], spec: ArgSpec): ResolvedArgs {
  if (spec.formClass === 'B2' || spec.formClass === 'B1') {
    return { args, isObjectForm: false }
  }

  if (!spec.params) {
    if (isObjectForm(args)) {
      throw new FaijsError("E_ARGS_FORM",
        `[faijs/args] ${spec.name}: E_ARGS_FORM: object form requires params specification`,
        { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
    }
    return { args, isObjectForm: false }
  }

  if (isObjectForm(args)) {
    const normalized = normalizeObjectForm(
      args[0] as Record<string, unknown>,
      spec.params,
      spec.name,
    )
    validateSlotTypes(normalized, spec)
    return { args: normalized, isObjectForm: true }
  }

  validateSlotTypes(args, spec)
  return { args, isObjectForm: false }
}

// ─────────────────────────────────────────────────────────────────────────────
// 反方向：位置形态 → 对象形态（faijs 特有 dual op，impl 原生对象形态）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 位置形态声明（D11 反方向，§4.2「归一方向 = 位置→对象」）。
 *
 * faijs 特有 dual op 的 impl 是对象形态原生（`box(width, depth, height)` 经
 * 装箱为 `{ width, depth, height, ... }`，`translate(shape, { offset })`），brepjs 生态
 * 的位置形态（`box(10, 20, 30, { segments: 8 })` / `translate(shape, 1, 0, 0)`）
 * 需先归一成对象形态。
 * 声明式而非 if 分支：op 作者只列「哪个键吃几个位置参数」，判别与装箱由
 * {@link positionalToObject} 统一完成。
 *
 * 与语句层的 `StatementSummary.positional`（位置实参**值**）以及投影侧的
 * `ArgSpec.params`（对象→位置**参数名表**）是三个不同概念：`SlotMap` 是
 * 位置槽→对象键的**装箱声明**（位置→对象，D11 反方向；§9 命名区分）。
 */
export interface SlotMap {
  /**
   * 对象形态键名，按位置顺序（只描述 Shape 之后的**非几何**形参）。
   * 例：`box(10, 20, 30)` → `keys: ['size']`；`cylinder(5, 40)` →
   * `keys: ['radius', 'height']`。
   */
  keys: string[]
  /**
   * 哪些键是 vec3 槽位（吃掉最多 3 个连续位置参数）。
   * 1 个 → 标量（number 或数组原样）；2~3 个 → `[x, y(, z)]` 数组。
   * 例：`box(10)` → `{ size: 10 }`；`box(10, 20, 30)` → `{ size: [10, 20, 30] }`。
   */
  vec3Keys?: string[]
  /**
   * 前置 Shape 形参个数（原样透传，不参与装箱），缺省 0。
   * 例：`translate(shape, 1, 0, 0)` → `shapeArity: 1`。
   */
  shapeArity?: number
  /**
   * 可选：尾随位置实参的裸数组兜底键（仅运行时兼容，不进 JSDoc/类型/手册）。
   * 消费完 `keys` 个位置槽后若恰好剩余一个数组，就搬进该选项键（如 `pnt`），
   * 由 op 的 `resolvePnt` 校验长度与有限数并报 `E_INVALID_PNT`。
   */
  trailingVec3Key?: string
  /**
   * 可选：标准调用签名（仅用于参数形态错误文案，方便作者直接照抄修正）。
   */
  usage?: string
}

/** 判定值是否是可作为对象形态形参的 plain object（与 {@link isObjectForm} 同判别式）。 */
function isPlainObjectValue(v: unknown): boolean {
  if (v === null || typeof v !== 'object') return false
  if (Array.isArray(v)) return false
  if (isShape(v)) return false
  if (isHandleLike(v)) return false
  return Object.getPrototypeOf(v) === Object.prototype
}

/**
 * 位置形态 → 对象形态归一（faijs 特有 dual op 的 D11 反方向）。
 *
 * 触发条件：声明了 slotMap 且对象槽位（第 `shapeArity` 个实参）不是
 * plain object。已是对象形态或实参不足时原样返回（交由 op 自身的断言报错）。
 *
 * @param args - 调用参数数组
 * @param form - slotMap 声明（位置槽→对象键装箱表）
 * @param name - op 名（错误信息用）
 * @returns 归一后的参数数组（前置 Shape 原样 + 末尾一个对象形态参数）
 * @throws E_ARGS_FORM 位置参数个数与声明的槽位不匹配时
 */
export function positionalToObject(args: unknown[], form: SlotMap, name: string): unknown[] {
  const shapeArity = form.shapeArity ?? 0
  if (args.length <= shapeArity) return args // 无位置形参可装箱 → 原样（op 断言报错）
  if (isPlainObjectValue(args[shapeArity])) return args // 已是对象形态

  const rest = args.slice(shapeArity)
  const obj: Record<string, unknown> = {}
  let i = 0
  for (const key of form.keys) {
    if (i >= rest.length) break
    // §6.2 尾参 options：当前实参是 plain object（候选尾参 options）→ 停止装箱
    // 交给下方 options 合并，不让任何槽位把它吞进拓扑参数
    // （`box(20,{segments:8})` / `cylinder(5,40,{pnt:[0,0,10]})`）。
    if (isPlainObjectValue(rest[i])) break
    if (form.vec3Keys?.includes(key)) {
      // vec3 槽位：吃掉最多 3 个连续实参（1 个 → 标量，2~3 个 → 数组）。
      // 若剩余序列最末是 plain object（候选尾参 options），先为它留位，不让
      // 跨槽 vec3 把 options 吞进拓扑参数（`box(10,20,30,{segments:8})`）。
      const avail = rest.length - i
      const reserveOptions = avail > 1 && isPlainObjectValue(rest[rest.length - 1]) ? 1 : 0
      const take = Math.min(3, avail - reserveOptions)
      const chunk = rest.slice(i, i + take)
      obj[key] = take === 1 ? chunk[0] : chunk
      i += take
      continue
    }
    obj[key] = rest[i]
    i += 1
  }
  // 运行时兼容兜底：尾随裸数组（如 `box(10, 20, 30, [1, 2, 3])`）归一为选项键
  // `trailingVec3Key`（`pnt`）；不写进 JSDoc/类型/手册。非法长度/非有限数交给
  // op 的 resolvePnt 统一报 E_INVALID_PNT。
  if (
    i < rest.length &&
    form.trailingVec3Key !== undefined &&
    rest.length - i === 1 &&
    Array.isArray(rest[i])
  ) {
    obj[form.trailingVec3Key] = rest[i]
    i += 1
  }
  // D11 尾参 options 合并（§6.2）：位置槽装箱后，若剩余实参恰好 1 个且为
  // plain object → 作为 options 并入 args。让 `box(10,20,30,{segments:8})`、
  // `sphere(5,{pnt,segments})`、`cylinder(5,40,{pnt})` 在脚本面可用。
  if (i < rest.length) {
    if (rest.length - i === 1 && isPlainObjectValue(rest[i])) {
      const opts = rest[i] as Record<string, unknown>
      const dup = Object.keys(opts).filter((k) => form.keys.includes(k) || k in obj)
      if (dup.length > 0) {
        throw new ArgsError(
          'E_ARGS_FORM',
          `[faijs/args] ${name}: E_ARGS_FORM: option key(s) ${dup.join(', ')} ` +
          `conflict with positional slot(s) (${form.keys.join(', ')}) — give each value once: ` +
          `use either the positional arguments or the trailing options object, not both`,
        )
      }
      Object.assign(obj, opts)
      return [...args.slice(0, shapeArity), obj]
    }
    const signature = form.usage ? ` Standard signature: ${form.usage}` : ''
    throw new ArgsError(
      'E_ARGS_FORM',
      `[faijs/args] ${name}: E_ARGS_FORM: expected ${form.keys.join(', ')} ` +
        `(${form.keys.length} positional slot(s)); got ${rest.length} value(s): ` +
        rest.map((a) => (typeof a === 'object' ? '[object]' : String(a))).join(', ') +
        `.${signature}`,
    )
  }
  return [...args.slice(0, shapeArity), obj]
}
