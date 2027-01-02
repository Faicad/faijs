/**
 * STEP geometry equivalence comparison on raw buffers (environment-agnostic).
 *
 * @platform occt
 *
 * Compares two STEP payloads across five dimensions:
 * 1. Bounding box
 * 2. Volume
 * 3. Center of mass
 * 4. Topology statistics (face/edge/vertex/solid counts)
 * 5. Boolean difference (A-B and B-A volumes)
 *
 * Usage (browser worker or Node, as long as the OCCT kernel is initialized):
 *   const result = await compareStepBuffers({ data: bytesA }, { data: bytesB })
 *
 * This module takes bytes, never paths, and never touches `node:*`; the Node
 * file adapter lives in `../node-host/step-compare-files.ts`. Handles stay in
 * the calling realm: `ShapeHandle`s cannot be structured-cloned across threads,
 * so a browser host must run the comparison inside the worker that owns the
 * kernel.
 *
 * 实现从 @faicad/cq-compat-compare 迁入（2026-12-13）。core 是唯一实现；
 * `@faicad/cq-compat-compare` 只做向后兼容的薄转发，禁止在此之外再复制算法。
 */

import { initOcctWasm } from '../occt-kernel/occtKernel'
import type { OcctKernel, ShapeHandle } from '../occt-kernel/occtKernel'
import type { BrepBoundingBox, BrepVec3 } from '../brep/engine/types'
import { inspectTolerances, type ToleranceReport } from '../measurement/tolerance-report'
import { faijsError } from '../api/faijs-error'
import { topologyGraphFromHandle } from '../api/topology-graph/index'
import { compareTopologyShapeGraphs } from './topology-shape-match'
import type { TopologyShapeMatchResult } from './topology-shape-match'
import pkg from '../../package.json' with { type: 'json' }

export type { TopologyShapeMatchResult, TopologyStructureFingerprint } from './topology-shape-match'

type BboxPrecision = 'precise' | 'loose'


/** Solid pairing strategy (I-06). */
export type PairingStrategy = 'fingerprint' | 'com' | 'index'

/** Tolerance options for comparison. */
export interface CompareOptions {
  /** Absolute tolerance for bbox / center-of-mass coordinates (mm). Default 1e-4. */
  linearTolerance?: number
  /** Relative tolerance for volume comparison (0.001 = 0.1%). Default 1e-4. */
  volumeRelativeTolerance?: number
  /** Absolute tolerance for boolean difference volume (mm³). Default 1e-3. */
  booleanVolumeTolerance?: number
  /**
   * Multi-solid boolean strategy. Default 'paired': match solids 1:1 by COM and
   * cut each pair (avoids OCCT compound-cut pathologies on overlapping assemblies).
   * 'whole' restores the legacy whole-compound cut; 'auto' uses whole-first with fallback.
   */
  booleanMode?: 'paired' | 'whole' | 'auto'
  /**
   * Multi-solid pairing strategy. Default 'fingerprint': global minimum-cost
   * matching over normalized geometry fingerprints (COM distance, volume,
   * surface area, sorted bbox dims, face-type histogram, face count).
   * 'com' preserves the legacy nearest-COM greedy pairing; 'index' pairs by
   * array position.
   */
  pairingStrategy?: PairingStrategy
  /** Include per-solid details in the report (default true for multi-solid). */
  solidDetails?: boolean
  /**
   * Capture residual boolean solids as STEP text in `residualSteps`
   * (`A-minus-B.step` / `B-minus-A.step` payloads). Default false. The buffer
   * layer never writes files; the Node adapter (`compareStepFiles`) writes the
   * text to `residualStepDir` when both options are supplied.
   */
  residualStep?: boolean
  /**
   * Node adapter only: directory where `A-minus-B.step` / `B-minus-A.step`
   * residual STEP files are written when the corresponding residual is
   * non-empty. Implies `residualStep: true` in `compareStepFiles`.
   */
  residualStepDir?: string
  /**
   * Whether to require topology counts to match exactly. Default false.
   *
   * Default is NON-strict, aligned with `faijs-cli compare` (2026-12-13 review):
   * a rebuilt file legitimately splits faces differently, so whether two parts
   * are the same is decided by boolean difference / volume / center of mass /
   * bbox, not face splitting. Pass `true` (CLI: `--strict-topology`) when the
   * caller really needs identical face/edge/vertex/solid counts.
   */
  strictTopology?: boolean
  /**
   * Bounding-box precision mode. Default `'precise'`: exact BRepBndLib extents
   * (`getBoundingBox(shape, { precise: true, useTriangulation: false })`).
   * `'loose'` uses the fast conservative `BRepBndLib::Add` box
   * (`getBoundingBox(shape, { precise: false, useTriangulation: false })`) — faster on
   * large unmeshed high-degree B-spline models, at the cost of a larger box.
   */
  bboxPrecision?: 'precise' | 'loose'
  /**
   * Honest topology-structure fingerprint check. Default `'off'`.
   * `'report'` computes `result.topologyShape` without changing `equivalent` or
   * `failedChecks`; `'gate'` additionally fails the comparison (`failedChecks`
   * contains `'topologyShape'`) when `topologyShape.match === false`.
   *
   * `match === true` is a strong necessary-condition filter for topology
   * isomorphism (1-WL color multisets on the face-edge incidence graph), NOT a
   * mathematical proof of graph isomorphism; `match === false` does prove the
   * structures differ.
   */
  topologyShapeMatch?: 'off' | 'report' | 'gate'
  /**
   * P7/D3: pose comparison mode. Default 'bitwise' (exact placement match).
   * 'canonical-pose' = the two files are two LEGAL solutions of an
   * underdetermined constraint set (solver DOF diagnostic said dof > 0): the
   * placement difference along the free twist is not a defect. B is pre-aligned
   * to A by scanning the twist about `canonicalFreeAxis` (through B's COM) to
   * the minimal-difference angle before the rotation-sensitive metrics (bbox,
   * boolean diff); invariants (topology / volume / COM) stay bitwise — they are
   * unchanged by that rotation anyway.
   */
  poseMode?: 'bitwise' | 'canonical-pose'
  /**
   * Free twist axis (world direction, any nonzero length — normalized
   * internally). Required when poseMode is 'canonical-pose'; ignored otherwise.
   * Feed the solver's underdetermined free direction here.
   */
  canonicalFreeAxis?: BrepVec3
  /**
   * P7/D4: a point ON the free twist axis (world coords). The canonical scan
   * rotates B about the axis through this point. Default: B's center of mass.
   * For assemblies the free twist acts per-member around its own constraint
   * anchor — a compound-COM pivot moves the members when it is not on the
   * twist axis and the scan cannot converge (residual = the twist offset left
   * behind). Pass the anchor point of the constrained member here.
   */
  canonicalPivot?: BrepVec3
  /**
   * P8: underdetermined free TRANSLATION direction (unit-ish; normalized
   * internally). When set the canonical channel scans a TRANSLATION along
   * this axis instead of a twist — used when the solver's freeDirs indicate a
   * sliding DOF (nested_assy: unconstrained y translation of the sub-assembly).
   */
  canonicalFreeTranslation?: BrepVec3
  /**
   * P7/D4: rigid groups over the split solids (indices into the compounds'
   * solid lists, both sides share the layout). Solids in one group are a
   * single assembly member (e.g. a multi-solid compound member) and MUST be
   * rotated together about one pivot — scanning them independently breaks the
   * member's internal rigid relations. Default: every solid is its own group.
   */
  canonicalRigidGroups?: number[][]
  /**
   * P7/D5: per-member pivots indexed BY SOLID INDEX (same layout as
   * canonicalRigidGroups covers): memberPivots[i] is the twist-axis point for
   * the solid at index i (or null to fall back to that solid's COM). Overrides
   * canonicalPivot. Needed when one export mixes members with different
   * anchors (root compound exporting b1+b2+b3: b2 pivots at its loc origin,
   * b3 at its own) — a single canonicalPivot can only align one member.
   */
  canonicalMemberPivots?: Array<BrepVec3 | null>
  /**
   * FA-1: when the direct boolean cut path (whole-compound and per-member)
   * degenerates, retry with small axial perturbations of B. Default `true`.
   * `false` preserves the historical `unavailable` result with
   * `degenerateReason: 'degenerate-tangent'`. `maxEpsilonMm` caps the
   * perturbation epsilon (default 1e-2; values below 5e-8 perform no attempt).
   */
  booleanPerturbation?: boolean | { maxEpsilonMm?: number }
  /**
   * Sliver factor for boolean residual classification: residual volume ≤ surfaceArea × factor
   * is reported as SLIVER_SUSPECT (still unverified; never auto-passed). Default 1e-4.
   */
  booleanSliverFactor?: number
  /** Optional progress callback fired at the START of each stage (importA/importB/metrics/booleanAB/perturbation). */
  onProgress?: (phase: string) => void
  /**
   * Optional geometry snapshot callback fired after bbox / topology / volume / COM
   * metrics are computed and before the boolean stage. A CLI runner can use it to
   * keep geometry metrics if the (potentially slow) boolean phase is terminated.
   */
  onMetrics?: (partial: Pick<
    StepCompareResult,
    'labelA' | 'labelB' | 'fileA' | 'fileB' | 'equivalent' | 'bbox' | 'volume' | 'centerOfMass' | 'topology' | 'details' | 'canonicalPose'
  >) => void
}

/** Heuristic cause tag for a boolean residual (diagnostic only, never a pass). */
export type BooleanSuspectCause = 'source-tolerance' | 'coincident-tangent' | 'kernel-degenerated' | 'timeout'

/** Per-direction boolean-diff evidence (WP-2 trusted diagnostics). */
export interface BooleanDirectionDiagnostics {
  status: 'measured' | 'unavailable' | 'suspect'
  volume: number
  /** residual volume ÷ the operand's own volume (0 when volume is 0). */
  capRatio: number
  surfaceArea: number
  /** residual volume ÷ surface area (mm). */
  residualOverArea: number
  solids: number
  isValid: boolean | null
  attempts: number
  /** Bounding box of the measured residual solid (null when unavailable/empty). */
  residualBbox?: BrepBoundingBox | null
  /** Heuristic attribution only — never changes the equivalent verdict. */
  suspectCause?: BooleanSuspectCause
}

/** Trust grade for the boolean gate. Never changes the equivalent verdict by itself. */
export type BooleanDiffGrade = 'OK' | 'DIVERGENT' | 'SLIVER_SUSPECT' | 'DEGENERATE_SUSPECT' | 'UNAVAILABLE' | 'TIMEOUT'

/** Per-direction boolean evidence plus overall trust grade. */
export interface BooleanDiffDiagnostics {
  aMinusB: BooleanDirectionDiagnostics
  bMinusA: BooleanDirectionDiagnostics
  grade: BooleanDiffGrade
  /** Source-shape tolerance summaries (from OCCT text BREP; null fields when unavailable). */
  sourceTolerance?: { a: ToleranceReport; b: ToleranceReport }
}

/** One single-axis perturbation attempt of the boolean difference (FA-1). */
export interface BooleanPerturbationAttempt {
  epsilonMm: number
  axis: 'x' | 'y' | 'z'
  sign: 1 | -1
  volAB: number | null
  volBA: number | null
  areaAB: number | null
  areaBA: number | null
  outcome: 'equivalent' | 'divergent' | 'error'
  error?: string
}

/** Per-metric comparison result. */
export interface MetricResult<T> {
  a: T
  b: T
  match: boolean
}

/** Topology statistics for a shape. */
export interface TopologyStats {
  faces: number
  edges: number
  vertices: number
  solids: number
}

/** One solid-to-solid pairing entry for multi-solid comparisons. */
export interface SolidPairDetail {
  /** 0-based solid index on side A (`-1` for a B-only member). */
  aIndex: number
  /** 0-based solid index on side B (`null` for an A-only member). */
  bIndex: number | null
  /** Solid volume on side A (`-1` for a B-only member, legacy convention). */
  volumeA: number
  /** Solid volume on side B (`null` for an A-only member). */
  volumeB: number | null
  /** Distance between paired centers of mass (mm), `null` when unpaired. */
  centerDistance: number | null
  /** True when the member has no recorded difference (geometry + face count + residual). */
  matched: boolean
  /** Primary member status: `'matched'`, `'missing-in-b'`, `'missing-in-a'`, or the first difference kind. */
  status: 'matched' | 'missing-in-b' | 'missing-in-a' | 'volume' | 'center-of-mass' | 'bbox' | 'face-count' | 'residual-a' | 'residual-b'
  /** Centers of mass per side (mm); `null` when that side has no member / reading failed. */
  centerOfMass: { a: BrepVec3 | null; b: BrepVec3 | null }
  /** Bounding boxes per side (mm); `null` when that side has no member / reading failed. */
  bbox: { a: BrepBoundingBox | null; b: BrepBoundingBox | null }
  /** Face counts per side; `null` when that side has no member / reading failed. */
  faceCount: { a: number | null; b: number | null }
  /** Paired boolean residual volume A−B (mm³), `null` when unpaired or cut unavailable. */
  residualA: number | null
  /** Paired boolean residual volume B−A (mm³), `null` when unpaired or cut unavailable. */
  residualB: number | null
  /** Whether the paired residual cut produced trustworthy evidence. */
  residualStatus: 'measured' | 'unavailable' | 'not-applicable'
  /** All observed member-level difference kinds, in priority order (empty = matched). */
  differences: string[]
  /** Normalized fingerprint matching cost (when the member is paired by fingerprint). */
  pairingCost?: number
  /** Strategy used to pair this member (`fingerprint` / `com` / `index`). */
  pairingStrategy?: PairingStrategy
}

/** First differing solid member located by the per-member report. */
export interface FirstSolidDifference {
  /** 0-based solid index on side A (`-1` when the member exists only on B). */
  aIndex: number
  /** 0-based solid index on side B (`null` when the member exists only on A). */
  bIndex: number | null
  /** Difference kind. */
  kind: SolidPairDetail['status']
  /** Human-readable location/values for the first difference. */
  message: string
}

/** One direction of the optional residual STEP export (`A-minus-B` or `B-minus-A`). */
export interface ResidualStepSide {
  /** `'measured'` when residual cuts were valid; `'unavailable'` when kernel cuts failed. */
  status: 'measured' | 'unavailable'
  /** Total residual volume in mm³ (sum of valid residual solids). */
  volume: number
  /** Residual bounding box (mm), `null` when the residual is empty/unavailable. */
  bbox: BrepBoundingBox | null
  /** Residual center of mass (mm), `null` when the residual is empty/unavailable. */
  centerOfMass: BrepVec3 | null
  /** Number of residual solids contributing to this direction. */
  solids: number
  /** True when residual volume exceeds `booleanVolumeTolerance`. */
  nonEmpty: boolean
  /** STEP text of the residual solid/compound (present when `residualStep` was requested). */
  step?: string
  /** File path written by the Node adapter (`compareStepFiles` with `residualStepDir`). */
  file?: string
  /** Reason the residual evidence is unavailable. */
  reason?: string
}

/** Optional residual STEP evidence (present when residual export was requested). */
export interface ResidualStepsReport {
  /** Residual of side A minus side B. */
  aMinusB: ResidualStepSide
  /** Residual of side B minus side A. */
  bMinusA: ResidualStepSide
}

