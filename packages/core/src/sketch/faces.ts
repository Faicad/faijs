/**
 * faces — `sketchFaces`: solve a canonical sketch, chain the solved geometry
 * into closed contours and build the face through core's **unified 2D→3D
 * placement pipeline** (`buildSketchOnPlaneWith`, E2/F4): the contours are
 * lifted onto a target plane (named plane, e.g. `'XY'` / `'XZ'`) by the same
 * shared placement core used by `cad.sketchOnPlane`, so a solved sketch can be
 * placed on an arbitrary plane rather than only the implicit z=0 frame.
 *
 * The solve → contour build hand-off is a distinct, failable step (§3.3): a
 * sketch can solve successfully yet yield zero closed loops (dangling
 * segments); that is a real failure mode and is surfaced explicitly rather
 * than treated as a solved sketch.
 */
import { buildSketchOnPlaneWith, resolvePlane } from '../api/sketch-on-plane'
import type { ProfileLoop } from '../api/profile'
import type { SketchOnPlaneParams } from '../api/sketch-on-plane'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, getSlot } from '../shape'
import { getActiveExecutionContext, withExecutionContext } from '../runtime-state'
import type { Shape } from '../shape/types'
import { attachSketchElementNames } from './element-naming.js'
import {
  solveModeOf,
  type SketchConstraint,
  type SketchGeom,
  type SolveMode,
  type SolveOutcome,
  type ConflictDetail,
  type SketchWarning,
} from './canonical.js'
import type { SketchParams } from './op.js'
import { solveSketch, type SolveSketchOptions } from './solve.js'
import type { SketchSolver } from './solver.js'
import { toFreeCadGeoms } from './project.js'
import { chainOpenSegments, extractContours } from './contour.js'
import { extractArrangementContours } from './arrangement.js'

/** 坐标上报保留 6 位：断点坐标是给作者改代码用的，不需要机器精度。 */
function coord(v: number): string {
  return String(Math.round(v * 1e6) / 1e6)
}

/** One-line description of a conflicting constraint, e.g. `length(bottom) = 80`. */
function describeConflict(d: ConflictDetail): string {
  const refs = d.refs.join(', ')
  const val = typeof d.value === 'number' ? ` = ${d.value}` : ''
  return `${d.kind}(${refs})${val}`
}

/**
 * Build the `E_SKETCHC_CONFLICTING` error message. Conflict details are
 * resolved to tags (never bare solver indices); falls back to numeric indices
 * when the solver reports none (§3.2, §5.1 probe caveat).
 */
function conflictingMessage(outcome: SolveOutcome): string {
  const header = 'E_SKETCHC_CONFLICTING: conflicting constraints detected'
  const details = outcome.conflictDetails
  if (details && details.length > 0) {
    return `${header}\n${details.map((d) => `  - ${describeConflict(d)}`).join('\n')}`
  }
  const idx = outcome.problemConstraints.length > 0
    ? ` (indices: ${outcome.problemConstraints.join(', ')})`
    : ''
  return `${header}${idx}`
}

/** Options for {@link sketchFaces}. */
export interface SketchFacesOptions extends SolveSketchOptions {
  /** Product form: `'face'` (default) builds a face; `'wire'` returns the outer wire only. */
  as?: 'face' | 'wire'
  /**
   * Named target plane (`'XY'` default; e.g. `'XZ'` / `'YZ'`) or an explicit
   * plane frame (A3, 2026-09-28): `{ origin, normal, xAxis? }` for arbitrary
   * sketch planes (the sketchOnPlane hand-off, D3 option (b)).
   */
  plane?: SketchParams['plane']
  /**
   * 本次草图里有 `mode:'s'`（内环/孔）形状：构面后**校验孔确实被包含**。
   *
   * 孔的身份由轮廓包含关系决定（core `organiseBlueprints` + `addHolesInFace`），
   * 所以"减"不需要面级布尔；但一个没被任何外轮廓包住的 `mode:'s'` 形状会**静默变成
   * 一块额外的外轮廓面**——那正是必须显式报错的形态（`E_SKETCHC_SUBTRACT_NOT_CONTAINED`）。
   */
  expectHoles?: boolean
  /** Diagnostics observer (the script-face op forwards this to the host sink). */
  onDiagnostic?: (outcome: SolveOutcome) => void
  /** true emits I_SKETCH_FRAME for the resolved sketch plane. */
  diagnose?: boolean
  /**
   * Execution mode. The script face passes the verdict it computed from the
   * **user** constraint set; direct library callers may omit it and get the
   * same rule applied to `constraints` ({@link solveModeOf}).
   */
  mode?: SolveMode
  /**
   * Lazy solver factory — awaited only on the `'solve'` branch, so an
   * `'as-authored'` sketch never needs planegcs (no wasm, no assets).
   */
  solverFactory?: () => Promise<SketchSolver>
  /** Parameter-level warnings (never change the result, never fail). */
  onWarning?: (w: SketchWarning) => void
}

