/**
 * @faicad/faijs-all — umbrella re-export entry.
 *
 * Installing this package pulls in every faijs family member as a transitive
 * dependency. The re-exports below let consumers import from a single path
 * in convenience scenarios; for tree-shaking or sub-path access, import the
 * individual packages directly (e.g. `@faicad/faijs/api`).
 */

export * from '@faicad/faijs'
export * from '@faicad/faijs-mesh'
export * from '@faicad/faijs-viewer'
export * from '@faicad/faijs-gears'
export * from '@faicad/faijs-fasteners'
export * from '@faicad/sheetmetal'
export * from '@faicad/cq-compat-compare'
