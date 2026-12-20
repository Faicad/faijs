/**
 * Angle field helpers for the sheet-metal domain.
 *
 * Public object inputs carry mutually-exclusive degree/radian fields
 * (`angleDeg` / `angleRad`, or snake_case pairs via {@link resolveAnglePair});
 * recorded outputs carry BOTH equivalent fields. Internal geometry math is
 * always in radians.
 */
import { resolveAnglePair, type ResolveAnglePairOptions, DEG_TO_RAD, RAD_TO_DEG } from '@faicad/faijs/units';
import { ok, err, validationError, type Result } from '@faicad/faijs/api';

/**
 * Result-returning wrapper around {@link resolveAnglePair}: converts the thrown
 * `E_ANGLE_*` error into a `Result` so callers can propagate it like any other
 * validation failure.
 * @param source - object carrying the angle fields.
 * @param base - base field name (`angle` → `angleDeg` / `angleRad`).
 * @param options - required/default/style/label options.
 * @returns a `Result` carrying the resolved angle in radians (or `undefined`).
 */
export function tryResolveAnglePair(
  source: object | null | undefined,
  base: string,
  options: ResolveAnglePairOptions = {},
): Result<number | undefined> {
  try {
    return ok(resolveAnglePair(source, base, options));
  } catch (e) {
    const code = (e as { code?: string } | null)?.code ?? 'INVALID_ANGLE';
    const message = e instanceof Error ? e.message : String(e);
    return err(validationError(code, message));
  }
}

/**
 * Read the radian angle from a recorded feature object that may carry only the
 * legacy degree field. Prefers `angleRad`; falls back to `angleDeg * π/180`.
 * @param source - object with `angleRad` and/or `angleDeg`.
 * @returns the angle in radians, or `undefined` when neither field is present.
 */
export function angleRadOf(source: { angleRad?: number | undefined; angleDeg?: number | undefined }): number | undefined {
  if (source.angleRad !== undefined) return source.angleRad;
  if (source.angleDeg !== undefined) return source.angleDeg * DEG_TO_RAD;
  return undefined;
}

/**
 * Build the dual angle output fields (`angleDeg` + `angleRad`) from radians.
 * @param radians - angle in radians.
 * @returns `{ angleDeg, angleRad }`.
 */
export function anglePair(radians: number): { angleDeg: number; angleRad: number } {
  return { angleDeg: radians * RAD_TO_DEG, angleRad: radians };
}

/**
 * Radians → degrees conversion used only at explicit-`Deg` API boundaries.
 * @param radians - angle in radians.
 * @returns angle in degrees.
 */
export function radToDeg(radians: number): number {
  return radians * RAD_TO_DEG;
}

/**
 * Degrees → radians conversion used only at explicit-`Deg` API boundaries.
 * @param degrees - angle in degrees.
 * @returns angle in radians.
 */
export function degToRad(degrees: number): number {
  return degrees * DEG_TO_RAD;
}