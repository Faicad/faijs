/**
 * `@faicad/faijs/step` — STEP text parsing and buffer-level geometry comparison.
 *
 * Two layers live here:
 * - P (pure data): P21 text parsing and geometry extraction — no kernel, usable
 *   in any JS realm.
 * - K (kernel-dependent, environment-agnostic): `compareStepBuffers` needs an
 *   initialized OCCT kernel but takes bytes only, so browser workers and Node
 *   share one implementation. Node path handling stays in `@faicad/faijs/node`.
 */

export type {
  CompareOptions,
  MetricResult,
  StepCompareResult,
  StepSource,
  TopologyStats,
} from './step-compare'
export { compareStepBuffers, E_OCCT_NOT_INITIALIZED } from './step-compare'
export { formatCompareReport } from './step-compare-report'
