/**
 * engine-check — static per-statement engine compatibility preflight.
 *
 * Consumes the statement call list extracted by `CadRuntime.check` and tags
 * each call against the authoritative cad kernel map or the engine-unique
 * `occt` / `smlib` namespace tables:
 *
 * - `ok`          — supported on the target engine
 * - `partial`     — op is marked `partial` (smlib may or may not handle the
 *                   concrete arguments; actual execution decides)
 * - `unsupported` — requires another engine
 * - `unknown`     — not found in the static tables (e.g. dynamic/member shape)
 */

import { cadKernelOf, type CadKernelTag } from '../api/cad-kernel-map'
import {
  OCCT_NAMESPACE_METHOD_NAMES,
  SMLIB_NAMESPACE_METHOD_NAMES,
} from '../api/engine-namespaces'

/** Per-statement compatibility status of one call on the target engine. */
export type EngineCompatStatus = 'ok' | 'partial' | 'unsupported' | 'unknown'

/** Aggregate preflight verdict for a whole script. */
export type EngineCheckVerdict = 'blocked' | 'partial' | 'unknown' | 'ok'

/** Minimal shape of a statement call consumed by the preflight. */
export interface EngineCallLike {
  callee: string
  namespace?: string
  packageName?: string
  local?: boolean
  receiver?: string
  line?: number
}

/** Per-statement preflight row (kernel tag, status and human reason). */
export interface EngineStatementReport {
  line?: number
  callee: string
  namespace?: string
  kernel?: CadKernelTag
  status: EngineCompatStatus
  reason?: string
}

/** Result of `runtime.check(code, { engine })`. */
export interface EngineCheckReport {
  engine: string
  verdict: EngineCheckVerdict
  statements: EngineStatementReport[]
  summary: Record<EngineCompatStatus, number>
}

const OCCT_METHODS = new Set(OCCT_NAMESPACE_METHOD_NAMES)
const SMLIB_METHODS = new Set(SMLIB_NAMESPACE_METHOD_NAMES)

/**
 * Analyze statement calls against a target engine.
 *
 * @param calls - statement calls extracted by the metadata extractor.
 * @param engine - target BREP engine id.
 * @returns per-statement statuses and an aggregate verdict.
 */
export function analyzeEngineCompatibility(
  calls: readonly EngineCallLike[],
  engine: string,
): EngineCheckReport {
  const statements: EngineStatementReport[] = []
  const summary: Record<EngineCompatStatus, number> = { ok: 0, partial: 0, unsupported: 0, unknown: 0 }

  for (const call of calls) {
    // Member methods and script-local functions are not engine-namespace calls.
    // Third-party library imports are outside the cad kernel map and skipped.
    if (call.local === true || call.receiver !== undefined) continue
    const ns = call.namespace
    const isEngineNs = ns === 'occt' || ns === 'smlib'
    if (!isEngineNs && call.packageName !== undefined) continue
    const report: EngineStatementReport = {
      ...(call.line !== undefined ? { line: call.line } : {}),
      callee: call.callee,
      ...(ns !== undefined ? { namespace: ns } : {}),
      status: 'ok',
    }

    if (ns === 'occt') {
      report.kernel = 'occt'
      if (!OCCT_METHODS.has(call.callee)) {
        report.status = 'unknown'
        report.reason = `occt.${call.callee} is not an exposed unique OCCT method`
      } else if (engine === 'occt' || engine === 'brep_mock') {
        report.status = 'ok'
      } else {
        report.status = 'unsupported'
        report.reason = `occt.${call.callee} requires the occt kernel (target=${engine})`
      }
    } else if (ns === 'smlib') {
      report.kernel = 'smlib'
      if (!SMLIB_METHODS.has(call.callee)) {
        report.status = 'unknown'
        report.reason = `smlib.${call.callee} is not an exposed unique smlib method`
      } else if (engine === 'smlib' || engine === 'brep_mock') {
        report.status = 'ok'
      } else {
        report.status = 'unsupported'
        report.reason = `smlib.${call.callee} requires the smlib kernel (target=${engine})`
      }
    } else if (ns === undefined || ns === 'cad') {
      const entry = cadKernelOf(call.callee)
      if (!entry) {
        report.status = 'unknown'
        report.reason = `cad.${call.callee} is not in the cad kernel map`
      } else {
        report.kernel = entry.kernel
        if (entry.kernel === 'common') {
          if (entry.partial === true && engine === 'smlib') {
            report.status = 'partial'
            report.reason = `cad.${call.callee} is only partially supported on smlib — run it to verify`
          } else {
            report.status = 'ok'
          }
        } else if (entry.kernel === engine || engine === 'brep_mock') {
          report.status = 'ok'
        } else {
          report.status = 'unsupported'
          report.reason = `cad.${call.callee} requires the ${entry.kernel} kernel (target=${engine})`
        }
      }
    } else {
      // Third-party library call: not covered by the cad kernel map.
      report.status = 'unknown'
      report.reason = 'third-party library call is outside the cad static kernel map'
    }

    summary[report.status] += 1
    statements.push(report)
  }

  const verdict: EngineCheckVerdict =
    summary.unsupported > 0 ? 'blocked'
      : summary.unknown > 0 ? 'unknown'
        : summary.partial > 0 ? 'partial'
          : 'ok'

  return { engine, verdict, statements, summary }
}