/** Full comparison result. */
export interface StepCompareResult {
  /**
   * Report label of side A: the file path for `compareStepFiles`, the caller
   * label or `<bufferA>` for `compareStepBuffers`.
   */
  labelA: string
  /** Report label of side B (see `labelA`). */
  labelB: string
  /**
   * @deprecated Path-shaped legacy alias of `labelA`. Always equal to `labelA`;
   * kept required so existing consumers keep type-checking. Removed in the next
   * major version.
   */
  fileA: string
  /** @deprecated Path-shaped legacy alias of `labelB` (see `fileA`). */
  fileB: string
  equivalent: boolean
  /** Package version of @faicad/faijs that produced this report (I-11). */
  engineVersion?: string
  /** Normalized effective comparison options (I-11). */
  compareOptions?: {
    linearTolerance: number
    volumeRelativeTolerance: number
    booleanVolumeTolerance: number
    booleanSliverFactor: number
    strictTopology: boolean
    booleanMode: 'paired' | 'whole' | 'auto'
    pairingStrategy: PairingStrategy
    poseMode: 'bitwise' | 'canonical-pose'
    /** Present only when `bboxPrecision: 'loose'` was explicitly requested. */
    bboxPrecision?: 'precise' | 'loose'
    /** Present only when `topologyShapeMatch` is `'report'` or `'gate'`. */
    topologyShapeMatch?: 'report' | 'gate'
  }
  /** Present only when `topologyShapeMatch` is `'report'` or `'gate'`. */
  topologyShape?: TopologyShapeMatchResult
  bbox: MetricResult<BrepBoundingBox> & { maxDiff: number; bypassedByBoolean?: boolean }
  volume: MetricResult<number> & { diff: number; diffPct: number }
  centerOfMass: MetricResult<BrepVec3> & { maxDiff: number }
  /** `match` follows `strictTopology`; `exactCountsMatch` is true only when every count (faces/edges/vertices/solids) is identical. */
  topology: MetricResult<TopologyStats> & { exactCountsMatch: boolean }
  /** Human-readable one-line verdict summary for logs / AI handoff. */
  summary: string
  /** Names of the top-level gates that did not match (empty array = all gates passed). */
  failedChecks?: string[]
  booleanDiff: {
    aMinusB: { volume: number; nonEmpty: boolean }
    bMinusA: { volume: number; nonEmpty: boolean }
    match: boolean
    /**
     * B2（2026-10-20）审计字段，缺省 = 'measured'。'unavailable' = 布尔差
     **无有效证据**：整体 cut 与逐成员配对 cut 都失败/退化（双球相切、共面
     堆叠盒等退化几何上内核 cut 抛错、返回 invalid 残骸或整体体积假值）。
     调用方必须跳过 boolean 门（宁降级不假值），由 vol/bbox/topo 定级。
     */
    status?: 'measured' | 'unavailable'
    /** Present only when the boolean difference was accepted from the perturbation fallback. */
    method?: 'perturbed'
    /** Perturbation evidence: full set when adopted, attempts-only when unavailable. */
    perturbation?: {
      epsilonMm?: number
      shift?: { axis: 'x' | 'y' | 'z'; sign: 1 | -1; vector: [number, number, number] }
      surfaceArea?: number
      sliverBoundMm3?: number
      attempts: BooleanPerturbationAttempt[]
    }
    /** Present only when `status === 'unavailable'`. */
    degenerateReason?: 'degenerate-tangent' | 'epsilon-below-kernel-precision' | 'perturbation-inconsistent'
    /** Per-direction evidence and trust grade (WP-2). */
    diagnostics?: BooleanDiffDiagnostics
  }
  /**
   * Audit channels raised during comparison (empty = none). Each entry names a
   * gate that could not produce trustworthy evidence and was transparently
   * skipped instead of faked (`degenerate-tangent` = both whole-compound and
   * per-member boolean cuts degenerated). Consumers must surface these in
   * their own logs — a silent skip reads as "all gates green".
   */
  auditChannels?: string[]
  /** Per-solid volume / COM pairing detail (present for multi-solid inputs). */
  solidDetails?: SolidPairDetail[]
  /** Effective solid pairing strategy used for this comparison. */
  pairingStrategy?: PairingStrategy
  /** First member-level difference (present when `solidDetails` is present and any member differs). */
  firstDifference?: FirstSolidDifference
  /** Optional residual STEP evidence (present when `residualStep`/`residualStepDir` was requested). */
  residualSteps?: ResidualStepsReport
  details: string[]
  /**
   * P7/D3 audit fields (present only when poseMode is 'canonical-pose'):
   * the aligned twist angle (deg) applied to B and the resulting minimal
   * bbox diff. Makes every canonical-channel relaxation visible in reports —
   * no silent loosening.
   */
  canonicalPose?: { twistAngleDeg: number; twistAngleRad: number; alignedBboxDiff: number }
}

/**
 * One side of a buffer-level comparison.
 *
 * `data` is STEP bytes only. A string is deliberately not accepted: passing a
 * file path by mistake would surface as an opaque kernel syntax error.
 */
export interface StepSource {
  /** STEP payload. `Uint8Array` views are sliced to their exact byte range. */
  data: ArrayBuffer | Uint8Array
  /** Name used in reports. Defaults to `<bufferA>` / `<bufferB>`. */
  label?: string
}

const DEFAULT_OPTIONS: Required<Pick<CompareOptions, 'linearTolerance' | 'volumeRelativeTolerance' | 'booleanVolumeTolerance' | 'strictTopology' | 'booleanSliverFactor'>> = {
  linearTolerance: 1e-4,
  volumeRelativeTolerance: 1e-4,
  booleanVolumeTolerance: 1e-3,
  booleanSliverFactor: 1e-4,
  strictTopology: false,
}

/** Single bounding-box call site for compare: precision mode is explicit everywhere. */
function compareBBox(kernel: OcctKernel, shape: ShapeHandle, bboxPrecision: BboxPrecision): BrepBoundingBox {
  return kernel.getBoundingBox(shape, { precise: bboxPrecision === 'precise', useTriangulation: false })
}

/** Validate option enums before any kernel work (invalid values leave zero handles). */
function validateCompareOptions(options: CompareOptions): void {
  const bboxPrecision: unknown = options.bboxPrecision
  if (bboxPrecision !== undefined && bboxPrecision !== 'precise' && bboxPrecision !== 'loose') {
    throw faijsError(
      'E_COMPARE_BAD_BBOX_PRECISION',
      `invalid bboxPrecision ${JSON.stringify(bboxPrecision)} (expected 'precise' | 'loose')`,
      { hint: "bboxPrecision 只接受 'precise'（默认精确极值）或 'loose'（快速保守框）。" },
    )
  }
  const topologyShapeMatch: unknown = options.topologyShapeMatch
  if (topologyShapeMatch !== undefined && topologyShapeMatch !== 'off' && topologyShapeMatch !== 'report' && topologyShapeMatch !== 'gate') {
    throw faijsError(
      'E_COMPARE_BAD_TOPOLOGY_SHAPE_MATCH',
      `invalid topologyShapeMatch ${JSON.stringify(topologyShapeMatch)} (expected 'off' | 'report' | 'gate')`,
      { hint: "topologyShapeMatch 只接受 'off'（默认关闭）、'report'（只报告不改判定）或 'gate'（结构不一致时判定不等价）。" },
    )
  }
}

/**
 * Handle ownership for one comparison call.
 *
 * Two classes of handles, deliberately kept apart:
 * - Long-lived handles (imported shapes, canonical-aligned shapes, final cut
 *   results) are `track()`ed and released by `dispose()` in the caller's
 *   `finally`, so an exception cannot leak them.
 * - Scan temporaries (the ~1800 rotate/compound/cut handles produced per member
 *   during canonical-pose alignment) are released at their creation site; they
 *   must never accumulate in `owned`. `release()` therefore deletes on release,
 *   whether or not the handle was tracked, and never releases twice.
 */
class HandleScope {
  private owned = new Set<ShapeHandle>()

  constructor(private readonly kernel: OcctKernel) {}

  /** Register a handle for `dispose()`; returns it unchanged for inline use. */
  track<T extends ShapeHandle>(handle: T): T {
    this.owned.add(handle)
    return handle
  }

  /** Register every handle of a `getSubShapes` result; returns the same array. */
  trackAll(handles: ShapeHandle[]): ShapeHandle[] {
    for (const handle of handles) this.owned.add(handle)
    return handles
  }

  /** Release now and forget it; handles that were never tracked pass through. */
  release(handle: ShapeHandle): void {
    this.owned.delete(handle)
    this.kernel.release(handle)
  }

  /** Release everything still tracked (used from `finally`). */
  dispose(): void {
    for (const handle of this.owned) this.kernel.release(handle)
    this.owned.clear()
  }
}

/** Result of the FA-1 perturbation retry. */
interface BooleanPerturbationResult {
  accepted: boolean
  match: boolean
  volAB: number
  volBA: number
  epsilonMm?: number
  shift?: { axis: 'x' | 'y' | 'z'; sign: 1 | -1; vector: [number, number, number] }
  surfaceArea?: number
  sliverBoundMm3?: number
  attempts: BooleanPerturbationAttempt[]
  reason?: 'perturbation-inconsistent'
}

/**
 * FA-1: retry a degenerate boolean difference with small axial perturbations of B.
 * Fixed order: epsilon [1e-4, 1e-3, 1e-2] filtered by maxEpsilonMm; per epsilon,
 * axes ['x','y','z'] and signs [1,-1]; voting requires 2 consistent outcomes and
 * 0 opposite outcomes at one epsilon.
 */
function runBooleanPerturbation(
  kernel: OcctKernel,
  shapeA: ShapeHandle,
  shapeB: ShapeHandle,
  surfaceArea: number,
  volEqual: boolean,
  tolerance: number,
  maxEpsilonMm: number,
): BooleanPerturbationResult {
  const attempts: BooleanPerturbationAttempt[] = []
  const epsilons = [1e-4, 1e-3, 1e-2].filter((e) => e <= maxEpsilonMm)
  for (const epsilonMm of epsilons) {
    const round: BooleanPerturbationAttempt[] = []
    for (const axis of ['x', 'y', 'z'] as const) {
      for (const sign of [1, -1] as const) {
        const delta = sign * epsilonMm
        const matrix = [
          1, 0, 0, axis === 'x' ? delta : 0,
          0, 1, 0, axis === 'y' ? delta : 0,
          0, 0, 1, axis === 'z' ? delta : 0,
        ]
        let bPerturbed: ShapeHandle | undefined
        let x: ShapeHandle | undefined
        let y: ShapeHandle | undefined
        try {
          bPerturbed = kernel.transform(shapeB, matrix)
          x = kernel.cut(shapeA, bPerturbed)
          y = kernel.cut(bPerturbed, shapeA)
          if (!kernel.isValid(x) || !kernel.isValid(y)) throw new Error('perturbed cut returned an invalid shape')
          const volAB = kernel.getVolume(x)
          const volBA = kernel.getVolume(y)
          const areaAB = kernel.getSurfaceArea(x)
          const areaBA = kernel.getSurfaceArea(y)
          const volumeEqual =
            volEqual &&
            Number.isFinite(volAB) &&
            Number.isFinite(volBA) &&
            Math.max(volAB, volBA) <= 2 * surfaceArea * epsilonMm + tolerance
          const areaEqual =
            Number.isFinite(areaAB) &&
            Number.isFinite(areaBA) &&
            Math.abs(areaAB - areaBA) <= 1e-3 * Math.max(areaAB, areaBA, 1)
          round.push({
            epsilonMm, axis, sign,
            volAB: Number.isFinite(volAB) ? volAB : null,
            volBA: Number.isFinite(volBA) ? volBA : null,
            areaAB: Number.isFinite(areaAB) ? areaAB : null,
            areaBA: Number.isFinite(areaBA) ? areaBA : null,
            outcome: volumeEqual && areaEqual ? 'equivalent' : 'divergent',
          })
        } catch (err) {
          round.push({
            epsilonMm, axis, sign,
            volAB: null, volBA: null, areaAB: null, areaBA: null,
            outcome: 'error',
            error: err instanceof Error ? err.message : String(err),
          })
        } finally {
          if (y !== undefined) kernel.release(y)
          if (x !== undefined) kernel.release(x)
          if (bPerturbed !== undefined) kernel.release(bPerturbed)
        }
      }
    }
    attempts.push(...round)
    const equiv = round.filter((a) => a.outcome === 'equivalent').length
    const div = round.filter((a) => a.outcome === 'divergent').length
    if (equiv >= 2 && div === 0) {
      const chosen = round.find((a) => a.outcome === 'equivalent')!
      return {
        accepted: true,
        match: true,
        volAB: chosen.volAB ?? 0,
        volBA: chosen.volBA ?? 0,
        epsilonMm,
        shift: { axis: chosen.axis, sign: chosen.sign, vector: shiftVector(chosen.axis, chosen.sign, epsilonMm) },
        surfaceArea,
        sliverBoundMm3: 2 * surfaceArea * epsilonMm,
        attempts,
      }
    }
    if (div >= 2 && equiv === 0) {
      const chosen = round.find((a) => a.outcome === 'divergent')!
      return {
        accepted: true,
        match: false,
        volAB: chosen.volAB ?? 0,
        volBA: chosen.volBA ?? 0,
        epsilonMm,
        shift: { axis: chosen.axis, sign: chosen.sign, vector: shiftVector(chosen.axis, chosen.sign, epsilonMm) },
        surfaceArea,
        sliverBoundMm3: 2 * surfaceArea * epsilonMm,
        attempts,
      }
    }
  }
  return {
    accepted: false,
    match: false,
    volAB: 0,
    volBA: 0,
    attempts,
    reason: 'perturbation-inconsistent',
  }
}

function shiftVector(axis: 'x' | 'y' | 'z', sign: 1 | -1, epsilonMm: number): [number, number, number] {
  const v: [number, number, number] = [0, 0, 0]
  v[axis === 'x' ? 0 : axis === 'y' ? 1 : 2] = sign * epsilonMm
  return v
}

/** Options for the in-memory boolean diagnosis helper. */
export interface BooleanDiagnoseOptions {
  booleanVolumeTolerance?: number
  booleanSliverFactor?: number
  booleanPerturbation?: boolean | { maxEpsilonMm?: number }
}

/** Result of `diagnoseBooleanDirections` (pure in-memory, inputs not consumed). */
export interface BooleanDiagnoseResult {
  volumeA: number
  volumeB: number
  aMinusB: BooleanDirectionDiagnostics
  bMinusA: BooleanDirectionDiagnostics
  grade: BooleanDiffGrade
  sourceTolerance: { a: ToleranceReport; b: ToleranceReport }
  withinTolerance: boolean
  perturbation?: BooleanPerturbationResult
}

function toleranceScale(t: ToleranceReport): number {
  return 10 * Math.max(1e-7, t.max_vertex ?? 0, t.max_edge ?? 0)
}

function classifySuspectCause(args: {
  status: BooleanDirectionDiagnostics['status']
  volume: number
  capRatio: number
  residualOverArea: number
  tolerance: number
  grade: BooleanDiffGrade
  perturbation?: { attempts: BooleanPerturbationAttempt[] }
  sourceTol: ToleranceReport
  timeout?: boolean
}): BooleanSuspectCause | undefined {
  if (args.timeout || args.grade === 'TIMEOUT') return 'timeout'
  if (args.perturbation?.attempts.some((a) => a.error && /timeout|timed out/i.test(a.error))) return 'timeout'
  if (args.status === 'unavailable') {
    const attempts = args.perturbation?.attempts ?? []
    if (attempts.length >= 2 && attempts.some((a) => a.outcome === 'error')) return 'coincident-tangent'
    return 'kernel-degenerated'
  }
  if (args.volume > args.tolerance) {
    if (args.grade === 'DEGENERATE_SUSPECT') return 'kernel-degenerated'
    if (args.residualOverArea <= toleranceScale(args.sourceTol) && args.capRatio <= 0.05) return 'source-tolerance'
  }
  return undefined
}

function residualBboxOf(
  kernel: OcctKernel,
  shapeA: ShapeHandle,
  shapeB: ShapeHandle,
  tolerance: number,
  bboxPrecision: BboxPrecision = 'precise',
): BrepBoundingBox | null {
  let residual: ShapeHandle | undefined
  try {
    residual = kernel.cut(shapeA, shapeB)
    const v = kernel.getVolume(residual)
    if (!Number.isFinite(v) || v <= tolerance) return null
    return compareBBox(kernel, residual, bboxPrecision)
  } catch {
    return null
  } finally {
    if (residual !== undefined) { try { kernel.release(residual) } catch { /* ignore */ } }
  }
}

/**
 * Shared in-memory boolean diagnosis (I-07): cuts both directions, computes
 * volume/area/sliver ratio, source tolerances and heuristic suspectCause.
 * Never consumes inputs; caller owns both handles. Diagnostic only — it does
 * not alter any comparison verdict.
 * @param kernel - OCCT kernel used for cuts, volumes and tolerance inspection.
 * @param shapeA - first input shape handle (not consumed).
 * @param shapeB - second input shape handle (not consumed).
 * @param options - optional volume tolerance, sliver factor and perturbation toggle.
 * @returns bidirectional cut volumes, sliver diagnostics, source tolerances and withinTolerance.
 */
