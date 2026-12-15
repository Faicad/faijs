/**
 * test-fixture-lib — third-party library fixture (B4/C1 aggregate entry).
 *
 * Simulates a third-party CAD library outside the repo:
 * - mock-mech-brep: B4 fixture (third-party lib, defineOp brep slot only —
 *   2026-12-15 分面后 mesh 槽已废除，原 mesh 版夹具随 `cad_mesh` 命名空间独立而删除)
 * - gear: C2 fixture (gear/thread factories, `import * as gear from 'test-fixture-lib'` target)
 *
 * P24 (§8.1) depends on `@faicad/faijs` (L4 depends on host package, L2/L1 do not).
 */
export * from './gear.js'
export * as mockBrep from './mock-mech-brep.js'
export { contractVersion, makeHeadstock, makeBall } from './mock-mech-brep.js'
export type { SolidShape } from '@faicad/faijs/sdk'