/**
 * 构面之后校验"声明的内环确实成了孔"。
 *
 * 判据是**结果**而不是几何猜测：轮廓数 > 面数，说明至少有一条轮廓被当成了内环
 * （`organiseBlueprints` 按包含关系把它并进外环）。否则那条 `mode:'s'` 形状没被
 * 任何外轮廓包住，静默变成外轮廓面是不可接受的。
 */
function assertHolesMade(shape: Shape, contourCount: number): void {
  const faces = getBrepApi().getSubShapes(brepOf(shape) as never, 'face' as never) as unknown[]
  if (faces.length >= contourCount) {
    throw new Error(
      'E_SKETCHC_SUBTRACT_NOT_CONTAINED: a `mode:"s"` shape is not contained by any outer ' +
        `contour (${contourCount} contours → ${faces.length} faces); 孔必须落在某个外轮廓内部`,
    )
  }
}

/**
 * Read the element reverse map of a sketch face product (FreeCAD
 * `InternalShape.ElementReverseMap` equivalent).
 *
 * Keys are the kernel's indexed sub-shape names (`Edge1`, `Face1`, …); values
 * are mapped names derived from the source sketch geometry (`g1;SKT`,
 * split fragments `g1;SKT.2`, faces `g1;SKT+g2;SKT;FAC:1`). Shapes that were not
 * produced by sketch face construction (or were transformed) return `{}`.
 *
 * @param shape - a sketch face/wire product.
 * @returns a fresh reverse-map copy; mutating it does not affect the shape.
 */
export function sketchElementReverseMap(shape: Shape): Record<string, string> {
  const names = getSlot(shape)?.elementNames
  return names ? { ...names } : {}
}

/**
 * Build the shape from canonical geometry that is used **exactly as authored**.
 *
 * This is the `'as-authored'` branch of {@link sketchFaces} and the tail of
 * {@link shapeFromSolved}: one shared contour → placement → hole-check path for
 * both. The solver is not involved and not required.
 *
 * @param geoms - canonical geometry, used as final coordinates.
 * @param as - product form: `'face'` (default) or `'wire'`.
 * @param plane - named plane or explicit frame `{ origin, normal, xAxis? }` (default `'XY'`).
 * @param expectHoles - 本次草图声明了 `mode:'s'` 内环 → 构面后校验孔确实被包含。
 * @param diagnose - 是否输出 I_SKETCH_FRAME 诊断。
 * @returns the placement face or outer wire.
 */
export function shapeFromGeoms(
  geoms: SketchGeom[],
  as?: 'face' | 'wire',
  plane?: SketchParams['plane'],
  expectHoles = false,
  diagnose = false,
): Shape {
  const freeGeoms = toFreeCadGeoms(geoms)
  // G1-7: overlapping / subdivided sketches need planar arrangement (split at
  // crossings and internal edges). Non-crossing sketches keep the endpoint
  // chaining path, which preserves exact holes, curve fidelity and naming.
  const contours = extractArrangementContours(freeGeoms) ?? extractContours(freeGeoms)
  // A3 (D3 (b)): the placement hand-off goes through the SAME shared
  // placement core (`buildSketchOnPlaneWith`) for both named planes and
  // explicit frames — the contours land on the target plane in one step.
  const planeSpec: SketchOnPlaneParams['plane'] =
    typeof plane === 'string' ? { name: plane } : (plane ?? { name: 'XY' })
  if (contours.length === 0) {
    // G1（方案 2026-12-14-common-sense-gaps §5.1）：`as:'wire'` 的语义是"我要一根线，
    // 不必闭合"，所以没有闭合环时改走开放链——按作者书写顺序串边，不排序、不自动闭合。
    // 只有走 `as:'face'` 时"没有闭合环"才真的是错（面必须有环）。
    if (as === 'wire') {
      const chain = chainOpenSegments(freeGeoms)
      if (chain.segments.length === 0) {
        throw new Error(
          'E_SKETCHC_NO_CONTOUR: this sketch has no drawable geometry — add at least one line/arc ' +
            'segment (e.g. .moveTo(0, 0).lineTo(100, 0)) before .build()',
        )
      }
      if (chain.breakAt) {
        const { from, to } = chain.breakAt
        throw new Error(
          `E_SKETCHC_DISJOINT: the sketch chain is broken between (${coord(from.x)}, ${coord(from.y)}) ` +
            `and (${coord(to.x)}, ${coord(to.y)}) — draw a segment that joins those two points, ` +
            'or start a new chain with moveTo(). Nothing is auto-connected.',
        )
      }
      return buildSketchOnPlaneWith(getBrepApi(), {
        contours: [{ segments: chain.segments }],
        plane: planeSpec,
        as,
        ...(diagnose ? { diagnose: true } : {}),
      })
    }
    throw new Error(
      'E_SKETCHC_NO_CONTOUR: sketch produced no closed loop — a face needs a closed contour. ' +
        'For an open chain (a sweep spine, a loft rail) build it with as:"wire".',
    )
  }
  const loops: ProfileLoop[] = contours.map((c) => ({ segments: c.segments }))
  const shape = buildSketchOnPlaneWith(getBrepApi(), {
    contours: loops,
    plane: planeSpec,
    as,
    ...(diagnose ? { diagnose: true } : {}),
  })
  if (as !== 'wire') {
    attachSketchElementNames(getBrepApi(), shape, contours, freeGeoms, geoms, resolvePlane(planeSpec))
  }
  // `as:'wire'` 只交外环，孔不参与成面 —— 那种调用没有"孔没被包含"可言。
  if (expectHoles && as !== 'wire') assertHolesMade(shape, contours.length)
  return shape
}

