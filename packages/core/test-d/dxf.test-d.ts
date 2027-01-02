/**
 * dxf.test-d.ts — public TypeScript contract tests for the `@faicad/faijs/dxf`
 * subpath (type-only, compiled by the `type-tests` tsc job).
 *
 * Negative assertions use `@ts-expect-error`; if an illegal call stops being
 * rejected, tsc fails on the unused directive.
 */

import { expectTypeOf } from 'vitest'
import type { ClassifiableSubpath, Curve2dObj, NestPoint } from '@faicad/faijs/geometry2d'
import type { LibNamespace } from '@faicad/faijs'
import {
  DxfBuilder,
  DXF_COLOR_BYBLOCK,
  DXF_COLOR_BYLAYER,
  DXF_LINEWEIGHT_BYBLOCK,
  DXF_LINEWEIGHT_BYLAYER,
  DXF_LINEWEIGHT_DEFAULT,
  DxfDocument,
  DxfErrorCode,
  DxfLayerTable,
  DxfLinetypeTable,
  DxfModelspace,
  STANDARD_LINETYPES,
  beginDrawing,
  createDxfNamespace,
  dxfDocumentToContours,
  bulgeToCurve2d,
  dxfError,
  newDXF,
  readDXF,
  writeDXF,
  type DxfArc,
  type DxfBeginOptions,
  type DxfBuilderLayerOptions,
  type DxfCircle,
  type DxfEllipse,
  type DxfEllipseOptions,
  type DxfEntity,
  type DxfEntityType,
  type DxfHeader,
  type DxfLayer,
  type DxfLayerOptions,
  type DxfLine,
  type DxfMText,
  type DxfSourceAcadRelease,
  type DxfLinetype,
  type DxfLinetypeOptions,
  type DxfLwpolyline,
  type DxfPoint,
  type DxfPoint2,
  type DxfPolyVertex,
  type DxfPolyline,
  type DxfQueryFilter,
  type DxfReadWarning,
  type DxfSpline,
  type DxfText,
  type DxfVersion,
  type DxfContourOptions,
  type DxfContourResult,
  type DxfContourLayerResult,
  type ReadDxfOptions,
} from '@faicad/faijs/dxf'

// ── 1. constructors and namespace entry ─────────────────────────────────────

expectTypeOf(newDXF).parameter(0).toEqualTypeOf<'R12' | 'R2000' | undefined>()
expectTypeOf(newDXF()).toEqualTypeOf<DxfDocument>()
expectTypeOf(newDXF('R2000')).toEqualTypeOf<DxfDocument>()
expectTypeOf(readDXF).parameter(0).toEqualTypeOf<string | Uint8Array>()
expectTypeOf(readDXF).parameter(1).toEqualTypeOf<ReadDxfOptions | undefined>()
expectTypeOf(readDXF('0\nEOF')).toEqualTypeOf<DxfDocument>()
expectTypeOf(readDXF(new Uint8Array(), { strict: true, encoding: 'utf-8' })).toEqualTypeOf<DxfDocument>()
expectTypeOf(beginDrawing).parameter(0).toEqualTypeOf<DxfBeginOptions | undefined>()
expectTypeOf(beginDrawing()).toEqualTypeOf<DxfBuilder>()
expectTypeOf(createDxfNamespace()).toEqualTypeOf<LibNamespace>()
expectTypeOf(writeDXF).parameter(0).toEqualTypeOf<DxfDocument>()
expectTypeOf(writeDXF(newDXF())).toEqualTypeOf<string>()
expectTypeOf<ReturnType<typeof dxfError>>().toEqualTypeOf<never>()
expectTypeOf(DxfErrorCode.BAD_ARGS).toEqualTypeOf<'E_DXF_BAD_ARGS'>()
expectTypeOf<DxfPoint2>().toEqualTypeOf<[number, number]>()
expectTypeOf<DxfPolyVertex>().toEqualTypeOf<[number, number, number?, number?]>()
expectTypeOf<DxfSourceAcadRelease>().toEqualTypeOf<'AC1009' | 'AC1015' | 'AC1018' | 'AC1021' | 'AC1024' | 'AC1027' | 'AC1032'>()
expectTypeOf(DXF_COLOR_BYBLOCK).toBeNumber()
expectTypeOf(DXF_COLOR_BYBLOCK).toEqualTypeOf<number>()
expectTypeOf(DXF_COLOR_BYLAYER).toEqualTypeOf<number>()
expectTypeOf(DXF_LINEWEIGHT_BYLAYER).toEqualTypeOf<number>()
expectTypeOf(DXF_LINEWEIGHT_BYBLOCK).toEqualTypeOf<number>()
expectTypeOf(DXF_LINEWEIGHT_DEFAULT).toEqualTypeOf<number>()
expectTypeOf(STANDARD_LINETYPES).toEqualTypeOf<ReadonlyArray<{ name: string; description: string; pattern: number[] }>>()