export function diagnoseBooleanDirections(
  kernel: OcctKernel,
  shapeA: ShapeHandle,
  shapeB: ShapeHandle,
  options: BooleanDiagnoseOptions = {},
): BooleanDiagnoseResult {
  const tolerance = options.booleanVolumeTolerance ?? 1e-3
  const sliverFactor = options.booleanSliverFactor ?? 1e-4
  const sourceTolerance = {
    a: inspectTolerances(kernel, shapeA),
    b: inspectTolerances(kernel, shapeB),
  }
  let volumeA = 0
  let volumeB = 0
  try { volumeA = Math.max(0, kernel.getVolume(shapeA)) } catch { /* keep 0 */ }
  try { volumeB = Math.max(0, kernel.getVolume(shapeB)) } catch { /* keep 0 */ }
  let areaA = 0
  let areaB = 0
  try { areaA = Math.max(0, kernel.getSurfaceArea(shapeA)) } catch { /* keep 0 */ }
  try { areaB = Math.max(0, kernel.getSurfaceArea(shapeB)) } catch { /* keep 0 */ }

  let volAB = 0
  let volBA = 0
  let measured = false
  let timeout = false
  let cab: ShapeHandle | undefined
  let cba: ShapeHandle | undefined
  try {
    cab = kernel.cut(shapeA, shapeB)
    cba = kernel.cut(shapeB, shapeA)
    const vab = kernel.getVolume(cab)
    const vba = kernel.getVolume(cba)
    const okAB = kernel.isValid(cab) && Number.isFinite(vab) && vab >= 0 && vab <= volumeA + tolerance
    const okBA = kernel.isValid(cba) && Number.isFinite(vba) && vba >= 0 && vba <= volumeB + tolerance
    if (okAB && okBA) {
      volAB = vab
      volBA = vba
      measured = true
    }
  } catch (err) {
    timeout = /timeout|timed out/i.test(err instanceof Error ? err.message : String(err))
  } finally {
    if (cab !== undefined) { try { kernel.release(cab) } catch { /* ignore */ } }
    if (cba !== undefined) { try { kernel.release(cba) } catch { /* ignore */ } }
  }

  let perturbation: BooleanPerturbationResult | undefined
  if (!measured && !timeout) {
    const perturbOpt = options.booleanPerturbation ?? true
    if (perturbOpt !== false) {
      const maxEpsilonMm = typeof perturbOpt === 'object' && perturbOpt.maxEpsilonMm !== undefined
        ? perturbOpt.maxEpsilonMm
        : 1e-2
      if (maxEpsilonMm >= 5e-8) {
        perturbation = runBooleanPerturbation(kernel, shapeA, shapeB, Math.max(areaA, areaB), volumeA === volumeB, tolerance, maxEpsilonMm)
        if (perturbation.accepted) {
          volAB = perturbation.volAB
          volBA = perturbation.volBA
          measured = true
        }
      }
    }
  }

  const residualOverArea = Math.max(areaA > 0 ? volAB / areaA : 0, areaB > 0 ? volBA / areaB : 0)
  const withinTolerance = measured && volAB <= tolerance && volBA <= tolerance
  let grade: BooleanDiffGrade
  if (timeout) grade = 'TIMEOUT'
  else if (!measured) grade = perturbation?.reason === 'perturbation-inconsistent' ? 'DEGENERATE_SUSPECT' : 'UNAVAILABLE'
  else if (withinTolerance) grade = 'OK'
  else if (residualOverArea <= sliverFactor) grade = 'SLIVER_SUSPECT'
  else if (perturbation?.accepted && perturbation.match === false) grade = 'DIVERGENT'
  else grade = 'DIVERGENT'

  const status: BooleanDirectionDiagnostics['status'] =
    grade === 'TIMEOUT' || grade === 'UNAVAILABLE' || grade === 'DEGENERATE_SUSPECT'
      ? 'unavailable'
      : grade === 'SLIVER_SUSPECT' ? 'suspect' : 'measured'
  let solidsA = 0
  let solidsB = 0
  try { solidsA = countSubShapes(kernel, shapeA, 'solid') } catch { /* keep 0 */ }
  try { solidsB = countSubShapes(kernel, shapeB, 'solid') } catch { /* keep 0 */ }
  const capA = volumeA > 0 ? volumeA : Math.max(volAB, 0)
  const capB = volumeB > 0 ? volumeB : Math.max(volBA, 0)
  const dirBase = (volume: number, area: number, cap: number, solids: number, side: 'A' | 'B'): BooleanDirectionDiagnostics => {
    const capRatio = cap > 0 ? volume / cap : 0
    const roa = area > 0 ? volume / area : 0
    const sourceTol = side === 'A' ? sourceTolerance.a : sourceTolerance.b
    return {
      status,
      volume,
      capRatio,
      surfaceArea: area,
      residualOverArea: roa,
      solids,
      isValid: status === 'unavailable' ? null : true,
      attempts: Math.max(1, 2 + (perturbation?.attempts.length ?? 0)),
      residualBbox: measured && volume > tolerance ? residualBboxOf(kernel, side === 'A' ? shapeA : shapeB, side === 'A' ? shapeB : shapeA, tolerance) : null,
      suspectCause: classifySuspectCause({
        status, volume, capRatio, residualOverArea: roa, tolerance, grade, perturbation, sourceTol, timeout,
      }),
    }
  }
  return {
    volumeA,
    volumeB,
    aMinusB: dirBase(volAB, areaA, capA, solidsA, 'A'),
    bMinusA: dirBase(volBA, areaB, capB, solidsB, 'B'),
    grade,
    sourceTolerance,
    withinTolerance,
    ...(perturbation ? { perturbation } : {}),
  }
}

/**
 * `Uint8Array` may be a view on a larger (pooled) buffer: only the exact byte
 * range may reach `kernel.importStep`, otherwise small STEP files fail on the
 * trailing garbage of the 8 KB Node Buffer pool.
 */
function toExactArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof Uint8Array) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  }
  return data
}

/** Error code thrown when the OCCT kernel is not available for comparison. */
export const E_OCCT_NOT_INITIALIZED = 'E_OCCT_NOT_INITIALIZED'

async function initKernel(): Promise<OcctKernel> {
  try {
    return await initOcctWasm()
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err)
    const wrapped = new Error(
      `${E_OCCT_NOT_INITIALIZED}: STEP geometry comparison needs an initialized OCCT kernel ` +
        `(a browser host must call setOcctWasmInitFn; Node resolves the WASM from node_modules). Cause: ${cause}`,
    ) as Error & { code: string; cause?: unknown }
    wrapped.code = E_OCCT_NOT_INITIALIZED
    wrapped.cause = err
    throw wrapped
  }
}

function bboxMaxDiff(a: BrepBoundingBox, b: BrepBoundingBox): number {
  return Math.max(
    Math.abs(a.xmin - b.xmin), Math.abs(a.xmax - b.xmax),
    Math.abs(a.ymin - b.ymin), Math.abs(a.ymax - b.ymax),
    Math.abs(a.zmin - b.zmin), Math.abs(a.zmax - b.zmax),
  )
}

function comMaxDiff(a: BrepVec3, b: BrepVec3): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z))
}

function countSubShapes(kernel: OcctKernel, shape: ShapeHandle, type: 'face' | 'edge' | 'vertex' | 'solid'): number {
  const sub = kernel.getSubShapes(shape, type)
  for (const s of sub) kernel.release(s)
  return sub.length
}

function getTopologyStats(kernel: OcctKernel, shape: ShapeHandle): TopologyStats {
  return {
    faces: countSubShapes(kernel, shape, 'face'),
    edges: countSubShapes(kernel, shape, 'edge'),
    vertices: countSubShapes(kernel, shape, 'vertex'),
    solids: countSubShapes(kernel, shape, 'solid'),
  }
}

function topologyMatch(a: TopologyStats, b: TopologyStats, strict: boolean): boolean {
  if (strict) {
    return a.faces === b.faces && a.edges === b.edges && a.vertices === b.vertices && a.solids === b.solids
  }
  return a.solids === b.solids
}

interface SolidPairing {
  pairs: Array<[number, number]>
  onlyA: number[]
  onlyB: number[]
  strategy?: PairingStrategy
  costs?: Map<string, number>
}

/**
 * Pair solids across two sides by nearest center of mass (global greedy over
 * all candidate distances, deterministic tie-break by indices). Unpaired
 * solids on either side are returned separately so callers can report them as
 * `missing-in-b` / `missing-in-a`.
 */
function pairSolidsByNearestCom(
  kernel: OcctKernel,
  solidsA: ShapeHandle[],
  solidsB: ShapeHandle[],
  precomputedA?: BrepVec3[],
  precomputedB?: BrepVec3[],
): SolidPairing {
  const comA = precomputedA ?? solidsA.map((s) => kernel.getCenterOfMass(s))
  const comB = precomputedB ?? solidsB.map((s) => kernel.getCenterOfMass(s))
  const candidates: Array<{ ai: number; bi: number; d: number }> = []
  for (let ai = 0; ai < solidsA.length; ai++) {
    for (let bi = 0; bi < solidsB.length; bi++) {
      const a = comA[ai]!
      const b = comB[bi]!
      candidates.push({ ai, bi, d: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) })
    }
  }
  candidates.sort((x, y) => x.d - y.d || x.ai - y.ai || x.bi - y.bi)
  const usedA = new Set<number>()
  const usedB = new Set<number>()
  const pairs: Array<[number, number]> = []
  for (const c of candidates) {
    if (usedA.has(c.ai) || usedB.has(c.bi)) continue
    usedA.add(c.ai)
    usedB.add(c.bi)
    pairs.push([c.ai, c.bi])
  }
  pairs.sort((x, y) => x[0] - y[0])
  const onlyA: number[] = []
  const onlyB: number[] = []
  for (let i = 0; i < solidsA.length; i++) if (!usedA.has(i)) onlyA.push(i)
  for (let j = 0; j < solidsB.length; j++) if (!usedB.has(j)) onlyB.push(j)
  return { pairs, onlyA, onlyB }
}

/** Per-solid metrics used by solidDetails, residual export and fingerprint pairing. */
interface SolidMetrics {
  volume: number
  com: BrepVec3 | null
  bbox: BrepBoundingBox | null
  faces: number | null
  edges: number | null
  area: number | null
  faceHistogram: Record<string, number>
  diagonal: number
  sortedDims: [number, number, number] | null
}

const SURFACE_HIST_KEYS = new Set(['plane', 'cylinder', 'cone', 'sphere', 'torus', 'bspline'])

function bboxDiagonal(bbox: BrepBoundingBox | null): number {
  if (!bbox) return 0
  return Math.hypot(bbox.xmax - bbox.xmin, bbox.ymax - bbox.ymin, bbox.zmax - bbox.zmin)
}

function bboxSortedDims(bbox: BrepBoundingBox | null): [number, number, number] | null {
  if (!bbox) return null
  return [bbox.xmax - bbox.xmin, bbox.ymax - bbox.ymin, bbox.zmax - bbox.zmin].sort((a, b) => a - b) as [number, number, number]
}

function bboxUnion(a: BrepBoundingBox | null, b: BrepBoundingBox | null): BrepBoundingBox | null {
  if (!a) return b
  if (!b) return a
  return {
    xmin: Math.min(a.xmin, b.xmin), ymin: Math.min(a.ymin, b.ymin), zmin: Math.min(a.zmin, b.zmin),
    xmax: Math.max(a.xmax, b.xmax), ymax: Math.max(a.ymax, b.ymax), zmax: Math.max(a.zmax, b.zmax),
  }
}

function solidMetricsOf(kernel: OcctKernel, solid: ShapeHandle, bboxPrecision: BboxPrecision = 'precise'): SolidMetrics {
  let volume = 0
  let com: BrepVec3 | null = null
  let bbox: BrepBoundingBox | null = null
  let faces: number | null = null
  let edges: number | null = null
  let area: number | null = null
  const faceHistogram: Record<string, number> = {}
  try { const v = kernel.getVolume(solid); if (Number.isFinite(v)) volume = v } catch { /* keep 0 */ }
  try { com = kernel.getCenterOfMass(solid) } catch { /* keep null */ }
  try { bbox = compareBBox(kernel, solid, bboxPrecision) } catch { /* keep null */ }
  try {
    const sub = kernel.getSubShapes(solid, 'face')
    faces = sub.length
    for (const f of sub) {
      try {
        const raw = String(kernel.surfaceType(f) ?? '').toLowerCase()
        const key = SURFACE_HIST_KEYS.has(raw) ? raw : 'other'
        faceHistogram[key] = (faceHistogram[key] ?? 0) + 1
      } catch { /* keep */ }
    }
    for (const f of sub) { try { kernel.release(f) } catch { /* ignore */ } }
  } catch { /* keep null */ }
  try { edges = countSubShapes(kernel, solid, 'edge') } catch { /* keep null */ }
  try { const a = kernel.getSurfaceArea(solid); if (Number.isFinite(a)) area = a } catch { /* keep null */ }
  return {
    volume, com, bbox, faces, edges, area, faceHistogram,
    diagonal: bboxDiagonal(bbox),
    sortedDims: bboxSortedDims(bbox),
  }
}

function combineMetrics(list: SolidMetrics[]): SolidMetrics {
  let volume = 0
  let faces = 0
  let edges = 0
  let area = 0
  let hasFaces = true
  let hasEdges = true
  let hasArea = true
  let weightedX = 0
  let weightedY = 0
  let weightedZ = 0
  let comWeight = 0
  let bbox: BrepBoundingBox | null = null
  const faceHistogram: Record<string, number> = {}
  for (const m of list) {
    volume += m.volume
    if (m.faces === null) hasFaces = false
    else faces += m.faces
    if (m.edges === null) hasEdges = false
    else edges += m.edges
    if (m.area === null) hasArea = false
    else area += m.area
    if (m.com) {
      const w = Math.max(m.volume, 1e-12)
      weightedX += m.com.x * w
      weightedY += m.com.y * w
      weightedZ += m.com.z * w
      comWeight += w
    }
    bbox = bboxUnion(bbox, m.bbox)
    for (const [k, v] of Object.entries(m.faceHistogram)) faceHistogram[k] = (faceHistogram[k] ?? 0) + v
  }
  return {
    volume,
    com: comWeight > 0 ? { x: weightedX / comWeight, y: weightedY / comWeight, z: weightedZ / comWeight } : null,
    bbox,
    faces: hasFaces ? faces : null,
    edges: hasEdges ? edges : null,
    area: hasArea ? area : null,
    faceHistogram,
    diagonal: bboxDiagonal(bbox),
    sortedDims: bboxSortedDims(bbox),
  }
}

function comDistance(a: BrepVec3 | null, b: BrepVec3 | null): number | null {
  if (!a || !b) return null
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

/**
 * Normalized fingerprint matching cost (I-06, fixed weights):
 * cost = c_com + 2*c_vol + 1*c_area + 1*c_bbox + 2*c_hist + 1*c_face.
 */
function costFingerprint(a: SolidMetrics, b: SolidMetrics): number {
  const diag = Math.max(a.diagonal, b.diagonal, 1e-9)
  const dCom = comDistance(a.com, b.com)
  const cCom = dCom === null ? (a.com === b.com ? 0 : 1) : dCom / diag
  const cVol = Math.abs(a.volume - b.volume) / Math.max(a.volume, b.volume, 1e-12)
  const cArea = Math.abs((a.area ?? 0) - (b.area ?? 0)) / Math.max(a.area ?? 0, b.area ?? 0, 1e-12)
  let cBbox = 0
  if (a.sortedDims && b.sortedDims) {
    for (let i = 0; i < 3; i++) {
      cBbox = Math.max(cBbox, Math.abs(a.sortedDims[i]! - b.sortedDims[i]!) / diag)
    }
  } else if (a.sortedDims !== b.sortedDims) {
    cBbox = 1
  }
  const totalA = Object.values(a.faceHistogram).reduce((x, y) => x + y, 0)
  const totalB = Object.values(b.faceHistogram).reduce((x, y) => x + y, 0)
  let cHist = 0
  if (totalA > 0 || totalB > 0) {
    const keys = new Set([...Object.keys(a.faceHistogram), ...Object.keys(b.faceHistogram)])
    let l1 = 0
    for (const k of keys) {
      const pa = totalA > 0 ? (a.faceHistogram[k] ?? 0) / totalA : 0
      const pb = totalB > 0 ? (b.faceHistogram[k] ?? 0) / totalB : 0
      l1 += Math.abs(pa - pb)
    }
    cHist = l1 / 2
  }
  let cFace = 0
  if (a.faces !== null || b.faces !== null) {
    cFace = Math.abs((a.faces ?? 0) - (b.faces ?? 0)) / Math.max(a.faces ?? 0, b.faces ?? 0, 1)
  }
  return cCom + 2 * cVol + cArea + cBbox + 2 * cHist + cFace
}

function pairKey(ai: number, bi: number): string {
  return `${ai}:${bi}`
}

/**
 * Rectangular Hungarian algorithm (O(n^2 m), no dependencies). Rows are
 * assigned to distinct columns; requires rows <= cols. Returns row -> col.
 */
function hungarianAssign(cost: number[][]): number[] {
  const n = cost.length
  if (n === 0) return []
  const m = cost[0]!.length
  const u = new Float64Array(n + 1)
  const v = new Float64Array(m + 1)
  const p = new Int32Array(m + 1)
  const way = new Int32Array(m + 1)
  for (let i = 1; i <= n; i++) {
    p[0] = i
    let j0 = 0
    const minv = new Float64Array(m + 1).fill(Infinity)
    const used = new Uint8Array(m + 1)
    do {
      used[j0] = 1
      const i0 = p[j0]!
      let delta = Infinity
      let j1 = 0
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue
        const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!
        if (cur < minv[j]! - 1e-15) {
          minv[j] = cur
          way[j] = j0
        }
        if (minv[j]! < delta - 1e-15) {
          delta = minv[j]!
          j1 = j
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta
          v[j] = v[j]! - delta
        } else {
          minv[j] = minv[j]! - delta
        }
      }
      j0 = j1
    } while (p[j0] !== 0)
    do {
      const j1 = way[j0]!
      p[j0] = p[j1]!
      j0 = j1
    } while (j0 !== 0)
  }
  const assignment = new Array(n).fill(-1)
  for (let j = 1; j <= m; j++) {
    if (p[j]! > 0) assignment[p[j]! - 1] = j - 1
  }
  return assignment
}

/**
 * Global minimum-cost 1:1 pairing over rectangular matrices (virtual
 * unmatched rows/cols). Hungarian natively leaves excess rows/columns
 * unmatched when rows <= cols; for rows > cols it is transposed.
 */
function hungarianPairing(cost: number[][]): Array<[number, number]> {
  const n = cost.length
  const m = n > 0 ? cost[0]!.length : 0
  if (n === 0 || m === 0) return []
  if (n <= m) {
    const assign = hungarianAssign(cost)
    const pairs: Array<[number, number]> = []
    for (let i = 0; i < n; i++) if (assign[i]! >= 0) pairs.push([i, assign[i]!])
    return pairs
  }
  const transposed: number[][] = []
  for (let j = 0; j < m; j++) {
    const row: number[] = []
    for (let i = 0; i < n; i++) row.push(cost[i]![j]!)
    transposed.push(row)
  }
  const assign = hungarianAssign(transposed)
  const pairs: Array<[number, number]> = []
  for (let j = 0; j < m; j++) if (assign[j]! >= 0) pairs.push([assign[j]!, j])
  pairs.sort((x, y) => x[0] - y[0])
  return pairs
}

