/**
 * api assert — per-op 参数自校验助手（Phase 2.2）
 *
 *
 * 阶段 4 起（args-schema/SCHEMAS 已删除），参数校验全部由本模块的 assert 助手
 * 承担（各 api 函数在 dispatchPath 之前调用）；非法即抛带稳定 `E_` 码的
 * {@link FaijsError}（不静默、不抛裸 Error）。
 *
 * @module
 */

import { faijsError } from './faijs-error'

/**
 * Assert that a parameter is a finite number, narrowing the type to `number`.
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 * @returns asserts that `value` is a number.
 */
export function assertNumber(value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw faijsError(
      'E_ARG_NOT_FINITE_NUMBER',
      `${name} must be a finite number, got ${JSON.stringify(value)}`,
      { hint: `pass a finite number for ${name} (not NaN, Infinity, or a string)` },
    )
  }
}

/**
 * Assert that a parameter is a number greater than zero.
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 */
export function assertPositiveNumber(value: unknown, name: string): void {
  assertNumber(value, name)
  if (value <= 0) {
    throw faijsError('E_ARG_NOT_POSITIVE', `${name} must be > 0, got ${value}`, {
      hint: `pass a positive number for ${name}`,
    })
  }
}

/**
 * Assert that a parameter is a finite, non-zero number.
 * Negative values are accepted (e.g. negative depth = reverse extrusion).
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 */
export function assertNonZeroNumber(value: unknown, name: string): void {
  assertNumber(value, name)
  if (value === 0) {
    throw faijsError('E_ARG_ZERO_NOT_ALLOWED', `${name} must be non-zero, got ${value}`, {
      hint: `pass a non-zero finite number for ${name}`,
    })
  }
}

/**
 * Assert that a parameter is a number greater than or equal to zero.
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 */
export function assertNonNegativeNumber(value: unknown, name: string): void {
  assertNumber(value, name)
  if (value < 0) {
    throw faijsError('E_ARG_NEGATIVE_NOT_ALLOWED', `${name} must be >= 0, got ${value}`, {
      hint: `pass a non-negative number for ${name}`,
    })
  }
}

/**
 * Assert that a parameter is a vec3 `[x, y, z]` of finite numbers.
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 */
export function assertVec3(value: unknown, name: string): void {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    value.some((n) => typeof n !== 'number' || !Number.isFinite(n))
  ) {
    throw faijsError('E_ARG_NOT_VEC3', `${name} must be a vec3 [x, y, z], got ${JSON.stringify(value)}`, {
      hint: `pass three finite numbers as [x, y, z] for ${name}`,
    })
  }
}

/**
 * Assert that a parameter is a non-zero vec3 (a zero vector would degenerate
 * operations such as split/faceNormal, so it is rejected).
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 */
export function assertNonZeroVec3(value: unknown, name: string): void {
  assertVec3(value, name)
  const v = value as [number, number, number]
  if (v[0] === 0 && v[1] === 0 && v[2] === 0) {
    throw faijsError('E_ARG_ZERO_VEC3', `${name} must be a non-zero vec3, got ${JSON.stringify(value)}`, {
      hint: `pass a direction vector with at least one non-zero component for ${name}`,
    })
  }
}

/**
 * Assert that a parameter is either a positive number or a vec3.
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 */
export function assertNumberOrVec3(value: unknown, name: string): void {
  if (typeof value === 'number') {
    assertPositiveNumber(value, name)
    return
  }
  assertVec3(value, name)
}

/**
 * Assert that a parameter is a string.
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 * @returns asserts that `value` is a string.
 */
export function assertString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') {
    throw faijsError('E_ARG_NOT_STRING', `${name} must be a string, got ${JSON.stringify(value)}`, {
      hint: `pass a string for ${name}`,
    })
  }
}

/**
 * Assert that a parameter is an array.
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 * @returns asserts that `value` is an array.
 */
export function assertArray(value: unknown, name: string): asserts value is unknown[] {
  if (!Array.isArray(value)) {
    throw faijsError('E_ARG_NOT_ARRAY', `${name} must be an array, got ${JSON.stringify(value)}`, {
      hint: `pass an array for ${name}`,
    })
  }
}

/**
 * Assert that a parameter is a non-null plain object (not an array).
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 * @returns asserts that `value` is a plain object.
 */
export function assertObject(value: unknown, name: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw faijsError('E_ARG_NOT_OBJECT', `${name} must be an object, got ${JSON.stringify(value)}`, {
      hint: `pass an object for ${name}`,
    })
  }
}

/**
 * Assert that a parameter is one of the given allowed values (skipped when
 * `value` is absent).
 * @param value - the value to check.
 * @param name - the parameter name used in the thrown error message.
 * @param allowed - the list of permitted string values.
 */
export function assertOneOf(value: unknown, name: string, allowed: readonly string[]): void {
  if (value !== undefined && value !== null && !allowed.includes(value as string)) {
    throw faijsError(
      'E_ARG_NOT_ONE_OF',
      `${name} must be one of ${allowed.join(' | ')}, got ${JSON.stringify(value)}`,
      { hint: `choose one of ${allowed.join(', ')} for ${name}` },
    )
  }
}

/**
 * 位置参数被写成了「具名选项对象」时的守卫（方案 2026-12-14 F4）。
 *
 * 典型误用：`cad.circularPattern(pin, { count: 10, angleStep: 36 })` —— 选项对象落进了
 * `axis` 槽，`count` 自然 `undefined`，于是报 `count must be a positive integer, got undefined`：
 * 既没说"这是位置参数"，也没给签名，调用方只能去翻文档（实测踩过）。
 *
 * 判据保守，只拦**明显**的形态误用：值是普通对象（非数组、非 Shape 句柄、非 null），
 * 且它的键里出现了本 op 的其它参数名。命中就抛 `E_ARGS_POSITIONAL` 并把规范签名
 * 与一行正确写法直接放进 message —— 报错即文档。
 *
 * @param op op 名（错误前缀与 `[faijs/args]` 段落）。
 * @param slotName 该槽位的形参名（如 `axis`）。
 * @param slotIndex 该槽位在参数表里的序号（1-based，写进提示便于对号）。
 * @param value 收到的实参值。
 * @param optionKeys 本 op 的**参数名全集**（出现任意一个即判为选项对象）。
 * @param signature 规范签名文本。
 * @param example 一行正确写法。
 */
export function assertSlotIsNotOptionsObject(
  op: string,
  slotName: string,
  slotIndex: number,
  value: unknown,
  optionKeys: readonly string[],
  signature: string,
  example: string,
): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return
  const keys = Object.keys(value as Record<string, unknown>)
  // 只认"看起来像本 op 的选项"：键集与本 op 参数名有交集，且不是 Shape 句柄。
  const looksLikeOptions = keys.length > 0 && keys.some((k) => optionKeys.includes(k))
  if (!looksLikeOptions) return
  throw faijsError(
    'E_ARGS_POSITIONAL',
    `[faijs/args] ${op}: 第 ${slotIndex} 个参数是 \`${slotName}\`，` +
    `收到的却是选项对象 {${keys.join(', ')}}。\n` +
    `规范签名：${signature}\n` +
    `正确写法：${example}`,
    { op, hint: `pass positional arguments in order (${signature}); example: ${example}` },
  )
}