// ── 2. document model ───────────────────────────────────────────────────────

const doc = newDXF()
expectTypeOf(doc.dxfversion).toEqualTypeOf<'AC1009' | 'AC1015'>()
expectTypeOf(doc.acadRelease).toEqualTypeOf<DxfVersion>()
expectTypeOf(doc.sourceAcadRelease).toEqualTypeOf<DxfSourceAcadRelease>()
expectTypeOf(doc.header).toEqualTypeOf<DxfHeader>()
expectTypeOf(doc.layers).toEqualTypeOf<DxfLayerTable>()
expectTypeOf(doc.linetypes).toEqualTypeOf<DxfLinetypeTable>()
expectTypeOf(doc.warnings).toEqualTypeOf<DxfReadWarning[]>()
expectTypeOf(doc.modelspace()).toEqualTypeOf<DxfModelspace>()
expectTypeOf(doc.bounds()).toEqualTypeOf<[number, number, number, number] | null>()
expectTypeOf(doc.query()).toEqualTypeOf<DxfEntity[]>()
expectTypeOf(doc.query('LINE')).toEqualTypeOf<DxfEntity[]>()
expectTypeOf(doc.query({ type: 'LINE', layer: '0' })).toEqualTypeOf<DxfEntity[]>()
expectTypeOf(doc.toDXF()).toEqualTypeOf<string>()
expectTypeOf(doc.toJSON().schema).toEqualTypeOf<'faijs/dxf-document/1'>()

const layer = doc.layers.add('visible', { color: 7, linetype: 'CONTINUOUS', lineweight: 50, plot: true, off: false, flags: 0 })
expectTypeOf(layer).toEqualTypeOf<DxfLayer>()
expectTypeOf(layer.color).toEqualTypeOf<number>()
expectTypeOf(layer.off).toEqualTypeOf<boolean>()
expectTypeOf<DxfLayerOptions['off']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf(doc.layers.get('visible')).toEqualTypeOf<DxfLayer | undefined>()
expectTypeOf(doc.layers.has('visible')).toEqualTypeOf<boolean>()
expectTypeOf(doc.layers.list()).toEqualTypeOf<DxfLayer[]>()
expectTypeOf(doc.layers.remove('visible')).toEqualTypeOf<boolean>()
const linetype = doc.linetypes.add('CUSTOM', { description: 'x', pattern: [4, -2] })
expectTypeOf(linetype).toEqualTypeOf<DxfLinetype>()
expectTypeOf(doc.linetypes.get('CUSTOM')).toEqualTypeOf<DxfLinetype | undefined>()
expectTypeOf(doc.linetypes.has('CUSTOM')).toEqualTypeOf<boolean>()
expectTypeOf(doc.linetypes.list()).toEqualTypeOf<DxfLinetype[]>()