/**
 * Build the shape from an already-solved outcome (shared by op + wrapper).
 *
 * @param outcome - a converged solve outcome.
 * @param as - product form: `'face'` (default) or `'wire'`.
 * @param plane - named plane or explicit frame `{ origin, normal, xAxis? }` (default `'XY'`).
 * @param expectHoles - 本次草图声明了 `mode:'s'` 内环 → 构面后校验孔确实被包含。
 * @param diagnose - 是否输出 I_SKETCH_FRAME 诊断。
 * @returns the placement face or outer wire.
 */
export function shapeFromSolved(
  outcome: SolveOutcome,
  as?: 'face' | 'wire',
  plane?: SketchParams['plane'],
  expectHoles = false,
  diagnose = false,
): Shape {
  // 2026-09-27裁定: a conflicting over-constraint is a HARD error on the
  // script face — the message must point at the clashing constraints (§3.2).
  // Under- and redundant-constraint still solve normally; only a hard solver
  // failure blocks face construction as before.
  if (!outcome.converged && outcome.status === 'conflicting') {
    throw new Error(conflictingMessage(outcome))
  }
  if (!outcome.converged) {
    throw new Error(`E_SKETCHC_SOLVE_FAILED: ${outcome.reason ?? outcome.status}`)
  }
  return shapeFromGeoms(outcome.geoms, as, plane, expectHoles, diagnose)
}

/** Message for `sketch:external-unused`: accepted, ignored, but never silent. */
function externalUnusedMessage(): string {
  return (
    'sketch:external-unused: `external` has no effect on a constraint-free sketch ' +
    '(the geometry is used as authored). Add the constraint that references it, or drop `external`.'
  )
}

/**
 * Use a canonical sketch as a face / outer wire — static trigger, no fallback.
 *
 * Two branches, decided by {@link solveModeOf} **before** any solver work:
 * - `'as-authored'` — no user constraint: the authored coordinates are used
 *   directly ({@link shapeFromGeoms}); `solverFactory` is never called.
 * - `'solve'` — at least one user constraint: solve ({@link solveSketch}) then build.
 *
 * @param geoms - canonical geometry (stored coordinates are the initial guess).
 * @param constraints - canonical constraints the caller wants solved. Implicit
 *   shape constraints must NOT be included — they hold by construction and would
 *   wrongly flip the mode to `'solve'`.
 * @param opts - mode / product form / target plane / diagnostics.
 * @returns the face (`as:'wire'` → the outer wire as a 1D curve), placed on `opts.plane`.
 */
export async function sketchFaces(
  geoms: SketchGeom[],
  constraints: SketchConstraint[] = [],
  opts?: SketchFacesOptions,
): Promise<Shape> {
  // P1-4：求解器装载/求解都是 async；await 后的构面续体（shapeFromSolved →
  // fromBrep / 命名 / lineage）必须回到进入 sketchFaces 时的执行上下文。
  const entryCtx = getActiveExecutionContext()
  const inEntryCtx = <T>(fn: () => T): T => (entryCtx ? withExecutionContext(entryCtx, fn) : fn())
  const mode = opts?.mode ?? solveModeOf(constraints)
  if (mode === 'as-authored') {
    // 判据用 mode、不用 constraints：脚本面传进来的是「隐式 + 用户」合并集，
    // rect 这类形状恒非空，用 constraints.length 判会静默漏掉该警告的场景。
    if ((opts?.external?.length ?? 0) > 0) {
      opts?.onWarning?.({ code: 'sketch:external-unused', message: externalUnusedMessage() })
    }
    return shapeFromGeoms(geoms, opts?.as, opts?.plane, opts?.expectHoles ?? false, opts?.diagnose === true)
  }
  const solver = opts?.solver ?? (await opts?.solverFactory?.())
  // GOTCHA: the resolved solver MUST be written back — solve.ts's resolveSolver
  // only reads `opts.solver`, so a factory-resolved instance that is not
  // forwarded makes the factory load for nothing and throws E_SKETCHC_NO_WASM.
  const outcome = await solveSketch(geoms, constraints, {
    solver,
    external: opts?.external,
    wasmPath: opts?.wasmPath,
    wasmBytes: opts?.wasmBytes,
  })
  return inEntryCtx(() => {
    opts?.onDiagnostic?.(outcome)
    return shapeFromSolved(outcome, opts?.as, opts?.plane, opts?.expectHoles ?? false, opts?.diagnose === true)
  })
}