function buildPairingFromPairs(
  nA: number,
  nB: number,
  pairs: Array<[number, number]>,
  strategy: PairingStrategy,
  costs?: Map<string, number>,
): SolidPairing {
  const usedA = new Set<number>()
  const usedB = new Set<number>()
  const sorted = [...pairs].sort((x, y) => x[0] - y[0] || x[1] - y[1])
  for (const [ai, bi] of sorted) {
    usedA.add(ai)
    usedB.add(bi)
  }
  const onlyA: number[] = []
  const onlyB: number[] = []
  for (let i = 0; i < nA; i++) if (!usedA.has(i)) onlyA.push(i)
  for (let j = 0; j < nB; j++) if (!usedB.has(j)) onlyB.push(j)
  return { pairs: sorted, onlyA, onlyB, strategy, ...(costs ? { costs } : {}) }
}

/**
 * Pair solids across two sides. `fingerprint` solves a global minimum-cost
 * assignment over normalized geometry fingerprints; `com` preserves the legacy
 * nearest-COM greedy order; `index` pairs by array position.
 */
function pairSolidHandlesByFingerprint(
  kernel: OcctKernel,
  solidsA: ShapeHandle[],
  solidsB: ShapeHandle[],
  metricsA?: SolidMetrics[],
  metricsB?: SolidMetrics[],
  strategy: PairingStrategy = 'fingerprint',
  bboxPrecision: BboxPrecision = 'precise',
): SolidPairing {
  const ma = metricsA ?? solidsA.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
  const mb = metricsB ?? solidsB.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
  const costs = new Map<string, number>()
  if (strategy === 'index') {
    const pairs: Array<[number, number]> = []
    const k = Math.min(solidsA.length, solidsB.length)
    for (let i = 0; i < k; i++) {
      pairs.push([i, i])
      costs.set(pairKey(i, i), costFingerprint(ma[i]!, mb[i]!))
    }
    return buildPairingFromPairs(solidsA.length, solidsB.length, pairs, strategy, costs)
  }
  if (strategy === 'com') {
    const comA = ma.map((m) => m.com ?? { x: 0, y: 0, z: 0 })
    const comB = mb.map((m) => m.com ?? { x: 0, y: 0, z: 0 })
    const legacy = pairSolidsByNearestCom(kernel, solidsA, solidsB, comA, comB)
    for (const [ai, bi] of legacy.pairs) costs.set(pairKey(ai, bi), costFingerprint(ma[ai]!, mb[bi]!))
    return { ...legacy, strategy, costs }
  }
  const matrix: number[][] = []
  for (let ai = 0; ai < solidsA.length; ai++) {
    const row: number[] = []
    for (let bi = 0; bi < solidsB.length; bi++) {
      const c = Math.round(costFingerprint(ma[ai]!, mb[bi]!) * 1e12) / 1e12
      row.push(c)
      costs.set(pairKey(ai, bi), c)
    }
    matrix.push(row)
  }
  const pairs = hungarianPairing(matrix)
  return buildPairingFromPairs(solidsA.length, solidsB.length, pairs, strategy, costs)
}

interface RigidGroupPairing {
  anchors: number[]
  strategy: PairingStrategy
  fallbackReason?: string
}

/**
 * Pair B-side rigid groups with A-side group anchors. A group is one rigid
 * assembly member (indices into the solids arrays). The returned anchor is the
 * A-side FIRST index of the corresponding group; callers write each member at
 * `anchor + (gi - group[0])`, preserving the group-order invariant.
 */
function matchRigidGroups(
  _kernel: OcctKernel,
  solidsA: ShapeHandle[],
  _solidsB: ShapeHandle[],
  metricsA: SolidMetrics[],
  metricsB: SolidMetrics[],
  groups: number[][],
  strategy: PairingStrategy,
): RigidGroupPairing {
  const pickByCom = (fallbackReason?: string): RigidGroupPairing => {
    const usedA = new Set<number>()
    const anchors: number[] = []
    for (const group of groups) {
      const anchorOffset = group[0]!
      const offsets = group.map((gi) => gi - anchorOffset)
      const bCom = combineMetrics(group.map((gi) => metricsB[gi]!)).com
      let bestAi = -1
      let bestD = Infinity
      for (let cand = 0; cand < solidsA.length; cand++) {
        const aIdxs = offsets.map((o) => cand + o)
        if (aIdxs.some((i) => i < 0 || i >= solidsA.length || usedA.has(i))) continue
        const aCom = combineMetrics(aIdxs.map((i) => metricsA[i]!)).com
        const d = (aCom && bCom)
          ? Math.hypot(aCom.x - bCom.x, aCom.y - bCom.y, aCom.z - bCom.z)
          : Infinity
        if (d < bestD - 1e-12) { bestD = d; bestAi = cand }
      }
      if (bestAi < 0) {
        // Legacy behaviour: nearest unused A index even if group members overlap.
        for (let cand = 0; cand < solidsA.length && bestAi < 0; cand++) {
          if (!usedA.has(cand)) bestAi = cand
        }
      }
      anchors.push(bestAi)
      for (const o of offsets) usedA.add(bestAi + o)
    }
    return { anchors, strategy: 'com', ...(fallbackReason ? { fallbackReason } : {}) }
  }

  if (strategy === 'com') return pickByCom()
  if (strategy === 'index') {
    const anchors = groups.map((g) => g[0]!)
    const seen = new Set<number>()
    for (const g of groups) {
      for (const gi of g) {
        const idx = g[0]! + (gi - g[0]!)
        if (idx < 0 || idx >= solidsA.length || seen.has(idx)) return pickByCom('index-invalid')
        seen.add(idx)
      }
    }
    return { anchors, strategy: 'index' }
  }

  // Candidate anchors: every A index where the group's relative offsets fit.
  const candidates: number[] = []
  for (let cand = 0; cand < solidsA.length; cand++) {
    let ok = true
    for (const group of groups) {
      const offs = group.map((gi) => gi - group[0]!)
      if (offs.some((o) => cand + o < 0 || cand + o >= solidsA.length)) { ok = false; break }
    }
    if (ok) candidates.push(cand)
  }
  if (candidates.length === 0) return pickByCom('no-valid-candidate')

  const matrix: number[][] = []
  for (const group of groups) {
    const bSig = combineMetrics(group.map((gi) => metricsB[gi]!))
    const row: number[] = []
    for (const cand of candidates) {
      const offs = group.map((gi) => gi - group[0]!)
      const aSig = combineMetrics(offs.map((o) => metricsA[cand + o]!))
      row.push(Math.round(costFingerprint(aSig, bSig) * 1e12) / 1e12)
    }
    matrix.push(row)
  }
  const assign = hungarianPairing(matrix)
  const anchors: number[] = new Array(groups.length).fill(-1)
  for (const [gi, ci] of assign) anchors[gi] = candidates[ci]!
  // Validate anchor range, uniqueness and target occupancy before committing.
  const occupied = new Set<number>()
  for (let gi = 0; gi < groups.length; gi++) {
    const ai = anchors[gi]!
    if (ai < 0) return pickByCom('unmatched-group')
    const offs = groups[gi]!.map((b) => b - groups[gi]![0]!)
    const aIdxs = offs.map((o) => ai + o)
    if (aIdxs.some((i) => i < 0 || i >= solidsA.length || occupied.has(i))) {
      return pickByCom('anchor-occupancy-conflict')
    }
    for (const i of aIdxs) occupied.add(i)
  }
  return { anchors, strategy: 'fingerprint' }
}

/**
 * Cut one paired solid pair both ways. Returns null when either cut is invalid
 * or implausible (volume negative / non-finite / exceeds the operand cap).
 * Handles created here are released before returning.
 */
function pairedResidualVolumes(
  kernel: OcctKernel,
  a: ShapeHandle,
  b: ShapeHandle,
  capA: number,
  capB: number,
  tolerance: number,
): { ab: number; ba: number } | null {
  let cab: ShapeHandle | undefined
  let cba: ShapeHandle | undefined
  try {
    cab = kernel.cut(a, b)
    cba = kernel.cut(b, a)
    const vab = kernel.getVolume(cab)
    const vba = kernel.getVolume(cba)
    const okAB = kernel.isValid(cab) && Number.isFinite(vab) && vab >= 0 && vab <= capA + tolerance
    const okBA = kernel.isValid(cba) && Number.isFinite(vba) && vba >= 0 && vba <= capB + tolerance
    if (!okAB || !okBA) return null
    return { ab: vab, ba: vba }
  } catch {
    return null
  } finally {
    if (cab !== undefined) { try { kernel.release(cab) } catch { /* ignore */ } }
    if (cba !== undefined) { try { kernel.release(cba) } catch { /* ignore */ } }
  }
}

function residualSideFromHandles(
  kernel: OcctKernel,
  handles: ShapeHandle[],
  tolerance: number,
  captureStep: boolean,
  reason?: string,
  bboxPrecision: BboxPrecision = 'precise',
): ResidualStepSide {
  if (reason !== undefined) {
    for (const h of handles) { try { kernel.release(h) } catch { /* ignore */ } }
    return { status: 'unavailable', volume: 0, bbox: null, centerOfMass: null, solids: 0, nonEmpty: false, reason }
  }
  if (handles.length === 0) {
    return { status: 'measured', volume: 0, bbox: null, centerOfMass: null, solids: 0, nonEmpty: false }
  }
  let compound: ShapeHandle | undefined
  try {
    const shape = handles.length === 1 ? handles[0]! : (compound = kernel.makeCompound(handles))
    let volume = 0
    try { volume = kernel.getVolume(shape) } catch { /* keep 0 */ }
    let bbox: BrepBoundingBox | null = null
    let com: BrepVec3 | null = null
    let solids = 0
    try { bbox = compareBBox(kernel, shape, bboxPrecision) } catch { /* optional */ }
    try { com = kernel.getCenterOfMass(shape) } catch { /* optional */ }
    try { solids = countSubShapes(kernel, shape, 'solid') } catch { /* optional */ }
    let step: string | undefined
    if (captureStep) {
      try { step = kernel.exportStep(shape) } catch { step = undefined }
    }
    return {
      status: 'measured',
      volume,
      bbox,
      centerOfMass: com,
      solids,
      nonEmpty: volume > tolerance,
      ...(step !== undefined ? { step } : {}),
    }
  } finally {
    if (compound !== undefined) { try { kernel.release(compound) } catch { /* ignore */ } }
    for (const h of handles) { try { kernel.release(h) } catch { /* ignore */ } }
  }
}

/**
 * Compute per-direction residual solids for `A-minus-B` / `B-minus-A`.
 * Multi-solid inputs are paired by nearest COM and cut per member (solid-vs-solid
 * cuts stay exact where whole-compound cuts degenerate); unmatched solids go to
 * their side's residual whole. Returns residual STEP text when `captureStep`.
 */
function computeResidualSteps(
  kernel: OcctKernel,
  shapeA: ShapeHandle,
  shapeB: ShapeHandle,
  tolerance: number,
  captureStep: boolean,
  pairingStrategy: PairingStrategy = 'fingerprint',
  bboxPrecision: BboxPrecision = 'precise',
): ResidualStepsReport {
  const solidsA = kernel.getSubShapes(shapeA, 'solid')
  const solidsB = kernel.getSubShapes(shapeB, 'solid')
  const handlesAB: ShapeHandle[] = []
  const handlesBA: ShapeHandle[] = []
  let failedAB = false
  let failedBA = false
  try {
    if (solidsA.length === 0 || solidsB.length === 0) {
      // Face-only shapes: fall back to whole-shape cuts.
      try {
        const cab = kernel.cut(shapeA, shapeB)
        const cba = kernel.cut(shapeB, shapeA)
        const vab = kernel.getVolume(cab)
        const vba = kernel.getVolume(cba)
        if (kernel.isValid(cab) && Number.isFinite(vab) && vab >= 0) handlesAB.push(cab)
        else { failedAB = true; kernel.release(cab) }
        if (kernel.isValid(cba) && Number.isFinite(vba) && vba >= 0) handlesBA.push(cba)
        else { failedBA = true; kernel.release(cba) }
      } catch {
        failedAB = true
        failedBA = true
      }
    } else {
      const metricsA = solidsA.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
      const metricsB = solidsB.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
      const pairing = pairSolidHandlesByFingerprint(
        kernel,
        solidsA,
        solidsB,
        metricsA,
        metricsB,
        pairingStrategy,
        bboxPrecision,
      )
      for (const [ai, bi] of pairing.pairs) {
        const a = solidsA[ai]!
        const b = solidsB[bi]!
        const capA = Math.max(metricsA[ai]!.volume, 0)
        const capB = Math.max(metricsB[bi]!.volume, 0)
        let cab: ShapeHandle | undefined
        let cba: ShapeHandle | undefined
        try {
          cab = kernel.cut(a, b)
          cba = kernel.cut(b, a)
          const vab = kernel.getVolume(cab)
          const vba = kernel.getVolume(cba)
          const okAB = kernel.isValid(cab) && Number.isFinite(vab) && vab >= 0 && vab <= capA + tolerance
          const okBA = kernel.isValid(cba) && Number.isFinite(vba) && vba >= 0 && vba <= capB + tolerance
          if (okAB) {
            if (vab > tolerance) { handlesAB.push(cab); cab = undefined }
            else { kernel.release(cab); cab = undefined }
          } else {
            failedAB = true
            kernel.release(cab); cab = undefined
          }
          if (okBA) {
            if (vba > tolerance) { handlesBA.push(cba); cba = undefined }
            else { kernel.release(cba); cba = undefined }
          } else {
            failedBA = true
            kernel.release(cba); cba = undefined
          }
        } catch {
          failedAB = true
          failedBA = true
          if (cab !== undefined) { try { kernel.release(cab) } catch { /* ignore */ } }
          if (cba !== undefined) { try { kernel.release(cba) } catch { /* ignore */ } }
        }
      }
      for (const ai of pairing.onlyA) handlesAB.push(solidsA[ai]!)
      for (const bi of pairing.onlyB) handlesBA.push(solidsB[bi]!)
      // Only the leftover whole solids moved into residual lists are owned there;
      // paired originals are still released by the finally block below.
      for (const ai of pairing.onlyA) solidsA[ai] = undefined as never
      for (const bi of pairing.onlyB) solidsB[bi] = undefined as never
    }
    const aMinusB = residualSideFromHandles(
      kernel,
      handlesAB,
      tolerance,
      captureStep,
      failedAB ? 'paired residual cut unavailable (invalid or implausible A-minus-B result)' : undefined,
      bboxPrecision,
    )
    const bMinusA = residualSideFromHandles(
      kernel,
      handlesBA,
      tolerance,
      captureStep,
      failedBA ? 'paired residual cut unavailable (invalid or implausible B-minus-A result)' : undefined,
      bboxPrecision,
    )
    return { aMinusB, bMinusA }
  } finally {
    for (const s of solidsA) if (s !== undefined) { try { kernel.release(s) } catch { /* ignore */ } }
    for (const s of solidsB) if (s !== undefined) { try { kernel.release(s) } catch { /* ignore */ } }
  }
}

const COMMON_OP = 2 as Parameters<OcctKernel['booleanOp']>[0]
const GLUE_SHIFT = 1 as NonNullable<Parameters<OcctKernel['booleanOp']>[3]>['glue']
const GLUE_FULL = 2 as NonNullable<Parameters<OcctKernel['booleanOp']>[3]>['glue']

/**
 * Fast equivalence proof for two single solids: one glued intersection volume
 * implies both directed residuals (volA - volCommon, volB - volCommon). Accepted
 * when the result is valid and both residuals are within tolerance; a valid
 * near-full intersection with large residual rejects directly; any failure
 * returns null so the caller runs the legacy bidirectional cuts.
 */
type CommonEquivalence =
  | { equivalent: true; volAB: number; volBA: number; glue: 'full' | 'shift' }
  | { equivalent: false; volAB: number; volBA: number; glue: 'full' | 'shift' }