const msp = doc.modelspace()
expectTypeOf(msp).toEqualTypeOf<DxfModelspace>()
expectTypeOf(msp.entities).toEqualTypeOf<DxfEntity[]>()
expectTypeOf(msp.addLine([0, 0], [1, 1], { layer: '0' })).toEqualTypeOf<DxfLine>()
expectTypeOf(msp.addCircle([0, 0], 1, { lineweight: 25 })).toEqualTypeOf<DxfCircle>()
expectTypeOf(msp.addArc([0, 0], 1, 0, Math.PI, { color: 1 })).toEqualTypeOf<DxfArc>()
expectTypeOf(msp.addEllipse([0, 0], [2, 0], 0.5, { startParam: 0, endParam: Math.PI })).toEqualTypeOf<DxfEllipse>()
expectTypeOf<DxfEllipseOptions['extrusion']>().toEqualTypeOf<[number, number, number] | undefined>()
expectTypeOf(msp.addPoint([0, 0], { trueColor: 0xff0000 })).toEqualTypeOf<DxfPoint>()
expectTypeOf(msp.addPolyline([[0, 0], [1, 1, 0.5], [2, 2, 0, 3]], { closed: true, elevation: 1, threeD: true })).toEqualTypeOf<DxfPolyline>()
expectTypeOf(msp.addLwPolyline([[0, 0], [1, 1]], { closed: false, elevation: 2 })).toEqualTypeOf<DxfLwpolyline>()
expectTypeOf(msp.addSpline([[0, 0], [1, 1]])).toEqualTypeOf<DxfSpline>()
expectTypeOf(msp.addSpline({ controlPoints: [[0, 0], [1, 1]], degree: 1, weights: [1, 1] })).toEqualTypeOf<DxfSpline>()
expectTypeOf(msp.addSpline({ fitPoints: [[0, 0], [1, 1], [2, 0]], closed: true })).toEqualTypeOf<DxfSpline>()
expectTypeOf(msp.addText('Ø66', [0, 0], { height: 5, rotation: 0, halign: 1, valign: 2 })).toEqualTypeOf<DxfText>()
expectTypeOf(
  msp.addMText('A\\PB', [0, 0], { height: 4, width: 20, rotation: 0, attachment: 1, style: 'STANDARD' }),
).toEqualTypeOf<DxfMText>()

// ── 3. builder and option types ─────────────────────────────────────────────

const builder: DxfBuilder = beginDrawing({ width: 100, height: 50, unit: 'mm', version: 'R2000' })
expectTypeOf(builder.document).toEqualTypeOf<DxfDocument>()
expectTypeOf(builder.width).toEqualTypeOf<number | undefined>()
expectTypeOf(builder.unit).toEqualTypeOf<string>()
expectTypeOf(builder.layer('slot', { pattern: [4, -2], color: 7 })).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.line([0, 0], [1, 1])).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.circle([0, 0], 1)).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.arc([0, 0], 1, 0, 1)).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.point([0, 0])).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.polyline([[0, 0], [1, 1]], { closed: true })).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.lwpolyline([[0, 0], [1, 1]])).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.spline([[0, 0], [1, 1]])).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.text('A', [0, 0])).toEqualTypeOf<DxfBuilder>()
expectTypeOf(builder.build()).toEqualTypeOf<DxfDocument>()
expectTypeOf<DxfBeginOptions['version']>().toEqualTypeOf<DxfVersion | undefined>()
expectTypeOf<DxfBuilderLayerOptions['pattern']>().toEqualTypeOf<number[] | undefined>()
expectTypeOf<DxfLayerOptions['linetype']>().toEqualTypeOf<string | undefined>()
expectTypeOf<DxfLinetypeOptions['description']>().toEqualTypeOf<string | undefined>()
expectTypeOf<ReadDxfOptions['strict']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<DxfQueryFilter['type']>().toEqualTypeOf<DxfEntityType | DxfEntityType[] | undefined>()

// ── 3b. 2D contour extraction ───────────────────────────────────────────────

