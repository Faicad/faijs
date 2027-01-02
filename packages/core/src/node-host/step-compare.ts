/**
 * Backward-compatible entry for the in-core STEP comparison.
 *
 * The algorithm lives in `../step/step-compare.ts` (buffer level, environment
 * agnostic); the Node path/CLI adapter lives in `./step-compare-files.ts`.
 * This module only re-exports both, so existing imports of
 * `./node-host/step-compare` and `@faicad/faijs/node` keep working unchanged.
 */

export { compareStepBuffers, E_OCCT_NOT_INITIALIZED } from '../step/step-compare'
export type {
  CompareOptions,
  MetricResult,
  StepCompareResult,
  StepSource,
  TopologyStats,
  SolidPairDetail,
  FirstSolidDifference,
  ResidualStepSide,
  ResidualStepsReport,
  TopologyShapeMatchResult,
  TopologyStructureFingerprint,
} from '../step/step-compare'
export { formatCompareReport } from '../step/step-compare-report'
export { compareStepFiles, printCompareReport } from './step-compare-files'
