/**
 * engine-namespaces — static `occt` / `smlib` script namespaces.
 *
 * @platform occt
 * @platform smlib
 *
 * Each namespace exposes ONLY the engine-unique methods from the generated
 * tables (`engine-namespaces.generated.ts`), plus (on `occt`) three OCCT-only
 * FreeCAD ordinal query functions (`edgeN` / `faceN` / `vertexN`) that take and
 * return faijs `Shape` values directly. Common modelling capabilities are
 * deliberately absent: callers must use `cad.<op>` so that scripts stay
 * portable and the kernel tag stays explicit.
 *
 * Native method shape arguments are converted to native handles on entry (via `brepOf`) and
 * shape-like return values are wrapped back through `fromHandle` (which adopts
 * the handle into the faijs topology/slot system). Lifecycle methods
 * (`release`/`scope`/`checkpoint`/...) are never exposed — faijs owns handle
 * lifetimes.
 */

import { getActiveBrepEngineId } from '../brep/engine/registry'
import { fromHandle } from '../brep/handle-bridge'
import { brepOf, isShape } from '../shape'
import { getKernel } from '../occt-kernel/occtKernel'
import { getSmlibRawKernel } from '../smlib-kernel/smlibKernel'
import {
  OCCT_NAMESPACE_METHODS,
  SMLIB_NAMESPACE_METHODS,
  ENGINE_SHARED_METHODS,
  type EngineMethodSpec,
} from './engine-namespaces.generated'
import { FaijsError, faijsError } from './faijs-error'
import type { Shape } from '../shape/types'
import { edgeN, faceN, vertexN } from './subshape'

const SHARED_METHODS = new Set(ENGINE_SHARED_METHODS)

function requireEngine(expected: 'occt' | 'smlib', ns: string, method: string): void {
  const active = getActiveBrepEngineId()
  // brep_mock is a test double: it does not represent a real platform.
  if (active === expected || active === 'brep_mock' || active === null) return
  throw new FaijsError(
    'E_ENGINE_MISMATCH',
    `E_ENGINE_MISMATCH: ${ns}.${method} requires the ${expected} kernel (current=${active ?? '<none>'}). ` +
      `Use cad.<op> for portable modelling instead.`,
    { hint: '该调用要求指定内核：改用当前引擎支持的方式，或切到对应引擎运行（跨引擎通用 op 用 cad.*）。' },
  )
}

function toNative(v: unknown, ns: string, method: string): unknown {
  if (isShape(v)) {
    const handle = brepOf(v)
    if (handle === undefined) {
      throw faijsError('E_ENGINE_NO_HANDLE', `${ns}.${method} received a Shape without a BREP handle (mesh-only shape)`, { hint: '该引擎命名空间接口只接受带 BREP 句柄的形状：请传入 BREP 实体，不要传纯网格形状。' })
    }
    return handle
  }
  if (Array.isArray(v)) return v.map((item) => toNative(item, ns, method))
  return v
}

function wrapProduct(v: unknown, spec: EngineMethodSpec): unknown {
  if (spec.returns === 'shape') {
    if (v === null || v === undefined) return v
    return fromHandle(v)
  }
  if (spec.returns === 'shape[]') {
    if (!Array.isArray(v)) return v
    return v.map((item) => fromHandle(item))
  }
  return v
}

const OCCT_SHAPE_QUERY_METHOD_NAMES = ['edgeN', 'faceN', 'vertexN'] as const

function buildNamespace(
  engine: 'occt' | 'smlib',
  specs: readonly EngineMethodSpec[],
  getKernelImpl: () => unknown,
  localMethods?: Record<string, (...args: unknown[]) => unknown>,
): Record<string, unknown> {
  const ns: Record<string, unknown> = {}
  for (const spec of specs) {
    const entry = (spec.name === '[Symbol.dispose]' ? undefined : spec)
    if (!entry) continue
    ns[spec.name] = (...rawArgs: unknown[]): unknown => {
      requireEngine(engine, engine, spec.name)
      const kernel = getKernelImpl() as Record<string, (...a: unknown[]) => unknown>
      const fn = kernel[spec.name]
      if (typeof fn !== 'function') {
        throw faijsError('E_ENGINE_NO_METHOD', `${engine}.${spec.name} is not available on the active kernel`, { hint: '当前内核没有这个底层方法：请确认选用的 BREP 引擎支持该能力，或换用 occt 引擎。' })
      }
      const args = rawArgs.map((a) => toNative(a, engine, spec.name))
      const result = fn.apply(kernel, args)
      return wrapProduct(result, spec)
    }
  }
  if (localMethods) Object.assign(ns, localMethods)
  // Anti-abuse gate: a portable capability reached through the engine namespace
  // must say "use cad" instead of failing as an unhelpful "not a function".
  return new Proxy(ns, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && !Reflect.has(target, prop) && SHARED_METHODS.has(prop)) {
        throw new FaijsError("E_USE_CAD_OP",
          `E_USE_CAD_OP: ${engine}.${prop} is a portable capability available on every engine — ` +
            `call cad.${prop} (or the matching cad op) instead of ${engine}.${prop}.`,
        { hint: '该能力是跨引擎通用能力：改用 cad.* 可移植 op，而不是引擎专属命名空间。' })
      }
      return Reflect.get(target, prop, receiver)
    },
  })
}

/**
 * Build the `occt` namespace (OCCT-unique native methods plus OCCT-only `Shape` ordinal queries).
 *
 * @returns a namespace object whose keys are the OCCT-unique method names and ordinal query names.
 */
export function createOcctNamespace(): Record<string, unknown> {
  const fns: Record<(typeof OCCT_SHAPE_QUERY_METHOD_NAMES)[number], (shape: Shape, n: number) => unknown> = {
    edgeN,
    faceN,
    vertexN,
  }
  const localMethods: Record<string, (...args: unknown[]) => unknown> = {}
  for (const name of OCCT_SHAPE_QUERY_METHOD_NAMES) {
    localMethods[name] = (a, b) => {
      requireEngine('occt', 'occt', name)
      return fns[name](a as Shape, b as number)
    }
  }
  return buildNamespace('occt', OCCT_NAMESPACE_METHODS, getKernel, localMethods)
}

/**
 * Build the `smlib` namespace (smlib-unique methods only).
 *
 * @returns a namespace object whose keys are exactly the smlib-unique method names.
 */
export function createSmlibNamespace(): Record<string, unknown> {
  return buildNamespace('smlib', SMLIB_NAMESPACE_METHODS, getSmlibRawKernel)
}

/** Method names exposed by the `occt` namespace (for docs / tests). */
export const OCCT_NAMESPACE_METHOD_NAMES: readonly string[] = Object.freeze([
  ...OCCT_NAMESPACE_METHODS.map((m) => m.name),
  ...OCCT_SHAPE_QUERY_METHOD_NAMES,
])

/** Method names exposed by the `smlib` namespace (for docs / tests). */
export const SMLIB_NAMESPACE_METHOD_NAMES: readonly string[] = Object.freeze(
  SMLIB_NAMESPACE_METHODS.map((m) => m.name),
)