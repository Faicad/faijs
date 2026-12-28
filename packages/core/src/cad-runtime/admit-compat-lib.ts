/**
 * admit-compat-lib — registerLib's admission-stage enhancement (B4 fix).
 *
 * Hard ordering constraint: assertLibConforms runs BEFORE wrapping — DUAL_OP_META
 * hangs on the function object with enumerable:false (define-op.ts) and
 * assertLibConforms iterates values via Object.values to judge metadata; a
 * wrap-first admission would let bare functions silently skip the whole strict
 * validation pass (verified in practice, R8).
 *
 * Multi-output annotation: the only contract name is `fn.outputs` (the
 * `outputs` defineOp option); the legacy name is deleted repo-wide.
 * Engine annotation: `fn.kernel` (`'common' | 'occt' | 'smlib'`). A bare function's
 * effective kernel is `fn.kernel ?? libPlatform 推导 ?? 'common'` — resolved
 * HERE, once, so the dispatch layer keeps reading only op metadata. `libPlatform`
 * comes from the library-level `faijs.lib.platform` declaration (see `lib-decl.ts`):
 * a library whose platform is `['occt']` needs no per-function `fn.kernel`.
 *
 * Naming (2026-09-23): library authors no longer declare face naming
 * (`faijs.naming` / `fn.naming` / `namingFor` removed). A library is a black-box
 * part producer — its functions output parts, not single-op geometry, so no
 * per-function or per-library naming declaration can carry information.
 * Every bare
 * function is admitted with the fixed default `unmodeled` provenance: its
 * faces carry no stable identity and face references degrade to geometric
 * matching. Op-level naming (defineOp's `DUAL_OP_META.naming` / roleTable)
 * remains the only place where face naming is declared.
 *
 * @module
 */

import { assertLibConforms, DUAL_OP_META } from '../define-op'
import { compatOp } from '../api/internal/compat-op'
import { resolveFunctionKernel, type LibKernel } from './lib-decl'
import type { BrepEngineId } from '../brep/engine/types'
import type { Provenance } from '../topology/naming/part-lineage'

type OutputsCarrier = { outputs?: string[] }
type KernelCarrier = { kernel?: LibKernel }

/**
 * Default provenance for every bare library function (2026-09-23).
 *
 * Library functions are black-box part producers: no per-function or
 * per-library naming declaration exists (see file header). Faces of library
 * output get no stable identity — face references degrade to geometric
 * matching. The `default:` reason prefix distinguishes this implicit category
 * from a library author's explicit unmodeled accounting.
 */
const BARE_LIFT_DEFAULT_NAMING: Provenance = {
  kind: 'unmodeled',
  reason: 'default: bare library function lift — library parts have no op-level face naming',
}

/**
 * Establish an admission-stage wrapper namespace for registerLib.
 *
 * Non-functions (contractVersion / resource objects) and native dual-ops
 * (already carrying DUAL_OP_META) pass through just as they are; any bare
 * function is lifted through compatOp so it cannot silently bypass the
 * statement-level boundary contract (B4).
 *
 * Every bare function is admitted with `BARE_LIFT_DEFAULT_NAMING`
 * (unmodeled); no naming declaration is read or required (2026-09-23).
 *
 * @param ns the library namespace object being registered.
 * @param libPlatform the library-level positioning constraint (`faijs.lib.platform`).
 *   A function's own `fn.kernel` wins over it; both absent = `'common'`.
 * @returns the admitted namespace (bare functions replaced by compatOp facades).
 */
export function admitCompatLib(
  ns: Record<string, unknown>,
  libPlatform?: readonly BrepEngineId[],
): Record<string, unknown> {
  assertLibConforms(ns)
  const out: Record<string, unknown> = {}
  for (const [name, v] of Object.entries(ns)) {
    if (typeof v !== 'function') { out[name] = v; continue }
    if ((v as unknown as Record<string, unknown>)[DUAL_OP_META]) { out[name] = v; continue }
    if ((v as { engines?: unknown }).engines !== undefined) {
      throw new Error(
        `[faijs] lib function '${name}' declares removed 'engines' field; use kernel: 'common' | 'occt' | 'smlib' instead`,
      )
    }
    out[name] = compatOp(v as (...a: unknown[]) => unknown, {
      name,
      outputs: (v as OutputsCarrier).outputs, // only fn.outputs; no other annotation name is recognized (§3.6)
      // 有效内核 = fn.kernel ?? libPlatform 推导 ?? 'common'（在此一次解析完，分派侧只读元数据）
      kernel: resolveFunctionKernel((v as KernelCarrier).kernel, libPlatform),
      naming: BARE_LIFT_DEFAULT_NAMING,
    })
  }
  return out
}
