/**
 * @faicad/faijs-all — umbrella re-export entry.
 *
 * Installing this package pulls in @faicad/faijs as a real npm dependency
 * and bundles every publish-frozen family member (mesh, viewer, gears,
 * fasteners, sheetmetal, cam) into `dist-bundled/`. The re-exports below
 * let consumers import from a single path in convenience scenarios; for
 * tree-shaking or sub-path access, import the individual entry points
 * directly (e.g. `@faicad/faijs-all/dist-bundled/faijs-gears` or
 * `@faicad/faijs/api`).
 */

export * from '@faicad/faijs'
export * from './dist-bundled/faijs-mesh/index.js'
export * from './dist-bundled/faijs-viewer/index.js'
export * from './dist-bundled/faijs-gears/index.js'
export * from './dist-bundled/faijs-fasteners/index.js'
export * from './dist-bundled/sheetmetal/index.js'
export * from './dist-bundled/cam/index.js'
