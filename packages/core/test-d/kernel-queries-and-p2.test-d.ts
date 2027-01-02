/**
 * kernel-queries-and-p2.test-d.ts — P2 公开类型契约（wire-on native pcurve / adaptive / faceOnSurface.adaptivePcurve）。
 */

import { expectTypeOf } from 'vitest'
import { edgeOn, wireOn, faceOn, faceOnSurface, type EdgeOnOptions, type EdgeOnPrecision, type UvPoint, type FaceOnSurfaceOptions } from '@faicad/faijs'
import type { Shape } from '@faicad/faijs/shape/types'

declare const host: Shape
declare const edge: Shape
declare const wire: Shape
declare const face: Shape

expectTypeOf<UvPoint>().toEqualTypeOf<readonly [number, number]>()
expectTypeOf<EdgeOnOptions>().toMatchTypeOf<{
  tol?: number
  samples?: number
  strictTolerance?: boolean
  periodic?: boolean
  adaptive?: boolean
  maxSamples?: number
}>()
expectTypeOf<EdgeOnPrecision['unmeasuredCount']>().toEqualTypeOf<number>()
expectTypeOf<EdgeOnPrecision>().toMatchTypeOf<{
  edgeIndex: number
  maxUvDeviation: number
  max3dDeviation: number
  effectiveSamples: number
  targetTol: number
  toleranceExceeded: boolean
  unmeasuredCount: number
}>()

// edgeOn accepts Shape, Shape[] and UV point lists.
edgeOn(host, edge)
edgeOn(host, [edge])
edgeOn(host, [[0, 0], [1, 1]] as ReadonlyArray<UvPoint>)
edgeOn(host, [[0, 0], [1, 1]], { periodic: true, adaptive: false, maxSamples: 128, samples: 4, tol: 1e-5, strictTolerance: true })
wireOn(host, wire, { periodic: false, adaptive: true, maxSamples: 1024, samples: 8, tol: 1e-3, strictTolerance: true })
faceOn(host, face, { periodic: false, adaptive: true, maxSamples: 1024, samples: 8, tol: 1e-3, strictTolerance: true })

// @ts-expect-error edgeOn rejects non-UV string input
edgeOn(host, 'not-uv')
// @ts-expect-error periodic must be a boolean
edgeOn(host, edge, { periodic: 'yes' })
// @ts-expect-error adaptive must be a boolean
edgeOn(host, edge, { adaptive: 'yes' })

expectTypeOf<FaceOnSurfaceOptions['adaptivePcurve']>().toEqualTypeOf<boolean | undefined>()
faceOnSurface(host, face)
faceOnSurface(host, face, { adaptivePcurve: true, tol: 1e-5, pcurveMode: 'project', orientation: 'auto', holes: [] })
// @ts-expect-error adaptivePcurve must be a boolean
faceOnSurface(host, face, { adaptivePcurve: 1 })
