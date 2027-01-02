/**
 * dxf — chainable builder (`dxf.begin({ width, height, unit })`).
 *
 * A thin syntax-sugar layer over the same {@link DxfDocument} model: every
 * call goes through `doc.layers` / `doc.linetypes` / `doc.modelspace()`. The
 * current layer (set by `.layer(name)`) is used as the default `layer` for
 * subsequently added entities when the call does not pass one explicitly.
 *
 * @module
 */
import { DxfDocument } from './document'
import { dxfError, DxfErrorCode } from './errors'
import type { DxfAttribs, DxfLayerOptions, DxfPoint2, DxfPolyVertex, DxfVersion } from './types'

/** Options for {@link DxfBuilder} creation (`dxf.begin`). */
export interface DxfBeginOptions {
  /** Sheet width in drawing units (stored as metadata for callers; not written to header). */
  width?: number
  /** Sheet height in drawing units. */
  height?: number
  /** Drawing unit label (default `'mm'`); mapped to `header.INSUNITS` 4 for `'mm'`. */
  unit?: string
  /** DXF version (default `'R12'`). */
  version?: DxfVersion
}

/** Options for {@link DxfBuilder.layer}. */
export interface DxfBuilderLayerOptions extends DxfLayerOptions {
  /** When given, creates or updates the linetype with this dash pattern (mm) under `linetype`/layer name. */
  pattern?: number[]
}

type EntityAttribs = DxfAttribs

/**
 * Fluent drawing builder returned by `dxf.begin()`. All methods return `this`
 * except `build()`, which returns the underlying document.
 */
export class DxfBuilder {
  /** Underlying document model being built. */
  readonly document: DxfDocument
  /** Sheet width passed to `dxf.begin` (metadata only). */
  readonly width: number | undefined
  /** Sheet height passed to `dxf.begin` (metadata only). */
  readonly height: number | undefined
  /** Drawing unit label (`'mm'` by default). */
  readonly unit: string
  private currentLayer = '0'

  constructor(opts: DxfBeginOptions = {}) {
    if (opts.version !== undefined && opts.version !== 'R12' && opts.version !== 'R2000') {
      dxfError(DxfErrorCode.UNSUPPORTED_VERSION, `unsupported DXF version "${String(opts.version)}"`, 'Use "R12" (default) or "R2000".')
    }
    this.document = new DxfDocument(opts.version ?? 'R12')
    this.width = opts.width
    this.height = opts.height
    this.unit = opts.unit ?? 'mm'
    if (this.unit === 'mm') this.document.header.INSUNITS = 4
    else if (this.unit === 'cm') this.document.header.INSUNITS = 5
    else if (this.unit === 'm') this.document.header.INSUNITS = 6
    else if (this.unit === 'in' || this.unit === 'inch') this.document.header.INSUNITS = 1
    this.currentLayer = '0'
  }

  /**
   * Create or update a layer (and optionally a linetype from `pattern`).
   * Becomes the current default layer for subsequent entities.
 * @param name - name
 * @param opts - opts
 * @returns this
   */
  layer(name: string, opts: DxfBuilderLayerOptions = {}): this {
    let linetype = opts.linetype
    if (opts.pattern !== undefined) {
      if (!Array.isArray(opts.pattern)) {
        dxfError(DxfErrorCode.BAD_LINETYPE, `layer "${name}" pattern must be a number array`, 'Pass { pattern: [dash, -gap, ...] } in mm.')
      }
      const ltName = (opts.linetype ?? name).toUpperCase()
      opts.pattern.forEach((v, i) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          dxfError(DxfErrorCode.BAD_ARGS, `layer "${name}" pattern[${i}] must be a finite number (got ${String(v)})`, 'Pass finite dash/gap lengths in mm.')
        }
      })
      const existingLt = this.document.linetypes.get(ltName)
      if (existingLt) existingLt.pattern = [...opts.pattern]
      else this.document.linetypes.add(ltName, { pattern: opts.pattern })
      linetype = ltName
    }
    if (this.document.layers.has(name)) {
      const existing = this.document.layers.get(name)
      if (existing) {
        if (opts.color !== undefined) existing.color = opts.color
        if (opts.trueColor !== undefined) existing.trueColor = opts.trueColor
        if (opts.lineweight !== undefined) existing.lineweight = opts.lineweight
        if (opts.plot !== undefined) existing.plot = opts.plot
        if (opts.flags !== undefined) existing.flags = opts.flags
        if (linetype !== undefined) {
          const ltUpper = linetype.toUpperCase()
          if (ltUpper !== 'BYLAYER' && ltUpper !== 'BYBLOCK' && !this.document.linetypes.has(ltUpper)) {
            dxfError(DxfErrorCode.BAD_LINETYPE, `layer "${name}" references unknown linetype "${linetype}"`, 'Pass pattern to define the linetype, or add it via doc.linetypes.add first.')
          }
          existing.linetype = ltUpper
        }
      }
    } else {
      this.document.layers.add(name, {
        ...(opts.color !== undefined ? { color: opts.color } : {}),
        ...(opts.trueColor !== undefined ? { trueColor: opts.trueColor } : {}),
        ...(opts.lineweight !== undefined ? { lineweight: opts.lineweight } : {}),
        ...(opts.plot !== undefined ? { plot: opts.plot } : {}),
        ...(opts.flags !== undefined ? { flags: opts.flags } : {}),
        ...(linetype !== undefined ? { linetype } : {}),
      })
    }
    this.currentLayer = name
    return this
  }

  private attribs(attribs?: EntityAttribs): EntityAttribs {
    return { layer: this.currentLayer, ...(attribs ?? {}) }
  }

