/**
 * M3.2/M3.3/M3.4 — planegcs WASM backend for the SketchSolver interface.
 *
 * M3.3: geometry → GCS primitives, including the implicit fixed RtPnt/HAxis/
 * VAxis (geoId -1/-2, plan §5.4). External geometry (geoId <= -3) is rejected
 * upstream (D4: whole sketch downgrades to L2).
 * M3.4: constraints → GCS primitives for the P0 set (plan §7 M3.4).
 * M3.5 helper: solved params are pulled back and geometry rebuilt, so the
 * caller can compare against on-disk coordinates (D2).
 */
import type { Algorithm, GcsWrapper } from '@salusoft89/planegcs';
import { ok, type Result } from '../api/result';
import type { FcstdSketchGeom, FcstdSketchCon } from './fcstd-types.js';
import { ConstraintType, PointPos } from './fcstd-types.js';
import type { FcstdSolveOutcome, SketchSolver } from './solver.js';
import { SUPPORTED_CONSTRAINT_TYPES } from './solver.js';
/** Options for instantiating the planegcs WASM solver. */
export interface PlanegcsSolverOptions {
  /** Absolute filesystem path or fetchable URL of `planegcs.wasm`; the module reads the bytes itself. */
  wasmPath?: string
  /** Raw wasm bytes, for hosts that already hold the binary. */
  wasmBytes?: Uint8Array | ArrayBuffer
  /**
   * Code-package path that only the **platform's own wasm loader** can turn into
   * a module (WeChat mini program: `WXWebAssembly.instantiate(path, imports)`).
   *
   * Unlike `wasmPath`, faijs never fetches this path — the host must have
   * installed an adapter routing `WebAssembly.instantiate` to the platform
   * loader, which is what actually compiles those bytes.
   */
  wasmLoaderPath?: string
}

/**
 * Filename stand-in for the `wasmBytes` / `wasmLoaderPath` modes.
 *
 * Emscripten evaluates its `locateFile` hook at module-initialization time even
 * when `wasmBinary` is provided. With no hook it falls back to
 * `new URL('planegcs.wasm', import.meta.url)` — fine for ESM, but **not** for an
 * `iife` bundle (Android Javet): `import.meta` is empty and `URL` may not exist,
 * so the solver could not even construct. A constant name keeps the fallback
 * expression off the hot path; the binary still comes from `wasmBinary`.
 */
const WASM_FILE_NAME = 'planegcs.wasm';

/**
 * Placeholder `wasmBinary` for {@link PlanegcsSolverOptions.wasmLoaderPath}.
 *
 * The emscripten glue only takes its "use the bytes I was handed" branch when
 * `wasmBinary` is set — in an environment that is neither Node nor
 * window/importScripts there is no other branch, so it aborts with
 * "both async and sync fetching of the wasm failed". The host's loader ignores
 * these bytes (it compiles the code-package path instead), so a zero-length
 * array is the honest stand-in: it asserts "there is nothing here to fetch".
 */
const PLATFORM_LOADER_WASM_BINARY = new Uint8Array(0);

/**
 * Emscripten module arguments for one wasm source.
 *
 * Split out of {@link createPlanegcsSolver} so the "exactly one source, and the
 * module never guesses" contract is testable without instantiating wasm.
 *
 * @param options - host-declared wasm source (validated here).
 * @returns arguments handed to `init_planegcs_module`.
 * @throws when no source, or more than one source, is supplied.
 */
export function planegcsModuleArgs(options: PlanegcsSolverOptions): Record<string, unknown> {
  const { wasmPath, wasmBytes, wasmLoaderPath } = options;
  const given = [wasmPath, wasmBytes, wasmLoaderPath].filter((v) => v !== undefined);
  if (given.length === 0) {
    throw new Error('E_SKETCHC_NO_WASM: createPlanegcsSolver needs wasmPath, wasmBytes or wasmLoaderPath');
  }
  if (given.length > 1) {
    throw new Error(
      'E_SKETCHC_BAD_WASM: createPlanegcsSolver takes exactly one wasm source (wasmPath / wasmBytes / wasmLoaderPath)',
    );
  }
  if (wasmLoaderPath !== undefined) {
    return { wasmBinary: PLATFORM_LOADER_WASM_BINARY, locateFile: () => wasmLoaderPath };
  }
  if (wasmBytes !== undefined) {
    // Bytes must go through emscripten's `wasmBinary`: `make_gcs_wrapper()` routes
    // its argument to `locateFile`, which only accepts a path/URL string.
    return { wasmBinary: toUint8Array(wasmBytes), locateFile: () => WASM_FILE_NAME };
  }
  return { locateFile: () => wasmPath as string };
}

/**
 * Initialize the planegcs emscripten module and wrap it as a `GcsWrapper`.
 *
 * The npm package is imported lazily inside this function: `sketch/index.ts`
 * statically re-exports `createPlanegcsSolver` from this module, and browser /
 * weapp bundles pull that entry in for the shape utilities — a top-level static
 * import of `@salusoft89/planegcs` would leak the node-oriented npm package
 * (plus its wasm build side effects) into those bundles. Same pattern as
 * `solver-loader.ts` / `occt-kernel.ts`.
 *
 * @param moduleArgs - emscripten module arguments (`locateFile` / `wasmBinary`).
 * @returns the wrapper the solver drives, plus the module's Algorithm enum.
 */
async function initGcsWrapper(
  moduleArgs?: Record<string, unknown>,
): Promise<{ wrapper: GcsWrapper; algorithm: unknown }> {
  const m = await import('@salusoft89/planegcs');
  const mod = await m.init_planegcs_module(moduleArgs);
  return { wrapper: new m.GcsWrapper(new mod.GcsSystem(), mod), algorithm: m.Algorithm.LevenbergMarquardt };
}

/**
 * Instantiate the planegcs WASM solver.
 *
 * The host declares the wasm source; exactly one of the three options must be
 * given — the choice is a static fact about the host, never a runtime fallback:
 * - `wasmPath`: Node / browser hosts where the module can read a path or fetch a URL;
 * - `wasmBytes`: hosts that already hold the binary;
 * - `wasmLoaderPath`: platforms that can only instantiate from a code-package
 *   path (WeChat mini program) — see the option's own docs.
 *
 * @param options - the single wasm source for this host.
 * @returns a `SketchSolver` backed by the planegcs WASM module.
 * @throws when no source, or more than one source, is supplied.
 */
export async function createPlanegcsSolver(options: PlanegcsSolverOptions): Promise<SketchSolver> {
  const { wrapper, algorithm } = await initGcsWrapper(planegcsModuleArgs(options));
  return new PlanegcsSolver(wrapper, algorithm);
}

/**
 * Normalize a host-supplied byte source for emscripten's `wasmBinary`.
 *
 * @param bytes - raw wasm bytes as a typed array or a buffer.
 * @returns the same bytes as a `Uint8Array`.
 */
function toUint8Array(bytes: Uint8Array | ArrayBuffer): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}


/** Internal identity for a GCS point owned by a geometry element. */
type PtKey = string;

const P = (geoId: number, pos: number): PtKey => `g${geoId}p${pos}`;

/**
 * planegcs WASM implementation of the `SketchSolver` interface (M3.2–M3.4):
 * pushes geometry/constraints into the GCS, solves, and pulls the solved
 * parameters back into `FcstdSketchGeom` values.
 */
export class PlanegcsSolver implements SketchSolver {
  constructor(private wrapper: GcsWrapper, private algorithm: unknown) {}

