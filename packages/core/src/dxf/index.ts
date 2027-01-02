/**
 * dxf — script-visible `dxf` namespace and public module entry.
 *
 * Pure JS/TS 2D drawing + DXF read/write namespace. Registered by
 * `createRuntime` as a reserved binding named `dxf`; hosts cannot override it.
 * Independent from `cad`: sketches stay purely modelling-oriented and no
 * entity is ever pushed through the BREP kernel.
 *
 * @module
 */
import { beginDrawing, DxfBuilder } from './builder'
import { DxfDocument } from './document'
import { readDXF } from './read'
import type { LibNamespace } from '../runtime-state'

export * from './types'
export * from './errors'
export {
  DxfDocument,
  DxfModelspace,
  DxfLayerTable,
  DxfLinetypeTable,
  STANDARD_LINETYPES,
  clampedUniformKnots,
  normalizeSweep,
  degToRad,
  radToDeg,
} from './document'
export { readDXF } from './read'
export { writeDXF, sampleSpline, evalSpline, fmtNum } from './write'
export {
  dxfDocumentToContours,
  bulgeToCurve2d,
} from './contours'
export type {
  DxfContourOptions,
  DxfContourResult,
  DxfContourLayerResult,
} from './contours'
export { DxfBuilder, beginDrawing } from './builder'
export type { DxfBeginOptions, DxfBuilderLayerOptions } from './builder'

/**
 * Create a new empty DXF document (script: `dxf.new(version?)`).
 * @param version - version
 * @returns DxfDocument
 */
export function newDXF(version?: 'R12' | 'R2000'): DxfDocument {
  return new DxfDocument(version ?? 'R12')
}

/**
 * Assemble the script-visible `dxf` namespace.
 *
 * Surface: `dxf.new(version?)`, `dxf.readDXF(text, options?)`,
 * `dxf.begin({ width, height, unit })` plus the document/entity classes.
 * @returns LibNamespace
 */
export function createDxfNamespace(): LibNamespace {
  return {
    new: newDXF,
    readDXF,
    begin: beginDrawing,
    DxfDocument,
    DxfBuilder,
  } as unknown as LibNamespace
}
