/**
 * Public type-contract checks for selector kernel options, positional Selection
 * access options, SelectorSpec purity, and faceN/edgeN/vertexN export placement.
 */
import { expectTypeOf } from 'vitest'
import type { Shape, TopoErrorCode, SelectorSpec, EntityRef } from '@faicad/faijs'
import { Selection, faces, edges, vertices, explainSelector, type SelectedEntitySummary, type ExplainOptions } from '@faicad/faijs/api'
import { edgeN, faceN, vertexN } from '@faicad/faijs/api'
import {
  face as entityFace,
  edge as entityEdge,
  vertex as entityVertex,
  select as entitySelect,
  edgeEntityOrCurve,
} from '@faicad/faijs/api/entity'
import type { SolidShape } from '@faicad/faijs/shape'

declare const shape: Shape
declare const solidShape: SolidShape
declare const sel: Selection
declare const opts: { readonly kernel?: 'occt' }

// Positive: kernel options accepted across selector entry points
expectTypeOf(opts).toMatchTypeOf<{ readonly kernel?: 'occt' }>()
expectTypeOf(faces(shape, '%PLANE', { kernel: 'occt' })).toEqualTypeOf<Selection>()
expectTypeOf(edges(shape, '|Z', {})).toEqualTypeOf<Selection>()
expectTypeOf(vertices(shape, '>Z', undefined)).toEqualTypeOf<Selection>()
expectTypeOf(solidShape.faces('%CYLINDER', { kernel: 'occt' })).toEqualTypeOf<Selection>()
expectTypeOf(solidShape.edges('%LINE', { kernel: 'occt' })).toEqualTypeOf<Selection>()
expectTypeOf(solidShape.vertices('<Z', { kernel: 'occt' })).toEqualTypeOf<Selection>()
expectTypeOf(entityFace(shape, '%PLANE', { kernel: 'occt' })).toEqualTypeOf<EntityRef>()
expectTypeOf(entityEdge(shape, '>Z', { kernel: 'occt' })).toEqualTypeOf<EntityRef>()
expectTypeOf(entityVertex(shape, '<Z', {})).toEqualTypeOf<EntityRef>()
expectTypeOf(entitySelect(shape, { kind: 'face', selector: '%PLANE' }, { kernel: 'occt' })).toEqualTypeOf<Selection>()
expectTypeOf(edgeEntityOrCurve(shape, '>Z', { kernel: 'occt' })).toBeUnknown()
expectTypeOf(explainSelector(shape, 'face', '%PLANE', { kernel: 'occt' })).toHaveProperty('summarized')
expectTypeOf(explainSelector(shape, 'face', '%PLANE', { kernel: 'occt' }, { summarize: true }).selected)
  .toEqualTypeOf<SelectedEntitySummary[] | undefined>()
const explainOptions: ExplainOptions = { summarize: true, fields: ['center', 'direction'] }
expectTypeOf(sel.explain(explainOptions)).toHaveProperty('selected')

// Positive: positional Selection methods accept optional { kernel: 'occt' }
expectTypeOf(sel.nth(0, { kernel: 'occt' })).toEqualTypeOf<EntityRef>()
expectTypeOf(sel.first({ kernel: 'occt' })).toEqualTypeOf<EntityRef>()
expectTypeOf(sel.items({ kernel: 'occt' })).toEqualTypeOf<readonly EntityRef[]>()
expectTypeOf(sel.nth(0)).toEqualTypeOf<EntityRef>()

// Positive: TopoErrorCode includes the new static-gate code
expectTypeOf<'E_SELECTOR_KERNEL_REQUIRED'>().toMatchTypeOf<TopoErrorCode>()
const code: TopoErrorCode = 'E_SELECTOR_KERNEL_REQUIRED'
void code

// Positive: TS named imports of faceN / edgeN / vertexN remain available on ./api
expectTypeOf(faceN).toBeFunction()
expectTypeOf(edgeN).toBeFunction()
expectTypeOf(vertexN).toBeFunction()

// Negative: only literal 'occt' (or undefined) is allowed for options.kernel
// @ts-expect-error kernel: 'smlib' is not a valid selector kernel declaration
faces(shape, '%PLANE', { kernel: 'smlib' })
// @ts-expect-error kernel: 'smlib' is rejected on Shape.faces options
solidShape.edges('|Z', { kernel: 'smlib' })
// @ts-expect-error kernel: 'smlib' is rejected on Selection.faces options
sel.faces('%PLANE', { kernel: 'smlib' })
// @ts-expect-error Selection.nth rejects { kernel: 'smlib' }
sel.nth(0, { kernel: 'smlib' })
// @ts-expect-error Selection.first rejects { kernel: 'smlib' }
sel.first({ kernel: 'smlib' })
// @ts-expect-error Selection.items rejects { kernel: 'smlib' }
sel.items({ kernel: 'smlib' })
// @ts-expect-error non-literal string kernel is not assignable to 'occt'
const badKernelVar: { kernel?: 'occt' } = { kernel: 'occt' as string }
void badKernelVar

// Negative: SelectorSpec is persistent { kind, selector } and must not leak kernel
const badSpec: SelectorSpec = {
  kind: 'face',
  selector: '%BEZIER',
  // @ts-expect-error SelectorSpec must not carry a kernel field
  kernel: 'occt',
}
void badSpec