function tryCommonEquivalence(
  kernel: OcctKernel,
  scope: HandleScope,
  shapeA: ShapeHandle,
  shapeB: ShapeHandle,
  volA: number,
  volB: number,
  tolerance: number,
): CommonEquivalence | null {
  if (!(volA > 0 && volB > 0) || typeof kernel.booleanOp !== 'function') return null
  const cap = Math.min(volA, volB)
  // 布尔积分的数值噪声可略高于绝对容差（相对体积 ~1e-7 级），但远小于
  // volumeRelativeTolerance（1e-4）。给等价门加一个极紧的相对噪声带宽，
  // 避免把数值噪声误判为不等价而退回昂贵的双向 cut。
  const noiseTolerance = Math.max(tolerance, cap * 1e-6)
  // 已取得有效公共体但残余显著超过容差/体积门限时，可直接作为「不等价」证据，
  // 不必回退到昂贵的双向 cut；阈值留足布尔算法误差余量，只拦明显差异。
  const mismatchThreshold = Math.max(tolerance * 10, cap * 1e-4)
  let bestMismatch: { volAB: number; volBA: number; glue: 'full' | 'shift'; residual: number } | null = null
  for (const [glue, label] of [[GLUE_FULL, 'full'], [GLUE_SHIFT, 'shift']] as const) {
    let handle: ShapeHandle | undefined
    try {
      const created = kernel.booleanOp(COMMON_OP, [shapeA], [shapeB], { glue })
      handle = scope.track(created.result)
      if (!kernel.isValid(handle)) continue
      const vc = kernel.getVolume(handle)
      if (!Number.isFinite(vc) || vc < -tolerance || vc > cap + tolerance) continue
      const volAB = Math.max(0, volA - vc)
      const volBA = Math.max(0, volB - vc)
      if (volAB <= noiseTolerance && volBA <= noiseTolerance) {
        return { equivalent: true, volAB, volBA, glue: label }
      }
      const residual = Math.max(volAB, volBA)
      // 只有公共体体积接近较小输入体积时才把大残余当成「不等价」证据：
      // 退化相切件（如 clamp）内核可能返回 valid 但体积为 0 的公共体，
      // 这类结果必须交回 perturbation 降级通道判定，不能据此拒绝等价。
      if (vc >= cap * 0.99 && (!bestMismatch || residual < bestMismatch.residual)) {
        bestMismatch = { volAB, volBA, glue: label, residual }
        // 公共体已占较小实体体积 99% 以上且残余显著超过门限：几何差异已判定，
        // 无需再尝试第二种 glue（在齿轮类 B-spline 实体上单次已约 16s）。
        if (residual > mismatchThreshold) {
          return { equivalent: false, volAB, volBA, glue: label }
        }
      }
    } catch {
      // try next glue mode / fall back to cuts
    } finally {
      if (handle !== undefined) {
        try { scope.release(handle) } catch { /* ignore */ }
      }
    }
  }
  if (bestMismatch && bestMismatch.residual > mismatchThreshold) {
    return { equivalent: false, volAB: bestMismatch.volAB, volBA: bestMismatch.volBA, glue: bestMismatch.glue }
  }
  return null
}

/**
 * Compare two STEP payloads for geometric equivalence (buffer level).
 *
 * Environment-agnostic: it only needs an initialized OCCT kernel (`initOcctWasm`
 * resolves the WASM from node_modules under Node, and takes the host-injected
 * loader in the browser). Handles are created and released inside this call;
 * none escape, so nothing has to cross a thread boundary.
 *
 * @param a - Reference side bytes plus an optional report label.
 * @param b - Candidate side bytes plus an optional report label.
 * @param options - Comparison tolerances and pose mode.
 * @returns Detailed comparison result with per-metric match status.
 * @throws Error with `code: 'E_OCCT_NOT_INITIALIZED'` when the kernel is absent.
 */
export async function compareStepBuffers(
  a: StepSource,
  b: StepSource,
  options: CompareOptions = {},
): Promise<StepCompareResult> {
  const opts = { ...DEFAULT_OPTIONS, ...options }
  validateCompareOptions(options)
  const kernel = await initKernel()
  const scope = new HandleScope(kernel)
  try {
    return await runCompare(kernel, scope, a, b, opts)
  } finally {
    // Exception path safety: every still-tracked handle is released here.
    scope.dispose()
  }
}

/**
 * Body of a comparison. Split out so the caller can own one `try/finally`
 * around the whole handle lifetime without re-indenting the algorithm.
 *
 * @param kernel - Initialized OCCT kernel.
 * @param scope - Handle scope owned by the caller (released there).
 * @param a - Reference side.
 * @param b - Candidate side.
 * @param opts - Fully defaulted options.
 * @returns The comparison result.
 */