  async solve(
    geoms: FcstdSketchGeom[],
    constraints: FcstdSketchCon[],
    external?: import('./solver.js').ExternalFixedSeg[],
  ): Promise<Result<FcstdSolveOutcome, never>> {
    const externalMap = new Map<number, import('./solver.js').ExternalFixedSeg>(
      (external ?? []).map((e) => [e.geoId, e]),
    );
    // Phase 4 (G2-3): reference (non-driving) constraints are skipped — they
    // carry no solve information. Their indices are recorded so the caller can
    // compute measured values post-solve.
    const referenceConstraints: number[] = [];
    const drivingConstraints = constraints.filter((c) => {
      if (!c.isDriving) {
        referenceConstraints.push(c.index);
        return false;
      }
      return true;
    });

    // Phase 4 (G2-5): Block (type 17) freezes the referenced geometry's
    // parameters. Collect blocked geoIds before geometry push so their points
    // can be marked fixed.
    const blockedGeoIds = new Set<number>();
    for (const c of drivingConstraints) {
      if (c.type === ConstraintType.Block) {
        for (const r of c.refs) blockedGeoIds.add(r.geoId);
      }
    }
    const blockedConstraintIndices = drivingConstraints
      .filter((c) => c.type === ConstraintType.Block)
      .map((c) => c.index);

    // Text (type 21) is a non-solving constraint — carried for round-trip only.
    // It is neither pushed nor recorded as dropped.
    const textConstraintIndices = drivingConstraints
      .filter((c) => c.type === ConstraintType.Text)
      .map((c) => c.index);

    // Weight (type 19) — B-spline weight solving is not yet implemented.
    // Record as dropped so the caller knows it was not applied.
    const weightConstraintIndices = drivingConstraints
      .filter((c) => c.type === ConstraintType.Weight)
      .map((c) => c.index);

    // Phase 5 (G2-1): InternalAlignment (type 15) is now a SOLVING constraint —
    // it maps to planegcs's internal_alignment_* family. No longer filtered out.

    const nonSolvingSet = new Set<number>([
      ...blockedConstraintIndices,
      ...textConstraintIndices,
      ...weightConstraintIndices,
    ]);

    // Filter out constraints that reference unresolvable external geometry.
    const unresolvableExternal = new Set<number>();
    for (const c of drivingConstraints) {
      if (nonSolvingSet.has(c.index)) continue;
      for (const r of c.refs) {
        if (r.geoId <= -3 && r.geoId > -2000 && !externalMap.has(r.geoId)) {
          unresolvableExternal.add(c.index);
        }
      }
    }

    const usableConstraints = drivingConstraints.filter(
      (c) => !unresolvableExternal.has(c.index) && !nonSolvingSet.has(c.index),
    );

    const unsupported = usableConstraints.find(
      (c) => !SUPPORTED_CONSTRAINT_TYPES.has(c.type),
    );
    if (unsupported) {
      return ok({
        geoms,
        converged: false,
        reason: 'unsupported-constraint',
        problemConstraints: [unsupported.index],
        droppedConstraints: [...unresolvableExternal, ...weightConstraintIndices],
        referenceConstraints,
      });
    }

    const w = this.wrapper;
    w.clear_data();

    // --- circle-to-circle distance branch seeding ---
    // planegcs v1.2's c2cdistance picks the "bigger" circle dynamically from
    // the current radii. When another constraint (e.g. a diameter change via an
    // Equal chain) will grow the currently-small circle past its partner, a raw
    // LM step flips the branch and drives the true big circle smaller instead
    // of keeping it bigger. Seed the bigger circle's initial radius above the
    // target small radius + initial centre gap + distance so the solver stays
    // in the intended (physically continuous) branch.
    const circleSeeds = new Map<number, number>()
    {
      const circles = new Map<number, Extract<FcstdSketchGeom, { kind: 'circle' }>>()
      for (const g of geoms) if (g.kind === 'circle') circles.set(g.index, g)
      const parent = new Map<number, number>()
      const find = (x: number): number => {
        if (!parent.has(x)) parent.set(x, x)
        let r = x
        while ((parent.get(r) ?? r) !== r) r = parent.get(r)!
        while ((parent.get(x) ?? x) !== r) { const n = parent.get(x)!; parent.set(x, r); x = n }
        return r
      }
      const union = (a: number, b: number): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb) }
      const targets = new Map<number, number>()
      for (const c of usableConstraints) {
        if (c.type === ConstraintType.Equal && c.refs.length >= 2) {
          const a = c.refs[0]!.geoId, b = c.refs[1]!.geoId
          if (circles.has(a) && circles.has(b)) union(a, b)
        } else if (c.type === ConstraintType.Radius && c.refs[0]) {
          const id = c.refs[0].geoId
          if (circles.has(id)) targets.set(id, c.value)
        } else if (c.type === ConstraintType.Diameter && c.refs[0]) {
          const id = c.refs[0].geoId
          if (circles.has(id)) targets.set(id, c.value / 2)
        }
      }
      const compTarget = new Map<number, number>()
      for (const [id, val] of targets) compTarget.set(find(id), val)
      for (const c of usableConstraints) {
        if (c.type !== ConstraintType.Distance || c.refs.length < 2 || c.constraintOrientation) continue
        const a = circles.get(c.refs[0]!.geoId)
        const b = circles.get(c.refs[1]!.geoId)
        if (!a || !b || a === b) continue
        const aBigger = a.radius >= b.radius
        const big = aBigger ? a : b
        const small = aBigger ? b : a
        const smallTarget = compTarget.get(find(small.index)) ?? small.radius
        if (smallTarget <= big.radius) continue
        const cdist = Math.hypot(a.cx - b.cx, a.cy - b.cy)
        const seed = smallTarget + cdist + Math.abs(c.value) + 1
        if (seed > (circleSeeds.get(big.index) ?? big.radius)) circleSeeds.set(big.index, seed)
      }
    }

    // --- M3.3: implicit fixed frame (root point + H/V axes) ---
    w.push_primitive({ type: 'point', id: P(-1, 1), x: 0, y: 0, fixed: true });
    // GOTCHA (probe-sym-min.ts / probe-l1-ablation.ts): FreeCAD models HAxis/
    // VAxis as real Line entries in Geoms (geoId -1/-2), so constraints may
    // reference axis points (pos 1/2) or the axis edge (pos 0) — e.g.
    // DistanceX(line-point, VAxis) fixes an x coordinate. planegcs has no
    // implicit axes, so we materialize both axes as fixed point+line pairs
    // and register them in `lines` (below) so all constraint shapes see them.
    w.push_primitive({ type: 'point', id: P(-1, 2), x: 1, y: 0, fixed: true });
    w.push_primitive({ type: 'point', id: P(-2, 1), x: 0, y: 0, fixed: true });
    w.push_primitive({ type: 'point', id: P(-2, 2), x: 0, y: 1, fixed: true });
    w.push_primitive({ type: 'line', id: 'L-1', p1_id: P(-1, 1), p2_id: P(-1, 2) });
    w.push_primitive({ type: 'line', id: 'L-2', p1_id: P(-2, 1), p2_id: P(-2, 2) });

    // --- M6.3: external fixed geometry (geoId -3, -4, ... in link order) ---
    // Every sampled polyline point is pinned as a fixed primitive P(geoId, i+1),
    // which is exactly how a constraint ref ({geoId, pos}) addresses it — for a
    // 2-point edge (pos 1/2 = the endpoints) and for a `VertexN` link (a
    // 1-point polyline: pos 1 = the vertex) alike. `externalLines` additionally
    // registers the edge-level line X<geoId> for pos-0 (on-edge) refs.
    const externalLines = new Map<number, { p1: PtKey; p2: PtKey }>();
    const externalPointCount = new Map<number, number>();
    for (const ext of external ?? []) {
      const pts = ext.polyline;
      pts.forEach((pt, i) => {
        w.push_primitive({
          type: 'point', id: P(ext.geoId, i + 1), x: pt[0], y: pt[1], fixed: true,
        });
      });
      externalPointCount.set(ext.geoId, pts.length);
      if (pts.length === 2) {
        const p1 = P(ext.geoId, 1);
        const p2 = P(ext.geoId, 2);
        w.push_primitive({ type: 'line', id: `X${ext.geoId}`, p1_id: p1, p2_id: p2 });
        externalLines.set(ext.geoId, { p1, p2 });
      }
    }

    // --- M3.3: geometry → primitives ---
    // Phase 4 (G2-5): Block freezes the blocked geometry's parameters — its
    // points are pushed as fixed (immutable) so constraints against them still
    // resolve, but the solver cannot move them.
    const isBlocked = (geoId: number): boolean => blockedGeoIds.has(geoId);
    // Track which point keys exist as standalone points vs derived from lines.
    const lines = new Map<number, { p1: PtKey; p2: PtKey }>();
    const arcs = new Map<number, { center: PtKey; start: PtKey; end: PtKey }>();
    const circles = new Map<number, { center: PtKey }>();
    const ellipses = new Map<number, { center: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>();
const hyperbolas = new Map<number, { center: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>();
const parabolas = new Map<number, { vertex: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>();
    const standalone = new Map<number, PtKey>();
    // implicit axes are first-class lines for constraint resolution (see
    // the GOTCHA block above): geoId -1 = HAxis, -2 = VAxis
    lines.set(-1, { p1: P(-1, 1), p2: P(-1, 2) });
    lines.set(-2, { p1: P(-2, 1), p2: P(-2, 2) });

    // pass 1: standalone points that are constraint anchors
    const anchorNeedsStandalone = new Set<string>();
    for (const c of constraints) {
      for (const r of c.refs) {
        if (r.geoId >= 0 && r.pos !== PointPos.none) anchorNeedsStandalone.add(P(r.geoId, r.pos));
      }
    }
    for (const g of geoms) {
      switch (g.kind) {
        case 'point': {
          const id = P(g.index, 1);
          standalone.set(g.index, id);
          w.push_primitive({ type: 'point', id, x: g.x, y: g.y, fixed: isBlocked(g.index) });
          break;
        }
        default:
          break;
      }
    }
    // pass 2: curves; create endpoint points for lines/arcs, center points
    for (const g of geoms) {
      switch (g.kind) {
        case 'line': {
          const p1 = anchorNeedsStandalone.has(P(g.index, 1)) ? P(g.index, 1) : P(g.index, 1);
          const p2 = P(g.index, 2);
          // create endpoint points as real GCS points, then a line over them
          for (const [id, x, y] of [
            [p1, g.x1, g.y1],
            [p2, g.x2, g.y2],
          ] as const) {
            w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
          }
          w.push_primitive({ type: 'line', id: `L${g.index}`, p1_id: p1, p2_id: p2 });
          lines.set(g.index, { p1, p2 });
          break;
        }
        case 'circle': {
          const c = P(g.index, 3);
          w.push_primitive({ type: 'point', id: c, x: g.cx, y: g.cy, fixed: isBlocked(g.index) });
          w.push_primitive({ type: 'circle', id: `C${g.index}`, c_id: c, radius: circleSeeds.get(g.index) ?? g.radius });
          circles.set(g.index, { center: c });
          break;
        }
        case 'arc': {
          const c = P(g.index, 3);
          const s = P(g.index, 1);
          const e = P(g.index, 2);
          for (const [id, x, y] of [
            [c, g.cx, g.cy],
            [s, g.x1, g.y1],
            [e, g.x2, g.y2],
          ] as const) {
            w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
          }
          w.push_primitive({
            type: 'arc', id: `A${g.index}`, c_id: c, start_id: s, end_id: e,
            start_angle: g.startAngle, end_angle: g.endAngle, radius: g.radius,
          });
          // GOTCHA (measured): planegcs's `arc_rules` (4 equations tying both
          // endpoints to centre/radius/angles) makes bundled v1.2.0 report
          // false `conflicting` on an under-constrained slot (closed loop of
          // 2 horizontal lines + 2 arcs with radius constraints) once perturbed.
          // So arcs are NOT pushed with arc_rules here. Instead Radius/Diameter
          // on an arc lower to two explicit `p2p_distance` constraints
          // (centre→start, centre→end), which keeps endpoints truly on the
          // circle without triggering the false-conflict path. The arc's
          // angle parameters remain informational (ArcAngle not yet effective).
          arcs.set(g.index, { center: c, start: s, end: e });
          break;
        }
        case 'ellipse': {
          const c = P(g.index, 3);
          const f1 = P(g.index, 1);
          for (const [id, x, y] of [
            [c, g.cx, g.cy],
            [f1, g.fx1, g.fy1],
          ] as const) {
            w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
          }
          // Phase 1 (G1-2): when startAngle/endAngle are present, the ellipse
          // is an arc segment (ArcOfEllipse). Push arc_of_ellipse and register
          // the two arc endpoints as solvable points (P(i,1) and P(i,2)).
          // The wrapper already supports arc_of_ellipse (gcs_wrapper.js:48-84).
          if (g.startAngle !== undefined && g.endAngle !== undefined) {
            // Compute arc endpoint coordinates from the ellipse parameters.
            // Point on ellipse at parameter u:
            //   x = cx + major·cos(u)·cos(rot) - minor·sin(u)·sin(rot)
            //   y = cy + major·cos(u)·sin(rot) + minor·sin(u)·cos(rot)
            const ca = Math.cos(g.angleXU);
            const sa = Math.sin(g.angleXU);
            const ptAt = (u: number): [number, number] => {
              const px = g.majorRadius * Math.cos(u);
              const py = g.minorRadius * Math.sin(u);
              return [g.cx + px * ca - py * sa, g.cy + px * sa + py * ca];
            };
            const [sx, sy] = ptAt(g.startAngle);
            const [ex, ey] = ptAt(g.endAngle);
            // P(i,1) is already used for focus1. The arc_of_ellipse primitive
            // in planegcs uses start_point_id and end_point_id. We need
            // separate point IDs for the arc endpoints.
            // Actually, looking at the wrapper: push_arc_of_ellipse takes
            // (center_id, focus1_id, focus2_id, radmin, start_angle, end_angle,
            //  start_point_id, end_point_id).
            // The focus1_id is already P(i,1). We need start_point and
            // end_point as separate IDs. Let's use P(i,4) and P(i,5) for arc
            // start/end endpoints (P(i,1) is focus1, P(i,2) could be focus2,
            // P(i,3) is center).
            const sp = P(g.index, 4); // arc start point
            const ep = P(g.index, 5); // arc end point
            for (const [id, x, y] of [
              [sp, sx, sy],
              [ep, ex, ey],
            ] as const) {
              w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
            }
            w.push_primitive({
              type: 'arc_of_ellipse',
              id: `E${g.index}`,
              c_id: c, focus1_id: f1, radmin: g.minorRadius,
              start_angle: g.startAngle, end_angle: g.endAngle,
              start_id: sp, end_id: ep,
            });
            ellipses.set(g.index, { center: c, focus1: f1, arcStart: sp, arcEnd: ep });
          } else {
            w.push_primitive({
              type: 'ellipse', id: `E${g.index}`, c_id: c, focus1_id: f1, radmin: g.minorRadius,
            });
            ellipses.set(g.index, { center: c, focus1: f1 });
          }
          break;
        }
        case 'hyperbola': {
          // Phase 5 (G1-1): push arc_of_hyperbola to planegcs.
          // The wrapper supports both hyperbola and arc_of_hyperbola (gcs_wrapper.js:69-72).
          // Hyperbola params: center, focus1, radmin (minor radius).
          // Point at param u: x = cx + major·cosh(u)·cos(rot) - minor·sinh(u)·sin(rot)
          //                   y = cy + major·cosh(u)·sin(rot) + minor·sinh(u)·cos(rot)
          const c = P(g.index, 3);
          const f1 = P(g.index, 1);
          for (const [id, x, y] of [
            [c, g.cx, g.cy],
            [f1, g.fx1, g.fy1],
          ] as const) {
            w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
          }
          // Arc endpoints for arc_of_hyperbola
          const ca = Math.cos(g.angleXU);
          const sa = Math.sin(g.angleXU);
          const ptAt = (u: number): [number, number] => {
            const px = g.majorRadius * Math.cosh(u);
            const py = g.minorRadius * Math.sinh(u);
            return [g.cx + px * ca - py * sa, g.cy + px * sa + py * ca];
          };
          const [sx, sy] = ptAt(g.startParam);
          const [ex, ey] = ptAt(g.endParam);
          const sp = P(g.index, 4);
          const ep = P(g.index, 5);
          for (const [id, x, y] of [
            [sp, sx, sy],
            [ep, ex, ey],
          ] as const) {
            w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
          }
          w.push_primitive({
            type: 'arc_of_hyperbola',
            id: `H${g.index}`,
            c_id: c, focus1_id: f1, radmin: g.minorRadius,
            start_angle: g.startParam, end_angle: g.endParam,
            start_id: sp, end_id: ep,
          });
          hyperbolas.set(g.index, { center: c, focus1: f1, arcStart: sp, arcEnd: ep });
          break;
        }
        case 'parabola': {
          // Phase 5 (G1-1): push arc_of_parabola to planegcs.
          // The wrapper supports both parabola and arc_of_parabola (gcs_wrapper.js:75-78).
          // Parabola params: vertex, focus1.
          // OCCT parabola: P(u) = V + (u²/(4f))·axisDir + u·perpDir
          // axisDir = (cos, sin), perpDir = (-sin, cos)
          const v = P(g.index, 3);
          const f1 = P(g.index, 1);
          for (const [id, x, y] of [
            [v, g.vx, g.vy],
            [f1, g.fx, g.fy],
          ] as const) {
            w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
          }
          const ca = Math.cos(g.angleXU);
          const sa = Math.sin(g.angleXU);
          const ptAt = (u: number): [number, number] => {
            const along = (u * u) / (4 * g.focal);
            const perp = u;
            return [g.vx + along * ca - perp * sa, g.vy + along * sa + perp * ca];
          };
          const [sx, sy] = ptAt(g.startParam);
          const [ex, ey] = ptAt(g.endParam);
          const sp = P(g.index, 4);
          const ep = P(g.index, 5);
          for (const [id, x, y] of [
            [sp, sx, sy],
            [ep, ex, ey],
          ] as const) {
            w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
          }
          w.push_primitive({
            type: 'arc_of_parabola',
            id: `Pb${g.index}`,
            vertex_id: v, focus1_id: f1,
            start_angle: g.startParam, end_angle: g.endParam,
            start_id: sp, end_id: ep,
          });
          parabolas.set(g.index, { vertex: v, focus1: f1, arcStart: sp, arcEnd: ep });
          break;
        }
        case 'bspline': {
          // P4: the spline itself is not pushed to GCS (planegcs has no b-spline
          // primitive); its exact endpoints participate as a line proxy so
          // coincident/dimension constraints on the curve ends still solve.
          // Interior shape is preserved at contour extraction (de Boor sampling).
          const p1 = P(g.index, 1);
          const p2 = P(g.index, 2);
          for (const [id, x, y] of [
            [p1, g.x1, g.y1],
            [p2, g.x2, g.y2],
          ] as const) {
            w.push_primitive({ type: 'point', id, x, y, fixed: isBlocked(g.index) });
          }
          w.push_primitive({ type: 'line', id: `L${g.index}`, p1_id: p1, p2_id: p2 });
          lines.set(g.index, { p1, p2 });
          break;
        }
        case 'point':
          break; // handled in pass 1
      }
    }

    // --- M3.4: constraints → primitives ---
    // A constraint whose GCS shape cannot be pushed is dropped and recorded
    // (D3: no silent loss — surfaced via droppedConstraints).
    // Weight constraints are non-solving (not pushed), but NOT dropped —
    // they are carried for round-trip and measured in referenceValues.
    // Only truly unresolvable constraints start in the dropped list.
    const droppedConstraints: number[] = [...unresolvableExternal];
    for (const c of usableConstraints) {
      // Phase 4: non-solving types (Block/Text/Weight/InternalAlignment) were
      // filtered out above; never pushed.
      let prims: Record<string, unknown>[];
      try {
        prims = this.constraintToPrimitives(c, { lines, arcs, circles, ellipses, hyperbolas, parabolas, standalone, externalLines, externalPointCount }, geoms);
      } catch {
        droppedConstraints.push(c.index);
        continue;
      }
      // A driving constraint that lowers to zero primitives is a silent loss:
      // record it so diagnostics cannot claim convergence on a dropped rule.
      if (prims.length === 0 && c.isDriving !== false) droppedConstraints.push(c.index);
      try {
        for (const p of prims) w.push_primitive(p as never);
      } catch {
        droppedConstraints.push(c.index);
        continue;
      }
    }

    // --- solve (D2: initial values = on-disk coordinates) ---
    const status = w.solve(this.algorithm as Algorithm);
    const conflicting = w.has_gcs_conflicting_constraints();
    const redundant = w.has_gcs_redundant_constraints();

    if (conflicting) {
      const problemConstraints = w.get_gcs_conflicting_constraints()
        .map((s) => Number(s.replace(/^c/, '')))
        .filter((n) => Number.isFinite(n));
      // D3 (2026-09-27): a conflicting over-constraint is allowed, not an
      // error — surface the best-effort geometry. planegcs refuses to move
      // the parameters when it detects a conflict, so the pull-back returns
      // the declared initial coordinates (which close the contour); the
      // caller still sees `converged: false` + the conflicting-constraint
      // list as diagnostics.
      w.apply_solution();
      const solved = this.pullBack(geoms, { lines, arcs, circles, ellipses, hyperbolas, parabolas, standalone });
      return ok({
        geoms: solved,
        converged: false,
        reason: 'conflicting',
        problemConstraints,
        droppedConstraints,
        referenceConstraints,
      });
    }

    if (redundant) {
      // D3: redundant constraints are dropped internally by planegcs's
      // redundant-solving mode; the best-effort solution is still valid.
      w.apply_solution();
      const solved = this.pullBack(geoms, { lines, arcs, circles, ellipses, hyperbolas, parabolas, standalone });
      const problemConstraints = w.get_gcs_redundant_constraints()
        .map((s) => Number(s.replace(/^c/, '')))
        .filter((n) => Number.isFinite(n));
      // Phase 8 (G3-3): also surface partially redundant constraints —
      // over-constrained but not fully redundant. planegcs flags them
      // separately; they are diagnostic-only (not dropped).
      const partiallyRedundantConstraints = w.has_gcs_partially_redundant_constraints()
        ? w.get_gcs_partially_redundant_constraints()
            .map((s) => Number(s.replace(/^c/, '')))
            .filter((n) => Number.isFinite(n))
        : [];
      return ok({
        geoms: solved,
        converged: true,
        reason: 'redundant',
        problemConstraints,
        droppedConstraints: [...droppedConstraints, ...problemConstraints],
        referenceConstraints,
        ...(partiallyRedundantConstraints.length > 0 ? { partiallyRedundantConstraints } : {}),
      });
    }

    if (status !== 0) {
      return ok({
        geoms,
        converged: false,
        reason: 'failed',
        problemConstraints: [],
        droppedConstraints,
        referenceConstraints,
      });
    }

    w.apply_solution();

    // --- pull back solved coordinates and rebuild geometry ---
    const solved = this.pullBack(geoms, { lines, arcs, circles, ellipses, hyperbolas, parabolas, standalone });
    // Phase 8 (G3-3): check for partially redundant constraints even on
    // successful solves — they are diagnostic-only (not dropped).
    const partiallyRedundantConstraints = w.has_gcs_partially_redundant_constraints()
      ? w.get_gcs_partially_redundant_constraints()
          .map((s) => Number(s.replace(/^c/, '')))
          .filter((n) => Number.isFinite(n))
      : [];
    return ok({
      geoms: solved, converged: true, problemConstraints: [], droppedConstraints, referenceConstraints,
      ...(partiallyRedundantConstraints.length > 0 ? { partiallyRedundantConstraints } : {}),
    });
  }

  /**
   * Remaining degrees of freedom after a successful solve (-1 if unavailable).
   *
   * @returns the DoF count, or -1 if the backend does not report it.
   */
  getDof(): number {
    try {
      const v = this.wrapper.gcs.dof();
      return typeof v === 'number' && Number.isFinite(v) ? v : -1;
    } catch {
      return -1;
    }
  }

  private constraintToPrimitives(
    c: FcstdSketchCon,
    ctx: {
      lines: Map<number, { p1: PtKey; p2: PtKey }>;
      arcs: Map<number, { center: PtKey; start: PtKey; end: PtKey }>;
      circles: Map<number, { center: PtKey }>;
      ellipses: Map<number, { center: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>;
      hyperbolas: Map<number, { center: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>;
      parabolas: Map<number, { vertex: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>;
      standalone: Map<number, PtKey>;
      externalLines: Map<number, { p1: PtKey; p2: PtKey }>;
      externalPointCount: Map<number, number>;
    },
    geoms: FcstdSketchGeom[],
  ): Record<string, unknown>[] {
    const initial = new Map<number, FcstdSketchGeom>()
    for (const g of geoms) initial.set(g.index, g)
    const out: Record<string, unknown>[] = [];
    const id = `c${c.index}`;
    const r = c.refs;
    // guards: old-format fallback may yield < 2 refs for pair constraints
    if (r.length < 1) return out;
    const pt = (ref: { geoId: number; pos: number } | undefined): PtKey | undefined => {
      if (!ref) return undefined;
      if (ref.geoId === -1) return P(-1, 1); // root point
      if (ref.geoId === -2) return P(-2, ref.pos === 0 ? 1 : ref.pos); // VAxis point
      if (ref.geoId <= -3 && ref.geoId > -2000) {
        // M6.3 external geometry. Only two shapes are addressable by a ref:
        //   - a straight edge (2-point polyline) registered as a line, whose
        //     pos 1 / pos 2 are its two endpoints;
        //   - a `VertexN` link (1-point polyline), whose pos 1 is the vertex.
        // GOTCHA (2026-09-28): resolving only through `externalLines` left every
        // `VertexN` ref undefined, so Coincident/DistanceY constraints onto an
        // external vertex were compiled away with no failure record (the sketch
        // silently solved to the wrong geometry, then flagged L1 by delta).
        //
        // GOTCHA (2026-09-28, second pass): the fix must NOT be widened to
        // "pos indexes the sampled polyline". `pos` is a PointPos on the
        // ORIGINAL curve — 1/2 = its start/end, 3 = its CENTRE — so on a
        // discretized ARC (630 samples) sample #2 is not "the end" and sample
        // #3 is not "the centre". Pinning those turned satisfiable sketches
        // into `failed` solves (FAULHABER Sketch026/043, arc externals
        // referenced with pos 3). Multi-point samples stay unresolvable here;
        // an arc centre would need the source curve, not the polyline.
        const ext = ctx.externalLines.get(ref.geoId);
        if (ext) {
          if (ref.pos === 1) return ext.p1;
          if (ref.pos === 2) return ext.p2;
          return undefined; // pos 0 (edge itself) / 3 (centre): other paths
        }
        if (ctx.externalPointCount.get(ref.geoId) === 1 && ref.pos === 1) return P(ref.geoId, 1);
        return undefined;
      }
      if (ref.geoId >= 0) {
        // Standalone point geometry is registered as P(index,1); an unspecified
        // point ref (pos=0) must map to that primitive, NOT to the non-existent
        // P(index,0) (which used to throw and be silently swallowed into
        // droppedConstraints).
        const sa = ctx.standalone.get(ref.geoId)
        if (sa) return sa
        const ci = ctx.circles.get(ref.geoId)
        if (ci) return ref.pos === PointPos.none || ref.pos === PointPos.mid ? ci.center : P(ref.geoId, ref.pos)
        const ar = ctx.arcs.get(ref.geoId)
        if (ar) {
          if (ref.pos === PointPos.none) return undefined // edge-level ref, not a point
          return P(ref.geoId, ref.pos)
        }
        if (ctx.lines.has(ref.geoId)) {
          if (ref.pos === PointPos.none) return undefined // edge-level ref, not a point
          return P(ref.geoId, ref.pos)
        }
        if (ref.pos === PointPos.none) return undefined
        return P(ref.geoId, ref.pos)
      }
      return undefined
    };

    switch (c.type) {
      case ConstraintType.Coincident: {
        const p1 = pt(r[0]!);
        const p2 = pt(r[1]!);
        if (p1 && p2) out.push({ type: 'p2p_coincident', id, p1_id: p1, p2_id: p2 });
        break;
      }
      case ConstraintType.Horizontal: {
        // Horizontal with pos=0 refs is the HAxis case: line horizontal
        if (r[0]!.pos === PointPos.none || r.length >= 1 && r[0]!.pos !== PointPos.mid) {
          if (r.length === 1) {
            // horizontal via axis: geoId is the line itself
            const line = ctx.lines.get(r[0]!.geoId);
            if (line) out.push({ type: 'horizontal_l', id, l_id: line ? `L${r[0]!.geoId}` : '' });
          } else {
            const p1 = pt(r[0]!);
            const p2 = pt(r[1]!);
            if (p1 && p2) out.push({ type: 'horizontal_pp', id, p1_id: p1, p2_id: p2 });
          }
        }
        break;
      }
      case ConstraintType.Vertical: {
        if (r.length === 1) {
          const gid = `L${r[0]!.geoId}`;
          if (ctx.lines.has(r[0]!.geoId)) out.push({ type: 'vertical_l', id, l_id: gid });
        } else {
          const p1 = pt(r[0]!);
          const p2 = pt(r[1]!);
          if (p1 && p2) out.push({ type: 'vertical_pp', id, p1_id: p1, p2_id: p2 });
        }
        break;
      }
      case ConstraintType.Parallel: {
        if (r.length === 2 && ctx.lines.has(r[0]!.geoId) && ctx.lines.has(r[1]!.geoId)) {
          out.push({
            type: 'parallel', id,
            l1_id: `L${r[0]!.geoId}`, l2_id: `L${r[1]!.geoId}`,
            internalalignment: 0,
          });
        }
        break;
      }
      case ConstraintType.Perpendicular: {
        if (r.length === 2 && ctx.lines.has(r[0]!.geoId) && ctx.lines.has(r[1]!.geoId)) {
          out.push({ type: 'perpendicular_ll', id, l1_id: `L${r[0]!.geoId}`, l2_id: `L${r[1]!.geoId}` });
        }
        break;
      }
      case ConstraintType.Distance: {
        // p2p / p2l / p2c / c2c variants by ref shapes.
        // GOTCHA (probe-l1-ablation.ts): a second ref that is an AXIS EDGE
        // (geoId -1/-2, pos=0) is a point-to-LINE distance against the axis
        // (FreeCAD Sketch.cpp addDistanceConstraint(point, line)) — e.g.
        // Distance(p, HAxis) = |y|. Resolving the axis edge to the root point
        // and emitting p2p_distance instead drags the point onto a circle
        // around the origin (taperedballnose collapse, delta 2.3e1).
        const g0 = initial.get(r[0]!.geoId)
        const g1 = r.length >= 2 ? initial.get(r[1]!.geoId) : undefined
        const value = c.value
        // circle-to-line: FreeCAD ConstraintC2LDistance. Legacy planegcs v1.2
        // has no ccw/internal flags, so encode internal (circle crossing the
        // line / line between centre and rim) with a negative distance and let
        // the absolute target r-|d| fall out of the wrapper's formula.
        const c2l = (circleIdx: number, lineIdx: number): boolean => {
          const cg = initial.get(circleIdx)
          const lg = initial.get(lineIdx)
          if (cg?.kind !== 'circle' || lg?.kind !== 'line') return false
          const vx = lg.x2 - lg.x1
          const vy = lg.y2 - lg.y1
          const len = Math.hypot(vx, vy)
          if (len < 1e-12) return false
          const h = Math.abs(vx * (cg.cy - lg.y1) - vy * (cg.cx - lg.x1)) / len
          const internalOverride = c.constraintOrientation === 'internal'
            ? true
            : c.constraintOrientation === 'external'
              ? false
              : undefined
          // A negative value explicitly means "inside the circle" (FreeCAD
          // testCircleToLineDistance_Driving_Secant); otherwise infer from the
          // initial geometry's |h| < r.
          const internal = internalOverride ?? (value < 0 ? true : h < cg.radius)
          out.push({
            type: 'c2ldistance', id,
            c_id: `C${circleIdx}`,
            l_id: `L${lineIdx}`,
            dist: internal ? -Math.abs(value) : Math.abs(value),
          })
          return true
        }
        if (g0?.kind === 'circle' && g1?.kind === 'line') {
          if (c2l(g0.index, g1.index)) break
        }
        if (g0?.kind === 'line' && g1?.kind === 'circle') {
          if (c2l(g1.index, g0.index)) break
        }
        // circle-to-circle: planegcs c2cdistance takes two circle ids and a
        // positive radial distance. v1.2 solves big - small - centreDistance
        // = dist (the nested gap); keep the canonical magnitude positive.
        if (g0?.kind === 'circle' && g1?.kind === 'circle') {
          // planegcs v1.2 c2cdistance solves the inner radial relation
          // big - small - centreDistance = dist (positive = nested gap).
          // The sign is the gap itself; keep it positive for the external
          // clearance expressed by canonical/FreeCAD distance constraints.
          out.push({
            type: 'c2cdistance', id,
            c1_id: `C${g0.index}`,
            c2_id: `C${g1.index}`,
            dist: Math.abs(value),
          })
          break
        }
        // point-to-circle distance (centre distance minus radius, FreeCAD P2CDistance)
        if (g0?.kind === 'point' && g1?.kind === 'circle') {
          const p = pt(r[0]!)
          if (p) {
            out.push({ type: 'p2cdistance', id, p_id: p, c_id: `C${g1.index}`, distance: value })
            break
          }
        }
        if (g0?.kind === 'circle' && g1?.kind === 'point') {
          const p = pt(r[1]!)
          if (p) {
            out.push({ type: 'p2cdistance', id, p_id: p, c_id: `C${g0.index}`, distance: value })
            break
          }
        }
        const p1 = pt(r[0]!);
        const axisEdgeDist = r.length >= 2 && r[1]!.pos === PointPos.none && (r[1]!.geoId === -1 || r[1]!.geoId === -2);
        if (axisEdgeDist && p1) {
          out.push({ type: 'p2l_distance', id, p_id: p1, l_id: `L${r[1]!.geoId}`, distance: c.value });
        } else if (p1 && r[1] && r[1].pos === PointPos.none && ctx.lines.has(r[1].geoId)) {
          out.push({ type: 'p2l_distance', id, p_id: p1, l_id: `L${r[1]!.geoId}`, distance: c.value });
        } else if (p1 && r[1]) {
          const p2 = pt(r[1]);
          if (p2) out.push({ type: 'p2p_distance', id, p1_id: p1, p2_id: p2, distance: c.value });
        }
        break;
      }
      case ConstraintType.DistanceX: {
        // planegcs 'difference' semantics: param2 - param1 = difference
        // (verified empirically). FCStd DistanceX value = second.x - first.x.
        // GOTCHA (probe-l1-ablation.ts, Sketch.cpp:2053): when the second ref
        // is an AXIS EDGE (geoId -1/-2, pos=0) FreeCAD treats it as GeoUndef —
        // an ABSOLUTE coordinate constraint (coordinate_x), not a difference
        // against the axis point. Mapping it to 'difference' forces x = -value
        // and produced the taperedballnose wrong solution (delta 2.3e1).
        const axisEdge = r.length >= 2 && r[1]!.pos === PointPos.none && (r[1]!.geoId === -1 || r[1]!.geoId === -2);
        const firstIsPoint = r[0]!.pos !== PointPos.none || r[0]!.geoId < 0;
        if (axisEdge && firstIsPoint) {
          const p = pt(r[0]!);
          if (p) out.push({ type: 'coordinate_x', id, p_id: p, x: c.value });
          break;
        }
        const p1 = pt(r[0]!);
        const p2 = pt(r[1]!);
        if (p1 && p2) {
          out.push({
            type: 'difference',
            id,
            param1: { o_id: p1, prop: 'x' },
            param2: { o_id: p2, prop: 'x' },
            difference: c.value,
          });
        }
        break;
      }
      case ConstraintType.DistanceY: {
        // symmetric case to DistanceX: axis-edge second ref → absolute y
        const axisEdge = r.length >= 2 && r[1]!.pos === PointPos.none && (r[1]!.geoId === -1 || r[1]!.geoId === -2);
        const firstIsPoint = r[0]!.pos !== PointPos.none || r[0]!.geoId < 0;
        if (axisEdge && firstIsPoint) {
          const p = pt(r[0]!);
          if (p) out.push({ type: 'coordinate_y', id, p_id: p, y: c.value });
          break;
        }
        const p1 = pt(r[0]!);
        const p2 = pt(r[1]!);
        if (p1 && p2) {
          out.push({
            type: 'difference',
            id,
            param1: { o_id: p1, prop: 'y' },
            param2: { o_id: p2, prop: 'y' },
            difference: c.value,
          });
        }
        break;
      }
      case ConstraintType.Angle: {
        // FreeCAD Sketch.cpp case Angle — 4 shapes by ref count/pos:
        // ① Third != GeoUndef → angle-via-point (not needed by corpus P0 set;
        //    dropped explicitly below if encountered)
        // ② SecondPos != none → l2l_angle_pppp (lines with explicit start points:
        //    pos==start keeps direction, pos==end swaps the point pair)
        // ③ Second set, both pos none → l2l_angle_ll (line-level)
        // ④ only First → p2p_angle on the line's own points (orientation)
        // refs may carry a Third = -2000 (GeoUndef sentinel) — filter it.
        const refs = r.filter((x) => x.geoId !== -2000);
        if (refs.length >= 3) {
          // Phase 4 (G2-6): angle-via-point — the third ref is the point
          // through which the angle is measured. planegcs's angle_via_point
          // takes two curves (lines) and a point.
          const [a, b, viaPt] = refs as [{ geoId: number; pos: number }, { geoId: number; pos: number }, { geoId: number; pos: number }];
          const lineA = ctx.lines.has(a.geoId);
          const lineB = ctx.lines.has(b.geoId);
          const p = pt(viaPt);
          if (lineA && lineB && p) {
            out.push({
              type: 'angle_via_point', id,
              crv1_id: `L${a.geoId}`, crv2_id: `L${b.geoId}`,
              p_id: p, angle: c.value,
            });
          }
          break;
        }
        if (refs.length === 2) {
          const [a, b] = refs as [{ geoId: number; pos: number }, { geoId: number; pos: number }];
          const lineA = ctx.lines.has(a.geoId);
          const lineB = ctx.lines.has(b.geoId);
          if (lineA && lineB && a.pos !== PointPos.none && b.pos !== PointPos.none) {
            // ② explicit start points; pos=end reverses that line's direction
            const a1 = a.pos === PointPos.start ? P(a.geoId, 1) : P(a.geoId, 2);
            const a2 = a.pos === PointPos.start ? P(a.geoId, 2) : P(a.geoId, 1);
            const b1 = b.pos === PointPos.start ? P(b.geoId, 1) : P(b.geoId, 2);
            const b2 = b.pos === PointPos.start ? P(b.geoId, 2) : P(b.geoId, 1);
            out.push({ type: 'l2l_angle_pppp', id, l1p1_id: a1, l1p2_id: a2, l2p1_id: b1, l2p2_id: b2, angle: c.value });
          } else if (lineA && lineB) {
            // ③ line-level angle
            out.push({
              type: 'l2l_angle_ll', id,
              l1_id: `L${a.geoId}`, l2_id: `L${b.geoId}`,
              angle: c.value,
              internalalignment: 0,
            });
          }
        } else if (refs.length === 1 && ctx.lines.has(refs[0]!.geoId)) {
          // ④ orientation angle of a single line (p2p_angle on its points)
          out.push({ type: 'p2p_angle', id, p1_id: P(refs[0]!.geoId, 1), p2_id: P(refs[0]!.geoId, 2), angle: c.value });
        }
        break;
      }
      case ConstraintType.Radius: {
        if (ctx.circles.has(r[0]!.geoId)) {
          out.push({ type: 'circle_radius', id, c_id: `C${r[0]!.geoId}`, radius: c.value });
        } else if (ctx.arcs.has(r[0]!.geoId)) {
          // arc's own `radius` parameter is write-only without arc_rules, so
          // pin both endpoints to the centre instead (see GOTCHA at arc push).
          const gid = r[0]!.geoId;
          out.push({ type: 'p2p_distance', id: `${id}s`, p1_id: P(gid, 3), p2_id: P(gid, 1), distance: c.value });
          out.push({ type: 'p2p_distance', id: `${id}e`, p1_id: P(gid, 3), p2_id: P(gid, 2), distance: c.value });
        }
        break;
      }
      case ConstraintType.Diameter: {
        if (ctx.circles.has(r[0]!.geoId)) {
          out.push({ type: 'circle_diameter', id, c_id: `C${r[0]!.geoId}`, diameter: c.value });
        } else if (ctx.arcs.has(r[0]!.geoId)) {
          const gid = r[0]!.geoId;
          out.push({ type: 'p2p_distance', id: `${id}s`, p1_id: P(gid, 3), p2_id: P(gid, 1), distance: c.value / 2 });
          out.push({ type: 'p2p_distance', id: `${id}e`, p1_id: P(gid, 3), p2_id: P(gid, 2), distance: c.value / 2 });
        }
        break;
      }
      case ConstraintType.Equal: {
        // equal_length for line pairs; equal_radii for circle/arc pairs
        if (r.length === 2) {
          const g0 = r[0]!.geoId;
          const g1 = r[1]!.geoId;
          if (ctx.lines.has(g0) && ctx.lines.has(g1)) {
            out.push({ type: 'equal_length', id, l1_id: `L${g0}`, l2_id: `L${g1}` });
          } else if ((ctx.circles.has(g0) || ctx.arcs.has(g0)) && (ctx.circles.has(g1) || ctx.arcs.has(g1))) {
            // arcs use their own primitive id (A{n}); circles use C{n}
            const id0 = ctx.circles.has(g0) ? `C${g0}` : `A${g0}`;
            const id1 = ctx.circles.has(g1) ? `C${g1}` : `A${g1}`;
            out.push({ type: 'equal_radius_cc', id, c1_id: id0, c2_id: id1 });
          } else if (ctx.ellipses.has(g0) && ctx.ellipses.has(g1)) {
            out.push({ type: 'equal_radii_ee', id, e1_id: `E${g0}`, e2_id: `E${g1}` });
          }
        }
        break;
      }
      case ConstraintType.PointOnObject: {
        const p = pt(r[0]!);
        if (p && r[1]!.pos === PointPos.none) {
          const onGeoId = r[1]!.geoId;
          if (onGeoId === -1 || onGeoId === -2) {
            // AXIS ref (IRON RULE patch, 2026-10-04): the wrapper already
            // registers the H/V axis lines as L-1/L-2 (fixed primitives), so
            // point-on-axis resolves statically — silently dropping it here
            // (the old behavior, ctx.lines has no negative keys) would
            // release the constraint's DoF with no failure record.
            out.push({ type: 'point_on_line_pl', id, p_id: p, l_id: `L${onGeoId}` });
          } else if (ctx.lines.has(onGeoId)) {
            out.push({ type: 'point_on_line_pl', id, p_id: p, l_id: `L${onGeoId}` });
          } else if (ctx.externalLines.has(onGeoId)) {
            // M6.3: point-on-external-edge → point_on_line against the fixed line
            out.push({ type: 'point_on_line_pl', id, p_id: p, l_id: `X${onGeoId}` });
          } else if (ctx.circles.has(onGeoId)) {
            out.push({ type: 'point_on_circle', id, p_id: p, c_id: `C${onGeoId}` });
          } else if (ctx.arcs.has(onGeoId)) {
            out.push({ type: 'point_on_arc', id, p_id: p, a_id: `A${onGeoId}` });
          } else if (ctx.ellipses.has(onGeoId)) {
            // Phase 4 (G2-6): point-on-ellipse — the ellipse primitive is
            // registered in ctx.ellipses (pushed as 'ellipse' or
            // 'arc_of_ellipse').
            out.push({ type: 'point_on_ellipse', id, p_id: p, e_id: `E${onGeoId}` });
          }
        }
        break;
      }
      case ConstraintType.Symmetric: {
        // Symmetric(p1, p2, line) or Symmetric(p1, p2, p3)
        const p1 = pt(r[0]!);
        const p2 = pt(r[1]!);
        if (p1 && p2) {
          if (r.length >= 3 && r[2]!.pos === PointPos.none &&
              (ctx.lines.has(r[2]!.geoId) || r[2]!.geoId === -1 || r[2]!.geoId === -2)) {
            // GOTCHA (IRON RULE patch, 2026-10-04, Chair Sketch022): a
            // symmetric-ABOUT-AXIS ref (geoId -1/-2) must resolve to the
            // mirror LINE L-1/L-2. ctx.lines has no negative keys, so the old
            // code fell through to p3 = pt(axis point) — compiling
            // "symmetric about the axis LINE" into "symmetric about the
            // origin POINT", a different constraint that conflicts with the
            // rest of the set (E_SKETCHC_CONFLICTING).
            out.push({ type: 'p2p_symmetric_ppl', id, p1_id: p1, p2_id: p2, l_id: `L${r[2]!.geoId}` });
          } else {
            const p3 = pt(r[2]!);
            if (p3) out.push({ type: 'p2p_symmetric_ppp', id, p1_id: p1, p2_id: p2, p_id: p3 });
          }
        }
        break;
      }
      case ConstraintType.Tangent: {
        // line-circle / circle-circle / line-arc / arc-arc / line-ellipse
        // (edge-level, pos=0)
        const a = r[0]!;
        const b = r[1]!;
        if (!a || !b) break;
        const lineA = ctx.lines.has(a.geoId);
        const circA = ctx.circles.has(a.geoId);
        const arcA = ctx.arcs.has(a.geoId);
        const ellA = ctx.ellipses.has(a.geoId);
        const lineB = ctx.lines.has(b.geoId);
        const circB = ctx.circles.has(b.geoId);
        const arcB = ctx.arcs.has(b.geoId);
        const ellB = ctx.ellipses.has(b.geoId);
        // FreeCAD Sketch.cpp case Tangent: endpoint tangency (pos on either
        // end) is NOT edge-level tangency. It joins the two endpoints and
        // requires the line to be perpendicular to the radius at that end.
        // Emitting edge-level `tangent_la` here drops the endpoint join and
        // the solver returns a disconnected (or falsely conflicting) sketch.
        if (a.pos !== PointPos.none || b.pos !== PointPos.none) {
          const endpoint = (ref: { geoId: number; pos: number }, isLine: boolean, isArc: boolean): string | undefined =>
            isLine && ref.pos !== PointPos.none ? pt(ref)
              : isArc && ref.pos !== PointPos.none ? P(ref.geoId, ref.pos === PointPos.start ? 1 : 2)
                : undefined;
          const pa = endpoint(a, lineA, arcA);
          const pb = endpoint(b, lineB, arcB);
          if (lineA && arcB && pa && pb) {
            out.push({ type: 'p2p_coincident', id: `${id}_join`, p1_id: pa, p2_id: pb });
            out.push({
              type: 'perpendicular_pppp', id: `${id}_perp`,
              l1p1_id: P(a.geoId, 1), l1p2_id: P(a.geoId, 2),
              l2p1_id: P(b.geoId, 3), l2p2_id: pb,
            });
          } else if (arcA && lineB && pa && pb) {
            out.push({ type: 'p2p_coincident', id: `${id}_join`, p1_id: pa, p2_id: pb });
            out.push({
              type: 'perpendicular_pppp', id: `${id}_perp`,
              l1p1_id: P(b.geoId, 1), l1p2_id: P(b.geoId, 2),
              l2p1_id: P(a.geoId, 3), l2p2_id: pa,
            });
          } else if (lineA && circB && pa) {
            out.push({ type: 'point_on_circle', id: `${id}_join`, p_id: pa, c_id: `C${b.geoId}` });
            out.push({
              type: 'perpendicular_pppp', id: `${id}_perp`,
              l1p1_id: P(a.geoId, 1), l1p2_id: P(a.geoId, 2),
              l2p1_id: P(b.geoId, 3), l2p2_id: pa,
            });
          } else if (circA && lineB && pb) {
            out.push({ type: 'point_on_circle', id: `${id}_join`, p_id: pb, c_id: `C${a.geoId}` });
            out.push({
              type: 'perpendicular_pppp', id: `${id}_perp`,
              l1p1_id: P(b.geoId, 1), l1p2_id: P(b.geoId, 2),
              l2p1_id: P(a.geoId, 3), l2p2_id: pb,
            });
          }
          break;
        }
        if (lineA && circB) out.push({ type: 'tangent_lc', id, l_id: `L${a.geoId}`, c_id: `C${b.geoId}`, internalalignment: 0 });
        else if (circA && lineB) out.push({ type: 'tangent_lc', id, l_id: `L${b.geoId}`, c_id: `C${a.geoId}`, internalalignment: 0 });
        else if (circA && circB) out.push({ type: 'tangent_cc', id, c1_id: `C${a.geoId}`, c2_id: `C${b.geoId}`, internalalignment: 0 });
        else if (lineA && arcB) out.push({ type: 'tangent_la', id, l_id: `L${a.geoId}`, a_id: `A${b.geoId}`, internalalignment: 0 });
        else if (arcA && lineB) out.push({ type: 'tangent_la', id, l_id: `L${b.geoId}`, a_id: `A${a.geoId}`, internalalignment: 0 });
        else if (arcA && arcB) out.push({ type: 'tangent_aa', id, a1_id: `A${a.geoId}`, a2_id: `A${b.geoId}`, internalalignment: 0 });
        // Phase 4 (G2-6): line-ellipse tangent — tangent_le takes line + ellipse.
        else if (lineA && ellB) out.push({ type: 'tangent_le', id, l_id: `L${a.geoId}`, e_id: `E${b.geoId}` });
        else if (ellA && lineB) out.push({ type: 'tangent_le', id, l_id: `L${b.geoId}`, e_id: `E${a.geoId}` });
        break;
      }
      case ConstraintType.ArcAngle: {
        // Phase 2 (G2-2): arcAngle constrains the difference between an arc's
        // end_angle and start_angle parameters: θ = endAngle − startAngle.
        // planegcs's `difference` constraint (param2 − param1 = difference) maps
        // directly. The arc primitive's angles are addressed via
        // { o_id: 'A<geoId>', prop: 'start_angle' / 'end_angle' }.
        //
        // NOTE: without arc_rules (see the GOTCHA at arc push), start_angle and
        // end_angle are informational only; endpoint positions are the real
        // geometry (Radius/Diameter pin both endpoints to the centre). ArcAngle
        // still constrains the span parameter but does not yet move endpoints.
        const arcRef = r[0]!;
        if (!arcRef) break;
        const arcId = `A${arcRef.geoId}`;
        out.push({
          type: 'difference',
          id,
          param1: { o_id: arcId, prop: 'start_angle' },
          param2: { o_id: arcId, prop: 'end_angle' },
          difference: c.value,
        });
        break;
      }
      case ConstraintType.SnellsLaw: {
        // Phase 4 (G2-5): Snell's law constraint — planegcs has a native
        // `snells_law` constraint (constraints.d.ts:575). refs = [n1, n2,
        // ray1, ray2], value = ratio (n1/n2).
        // The GCS primitive expects: p1_id (ray1 start), p2_id (ray1 end =
        // ray2 start = interface point), p3_id (ray2 end), and the ratio.
        // In FreeCAD's mapping, n1/n2 are the two media boundary points and
        // ray1/ray2 are the incoming/outgoing ray endpoints.
        const p1 = pt(r[2]); // ray1 endpoint (incoming ray)
        const p2 = pt(r[0]); // n1 = interface point (boundary)
        const p3 = pt(r[3]); // ray2 endpoint (outgoing ray)
        if (p1 && p2 && p3) {
          out.push({
            type: 'snells_law', id,
            p1_id: p1, p2_id: p2, p3_id: p3,
            ratio: c.value,
            // The second medium's index is implicit (n2 = n1 / ratio);
            // planegcs's snells_law takes the ratio directly.
          });
        }
        break;
      }
      case ConstraintType.InternalAlignment: {
        // Phase 5 (G2-1): map InternalAlignment to planegcs's
        // internal_alignment_* constraint family.
        // The internalAlignmentType integer (1–11) selects the shape:
        //   1: ellipseMajorDiameter  → internal_alignment_ellipse_major_diameter (e_id, p1_id, p2_id)
        //   2: ellipseMinorDiameter  → internal_alignment_ellipse_minor_diameter (e_id, p1_id, p2_id)
        //   3: ellipseFocus1         → internal_alignment_ellipse_focus1 (e_id, p1_id)
        //   4: ellipseFocus2         → internal_alignment_ellipse_focus2 (e_id, p1_id)
        //   5: hyperbolaMajor        → internal_alignment_hyperbola_major_diameter (e_id, p1_id, p2_id)
        //   6: hyperbolaMinor        → internal_alignment_hyperbola_minor_diameter (e_id, p1_id, p2_id)
        //   7: hyperbolaFocus        → internal_alignment_hyperbola_focus (e_id, p1_id)
        //   8: parabolaFocus         → internal_alignment_parabola_focus (e_id, p1_id)
        //   9: parabolaFocalAxis     → no direct GCS constraint; expressed as
        //      two coincident constraints (axis endpoints = vertex + focus)
        //  10: bsplineControlPoint   → internal_alignment_bspline_control_point (b_id, c_id, poleindex)
        //  11: bsplineKnotPoint      → internal_alignment_knot_point (b_id, p_id, knotindex)
        //
        // Refs layout (FreeCAD): refs[0] = the aligned internal point (a
        // construction point), refs[1] = the parent curve (ellipse/hyperbola/
        // parabola/bspline). For diameter variants, refs[1]/refs[2] are the
        // two diameter endpoint construction points.
        const iaType = c.internalAlignmentType ?? 0;
        if (iaType === 0) break;
        // ParabolaFocalAxis (9): no direct GCS constraint — express as two
        // coincident constraints (axis start = vertex, axis end = focus).
        if (iaType === 9) {
          // refs[0] = the axis line, refs[1] = the parabola.
          // Emit: p2p_coincident(axis_start, parabola_vertex) and
          //       p2p_coincident(axis_end, parabola_focus).
          const axisLine = ctx.lines.get(r[0]?.geoId ?? -999);
          const pbEntry = ctx.parabolas.get(r[1]?.geoId ?? -999);
          if (axisLine && pbEntry) {
            out.push({ type: 'p2p_coincident', id: `${id}_a`, p1_id: axisLine.p1, p2_id: pbEntry.vertex });
            out.push({ type: 'p2p_coincident', id: `${id}_b`, p1_id: axisLine.p2, p2_id: pbEntry.focus1 });
          }
          break;
        }
        // For all other IA types: refs[0] = the aligned point (construction),
        // refs[1] = the parent curve element.
        const alignedPt = pt(r[0]);
        const parentGeoId = r[1]?.geoId;
        if (!alignedPt || parentGeoId === undefined) break;
        switch (iaType) {
          case 1: // ellipseMajorDiameter
            if (ctx.ellipses.has(parentGeoId) && r[2]) {
              const p2 = pt(r[2]);
              if (p2) out.push({ type: 'internal_alignment_ellipse_major_diameter', id, e_id: `E${parentGeoId}`, p1_id: alignedPt, p2_id: p2 });
            }
            break;
          case 2: // ellipseMinorDiameter
            if (ctx.ellipses.has(parentGeoId) && r[2]) {
              const p2 = pt(r[2]);
              if (p2) out.push({ type: 'internal_alignment_ellipse_minor_diameter', id, e_id: `E${parentGeoId}`, p1_id: alignedPt, p2_id: p2 });
            }
            break;
          case 3: // ellipseFocus1
            if (ctx.ellipses.has(parentGeoId)) {
              out.push({ type: 'internal_alignment_ellipse_focus1', id, e_id: `E${parentGeoId}`, p1_id: alignedPt });
            }
            break;
          case 4: // ellipseFocus2
            if (ctx.ellipses.has(parentGeoId)) {
              out.push({ type: 'internal_alignment_ellipse_focus2', id, e_id: `E${parentGeoId}`, p1_id: alignedPt });
            }
            break;
          case 5: // hyperbolaMajor
            if (ctx.hyperbolas.has(parentGeoId) && r[2]) {
              const p2 = pt(r[2]);
              if (p2) out.push({ type: 'internal_alignment_hyperbola_major_diameter', id, e_id: `H${parentGeoId}`, p1_id: alignedPt, p2_id: p2 });
            }
            break;
          case 6: // hyperbolaMinor
            if (ctx.hyperbolas.has(parentGeoId) && r[2]) {
              const p2 = pt(r[2]);
              if (p2) out.push({ type: 'internal_alignment_hyperbola_minor_diameter', id, e_id: `H${parentGeoId}`, p1_id: alignedPt, p2_id: p2 });
            }
            break;
          case 7: // hyperbolaFocus
            if (ctx.hyperbolas.has(parentGeoId)) {
              out.push({ type: 'internal_alignment_hyperbola_focus', id, e_id: `H${parentGeoId}`, p1_id: alignedPt });
            }
            break;
          case 8: // parabolaFocus
            if (ctx.parabolas.has(parentGeoId)) {
              out.push({ type: 'internal_alignment_parabola_focus', id, e_id: `Pb${parentGeoId}`, p1_id: alignedPt });
            }
            break;
          case 10: // bsplineControlPoint
            // planegcs expects b_id (bspline) + c_id (circle for pole) + poleindex.
            // B-splines are not pushed to GCS as primitives (they use line proxy),
            // so this IA type cannot be resolved. The constraint is silently not
            // pushed — it will show up as a no-op in the solve outcome.
            break;
          case 11: // bsplineKnotPoint
            // Same limitation as case 10 — B-splines are not GCS primitives.
            break;
          default:
            break;
        }
        break;
      }
      default:
        break; // unsupported types never reach here (guard in solve())
    }
    return out;
  }

  private pullBack(
    geoms: FcstdSketchGeom[],
    ctx: {
      lines: Map<number, { p1: PtKey; p2: PtKey }>;
      arcs: Map<number, { center: PtKey; start: PtKey; end: PtKey }>;
      circles: Map<number, { center: PtKey }>;
      ellipses: Map<number, { center: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>;
      hyperbolas: Map<number, { center: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>;
      parabolas: Map<number, { vertex: PtKey; focus1: PtKey; arcStart?: PtKey; arcEnd?: PtKey }>;
      standalone: Map<number, PtKey>;
    },
  ): FcstdSketchGeom[] {
    // After apply_solution, re-derive geometry from the wrapper's primitive
    // state via pull through the wrapper's sketch index.
    const out: FcstdSketchGeom[] = [];
    for (const g of geoms) {
      switch (g.kind) {
        case 'point': {
          const key = ctx.standalone.get(g.index);
          const pt = key ? this.readPoint(key) : undefined;
          out.push(pt ? { ...g, x: pt.x, y: pt.y } : g);
          break;
        }
        case 'line': {
          const l = ctx.lines.get(g.index)!;
          const p1 = this.readPoint(l.p1);
          const p2 = this.readPoint(l.p2);
          out.push(p1 && p2 ? { ...g, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y } : g);
          break;
        }
        case 'circle': {
          const cc = ctx.circles.get(g.index)!.center;
          const c = this.readPoint(cc);
          const rad = this.readCircleRadius(g.index);
          out.push(c && rad !== undefined ? { ...g, cx: c.x, cy: c.y, radius: rad } : g);
          break;
        }
        case 'arc': {
          const a = ctx.arcs.get(g.index)!;
          const c = this.readPoint(a.center);
          const s = this.readPoint(a.start);
          const e = this.readPoint(a.end);
          if (c && s && e) {
            const r = Math.hypot(s.x - c.x, s.y - c.y);
            const startAngle = Math.atan2(s.y - c.y, s.x - c.x);
            const endAngle = Math.atan2(e.y - c.y, e.x - c.x);
            out.push({ ...g, cx: c.x, cy: c.y, radius: r, startAngle, endAngle, x1: s.x, y1: s.y, x2: e.x, y2: e.y });
          } else out.push(g);
          break;
        }
        case 'bspline': {
          // P4: spline endpoints ride the line proxy; pull their solved coords.
          const l = ctx.lines.get(g.index)!;
          const p1 = this.readPoint(l.p1);
          const p2 = this.readPoint(l.p2);
          out.push(p1 && p2 ? { ...g, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y } : g);
          break;
        }
        case 'ellipse': {
          const el = ctx.ellipses.get(g.index)!;
          const c = this.readPoint(el.center);
          const f1 = this.readPoint(el.focus1);
          if (c && f1) {
            // The GCS ellipse primitive is (centre, focus1, radmin): the major
            // radius is DERIVED, a = √(c_focal² + b²) where c_focal = |focus1 −
            // centre| — that is how the push side is read back by GCS itself.
            const focal = Math.hypot(f1.x - c.x, f1.y - c.y);
            const major = Math.sqrt(focal * focal + g.minorRadius * g.minorRadius);
            const angleXU = Math.atan2(f1.y - c.y, f1.x - c.x);
            // minor radius is a parameter on the ellipse primitive; the pull
            // side is not exposed — keep the stored minor (M3 scope).
            //
            // Phase 1 (G1-2): for arc_of_ellipse, read back the solved arc
            // endpoints and recompute startAngle/endAngle from their positions.
            if (el.arcStart && el.arcEnd && g.startAngle !== undefined && g.endAngle !== undefined) {
              const sp = this.readPoint(el.arcStart);
              const ep = this.readPoint(el.arcEnd);
              if (sp && ep) {
                // Recompute the ellipse parameter at each endpoint.
                // Inverse of the point-on-ellipse formula:
                //   x = cx + major·cos(u)·cos(rot) - minor·sin(u)·sin(rot)
                //   y = cy + major·cos(u)·sin(rot) + minor·sin(u)·cos(rot)
                // Solve for u: rotate (x-cx, y-cy) by -angleXU, then
                //   px = major·cos(u), py = minor·sin(u)
                //   u = atan2(py/minor, px/major)
                const ca = Math.cos(angleXU);
                const sa = Math.sin(angleXU);
                const paramAt = (px: number, py: number): number => {
                  // Rotate into ellipse-local frame
                  const lx = (px - c.x) * ca + (py - c.y) * sa;
                  const ly = -(px - c.x) * sa + (py - c.y) * ca;
                  return Math.atan2(ly / g.minorRadius, lx / major);
                };
                const startAngle = paramAt(sp.x, sp.y);
                const endAngle = paramAt(ep.x, ep.y);
                out.push({ ...g, cx: c.x, cy: c.y, majorRadius: major, angleXU, startAngle, endAngle });
              } else {
                out.push({ ...g, cx: c.x, cy: c.y, majorRadius: major, angleXU });
              }
            } else {
              out.push({ ...g, cx: c.x, cy: c.y, majorRadius: major, angleXU });
            }
          } else out.push(g);
          break;
        }
        case 'hyperbola': {
          // Phase 5 (G1-1): pull back solved hyperbola.
          // The GCS arc_of_hyperbola primitive is (centre, focus1, radmin,
          // start_angle, end_angle, start_point, end_point). The major radius is
          // derived: for hyperbola, c² = a² + b² (focal distance), so
          //   a = √(c_focal² − b²)  where c_focal = |focus1 − centre|.
          const hb = ctx.hyperbolas.get(g.index)!;
          const c = this.readPoint(hb.center);
          const f1 = this.readPoint(hb.focus1);
          if (c && f1) {
            const focal = Math.hypot(f1.x - c.x, f1.y - c.y);
            // major = √(focal² − minor²) for hyperbola (c² = a² + b²)
            const major = Math.sqrt(Math.max(0, focal * focal - g.minorRadius * g.minorRadius));
            const angleXU = Math.atan2(f1.y - c.y, f1.x - c.x);
            // Read back arc endpoints and recompute startParam/endParam.
            // Point on hyperbola at param u:
            //   x = cx + major·cosh(u)·cos(rot) - minor·sinh(u)·sin(rot)
            //   y = cy + major·cosh(u)·sin(rot) + minor·sinh(u)·cos(rot)
            // Inverse: rotate (x-cx, y-cy) by -angleXU into local frame:
            //   lx = major·cosh(u), ly = minor·sinh(u)
            //   u = asinh(ly / minor)  (since cosh > 0, u is determined by sinh)
            if (hb.arcStart && hb.arcEnd) {
              const sp = this.readPoint(hb.arcStart);
              const ep = this.readPoint(hb.arcEnd);
              if (sp && ep) {
                const ca = Math.cos(angleXU);
                const sa = Math.sin(angleXU);
                const paramAt = (px: number, py: number): number => {
                  const _lx = (px - c.x) * ca + (py - c.y) * sa;
                  const ly = -(px - c.x) * sa + (py - c.y) * ca;
                  // u = asinh(ly / minor); _lx should be major·cosh(u) (consistency check)
                  void _lx;
                  return Math.asinh(ly / g.minorRadius);
                };
                const startParam = paramAt(sp.x, sp.y);
                const endParam = paramAt(ep.x, ep.y);
                // Recompute foci from solved centre + derived major/minor.
                const fc = Math.sqrt(major * major + g.minorRadius * g.minorRadius);
                out.push({
                  ...g, cx: c.x, cy: c.y, majorRadius: major, angleXU,
                  startParam, endParam,
                  fx1: c.x - fc * ca, fy1: c.y - fc * sa,
                  fx2: c.x + fc * ca, fy2: c.y + fc * sa,
                });
              } else {
                const fc = Math.sqrt(major * major + g.minorRadius * g.minorRadius);
                out.push({
                  ...g, cx: c.x, cy: c.y, majorRadius: major, angleXU,
                  fx1: c.x - fc * Math.cos(angleXU), fy1: c.y - fc * Math.sin(angleXU),
                  fx2: c.x + fc * Math.cos(angleXU), fy2: c.y + fc * Math.sin(angleXU),
                });
              }
            } else {
              const fc = Math.sqrt(major * major + g.minorRadius * g.minorRadius);
              out.push({
                ...g, cx: c.x, cy: c.y, majorRadius: major, angleXU,
                fx1: c.x - fc * Math.cos(angleXU), fy1: c.y - fc * Math.sin(angleXU),
                fx2: c.x + fc * Math.cos(angleXU), fy2: c.y + fc * Math.sin(angleXU),
              });
            }
          } else out.push(g);
          break;
        }
        case 'parabola': {
          // Phase 5 (G1-1): pull back solved parabola.
          // The GCS arc_of_parabola primitive is (vertex, focus1, start_angle,
          // end_angle, start_point, end_point). The focal distance is derived
          // from |focus1 − vertex| / 2 (OCCT convention: focus at distance 2f
          // from vertex in the GCS representation).
          const pb = ctx.parabolas.get(g.index)!;
          const v = this.readPoint(pb.vertex);
          const f1 = this.readPoint(pb.focus1);
          if (v && f1) {
            const dx = f1.x - v.x;
            const dy = f1.y - v.y;
            const angleXU = Math.atan2(dy, dx);
            // OCCT / GCS parabola: focus1 is at distance focal from vertex,
            // where focal = |focus1 − vertex| / 2 (GCS stores the full focus
            // distance, OCCT's gp_Parab uses focal = |focus − vertex|).
            // Actually in the planegcs push side we store focus1 at
            //   fx = vx + 2*focal*cos(angle), fy = vy + 2*focal*sin(angle)
            // So focal = |focus1 − vertex| / 2.
            const distVF = Math.hypot(dx, dy);
            const focal = distVF / 2;
            // Read back arc endpoints and recompute startParam/endParam.
            // Point on parabola at param u:
            //   x = vx + (u²/(4f))·cos(rot) - u·sin(rot)
            //   y = vy + (u²/(4f))·sin(rot) + u·cos(rot)
            // Inverse: rotate (x-vx, y-vy) by -angleXU into local frame:
            //   lx = u²/(4f), ly = u
            //   u = ly  (directly!)
            if (pb.arcStart && pb.arcEnd) {
              const sp = this.readPoint(pb.arcStart);
              const ep = this.readPoint(pb.arcEnd);
              if (sp && ep) {
                const ca = Math.cos(angleXU);
                const sa = Math.sin(angleXU);
                const paramAt = (px: number, py: number): number => {
                  const ly = -(px - v.x) * sa + (py - v.y) * ca;
                  return ly; // u = ly (perpendicular component)
                };
                const startParam = paramAt(sp.x, sp.y);
                const endParam = paramAt(ep.x, ep.y);
                out.push({
                  ...g, vx: v.x, vy: v.y, angleXU, focal,
                  startParam, endParam,
                  fx: v.x + 2 * focal * ca, fy: v.y + 2 * focal * sa,
                });
              } else {
                out.push({
                  ...g, vx: v.x, vy: v.y, angleXU, focal,
                  fx: v.x + 2 * focal * Math.cos(angleXU), fy: v.y + 2 * focal * Math.sin(angleXU),
                });
              }
            } else {
              out.push({
                ...g, vx: v.x, vy: v.y, angleXU, focal,
                fx: v.x + 2 * focal * Math.cos(angleXU), fy: v.y + 2 * focal * Math.sin(angleXU),
              });
            }
          } else out.push(g);
          break;
        }
      }
    }
    return out;
  }

  /** Read a point's solved coordinates from the sketch index.
   * apply_solution() already pulled every primitive's solved values back into
   * sketch_index (gcs_wrapper.js:104-108), so get_primitive is authoritative. */
  private readPoint(key: PtKey): { x: number; y: number } | undefined {
    const p = this.wrapper.sketch_index.get_primitive(key) as { x?: number; y?: number } | undefined;
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return undefined;
    return { x: p.x, y: p.y };
  }

  private readCircleRadius(geoIndex: number): number | undefined {
    const c = this.wrapper.sketch_index.get_primitive(`C${geoIndex}`) as { radius?: number } | undefined;
    return typeof c?.radius === 'number' ? c.radius : undefined;
  }
}
