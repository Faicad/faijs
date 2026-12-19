/**
 * 第一方模块（2026-09-25 core-decouple Phase 1）：复制自 brepjs
 * `src/core/constants.ts`（同源复制，签名不变）。
 */

/** Maximum hash code value for kernel shape hashing (2^31 - 1). */
export const HASH_CODE_MAX = 2147483647;

/** Multiply degrees by this constant to convert to radians. */
// Internal radians context: geom-types constants are internal scale factors
// (not a script-face angle slot). Angles are already radians; do not convert here.
export const DEG2RAD = Math.PI / 180;

/** Multiply radians by this constant to convert to degrees. */
export const RAD2DEG = 180 / Math.PI;