async function runCompare(
  kernel: OcctKernel,
  scope: HandleScope,
  a: StepSource,
  b: StepSource,
  opts: Required<Pick<CompareOptions, 'linearTolerance' | 'volumeRelativeTolerance' | 'booleanVolumeTolerance' | 'strictTopology'>> & CompareOptions,
): Promise<StepCompareResult> {

  const labelA = a.label ?? '<bufferA>'
  const labelB = b.label ?? '<bufferB>'
  const details: string[] = []
  const pairingStrategy: PairingStrategy = opts.pairingStrategy ?? 'fingerprint'
  let effectivePairingStrategy: PairingStrategy = pairingStrategy
  const bboxPrecision: BboxPrecision = opts.bboxPrecision ?? 'precise'
  const topologyShapeMatchMode = opts.topologyShapeMatch ?? 'off'

  opts.onProgress?.('importA')
  const shapeA = scope.track(kernel.importStep(toExactArrayBuffer(a.data)))
  opts.onProgress?.('importB')
  let shapeB = scope.track(kernel.importStep(toExactArrayBuffer(b.data)))
  opts.onProgress?.('metrics')

  // P7/D3: canonical-pose pre-alignment. Two legal solutions of an
  // underdetermined constraint set differ only by the twist about the free
  // axis; scan that twist to the minimal-difference angle before the
  // rotation-sensitive metrics. Invariants (topology/volume/COM) are unchanged
  // by a rotation about the axis through B's COM, so computing them before or
  // after this alignment is equivalent — do it before, once.
  let canonicalTwistAngle: number | undefined
  // Pairing map from the canonical scan (B-side solid index → A-side index):
  // the final boolean diff uses PER-MEMBER paired cuts — the occt-wasm kernel's
  // compound-vs-compound cut returns IMPOSSIBLE volumes under 0.33.6 (> the
  // shape's own volume, probe-verified) while solid-vs-solid cuts are exact.
  let pairing: number[] | null = null
  if (opts.poseMode === 'canonical-pose') {
    if (!opts.canonicalFreeAxis && !opts.canonicalFreeTranslation) {
      throw new Error("poseMode 'canonical-pose' requires canonicalFreeAxis (or canonicalFreeTranslation for a sliding DOF)")
    }
  }
  // P8 translation mode (sliding DOF): scan offsets along the free axis
  // instead of twists. PER-MEMBER-GROUP like the twist scan — the fixed root
  // members must NOT ride (nested_assy: sliding everything moved the anchored
  // b1 too and only half the bbox matched). Split into solids, pair by COM,
  // slide each group independently to the minimal member-bbox diff.
  if (opts.poseMode === 'canonical-pose' && opts.canonicalFreeTranslation) {
    const fx = opts.canonicalFreeTranslation.x
    const fy = opts.canonicalFreeTranslation.y
    const fz = opts.canonicalFreeTranslation.z
    const flen = Math.hypot(fx, fy, fz)
    if (!(flen > 0)) throw new Error('canonicalFreeTranslation must be a nonzero direction')
    const dir: BrepVec3 = { x: fx / flen, y: fy / flen, z: fz / flen }
    const slideBy = (shape: ShapeHandle, t: number): ShapeHandle =>
      kernel.transform(shape, [1, 0, 0, dir.x * t, 0, 1, 0, dir.y * t, 0, 0, 1, dir.z * t])

    const solidsA = scope.trackAll(kernel.getSubShapes(shapeA, 'solid'))
    const solidsB = scope.trackAll(kernel.getSubShapes(shapeB, 'solid'))
    if (solidsA.length !== solidsB.length || solidsA.length === 0) {
      throw new Error(`canonical-pose: solid count mismatch (A=${solidsA.length}, B=${solidsB.length}) — per-group alignment needs 1:1 solids`)
    }
    const groups = opts.canonicalRigidGroups ?? solidsB.map((_, i) => [i])
    const aligned: ShapeHandle[] = new Array(solidsB.length)
    const usedA = new Set<number>()
    const bboxWhole = compareBBox(kernel, shapeA, bboxPrecision)
    const span = Math.max(
      bboxWhole.xmax - bboxWhole.xmin, bboxWhole.ymax - bboxWhole.ymin, bboxWhole.zmax - bboxWhole.zmin,
    ) * 2
    for (const group of groups) {
      // Translation-mode pairing CANNOT use nearest-COM: a sliding DOF moves
      // members farther than their mutual spacing (nested_assy: cand b2 sits
      // 2.3 from ref b1 but 4 from its true partner ref b2) — pair by BEST
      // SLIDE instead: for each unused A candidate, scan the slide and keep
      // the (candidate, offset) with the minimal member-bbox diff.
      const aCompound0 = group.length === 1 ? null : kernel.makeCompound(group.map((gi) => solidsB[gi]!))
      const bboxB0 = compareBBox(kernel, aCompound0 ?? solidsB[group[0]!]!, bboxPrecision)
      if (aCompound0) scope.release(aCompound0)
      let ai = -1
      let bestT = 0
      let bestDiff = Infinity
      for (let cand0 = 0; cand0 < solidsA.length; cand0++) {
        if (usedA.has(cand0)) continue
        const aIdxs = group.map((gi) => cand0 + gi - group[0]!)
        if (aIdxs[aIdxs.length - 1]! >= solidsA.length) continue
        const aC = aIdxs.length === 1 ? null : kernel.makeCompound(aIdxs.map((i) => solidsA[i]!))
        const bboxA = compareBBox(kernel, aC ?? solidsA[aIdxs[0]!]!, bboxPrecision)
        if (aC) scope.release(aC)
        const diffTo = (t: number): number => Math.max(
          Math.abs(bboxA.xmin - (bboxB0.xmin + dir.x * t)), Math.abs(bboxA.xmax - (bboxB0.xmax + dir.x * t)),
          Math.abs(bboxA.ymin - (bboxB0.ymin + dir.y * t)), Math.abs(bboxA.ymax - (bboxB0.ymax + dir.y * t)),
          Math.abs(bboxA.zmin - (bboxB0.zmin + dir.z * t)), Math.abs(bboxA.zmax - (bboxB0.zmax + dir.z * t)),
        )
        let localT = 0
        let localD = diffTo(0)
        for (let t = -span; t <= span; t += 0.05) {
          const d = diffTo(t)
          if (d < localD - 1e-12) { localD = d; localT = t }
        }
        if (localD < bestDiff - 1e-12) { bestDiff = localD; bestT = localT; ai = cand0 }
      }
      for (let gi = 0; gi < group.length; gi++) {
        usedA.add(ai! + gi)
        if (!pairing) pairing = new Array(solidsB.length)
        pairing[group[gi]!] = ai! + gi
      }
      const aIdxs = group.map((gi) => ai! + gi - group[0]!)
      const aCompound = aIdxs.length === 1 ? null : kernel.makeCompound(aIdxs.map((i) => solidsA[i]!))
      const bboxMemberA = compareBBox(kernel, aCompound ?? solidsA[aIdxs[0]!]!, bboxPrecision)
      if (aCompound) scope.release(aCompound)
      const diffAt = (t: number): number => {
        const handles = group.map((gi) => slideBy(solidsB[gi]!, t))
        const moved = handles.length === 1 ? null : kernel.makeCompound(handles)
        const b = compareBBox(kernel, moved ?? handles[0]!, bboxPrecision)
        if (moved) scope.release(moved)
        for (const h of handles) scope.release(h)
        return Math.max(
          Math.abs(bboxMemberA.xmin - b.xmin), Math.abs(bboxMemberA.xmax - b.xmax),
          Math.abs(bboxMemberA.ymin - b.ymin), Math.abs(bboxMemberA.ymax - b.ymax),
          Math.abs(bboxMemberA.zmin - b.zmin), Math.abs(bboxMemberA.zmax - b.zmax),
        )
      }
      // Refine the paired (candidate, offset) with the kernel-measured diff,
      // then skip the slide entirely if it doesn't beat the un-moved pose
      // (avoid chasing noise on already-aligned members).
      let lo = bestT - 0.1
      let hi = bestT + 0.1
      for (let i = 0; i < 40; i++) {
        const m1 = lo + (hi - lo) * 0.382
        const m2 = lo + (hi - lo) * 0.618
        if (diffAt(m1) < diffAt(m2)) hi = m2
        else lo = m1
      }
      bestT = (lo + hi) / 2
      const d0 = diffAt(0)
      if (d0 <= diffAt(bestT) + 1e-12) bestT = 0 // already aligned: no slide (avoid chasing noise)
      details.push(`canonical-pose: translation B${JSON.stringify(group)} -> A offset ${ai}, slide ${bestT.toFixed(4)} along (${dir.x.toFixed(3)},${dir.y.toFixed(3)},${dir.z.toFixed(3)})`)
      for (const gi of group) {
        aligned[gi] = slideBy(solidsB[gi]!, bestT)
        scope.release(solidsB[gi]!)
      }
    }
    for (const s of solidsA) scope.release(s)
    scope.release(shapeB)
    shapeB = scope.track(solidsB.length === 1 ? aligned[0]! : kernel.makeCompound(aligned))
    canonicalTwistAngle = 0
  }

  if (opts.poseMode === 'canonical-pose' && opts.canonicalFreeAxis) {
    const ux = opts.canonicalFreeAxis.x
    const uy = opts.canonicalFreeAxis.y
    const uz = opts.canonicalFreeAxis.z
    const len = Math.hypot(ux, uy, uz)
    if (!(len > 0)) throw new Error('canonicalFreeAxis must be a nonzero direction')
    const axis: BrepVec3 = { x: ux / len, y: uy / len, z: uz / len }

    // The free twist acts PER-MEMBER around the member's own constraint anchor
    // — a single rigid twist of the whole compound cannot absorb it (a compound
    // COM or anchor pivot that is off a member's twist axis translates that
    // member while rotating). So split both compounds into solids and align
    // each B solid independently: rotate it about its own COM (twist axis
    // through a member's FixedPoint anchor passes through the member's COM for
    // unary constraints) to the minimal-bbox-diff angle vs the whole A.
    const solidsA = scope.trackAll(kernel.getSubShapes(shapeA, 'solid'))
    const solidsB = scope.trackAll(kernel.getSubShapes(shapeB, 'solid'))
    if (solidsA.length !== solidsB.length || solidsA.length === 0) {
      throw new Error(`canonical-pose: solid count mismatch (A=${solidsA.length}, B=${solidsB.length}) — per-member alignment needs 1:1 solids`)
    }

    const rotAbout = (shape: ShapeHandle, deg: number, pivot: BrepVec3): ShapeHandle => {
      const a = (deg * Math.PI) / 180
      const c = Math.cos(a)
      const s = Math.sin(a)
      const t = 1 - c
      const r00 = c + axis.x * axis.x * t
      const r01 = axis.x * axis.y * t - axis.z * s
      const r02 = axis.x * axis.z * t + axis.y * s
      const r10 = axis.y * axis.x * t + axis.z * s
      const r11 = c + axis.y * axis.y * t
      const r12 = axis.y * axis.z * t - axis.x * s
      const r20 = axis.z * axis.x * t - axis.y * s
      const r21 = axis.z * axis.y * t + axis.x * s
      const r22 = c + axis.z * axis.z * t
      const tx = pivot.x - (r00 * pivot.x + r01 * pivot.y + r02 * pivot.z)
      const ty = pivot.y - (r10 * pivot.x + r11 * pivot.y + r12 * pivot.z)
      const tz = pivot.z - (r20 * pivot.x + r21 * pivot.y + r22 * pivot.z)
      return kernel.transform(shape, [r00, r01, r02, tx, r10, r11, r12, ty, r20, r21, r22, tz])
    }

    // Pair each B solid with its nearest A solid (COM distance) — ordering in
    // a STEP compound is not guaranteed to match the solver's member order.
    // Rigid groups (canonicalRigidGroups, default singleton per solid) are
    // paired and rotated AS A UNIT: one angle about one pivot for all group
    // members, preserving each member's internal rigid relations.
    const groups = opts.canonicalRigidGroups ?? solidsB.map((_, i) => [i])
    const metricsA = solidsA.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
    const metricsB = solidsB.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
    const groupMatch = matchRigidGroups(kernel, solidsA, solidsB, metricsA, metricsB, groups, pairingStrategy)
    if (groupMatch.fallbackReason) {
      details.push(`canonical-pose: rigid-group pairing fell back to 'com' (${groupMatch.fallbackReason})`)
      effectivePairingStrategy = 'com'
    } else {
      details.push(`canonical-pose: rigid-group pairing strategy=${groupMatch.strategy}`)
    }
    const aligned: ShapeHandle[] = new Array(solidsB.length)
    const usedA = new Set<number>()
    let maxAbsTwist = 0
    for (let groupIdx = 0; groupIdx < groups.length; groupIdx++) {
      const group = groups[groupIdx]!
      const ai = groupMatch.anchors[groupIdx]!
      if (ai < 0) {
        throw new Error(`canonical-pose: no A-side anchor for rigid group B${JSON.stringify(group)}`)
      }
      const sbFirst = solidsB[group[0]]
      const com = kernel.getCenterOfMass(sbFirst)
      // Group-order invariant: `ai` is the A-side group's FIRST index; each
      // B member maps to `ai + (gi - group[0])` (same relative layout).
      for (const gi of group) {
        const aIdx = ai + (gi - group[0])
        usedA.add(aIdx)
        if (!pairing) pairing = new Array(solidsB.length)
        pairing[group[gi]!] = aIdx
      }
      // Scan the twist about the member's own COM (pivot override applies when
      // the anchor is off-COM); MEMBER-vs-MEMBER bbox — aligning one member
      // against the whole-assembly bbox would chase the wrong optimum. For
      // multi-solid groups the member's bbox spans all its solids.
      // 2° grid + golden-section refine.
      // Pivot resolution (P7/D5): per-solid annotation (canonicalMemberPivots
      // at the group's first solid index) overrides the single canonicalPivot,
      // which overrides the group's first-solid COM. Mixed-member exports
      // (root compound with b1+b2+b3) need per-member anchors — one pivot
      // cannot align members anchored at different points.
      const mp = opts.canonicalMemberPivots?.[group[0]]
      const pv = mp ?? opts.canonicalPivot ?? com
      // For grouped members pair by group: build the A-side bbox from the
      // corresponding group of A solids (same relative layout).
      const aIdxs = group.map((gi) => ai + gi - group[0])
      const aCompound = aIdxs.length === 1 ? null : kernel.makeCompound(aIdxs.map((i) => solidsA[i]))
      const bboxMemberA = compareBBox(kernel, aCompound ?? solidsA[aIdxs[0]], bboxPrecision)
      const comMemberA = kernel.getCenterOfMass(aCompound ?? solidsA[aIdxs[0]])
      if (aCompound) scope.release(aCompound)
      const diffAtDeg = (deg: number): number => {
        // Rotate the WHOLE group as one rigid unit and measure its combined bbox.
        // PLUS the group-COM distance: bbox diff is EVEN in the twist angle
        // (±θ give identical bboxes) and the ascending grid scan picks the
        // wrong sign on ties (observed: subassy2 boolean diff 0.21 after a
        // "perfect" bbox 1e-7 alignment — geometry twisted the wrong way).
        // The member COM orbits the axis for off-axis members, so |ΔCOM| has a
        // unique minimum at the true angle (odd component breaks the tie);
        // on-axis members (COM on the twist axis) give ΔCOM ≈ 0 for both signs
        // and are unaffected.
        const rotHandles = group.map((gi) => rotAbout(solidsB[gi], deg, pv))
        const rotCompound = rotHandles.length === 1 ? null : kernel.makeCompound(rotHandles)
        const b = compareBBox(kernel, rotCompound ?? rotHandles[0], bboxPrecision)
        const c = kernel.getCenterOfMass(rotCompound ?? rotHandles[0])
        // Boolean cut is the DECISIVE objective: the bbox objective is
        // degenerate for prismatic members (a 1x1x2 box's bbox is nearly
        // invariant under ~90° twist about its long axis — the sharp true
        // minimum at 9.31° loses to the flat degenerate basin at 80.7° on a
        // 2° grid), while cut volume is ~0 only where the geometry ACTUALLY
        // coincides. MUST run before the releases below (cutting released
        // handles raises INVALID_SHAPE_ID).
        const aC = aIdxs.length === 1 ? solidsA[aIdxs[0]] : kernel.makeCompound(aIdxs.map((i) => solidsA[i]))
        const bC = rotCompound ?? rotHandles[0]
        let cutVol: number
        // Exception safety: a cut that throws must not skip the releases.
        // The cut results are tracked so the outer `finally` still reclaims them.
        try {
          const cutAB = scope.track(kernel.cut(aC as never, bC as never))
          const cutBA = scope.track(kernel.cut(bC as never, aC as never))
          cutVol = kernel.getVolume(cutAB) + kernel.getVolume(cutBA)
          // Release the cut results — the scan evaluates ~1800 cuts per case;
          // leaking them floods the handle table (occt-wasm may recycle IDs,
          // silently corrupting later cuts).
          scope.release(cutAB)
          scope.release(cutBA)
        } finally {
          if (aIdxs.length > 1) scope.release(aC)
          if (rotCompound) scope.release(rotCompound)
          for (const h of rotHandles) scope.release(h)
        }
        const bboxDiffLocal = Math.max(
          Math.abs(bboxMemberA.xmin - b.xmin), Math.abs(bboxMemberA.xmax - b.xmax),
          Math.abs(bboxMemberA.ymin - b.ymin), Math.abs(bboxMemberA.ymax - b.ymax),
          Math.abs(bboxMemberA.zmin - b.zmin), Math.abs(bboxMemberA.zmax - b.zmax),
        )
        const comDist = Math.hypot(comMemberA.x - c.x, comMemberA.y - c.y, comMemberA.z - c.z)
        return Math.max(bboxDiffLocal, comDist, cutVol)
      }
      let bestDeg = 0
      let bestDiff = diffAtDeg(0)
      for (let deg = 2; deg < 360; deg += 2) {
        const d = diffAtDeg(deg)
        if (d < bestDiff - 1e-12) { bestDiff = d; bestDeg = deg }
        // Tie-break (0.33.6 regression): the bbox objective is degenerate for
        // prismatic members — a 1x1x2 box at ±small twist and at ~90° give
        // EQUAL minima (COM tie-break is void when the COM sits ON the pivot).
        // Among equal-minimum candidates prefer the SMALLEST |angle|: the free
        // twist is by definition a small pose correction, while the ~90°
        // twin is a bbox-simplicity illusion that misaligns the actual
        // geometry (boolean diff 5 mm³ despite a "perfect" 8.6e-8 bbox).
        else if (Math.abs(d - bestDiff) <= 1e-12 && Math.min(Math.abs(deg), Math.abs(deg - 360)) < Math.min(Math.abs(bestDeg), Math.abs(bestDeg - 360))) {
          bestDiff = Math.min(bestDiff, d)
          bestDeg = deg
        }
      }
      let lo = bestDeg - 2
      let hi = bestDeg + 2
      for (let i = 0; i < 40; i++) {
        const m1 = lo + (hi - lo) * 0.382
        const m2 = lo + (hi - lo) * 0.618
        if (diffAtDeg(m1) < diffAtDeg(m2)) hi = m2
        else lo = m1
      }
      let angle = (lo + hi) / 2
      // P7/D4 refine ①: if the refined optimum still misses the tolerance,
      // the coarse 2° grid may have bracketed the wrong cell (bbox diff is
      // not unimodal in the twist angle). Re-scan ±1° around the current
      // best at 0.02° steps to catch a sharper minimum nearby.
      let fine = diffAtDeg(angle)
      if (fine > 1e-3) {
        const base = angle
        for (let d = -1; d <= 1; d += 0.02) {
          const cand = base + d
          const dd = diffAtDeg(cand)
          if (dd < fine) { fine = dd; angle = cand }
        }
      }
      if (Math.abs(angle) > Math.abs(maxAbsTwist)) maxAbsTwist = angle
      details.push(
        `canonical-pose: group B${JSON.stringify(group)} -> A offset ${ai}, twist ${angle.toFixed(3)}° about pivot (${pv.x.toFixed(3)},${pv.y.toFixed(3)},${pv.z.toFixed(3)}), scan min diff ${fine.toExponential(3)}`,
      )
      // One angle about one pivot for the WHOLE group (rigid unit).
      for (const gi of group) {
        aligned[gi] = rotAbout(solidsB[gi], angle, pv)
        scope.release(solidsB[gi])
      }
    }
    for (const s of solidsA) scope.release(s)
    scope.release(shapeB)
    shapeB = scope.track(solidsB.length === 1 ? aligned[0]! : kernel.makeCompound(aligned))
    canonicalTwistAngle = maxAbsTwist
    details.push(`canonical-pose: per-member twist about (${axis.x.toFixed(4)},${axis.y.toFixed(4)},${axis.z.toFixed(4)}), max |twist| ${maxAbsTwist.toFixed(3)}°`)
  }

  // 1. Bounding box
  const bboxA = compareBBox(kernel, shapeA, bboxPrecision)
  const bboxB = compareBBox(kernel, shapeB, bboxPrecision)
  const bboxDiff = bboxMaxDiff(bboxA, bboxB)
  const bboxMatch = bboxDiff <= opts.linearTolerance
  const bboxDiagonal = Math.hypot(
    bboxA.xmax - bboxA.xmin,
    bboxA.ymax - bboxA.ymin,
    bboxA.zmax - bboxA.zmin,
  )
  // Center-of-mass comparison adds a scale-relative floor: BRepGProp Gauss
  // integration on trimmed non-analytic surfaces (e.g. SURFACE_OF_REVOLUTION vs
  // SPHERICAL_SURFACE with identical geometry) carries ~1e-4 mm phase noise on
  // ~100 mm parts, which is quadrature noise rather than a geometric difference.
  const comTolerance = Math.max(opts.linearTolerance, 1e-6 * bboxDiagonal)
  details.push(`bbox diff: ${bboxDiff.toExponential(3)} mm (tol ${opts.linearTolerance})`)

  // 2. Topology (needed to decide whether volume/COM/boolean are meaningful)
  const topoA = getTopologyStats(kernel, shapeA)
  const topoB = getTopologyStats(kernel, shapeB)
  const topoMatch = topologyMatch(topoA, topoB, opts.strictTopology)
  details.push(`topology: A(f=${topoA.faces},e=${topoA.edges},v=${topoA.vertices},s=${topoA.solids}) B(f=${topoB.faces},e=${topoB.edges},v=${topoB.vertices},s=${topoB.solids})`)

  // 3. Volume / COM / boolean difference: only meaningful when BOTH shapes
  // contain solids or faces (e.g. `siblings(..., "Vertex", ...)` yields a
  // pure edges compound; BRepGProp volume / BRepAlgoAPI_Cut throw on those).
  const hasMass =
    (topoA.solids > 0 || topoA.faces > 0) && (topoB.solids > 0 || topoB.faces > 0)
  let volA = 0
  let volB = 0
  let volDiff = 0
  let volPct = 0
  let volMatch = true
  let comA: BrepVec3 = { x: 0, y: 0, z: 0 }
  let comB: BrepVec3 = { x: 0, y: 0, z: 0 }
  let comDiff = 0
  let comMatch = true
  let volAB = 0
  let volBA = 0
  let boolMatch = true
  let booleanStatus: 'measured' | 'unavailable' | undefined
  let booleanMethod: 'perturbed' | undefined
  let commonFastUsed = false
  let booleanGateTolerance = opts.booleanVolumeTolerance
  let booleanPerturbation: StepCompareResult['booleanDiff']['perturbation']
  let booleanDegenerateReason: StepCompareResult['booleanDiff']['degenerateReason']
  let booleanDegenerateSuspect = false
  let booleanAttempts = 0

  const emitMetrics = (): void => {
    opts.onMetrics?.({
      labelA,
      labelB,
      fileA: labelA,
      fileB: labelB,
      equivalent: false,
      bbox: { a: bboxA, b: bboxB, match: bboxMatch, maxDiff: bboxDiff },
      volume: { a: volA, b: volB, match: volMatch, diff: volDiff, diffPct: volPct },
      centerOfMass: { a: comA, b: comB, match: comMatch, maxDiff: comDiff },
      topology: {
        a: topoA,
        b: topoB,
        match: topoMatch,
        exactCountsMatch:
          topoA.faces === topoB.faces &&
          topoA.edges === topoB.edges &&
          topoA.vertices === topoB.vertices &&
          topoA.solids === topoB.solids,
      },
      details: [...details],
      ...(canonicalTwistAngle !== undefined
        ? { canonicalPose: { twistAngleDeg: canonicalTwistAngle, twistAngleRad: canonicalTwistAngle * Math.PI / 180, alignedBboxDiff: bboxDiff } }
        : {}),
    })
  }

  if (hasMass) {
    volA = kernel.getVolume(shapeA)
    volB = kernel.getVolume(shapeB)
    volDiff = Math.abs(volA - volB)
    volPct = volA > 0 ? (volDiff / volA) * 100 : 0
    volMatch = volPct <= opts.volumeRelativeTolerance * 100
    details.push(`volume diff: ${volDiff.toExponential(3)} mm³ (${volPct.toFixed(4)}%, tol ${opts.volumeRelativeTolerance * 100}%)`)

    comA = kernel.getCenterOfMass(shapeA)
    comB = kernel.getCenterOfMass(shapeB)
    comDiff = comMaxDiff(comA, comB)
    comMatch = comDiff <= comTolerance
    details.push(`center-of-mass diff: ${comDiff.toExponential(3)} mm (tol ${comTolerance.toExponential(3)}, scale-scaled from bbox diagonal ${bboxDiagonal.toFixed(3)} mm)`)
    emitMetrics()
    opts.onProgress?.('booleanAB')

    // canonical-pose pairing is only meaningful for SOLID compounds — a wire/
    // edge compound (2D parametric curves) has no solids; cutting those
    // HANGS the kernel (testParametricCurve__res_closed probe). hasMass
    // already admits face-only shapes, so require pairing AND solids on both
    // sides before the per-member path.
    const solidCountA = pairing ? countSubShapes(kernel, shapeA, 'solid') : 0
    if (pairing && solidCountA === pairing.length && solidCountA > 0) {
      // canonical-pose path: PER-MEMBER paired cuts. The kernel's
      // compound-vs-compound cut returns impossible volumes under 0.33.6
      // (probe: cut > the shape's own volume) while solid-vs-solid cuts are
      // exact — sum the paired residuals instead of cutting whole compounds.
      const solidsA = scope.trackAll(kernel.getSubShapes(shapeA, 'solid'))
      const solidsB = scope.trackAll(kernel.getSubShapes(shapeB, 'solid'))
      let pairedFailed = false
      for (let bi = 0; bi < pairing.length && !pairedFailed; bi++) {
        const ai = pairing[bi]
        if (ai === undefined) continue
        try {
          const memberCapA = kernel.getVolume(solidsA[ai] as never)
          const memberCapB = kernel.getVolume(solidsB[bi] as never)
          // Tracked so a failing second cut still gets reclaimed by the outer finally.
          const cAB = scope.track(kernel.cut(solidsA[ai] as never, solidsB[bi] as never))
          const cBA = scope.track(kernel.cut(solidsB[bi] as never, solidsA[ai] as never))
          booleanAttempts += 2
          const vab = kernel.getVolume(cAB)
          const vba = kernel.getVolume(cBA)
          const validAB = kernel.isValid(cAB) && Number.isFinite(vab) && vab >= 0 && vab <= memberCapA + opts.booleanVolumeTolerance
          const validBA = kernel.isValid(cBA) && Number.isFinite(vba) && vba >= 0 && vba <= memberCapB + opts.booleanVolumeTolerance
          scope.release(cAB)
          scope.release(cBA)
          if (!validAB || !validBA) {
            pairedFailed = true
            break
          }
          volAB += vab
          volBA += vba
        } catch {
          pairedFailed = true
        }
      }
      for (const s of solidsA) scope.release(s)
      for (const s of solidsB) scope.release(s)
      if (pairedFailed) {
        booleanStatus = 'unavailable'
        boolMatch = true
        details.push('boolean diff: UNAVAILABLE (per-member paired cut invalid or exceeded member volume — gate skipped, audit channel: degenerate-tangent)')
      } else {
        // I-6 fix: boolMatch gate must be set from measured volumes, not left at default true.
        boolMatch = volAB <= opts.booleanVolumeTolerance && volBA <= opts.booleanVolumeTolerance
        details.push(`boolean diff (per-member paired): A-B=${volAB.toExponential(3)} mm³, B-A=${volBA.toExponential(3)} mm³ (absolute mm³, tol ${opts.booleanVolumeTolerance})`)
      }
    } else {
      // B2（2026-10-20）布尔失败降级通道。退化相切几何（双球相切、共面堆叠
      // 盒）上整体 compound cut 会抛错、返回 invalid 残骸（探针
      // probe-b2-sphere-cut：B-A isValid=false）或整体体积假值（A-B = volA
      // 全量）。红线：禁止把失败当 0 或当全量上报——两级降级，仍无有效证据
      // 则标 unavailable（调用方跳过 boolean 门），审计字段必带。
      let measured = false
      const countSolids = (s: ShapeHandle): number => {
        const list = kernel.getSubShapes(s, 'solid')
        for (const h of list) { try { kernel.release(h) } catch { /* ignore */ } }
        return list.length
      }
      const nSolidsA = countSolids(shapeA)
      const nSolidsB = countSolids(shapeB)
      const bMode = opts.booleanMode ?? 'paired'
      let pairedDefaultUsed = false
      if (bMode !== 'whole' && nSolidsA > 1 && nSolidsA === nSolidsB) {
        const solidsA = scope.trackAll(kernel.getSubShapes(shapeA, 'solid'))
        const solidsB = scope.trackAll(kernel.getSubShapes(shapeB, 'solid'))
        const metricsA = solidsA.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
        const metricsB = solidsB.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
        const capsA = metricsA.map((m) => m.volume)
        const capsB = metricsB.map((m) => m.volume)
        const pairingRes = pairSolidHandlesByFingerprint(
          kernel, solidsA, solidsB, metricsA, metricsB, effectivePairingStrategy, bboxPrecision,
        )
        const pairedMap = new Map<number, number>()
        for (const [ai, bi] of pairingRes.pairs) pairedMap.set(bi, ai)
        let pairedOk = pairingRes.onlyA.length === 0 && pairingRes.onlyB.length === 0
        let sab = 0
        let sba = 0
        for (let bi = 0; bi < solidsB.length && pairedOk; bi++) {
          const ai = pairedMap.get(bi) ?? -1
          if (ai < 0) { pairedOk = false; break }
          try {
            const cAB = scope.track(kernel.cut(solidsA[ai]!, solidsB[bi]!))
            const cBA = scope.track(kernel.cut(solidsB[bi]!, solidsA[ai]!))
            booleanAttempts += 2
            const vab = kernel.getVolume(cAB)
            const vba = kernel.getVolume(cBA)
            const okCAB = kernel.isValid(cAB) && Number.isFinite(vab) && vab >= 0 && vab <= capsA[ai]! + opts.booleanVolumeTolerance
            const okCBA = kernel.isValid(cBA) && Number.isFinite(vba) && vba >= 0 && vba <= capsB[bi]! + opts.booleanVolumeTolerance
            scope.release(cAB)
            scope.release(cBA)
            if (!okCAB || !okCBA) { pairedOk = false; break }
            sab += vab
            sba += vba
          } catch {
            pairedOk = false
          }
        }
        for (const s of solidsA) scope.release(s)
        for (const s of solidsB) scope.release(s)
        if (pairedOk) {
          volAB = sab
          volBA = sba
          measured = true
          pairedDefaultUsed = true
          details.push(`boolean diff (per-member paired default): A-B=${volAB.toExponential(3)} mm³, B-A=${volBA.toExponential(3)} mm³ (absolute mm³, tol ${opts.booleanVolumeTolerance})`)
        }
      }
      // 单实体公共交证明只验证体积等价，与拓扑计数/命名是否逐项一致无关；
      // 不要把 topoMatch 作为闸门——顶点/边计数差异（如 B-Rep 重建常见）会迫使
      // 回退到非常慢的双向 cut，而公共交体积残差本身足以严格证明体积等价。
      if (!measured && nSolidsA === 1 && nSolidsB === 1 && bboxMatch && volMatch && comMatch) {
        const fast = tryCommonEquivalence(kernel, scope, shapeA, shapeB, volA, volB, opts.booleanVolumeTolerance)
        if (fast) {
          volAB = fast.volAB
          volBA = fast.volBA
          measured = true
          commonFastUsed = true
          booleanAttempts += 2
          details.push(`boolean diff (single common${fast.equivalent ? '' : ' reject'}, glue=${fast.glue}): A-B=${volAB.toExponential(3)} mm³, B-A=${volBA.toExponential(3)} mm³ (absolute mm³, tol ${opts.booleanVolumeTolerance})`)
        }
      }
      if (!measured) {
      try {
        // Tracked so a throw from the second cut cannot leak the first one.
        const aMinusB = scope.track(kernel.cut(shapeA, shapeB))
        const bMinusA = scope.track(kernel.cut(shapeB, shapeA))
        const okA = kernel.isValid(aMinusB)
        const okB = kernel.isValid(bMinusA)
        const vA = okA ? kernel.getVolume(aMinusB) : NaN
        const vB = okB ? kernel.getVolume(bMinusA) : NaN
        // 不可能值守卫：cut 残差不得超过较小的输入体积（双球相切 A-B 返回
        // 整体 volA = 假值特征）。相等也不可信（整体回退），直接进降级。
        const plausible = (v: number, cap: number) =>
          Number.isFinite(v) && v <= cap + opts.booleanVolumeTolerance
        const cap = Math.min(volA, volB)
        if (okA && okB && plausible(vA, cap) && plausible(vB, cap)) {
          booleanAttempts += 2
          // B2 交叉验证（2026-10-21 补强，infinite_face 全量判卷复发实证）：
          // 内核对退化 cut 的失败形态不定——A-B 返回整体 volA（= cap，"相等
          // 放行"洞）时守卫拦不住。凡某方向宣称"整卷不同"（v ≥ cap − tol），
          // 必须用逐成员配对 cut（solid-vs-solid 精确）复核后采纳。
          // WP-2: BOTH directions claiming whole-volume diff (A−B ≥ cap−tol AND
          // B−A ≥ cap−tol) is logically contradictory (each claims the other is
          // disjoint) → degenerate suspect; skip the per-member shortcut and let
          // the perturbation vote decide.
          const bothWhole = vA >= cap - opts.booleanVolumeTolerance && vB >= cap - opts.booleanVolumeTolerance
          if (bothWhole) {
            booleanDegenerateSuspect = true
            booleanStatus = 'unavailable'
            boolMatch = true
            details.push('boolean diff: UNAVAILABLE (both directions claimed whole-volume diff — degenerate suspect, audit channel: degenerate-suspect)')
          } else if (vA >= cap - opts.booleanVolumeTolerance || vB >= cap - opts.booleanVolumeTolerance) {
            const solidsX = scope.trackAll(kernel.getSubShapes(shapeA, 'solid'))
            const solidsY = scope.trackAll(kernel.getSubShapes(shapeB, 'solid'))
            if (solidsX.length > 0 && solidsX.length === solidsY.length) {
              const comsX = solidsX.map((s) => kernel.getCenterOfMass(s))
              const capsX = solidsX.map((s) => kernel.getVolume(s))
              const capsY = solidsY.map((s) => kernel.getVolume(s))
              const used = new Set<number>()
              let xab = 0
              let xba = 0
              let failed = false
              for (let bi = 0; bi < solidsY.length && !failed; bi++) {
                let ai = -1
                let best = Infinity
                const cb = kernel.getCenterOfMass(solidsY[bi])
                for (let i = 0; i < solidsX.length; i++) {
                  if (used.has(i)) continue
                  const d = Math.hypot(comsX[i].x - cb.x, comsX[i].y - cb.y, comsX[i].z - cb.z)
                  if (d < best) { best = d; ai = i }
                }
                used.add(ai)
                try {
                  const cAB = scope.track(kernel.cut(solidsX[ai] as never, solidsY[bi] as never))
                  const cBA = scope.track(kernel.cut(solidsY[bi] as never, solidsX[ai] as never))
                  booleanAttempts += 2
                  const vab = kernel.getVolume(cAB)
                  const vba = kernel.getVolume(cBA)
                  // Per-member impossible-value guard: a member cut may never exceed
                  // its own member volume (returning the whole member is degenerate).
                  const okCAB = kernel.isValid(cAB) && Number.isFinite(vab) && vab >= 0 && vab <= capsX[ai]! + opts.booleanVolumeTolerance && vab < capsX[ai]! - opts.booleanVolumeTolerance
                  const okCBA = kernel.isValid(cBA) && Number.isFinite(vba) && vba >= 0 && vba <= capsY[bi]! + opts.booleanVolumeTolerance && vba < capsY[bi]! - opts.booleanVolumeTolerance
                  if (!okCAB || !okCBA) throw new Error('degenerate cut')
                  xab += vab
                  xba += vba
                  scope.release(cAB)
                  scope.release(cBA)
                } catch {
                  failed = true
                }
              }
              for (const s of solidsX) scope.release(s)
              for (const s of solidsY) scope.release(s)
              if (failed) {
                booleanStatus = 'unavailable'
                boolMatch = true // 证据缺失 ≠ 不相等；由 vol/bbox/topo 门定级
                details.push('boolean diff: UNAVAILABLE (whole-cut claimed whole-volume diff and per-member cross-check degenerate — gate skipped, audit channel: degenerate-tangent)')
              } else {
                if (
                  xab >= Math.min(capsX.reduce((a, b) => a + b, 0), capsY.reduce((a, b) => a + b, 0)) - opts.booleanVolumeTolerance &&
                  xba >= Math.min(capsX.reduce((a, b) => a + b, 0), capsY.reduce((a, b) => a + b, 0)) - opts.booleanVolumeTolerance
                ) {
                  booleanDegenerateSuspect = true
                  booleanStatus = 'unavailable'
                  boolMatch = true
                  details.push('boolean diff: UNAVAILABLE (per-member cuts also claimed whole-volume diff both ways — degenerate suspect, audit channel: degenerate-suspect)')
                } else {
                  volAB = xab
                  volBA = xba
                  measured = true
                  details.push(`boolean diff (whole-cut cross-checked per-member): A-B=${volAB.toExponential(3)} mm³, B-A=${volBA.toExponential(3)} mm³ (absolute mm³, tol ${opts.booleanVolumeTolerance})`)
                }
              }
            } else {
              volAB = vA
              volBA = vB
              measured = true
            }
          } else {
            volAB = vA
            volBA = vB
            measured = true
          }
        }
        scope.release(aMinusB)
        scope.release(bMinusA)
      } catch {
        // cut 抛错 → 降级
      }
      }
      if (!measured && !booleanDegenerateSuspect) {
        // 二级降级：逐 solid COM 最近配对 cut（infinite_face 双球：pair 精确 0）。
        const solidsA = scope.trackAll(kernel.getSubShapes(shapeA, 'solid'))
        const solidsB = scope.trackAll(kernel.getSubShapes(shapeB, 'solid'))
        if (solidsA.length > 0 && solidsA.length === solidsB.length) {
          const comA = solidsA.map((s) => kernel.getCenterOfMass(s))
          const capsA = solidsA.map((s) => kernel.getVolume(s))
          const capsB = solidsB.map((s) => kernel.getVolume(s))
          const used = new Set<number>()
          let failed = false
          for (let bi = 0; bi < solidsB.length && !failed; bi++) {
            let ai = -1
            let best = Infinity
            const cb = kernel.getCenterOfMass(solidsB[bi])
            for (let i = 0; i < solidsA.length; i++) {
              if (used.has(i)) continue
              const d = Math.hypot(comA[i].x - cb.x, comA[i].y - cb.y, comA[i].z - cb.z)
              if (d < best) { best = d; ai = i }
            }
            used.add(ai)
            try {
              const cAB = scope.track(kernel.cut(solidsA[ai] as never, solidsB[bi] as never))
              const cBA = scope.track(kernel.cut(solidsB[bi] as never, solidsA[ai] as never))
              booleanAttempts += 2
              const vab = kernel.getVolume(cAB)
              const vba = kernel.getVolume(cBA)
              if (!kernel.isValid(cAB) || !kernel.isValid(cBA)) throw new Error('degenerate cut')
              if (!Number.isFinite(vab) || !Number.isFinite(vba) || vab < 0 || vba < 0) throw new Error('degenerate cut')
              if (vab > capsA[ai]! + opts.booleanVolumeTolerance || vba > capsB[bi]! + opts.booleanVolumeTolerance) throw new Error('degenerate cut')
              volAB += vab
              volBA += vba
              scope.release(cAB)
              scope.release(cBA)
            } catch {
              failed = true
              volAB = 0
              volBA = 0
            }
          }
          if (failed) {
            booleanStatus = 'unavailable'
            details.push('boolean diff: UNAVAILABLE (whole-compound and per-member cuts both degenerate — gate skipped, audit channel: degenerate-tangent)')
          } else {
            details.push(`boolean diff (per-member fallback): A-B=${volAB.toExponential(3)} mm³, B-A=${volBA.toExponential(3)} mm³ (absolute mm³, tol ${opts.booleanVolumeTolerance})`)
          }
        } else {
          booleanStatus = 'unavailable'
          details.push('boolean diff: UNAVAILABLE (whole-compound cut degenerate, no 1:1 solids for per-member fallback — gate skipped, audit channel: degenerate-tangent)')
        }
        if (booleanStatus === 'unavailable') boolMatch = true // 证据缺失 ≠ 不相等；由 vol/bbox/topo 门定级
      } else if (measured && !pairedDefaultUsed && !commonFastUsed) {
        details.push(`boolean diff: A-B=${volAB.toExponential(3)} mm³, B-A=${volBA.toExponential(3)} mm³ (absolute mm³, tol ${opts.booleanVolumeTolerance})`)
      }
      // FA-1: both direct paths degenerated — retry with axial perturbations.
      if (booleanStatus === 'unavailable') {
        const perturbOpt = opts.booleanPerturbation ?? true
        if (perturbOpt === false) {
          booleanDegenerateReason = 'degenerate-tangent'
        } else {
          const maxEpsilonMm = typeof perturbOpt === 'object' && perturbOpt.maxEpsilonMm !== undefined
            ? perturbOpt.maxEpsilonMm
            : 1e-2
          if (!(maxEpsilonMm >= 5e-8)) {
            booleanDegenerateReason = 'epsilon-below-kernel-precision'
            booleanPerturbation = { attempts: [] }
            details.push('boolean diff: UNAVAILABLE (degenerate-tangent, perturbation skipped, reason: epsilon-below-kernel-precision)')
          } else {
            const surfaceArea = Math.max(kernel.getSurfaceArea(shapeA), kernel.getSurfaceArea(shapeB))
            const volEqual = Math.abs(volA - volB) <= opts.booleanVolumeTolerance
            opts.onProgress?.('perturbation')
            const pr = runBooleanPerturbation(kernel, shapeA, shapeB, surfaceArea, volEqual, opts.booleanVolumeTolerance, maxEpsilonMm)
            if (pr.accepted && pr.match) {
              booleanStatus = undefined
              boolMatch = true
              booleanMethod = 'perturbed'
              volAB = pr.volAB
              volBA = pr.volBA
              booleanPerturbation = {
                epsilonMm: pr.epsilonMm!,
                shift: pr.shift!,
                surfaceArea: pr.surfaceArea!,
                sliverBoundMm3: pr.sliverBoundMm3!,
                attempts: pr.attempts,
              }
              details.push(`boolean diff (perturbed): A-B=${volAB.toExponential(3)} mm³, B-A=${volBA.toExponential(3)} mm³ (epsilon ${pr.epsilonMm} mm, sliver bound ${pr.sliverBoundMm3!.toExponential(3)} mm³)`)
            } else if (pr.accepted && !pr.match) {
              booleanStatus = undefined
              boolMatch = false
              booleanMethod = 'perturbed'
              volAB = pr.volAB
              volBA = pr.volBA
              booleanPerturbation = {
                epsilonMm: pr.epsilonMm!,
                shift: pr.shift!,
                surfaceArea: pr.surfaceArea!,
                sliverBoundMm3: pr.sliverBoundMm3!,
                attempts: pr.attempts,
              }
              details.push(`boolean diff (perturbed): DIVERGENT A-B=${volAB.toExponential(3)} mm³, B-A=${volBA.toExponential(3)} mm³ (epsilon ${pr.epsilonMm} mm, sliver bound ${pr.sliverBoundMm3!.toExponential(3)} mm³)`)
            } else {
              boolMatch = false
              booleanDegenerateReason = 'perturbation-inconsistent'
              booleanPerturbation = { attempts: pr.attempts }
              details.push(`boolean diff: UNAVAILABLE (degenerate-tangent, perturbation inconsistent — ${pr.attempts.length} attempts, reason: perturbation-inconsistent)`)
            }
          }
        }
      }
      // I-6 fix: boolMatch gate must be set from measured volumes, not left at default true.
      // Only 'unavailable' keeps boolMatch=true (evidence absent ≠ evidence of difference).
      if (booleanStatus !== 'unavailable') {
        if (commonFastUsed) booleanGateTolerance = Math.max(booleanGateTolerance, Math.min(volA, volB) * 1e-6)
        boolMatch = volAB <= booleanGateTolerance && volBA <= booleanGateTolerance
      }
    }
  } else {
    details.push('volume/COM/boolean: skipped (no solid or face topology in either shape)')
    emitMetrics()
  }

  // WP-2: per-direction evidence + trust grade (never changes `equivalent`).
  let booleanDiagnostics: BooleanDiffDiagnostics | undefined
  if (hasMass) {
    const areaA = (() => { try { return Math.max(0, kernel.getSurfaceArea(shapeA)) } catch { return 0 } })()
    const areaB = (() => { try { return Math.max(0, kernel.getSurfaceArea(shapeB)) } catch { return 0 } })()
    const residualOverArea = Math.max(areaA > 0 ? volAB / areaA : 0, areaB > 0 ? volBA / areaB : 0)
    const capA = volA > 0 ? volA : Math.max(volAB, 0)
    const capB = volB > 0 ? volB : Math.max(volBA, 0)
    const geometricOk = bboxMatch && volMatch && comMatch && topoMatch
    let grade: BooleanDiffGrade
    if (booleanStatus === 'unavailable') {
      grade = booleanDegenerateSuspect ? 'DEGENERATE_SUSPECT' : 'UNAVAILABLE'
    } else if (boolMatch) {
      grade = 'OK'
    } else if (geometricOk && residualOverArea <= (opts.booleanSliverFactor ?? 1e-4)) {
      grade = 'SLIVER_SUSPECT'
    } else {
      grade = 'DIVERGENT'
    }
    const dirStatus: BooleanDirectionDiagnostics['status'] =
      booleanStatus === 'unavailable' ? 'unavailable' : grade === 'SLIVER_SUSPECT' || grade === 'DEGENERATE_SUSPECT' ? 'suspect' : 'measured'
    const attempts = Math.max(1, booleanAttempts + (booleanPerturbation?.attempts?.length ?? 0))
    let solidsA = 0
    let solidsB = 0
    try { solidsA = countSubShapes(kernel, shapeA, 'solid') } catch { /* keep 0 */ }
    try { solidsB = countSubShapes(kernel, shapeB, 'solid') } catch { /* keep 0 */ }
    const dirValid = dirStatus === 'unavailable' ? null : true
    // `inspectTolerances` serializes both shapes to BREP text and walks every
    // vertex/edge. That diagnostic is only actionable for suspect/divergent
    // boolean residuals; for an OK grade it cannot change the verdict and is
    // one of the largest costs in compare.
    const emptyTolerance = { max_vertex: null, max_edge: null, outlier_vertices: 0, outlier_edges: 0 }
    const sourceTolerance = grade === 'OK'
      ? { a: emptyTolerance, b: emptyTolerance }
      : { a: inspectTolerances(kernel, shapeA), b: inspectTolerances(kernel, shapeB) }
    const capRatioA = capA > 0 ? volAB / capA : 0
    const capRatioB = capB > 0 ? volBA / capB : 0
    const roaA = areaA > 0 ? volAB / areaA : 0
    const roaB = areaB > 0 ? volBA / areaB : 0
    // 单实体公共交快速拒绝已经给出双向残余体积；residualBbox 需要对同一对实体
    // 再做两次完整 cut，在齿轮等复杂 B-spline 实体上额外耗时数十秒且不改变判定。
    // 该诊断字段保持可选，此路径不重复计算（需精确 residualBbox 请用 diagnoseBooleanDirections）。
    const skipResidualBbox = commonFastUsed && !boolMatch
    const residualBboxA = !skipResidualBbox && booleanStatus !== 'unavailable' && volAB > booleanGateTolerance
      ? residualBboxOf(kernel, shapeA, shapeB, booleanGateTolerance, bboxPrecision)
      : null
    const residualBboxB = !skipResidualBbox && booleanStatus !== 'unavailable' && volBA > booleanGateTolerance
      ? residualBboxOf(kernel, shapeB, shapeA, booleanGateTolerance, bboxPrecision)
      : null
    const causeA = classifySuspectCause({
      status: dirStatus, volume: volAB, capRatio: capRatioA, residualOverArea: roaA,
      tolerance: opts.booleanVolumeTolerance, grade, perturbation: booleanPerturbation, sourceTol: sourceTolerance.a,
    })
    const causeB = classifySuspectCause({
      status: dirStatus, volume: volBA, capRatio: capRatioB, residualOverArea: roaB,
      tolerance: opts.booleanVolumeTolerance, grade, perturbation: booleanPerturbation, sourceTol: sourceTolerance.b,
    })
    booleanDiagnostics = {
      aMinusB: {
        status: dirStatus,
        volume: volAB,
        capRatio: capRatioA,
        surfaceArea: areaA,
        residualOverArea: roaA,
        solids: solidsA,
        isValid: dirValid,
        attempts,
        residualBbox: residualBboxA,
        ...(causeA ? { suspectCause: causeA } : {}),
      },
      bMinusA: {
        status: dirStatus,
        volume: volBA,
        capRatio: capRatioB,
        surfaceArea: areaB,
        residualOverArea: roaB,
        solids: solidsB,
        isValid: dirValid,
        attempts,
        residualBbox: residualBboxB,
        ...(causeB ? { suspectCause: causeB } : {}),
      },
      grade,
      sourceTolerance,
    }
    if (grade === 'SLIVER_SUSPECT') {
      details.push(
        `boolean diff: SLIVER_SUSPECT (max residual/surfaceArea=${residualOverArea.toExponential(3)} mm ≤ sliverFactor=${(opts.booleanSliverFactor ?? 1e-4)}; sourceTolerance maxVertex=${sourceTolerance.a.max_vertex ?? 'n/a'} maxEdge=${sourceTolerance.a.max_edge ?? 'n/a'} outlierV/E=${sourceTolerance.a.outlier_vertices}/${sourceTolerance.a.outlier_edges}; suspectCause=${causeA ?? causeB ?? 'undetermined'}; residual below geometric rounding scale — do not auto-pass, use --allow-unverified-boolean after review)`,
      )
    } else if (grade === 'DEGENERATE_SUSPECT') {
      details.push('boolean diff: DEGENERATE_SUSPECT (contradictory whole-volume cuts and/or inconsistent perturbation — gate unverified, audit channel: degenerate-suspect)')
    }
  }

  // Optional residual STEP evidence (buffer layer captures STEP text; Node adapter writes files).
  let residualSteps: ResidualStepsReport | undefined
  if (opts.residualStep === true || typeof opts.residualStepDir === 'string') {
    residualSteps = computeResidualSteps(kernel, shapeA, shapeB, opts.booleanVolumeTolerance, true, effectivePairingStrategy, bboxPrecision)
  }

  // Per-member paired report + residual volumes.
  let solidDetails: SolidPairDetail[] | undefined
  let firstDifference: FirstSolidDifference | undefined
  if (opts.solidDetails !== false) {
    const saAll = kernel.getSubShapes(shapeA, 'solid')
    const sbAll = kernel.getSubShapes(shapeB, 'solid')
    if (saAll.length > 1 || sbAll.length > 1) {
      const ma = saAll.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
      const mb = sbAll.map((s) => solidMetricsOf(kernel, s, bboxPrecision))
      const pairing = pairSolidHandlesByFingerprint(
        kernel,
        saAll,
        sbAll,
        ma,
        mb,
        effectivePairingStrategy,
        bboxPrecision,
      )
      const entriesByA = new Map<number, SolidPairDetail>()
      for (const [ai, bj] of pairing.pairs) {
        const a = ma[ai]!
        const b = mb[bj]!
        const volRel = Math.abs(a.volume - b.volume) / Math.max(a.volume, b.volume, 1e-12)
        const centerDistance = a.com && b.com
          ? Math.hypot(a.com.x - b.com.x, a.com.y - b.com.y, a.com.z - b.com.z)
          : null
        const volTol = opts.volumeRelativeTolerance
        const centerTol = Math.max(opts.linearTolerance * 10, 0.05)
        const residual = pairedResidualVolumes(kernel, saAll[ai]!, sbAll[bj]!, Math.max(a.volume, 0), Math.max(b.volume, 0), opts.booleanVolumeTolerance)
        const differences: string[] = []
        if (volRel > volTol) differences.push('volume')
        if (centerDistance === null || centerDistance > centerTol) differences.push('center-of-mass')
        if (a.bbox && b.bbox && bboxMaxDiff(a.bbox, b.bbox) > opts.linearTolerance) differences.push('bbox')
        if (a.faces !== null && b.faces !== null && a.faces !== b.faces) differences.push('face-count')
        if (residual !== null) {
          if (residual.ab > opts.booleanVolumeTolerance) differences.push('residual-a')
          if (residual.ba > opts.booleanVolumeTolerance) differences.push('residual-b')
        }
        const status = (differences.length === 0 ? 'matched' : differences[0]) as SolidPairDetail['status']
        entriesByA.set(ai, {
          aIndex: ai,
          bIndex: bj,
          volumeA: a.volume,
          volumeB: b.volume,
          centerDistance,
          matched: differences.length === 0,
          status,
          centerOfMass: { a: a.com, b: b.com },
          bbox: { a: a.bbox, b: b.bbox },
          faceCount: { a: a.faces, b: b.faces },
          residualA: residual ? residual.ab : null,
          residualB: residual ? residual.ba : null,
          residualStatus: residual ? 'measured' : 'unavailable',
          differences,
          pairingCost: pairing.costs?.get(pairKey(ai, bj)),
          pairingStrategy: pairing.strategy,
        })
      }
      solidDetails = []
      for (let ai = 0; ai < saAll.length; ai++) {
        const paired = entriesByA.get(ai)
        if (paired) {
          solidDetails.push(paired)
        } else {
          const a = ma[ai]!
          solidDetails.push({
            aIndex: ai,
            bIndex: null,
            volumeA: a.volume,
            volumeB: null,
            centerDistance: null,
            matched: false,
            status: 'missing-in-b',
            centerOfMass: { a: a.com, b: null },
            bbox: { a: a.bbox, b: null },
            faceCount: { a: a.faces, b: null },
            residualA: a.volume,
            residualB: null,
            residualStatus: 'not-applicable',
            differences: ['missing-in-b'],
            pairingStrategy: pairing.strategy,
          })
        }
      }
      for (const bj of pairing.onlyB) {
        const b = mb[bj]!
        solidDetails.push({
          aIndex: -1,
          bIndex: bj,
          volumeA: -1,
          volumeB: b.volume,
          centerDistance: null,
          matched: false,
          status: 'missing-in-a',
          centerOfMass: { a: null, b: b.com },
          bbox: { a: null, b: b.bbox },
          faceCount: { a: null, b: b.faces },
          residualA: null,
          residualB: b.volume,
          residualStatus: 'not-applicable',
          differences: ['missing-in-a'],
          pairingStrategy: pairing.strategy,
        })
      }
      const firstBad = solidDetails.find((d) => !d.matched)
      if (firstBad) {
        const parts: string[] = []
        if (firstBad.bIndex === null) parts.push('member present only in A')
        else if (firstBad.aIndex < 0) parts.push('member present only in B')
        else {
          parts.push(`volumeA=${firstBad.volumeA} volumeB=${firstBad.volumeB}`)
          if (firstBad.centerDistance !== null) parts.push(`centerDistance=${firstBad.centerDistance.toExponential(3)}`)
          if (firstBad.bbox.a && firstBad.bbox.b) parts.push(`bboxMaxDiff=${bboxMaxDiff(firstBad.bbox.a, firstBad.bbox.b).toExponential(3)}`)
          if (firstBad.faceCount.a !== null || firstBad.faceCount.b !== null) parts.push(`faces=${firstBad.faceCount.a}/${firstBad.faceCount.b}`)
          if (firstBad.residualA !== null || firstBad.residualB !== null) parts.push(`residualA=${firstBad.residualA} residualB=${firstBad.residualB}`)
        }
        firstDifference = {
          aIndex: firstBad.aIndex,
          bIndex: firstBad.bIndex,
          kind: firstBad.status,
          message: `solid A[${firstBad.aIndex}]/B[${firstBad.bIndex ?? '-'}] ${firstBad.status}: ${parts.join(', ')}`,
        }
        details.push(`first member difference: ${firstDifference.message}`)
      }
    }
    for (const s of saAll) { try { kernel.release(s) } catch { /* ignore */ } }
    for (const s of sbAll) { try { kernel.release(s) } catch { /* ignore */ } }
  }
  let topologyShapeResult: TopologyShapeMatchResult | undefined
  if (topologyShapeMatchMode === 'report' || topologyShapeMatchMode === 'gate') {
    const graphOpts = { withCurveParams: false, withSurfaceParams: false, withPcurves: false } as const
    const graphA = topologyGraphFromHandle(kernel, shapeA, graphOpts)
    const graphB = topologyGraphFromHandle(kernel, shapeB, graphOpts)
    topologyShapeResult = compareTopologyShapeGraphs(graphA, graphB, topologyShapeMatchMode)
  }
  scope.release(shapeA)
  scope.release(shapeB)

  // Bbox is the weakest gate: a trimmed SURFACE_OF_REVOLUTION and an analytic
  // SPHERICAL_SURFACE of identical geometry can differ by ~1 mm in the kernel's
  // tight bbox (AddOptimal cannot tighten trimmed non-analytic surfaces further).
  // When the bidirectional boolean residual is measured (not 'unavailable' /
  // degenerate-suspect) and is zero within tolerance, plus volume/com/topology
  // gates all pass, geometry equivalence is strictly proven — do not let a loose
  // bbox veto it; record the bypass in `bbox.bypassedByBoolean` + details.
  let bboxEquivalent = bboxMatch
  let bboxBypassedByBoolean = false
  if (!bboxMatch && hasMass && booleanStatus !== 'unavailable' && !booleanDegenerateSuspect &&
      booleanAttempts > 0 && boolMatch && volMatch && comMatch && topoMatch &&
      volAB <= booleanGateTolerance && volBA <= booleanGateTolerance) {
    bboxEquivalent = true
    bboxBypassedByBoolean = true
    details.push(
      `bbox bypass: ${bboxPrecision} bbox diff ${bboxDiff.toExponential(3)} mm exceeds ${opts.linearTolerance} mm, ` +
      'but bidirectional boolean residual is zero within tolerance and volume/COM/topology all match — bbox not blocking',
    )
  }
  const topologyShapeMatchOk = topologyShapeMatchMode !== 'gate' || topologyShapeResult?.match !== false
  const equivalent = bboxEquivalent && volMatch && comMatch && topoMatch && boolMatch && topologyShapeMatchOk
  const exactCountsMatch =
    topoA.faces === topoB.faces &&
    topoA.edges === topoB.edges &&
    topoA.vertices === topoB.vertices &&
    topoA.solids === topoB.solids
  const failedChecks: string[] = []
  if (!bboxEquivalent) failedChecks.push('bbox')
  if (!volMatch) failedChecks.push('volume')
  if (!comMatch) failedChecks.push('centerOfMass')
  if (!topoMatch) failedChecks.push('topology')
  if (!boolMatch) failedChecks.push('booleanDiff')
  if (!topologyShapeMatchOk) failedChecks.push('topologyShape')
  const summaryParts: string[] = [
    `equivalent=${equivalent}`,
    `volume rel diff=${volPct.toExponential(3)}%`,
    bboxEquivalent
      ? (bboxBypassedByBoolean ? `bbox bypassed (diff=${bboxDiff.toExponential(3)}mm, boolean residual 0)` : 'bbox ok')
      : `bbox diff=${bboxDiff.toExponential(3)}mm (tol ${opts.linearTolerance})`,
    comMatch ? 'com ok' : `com diff=${comDiff.toExponential(3)}mm (tol ${comTolerance.toExponential(3)})`,
    topoMatch ? 'topology ok' : 'topology mismatch',
    boolMatch ? 'boolean ok' : `boolean diff A-B=${volAB.toExponential(3)} B-A=${volBA.toExponential(3)}`,
  ]
  if (topologyShapeMatchMode === 'gate' && topologyShapeResult !== undefined) {
    summaryParts.push(`topologyShape=${topologyShapeResult.match ? 'match' : 'mismatch'}`)
  }
  if (!exactCountsMatch) {
    summaryParts.push(
      `note: topology counts differ f=${topoA.faces}/${topoB.faces} e=${topoA.edges}/${topoB.edges} v=${topoA.vertices}/${topoB.vertices} s=${topoA.solids}/${topoB.solids}` +
      (opts.strictTopology ? ' (strictTopology=true)' : ' (strictTopology=false)'),
    )
  }
  if (failedChecks.length > 0) summaryParts.push(`failedChecks=[${failedChecks.join(', ')}]`)
  const summary = summaryParts.join('; ')

  // 审计通道：布尔门退化时如实登记，供调用方日志/门禁输出透传（不静默）。
  const auditChannels: string[] = []
  if (booleanStatus === 'unavailable') auditChannels.push('degenerate-tangent')
  if (booleanDegenerateSuspect) auditChannels.push('degenerate-suspect')

  return {
    labelA,
    labelB,
    fileA: labelA,
    fileB: labelB,
    equivalent,
    engineVersion: pkg.version,
    compareOptions: {
      linearTolerance: opts.linearTolerance,
      volumeRelativeTolerance: opts.volumeRelativeTolerance,
      booleanVolumeTolerance: opts.booleanVolumeTolerance,
      booleanSliverFactor: opts.booleanSliverFactor ?? 1e-4,
      strictTopology: opts.strictTopology ?? false,
      booleanMode: opts.booleanMode ?? 'paired',
      pairingStrategy: effectivePairingStrategy,
      poseMode: opts.poseMode ?? 'bitwise',
      ...(opts.bboxPrecision === 'loose' ? { bboxPrecision: 'loose' as const } : {}),
      ...(topologyShapeMatchMode === 'report' || topologyShapeMatchMode === 'gate'
        ? { topologyShapeMatch: topologyShapeMatchMode }
        : {}),
    },
    bbox: { a: bboxA, b: bboxB, match: bboxEquivalent, maxDiff: bboxDiff, ...(bboxBypassedByBoolean ? { bypassedByBoolean: true } : {}) },
    volume: { a: volA, b: volB, match: volMatch, diff: volDiff, diffPct: volPct },
    centerOfMass: { a: comA, b: comB, match: comMatch, maxDiff: comDiff },
    topology: { a: topoA, b: topoB, match: topoMatch, exactCountsMatch },
    summary,
    failedChecks,
    booleanDiff: {
      aMinusB: { volume: volAB, nonEmpty: volAB > opts.booleanVolumeTolerance },
      bMinusA: { volume: volBA, nonEmpty: volBA > opts.booleanVolumeTolerance },
      match: boolMatch,
      ...(booleanStatus === 'unavailable' ? { status: 'unavailable' as const } : {}),
      ...(booleanMethod ? { method: booleanMethod } : {}),
      ...(booleanPerturbation ? { perturbation: booleanPerturbation } : {}),
      ...(booleanDegenerateReason ? { degenerateReason: booleanDegenerateReason } : {}),
      ...(booleanDiagnostics ? { diagnostics: booleanDiagnostics } : {}),
    },
    details,
    pairingStrategy: effectivePairingStrategy,
    ...(solidDetails ? { solidDetails } : {}),
    ...(firstDifference ? { firstDifference } : {}),
    ...(residualSteps ? { residualSteps } : {}),
    ...(topologyShapeResult ? { topologyShape: topologyShapeResult } : {}),
    ...(auditChannels.length > 0 ? { auditChannels } : {}),
    ...(canonicalTwistAngle !== undefined
      ? { canonicalPose: { twistAngleDeg: canonicalTwistAngle, twistAngleRad: canonicalTwistAngle * Math.PI / 180, alignedBboxDiff: bboxDiff } }
      : {}),
  }
}