expectTypeOf(dxfDocumentToContours).parameter(0).toEqualTypeOf<DxfDocument>()
expectTypeOf(dxfDocumentToContours).parameter(1).toEqualTypeOf<DxfContourOptions | undefined>()
expectTypeOf(dxfDocumentToContours(doc)).toEqualTypeOf<DxfContourResult>()
expectTypeOf<DxfContourOptions['include']>().toEqualTypeOf<readonly string[] | undefined>()
expectTypeOf<DxfContourOptions['project3d']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<DxfContourResult['byLayer']>().toEqualTypeOf<DxfContourLayerResult[]>()
expectTypeOf(bulgeToCurve2d(0, 0, 1, 0, 0)).toEqualTypeOf<Curve2dObj | null>()
expectTypeOf(bulgeToCurve2d).parameter(4).toEqualTypeOf<number>()

// ── 4. negative assertions ─────────────────────────────────────────────────

// @ts-expect-error only 'R12' and 'R2000' are supported
newDXF('R14')
// @ts-expect-error readDXF input must be a string or Uint8Array
readDXF(42)
// @ts-expect-error readDXF options must be an object
readDXF('0\nEOF', true)
// @ts-expect-error toDXF takes no arguments
doc.toDXF(1)
// @ts-expect-error query filter must be a DxfQueryFilter or string
doc.query(42)
// @ts-expect-error header numeric variables reject strings
doc.header.INSUNITS = '4'
// @ts-expect-error layer color must be a number
doc.layers.add('bad', { color: 'red' })
// @ts-expect-error linetype pattern values must be numbers
doc.linetypes.add('BAD', { pattern: ['dash'] })
// @ts-expect-error circle radius must be a number
msp.addCircle([0, 0], '5')
// @ts-expect-error points are 2-tuples, not 1-tuples
msp.addLine([0, 0], [1])
// @ts-expect-error arc angles are numbers (radians), not strings
msp.addArc([0, 0], 1, '0', 1)
// @ts-expect-error layer off flag must be boolean
doc.layers.add('bad', { off: 'yes' })
// @ts-expect-error ellipse ratio must be a number
msp.addEllipse([0, 0], [1, 0], '0.5')
// @ts-expect-error ellipse major axis must be a 2-tuple
msp.addEllipse([0, 0], [1, 0, 0], 0.5)
// @ts-expect-error ellipse extrusion must be a numeric 3-tuple
msp.addEllipse([0, 0], [1, 0], 0.5, { extrusion: [0, 0] })
// @ts-expect-error mtxt attachment must be a number
msp.addMText('x', [0, 0], { attachment: '1' })
// @ts-expect-error spline fitPoints must be 2-tuples
msp.addSpline({ fitPoints: [[0, 0], [1]] })
// @ts-expect-error polyline elevation must be a number
msp.addPolyline([[0, 0], [1, 1]], { elevation: '1' })
// @ts-expect-error header values reject booleans
doc.header.EXTMIN = true
// @ts-expect-error polyline closed flag must be boolean
msp.addPolyline([[0, 0], [1, 1]], { closed: 'yes' })
// @ts-expect-error builder pattern values must be numbers
builder.layer('bad', { pattern: ['a'] })
// @ts-expect-error builder version must be a supported DxfVersion
beginDrawing({ version: 'R14' })
// @ts-expect-error DxfVersion union excludes R14
const badVersion: DxfVersion = 'R14'
// @ts-expect-error writeDXF needs a DxfDocument
writeDXF({})
// @ts-expect-error dxfError code must be a DxfErrorCode value
dxfError('E_DXF_NOT_A_CODE', 'boom')

// ── nesting classifier optional exact-containment contract ───────────────────

const classifySubpath: ClassifiableSubpath = {
  points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }],
  bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
  signedArea: 0.5,
  probe: { x: 0.25, y: 0.25 },
  containsPoint: (pt: NestPoint) => pt.x >= 0,
}
expectTypeOf(classifySubpath.containsPoint).toEqualTypeOf<((pt: NestPoint) => boolean) | undefined>()
const badClassifySubpath: ClassifiableSubpath = {
  points: [],
  bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
  signedArea: 0,
  // @ts-expect-error containsPoint must return a boolean
  containsPoint: () => 1,
}
void [badClassifySubpath]
void badVersion