/**
 * Add a LINE.
 * @param from - from
 * @param to - to
 * @param attribs - attribs
 * @returns this
 */
  line(from: DxfPoint2, to: DxfPoint2, attribs?: EntityAttribs): this {
    this.document.modelspace().addLine(from, to, this.attribs(attribs))
    return this
  }

/**
 * Add a CIRCLE.
 * @param center - center
 * @param radius - radius
 * @param attribs - attribs
 * @returns this
 */
  circle(center: DxfPoint2, radius: number, attribs?: EntityAttribs): this {
    this.document.modelspace().addCircle(center, radius, this.attribs(attribs))
    return this
  }

/**
 * Add an ARC (radians, counter-clockwise).
 * @param center - center
 * @param radius - radius
 * @param startAngle - startAngle
 * @param endAngle - endAngle
 * @param attribs - attribs
 * @returns this
 */
  arc(center: DxfPoint2, radius: number, startAngle: number, endAngle: number, attribs?: EntityAttribs): this {
    this.document.modelspace().addArc(center, radius, startAngle, endAngle, this.attribs(attribs))
    return this
  }

/**
 * Add a POINT.
 * @param position - position
 * @param attribs - attribs
 * @returns this
 */
  point(position: DxfPoint2, attribs?: EntityAttribs): this {
    this.document.modelspace().addPoint(position, this.attribs(attribs))
    return this
  }

/**
 * Add a POLYLINE (R12 vertex list; optional per-vertex bulge).
 * @param points - points
 * @param attribs - attribs
 * @returns this
 */
  polyline(points: DxfPolyVertex[], attribs?: EntityAttribs & { closed?: boolean }): this {
    this.document.modelspace().addPolyline(points, { ...this.attribs(attribs), ...(attribs?.closed !== undefined ? { closed: attribs.closed } : {}) })
    return this
  }

/**
 * Add an LWPOLYLINE (R2000; degraded to POLYLINE on R12 output).
 * @param points - points
 * @param attribs - attribs
 * @returns this
 */
  lwpolyline(points: DxfPolyVertex[], attribs?: EntityAttribs & { closed?: boolean }): this {
    this.document.modelspace().addLwPolyline(points, { ...this.attribs(attribs), ...(attribs?.closed !== undefined ? { closed: attribs.closed } : {}) })
    return this
  }

  /**
   * Add a SPLINE (control points or full spline options).
   * @param input - control points array or `{ controlPoints, fitPoints, degree, knots, weights }`
   * @param attribs - common DXF attributes (layer defaults to the current builder layer)
   * @returns this
   */
  spline(
    input: DxfPoint2[] | { controlPoints?: DxfPoint2[]; fitPoints?: DxfPoint2[]; degree?: number; knots?: number[]; weights?: number[] },
    attribs?: EntityAttribs,
  ): this {
    this.document.modelspace().addSpline(input, this.attribs(attribs))
    return this
  }

  /**
   * Add a TEXT label.
   * @param text - label content
   * @param position - insertion point `[x, y]`
   * @param attribs - common DXF attributes plus `{ height, rotation, style, halign, valign }`
   * @returns this
   */
  text(
    text: string,
    position: DxfPoint2,
    attribs?: EntityAttribs & { height?: number; rotation?: number; style?: string; halign?: number; valign?: number },
  ): this {
    this.document.modelspace().addText(text, position, { ...this.attribs(attribs), ...attribs })
    return this
  }

/**
 * Finish the drawing and return the underlying document (`doc.toDXF()`, `doc.toJSON()`).
 * @returns DxfDocument
 */
  build(): DxfDocument {
    return this.document
  }
}

/**
 * Create a builder (`dxf.begin`).
 * @param opts - opts
 * @returns DxfBuilder
 */
export function beginDrawing(opts: DxfBeginOptions = {}): DxfBuilder {
  return new DxfBuilder(opts)
}
