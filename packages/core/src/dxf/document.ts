/**
 * dxf — document model: tables (layers, linetypes), layouts and entities.
 *
 * Pure value model, no kernel / no Node dependency. A {@link DxfDocument} is
 * the central object (ezdxf `Drawing`-like shape): `doc.layers`,
 * `doc.linetypes`, `doc.modelspace()`, `doc.query()`, `doc.bounds()`,
 * `doc.toJSON()`, `doc.toDXF()`.
 *
 * @module
 */
import { dxfError, DxfErrorCode } from './errors'
import { writeDXF } from './write'
import {
  DXF_COLOR_BYBLOCK,
  DXF_COLOR_BYLAYER,
  DXF_LINEWEIGHT_BYLAYER,
  type DxfAcadRelease,
  type DxfArc,
  type DxfAttribs,
  type DxfCircle,
  type DxfEllipse,
  type DxfEllipseOptions,
  type DxfEntity,
  type DxfEntityType,
  type DxfHeader,
  type DxfLayer,
  type DxfLayerOptions,
  type DxfLine,
  type DxfLinetype,
  type DxfLinetypeOptions,
  type DxfLwpolyline,
  type DxfMText,
  type DxfPoint,
  type DxfPoint2,
  type DxfPolyline,
  type DxfPolyVertex,
  type DxfQueryFilter,
  type DxfReadWarning,
  type DxfSourceAcadRelease,
  type DxfSpline,
  type DxfText,
  type DxfVersion,
} from './types'

const LINETYPE_BYLAYER = 'BYLAYER'
const LINETYPE_BYBLOCK = 'BYBLOCK'

/** Standard linetypes created by `dxf.new()` (GB/T 4457.4 / ISO 128 common patterns, mm). */
export const STANDARD_LINETYPES: ReadonlyArray<{ name: string; description: string; pattern: number[] }> = [
  { name: 'CONTINUOUS', description: 'Solid line', pattern: [] },
  { name: 'DASHED', description: 'Dashed __ __ __ __', pattern: [4.0, -2.0] },
  { name: 'HIDDEN', description: 'Hidden __ __ __ __', pattern: [2.5, -1.2] },
  { name: 'CENTER', description: 'Center ____ _ ____ _', pattern: [8.0, -1.5, 0, -1.5] },
  { name: 'DOT', description: 'Dot . . . .', pattern: [0, -2.0] },
  { name: 'DASHDOT', description: 'Dash dot __ . __ .', pattern: [4.0, -1.5, 0, -1.5] },
  { name: 'PHANTOM', description: 'Phantom ____ _ _ ____', pattern: [8.0, -1.5, 0, -1.5, 0, -1.5] },
]

function assertFiniteNumber(v: unknown, what: string): asserts v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    dxfError(DxfErrorCode.BAD_ARGS, `${what} must be a finite number (got ${String(v)})`, 'Pass a plain finite number.')
  }
}

function assertPoint(p: unknown, what: string): asserts p is DxfPoint2 {
  if (!Array.isArray(p) || p.length < 2 || typeof p[0] !== 'number' || typeof p[1] !== 'number' || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
    dxfError(DxfErrorCode.BAD_ARGS, `${what} must be a 2D point [x, y] of finite numbers`, 'Pass [x, y] in millimetres.')
  }
}

function clonePoint(p: DxfPoint2): DxfPoint2 {
  return [p[0], p[1]]
}

function cloneVertices(points: DxfPolyVertex[], what: string): DxfPolyVertex[] {
  if (!Array.isArray(points) || points.length < 2) {
    dxfError(DxfErrorCode.BAD_ARGS, `${what} needs at least 2 vertices`, 'Pass [[x, y], ...] (optionally [x, y, bulge]).')
  }
  return points.map((pt, i) => {
    assertPoint(pt, `${what}[${i}]`)
    const arr = pt as unknown as number[]
    let bulge: number | undefined
    if (arr.length >= 3 && arr[2] !== undefined) {
      assertFiniteNumber(arr[2], `${what}[${i}][2] (bulge)`)
      bulge = arr[2]
    }
    let z: number | undefined
    if (arr.length >= 4 && arr[3] !== undefined) {
      assertFiniteNumber(arr[3], `${what}[${i}][3] (z)`)
      z = arr[3]
    }
    if (z !== undefined) return [pt[0], pt[1], bulge ?? 0, z] as DxfPolyVertex
    if (bulge !== undefined) return [pt[0], pt[1], bulge] as DxfPolyVertex
    return [pt[0], pt[1]] as DxfPolyVertex
  })
}

/** Layer table (`doc.layers`). */
export class DxfLayerTable {
  private readonly items = new Map<string, DxfLayer>()

/**
 * Add a layer. Throws `E_DXF_BAD_LAYER` if the name already exists.
 * @param name - name
 * @param opts - opts
 * @returns DxfLayer
 */
  add(name: string, opts: DxfLayerOptions = {}): DxfLayer {
    this.assertName(name)
    if (this.items.has(name.toLowerCase())) {
      dxfError(DxfErrorCode.BAD_LAYER, `layer "${name}" already exists`, 'Use doc.layers.get(name) to inspect or edit it.')
    }
    const linetype = opts.linetype ?? 'CONTINUOUS'
    if (linetype.toUpperCase() !== LINETYPE_BYLAYER && linetype.toUpperCase() !== LINETYPE_BYBLOCK && !this.owner.hasLinetype(linetype)) {
      dxfError(DxfErrorCode.BAD_LINETYPE, `layer "${name}" references unknown linetype "${linetype}"`, 'Add the linetype via doc.linetypes.add(name, { pattern }) first.')
    }
    const color = opts.color ?? 7
    assertFiniteNumber(color, 'layer color')
    const lineweight = opts.lineweight ?? -3
    assertFiniteNumber(lineweight, 'layer lineweight')
    if (opts.off !== undefined && typeof opts.off !== 'boolean') {
      dxfError(DxfErrorCode.BAD_ARGS, `layer "${name}" off flag must be a boolean`, 'Pass { off: true } to turn a layer off.')
    }
    const layer: DxfLayer = {
      name,
      color,
      ...(opts.trueColor !== undefined ? { trueColor: opts.trueColor } : {}),
      linetype,
      lineweight,
      plot: opts.plot ?? true,
      off: opts.off ?? false,
      flags: opts.flags ?? 0,
    }
    this.items.set(name.toLowerCase(), layer)
    return layer
  }

/**
 * Get a layer by name (case-insensitive), or `undefined`.
 * @param name - name
 * @returns DxfLayer | undefined
 */
  get(name: string): DxfLayer | undefined {
    return this.items.get(String(name).toLowerCase())
  }

/**
 * Whether a layer exists.
 * @param name - name
 * @returns boolean
 */
  has(name: string): boolean {
    return this.items.has(String(name).toLowerCase())
  }

/**
 * List layers in insertion order.
 * @returns DxfLayer[]
 */
  list(): DxfLayer[] {
    return [...this.items.values()]
  }

/**
 * Remove a layer (layer `0` cannot be removed).
 * @param name - name
 * @returns boolean
 */
  remove(name: string): boolean {
    const key = String(name).toLowerCase()
    if (key === '0') {
      dxfError(DxfErrorCode.BAD_LAYER, 'layer "0" cannot be removed', 'It is a required DXF layer.')
    }
    return this.items.delete(key)
  }

  private assertName(name: unknown): asserts name is string {
    if (typeof name !== 'string' || name.length === 0) {
      dxfError(DxfErrorCode.BAD_LAYER, 'layer name must be a non-empty string', 'Pass a layer name such as "visible".')
    }
  }

  constructor(private readonly owner: DxfDocument) {}

/**
 * Replace a layer record (used by the reader).
 * @param layer - layer record to store
 * @internal
 */
  _replace(layer: DxfLayer): void {
    this.items.set(layer.name.toLowerCase(), layer)
  }

  /**
   * Drop every layer (reader rebuilds the table from a file).
   * @internal
   */
  _clear(): void {
    this.items.clear()
  }
}

/** Linetype table (`doc.linetypes`). */
export class DxfLinetypeTable {
  private readonly items = new Map<string, DxfLinetype>()

/**
 * Add a linetype. `pattern` uses mm: positive = dash, negative = gap, 0 = dot.
 * @param name - name
 * @param opts - opts
 * @returns DxfLinetype
 */
  add(name: string, opts: DxfLinetypeOptions): DxfLinetype {
    if (typeof name !== 'string' || name.length === 0) {
      dxfError(DxfErrorCode.BAD_LINETYPE, 'linetype name must be a non-empty string', 'Pass a linetype name such as "HIDDEN".')
    }
    const key = name.toUpperCase()
    if (this.items.has(key)) {
      dxfError(DxfErrorCode.BAD_LINETYPE, `linetype "${name}" already exists`, 'Use doc.linetypes.get(name) to inspect it.')
    }
    if (!opts || !Array.isArray(opts.pattern)) {
      dxfError(DxfErrorCode.BAD_LINETYPE, `linetype "${name}" needs a pattern array`, 'Pass { pattern: [dash, -gap, ...] } in mm.')
    }
    opts.pattern.forEach((v, i) => assertFiniteNumber(v, `linetype pattern[${i}]`))
    const lt: DxfLinetype = {
      name: key,
      description: opts.description ?? '',
      pattern: [...opts.pattern],
    }
    this.items.set(key, lt)
    return lt
  }

/**
 * Get a linetype by name (case-insensitive).
 * @param name - name
 * @returns DxfLinetype | undefined
 */
  get(name: string): DxfLinetype | undefined {
    return this.items.get(String(name).toUpperCase())
  }

/**
 * Whether a linetype exists (case-insensitive).
 * @param name - name
 * @returns boolean
 */
  has(name: string): boolean {
    return this.items.has(String(name).toUpperCase())
  }

/**
 * List linetypes in insertion order.
 * @returns DxfLinetype[]
 */
  list(): DxfLinetype[] {
    return [...this.items.values()]
  }

/**
 * Replace a linetype record (used by the reader).
 * @param lt - linetype record to store
 * @internal
 */
  _replace(lt: DxfLinetype): void {
    this.items.set(lt.name.toUpperCase(), lt)
  }

  /**
   * Drop every linetype (reader rebuilds the table from a file).
   * @internal
   */
  _clear(): void {
    this.items.clear()
  }
}

/** Modelspace layout — the only entity container in this model. */
export class DxfModelspace {
  /** Entities in creation order. Treat as read-only; mutate via the `add*` factories. */
  readonly entities: DxfEntity[] = []

  constructor(private readonly owner: DxfDocument) {}

/**
 * Add a `LINE` entity.
 * @param start - start
 * @param end - end
 * @param attribs - attribs
 * @returns DxfLine
 */
  addLine(start: DxfPoint2, end: DxfPoint2, attribs?: DxfAttribs): DxfLine {
    assertPoint(start, 'LINE start')
    assertPoint(end, 'LINE end')
    const e: DxfLine = { type: 'LINE', ...this.normalizeAttribs(attribs), start: clonePoint(start), end: clonePoint(end) }
    this.entities.push(e)
    return e
  }

/**
 * Add a `CIRCLE` entity.
 * @param center - center
 * @param radius - radius
 * @param attribs - attribs
 * @returns DxfCircle
 */
  addCircle(center: DxfPoint2, radius: number, attribs?: DxfAttribs): DxfCircle {
    assertPoint(center, 'CIRCLE center')
    assertFiniteNumber(radius, 'CIRCLE radius')
    if (radius <= 0) dxfError(DxfErrorCode.BAD_ARGS, 'CIRCLE radius must be > 0', 'Pass a positive radius in mm.')
    const e: DxfCircle = { type: 'CIRCLE', ...this.normalizeAttribs(attribs), center: clonePoint(center), radius }
    this.entities.push(e)
    return e
  }

/**
 * Add an `ARC` entity (counter-clockwise from `startAngle` to `endAngle`, radians).
 * @param center - center
 * @param radius - radius
 * @param startAngle - startAngle
 * @param endAngle - endAngle
 * @param attribs - attribs
 * @returns DxfArc
 */
  addArc(center: DxfPoint2, radius: number, startAngle: number, endAngle: number, attribs?: DxfAttribs): DxfArc {
    assertPoint(center, 'ARC center')
    assertFiniteNumber(radius, 'ARC radius')
    assertFiniteNumber(startAngle, 'ARC startAngle')
    assertFiniteNumber(endAngle, 'ARC endAngle')
    if (radius <= 0) dxfError(DxfErrorCode.BAD_ARGS, 'ARC radius must be > 0', 'Pass a positive radius in mm.')
    const e: DxfArc = {
      type: 'ARC',
      ...this.normalizeAttribs(attribs),
      center: clonePoint(center),
      radius,
      startAngle,
      endAngle,
    }
    this.entities.push(e)
    return e
  }

/**
 * Add an `ELLIPSE` entity. `majorAxis` is the vector offset from `center`
 * (DXF group 11/21), not an absolute endpoint.
 * @param center - ellipse centre `[x, y]`
 * @param majorAxis - major-axis vector offset from `center`, non-zero
 * @param ratio - minor/major ratio in `(0, 1]`
 * @param attribs - common DXF attributes plus `{ startParam?, endParam?, extrusion? }`
 * @returns DxfEllipse
 */
  addEllipse(center: DxfPoint2, majorAxis: DxfPoint2, ratio: number, attribs?: DxfEllipseOptions): DxfEllipse {
    assertPoint(center, 'ELLIPSE center')
    assertPoint(majorAxis, 'ELLIPSE majorAxis')
    if (Math.hypot(majorAxis[0], majorAxis[1]) <= 0) {
      dxfError(DxfErrorCode.BAD_ARGS, 'ELLIPSE major axis must be non-zero', 'Pass the major-axis vector [dx, dy] from the centre.')
    }
    assertFiniteNumber(ratio, 'ELLIPSE ratio')
    if (!(ratio > 0 && ratio <= 1)) {
      dxfError(DxfErrorCode.BAD_ARGS, `ELLIPSE ratio must be in (0, 1] (got ${String(ratio)})`, 'Pass minor/major ratio, e.g. 0.5.')
    }
    const startParam = attribs?.startParam ?? 0
    assertFiniteNumber(startParam, 'ELLIPSE startParam')
    const endParam = attribs?.endParam ?? Math.PI * 2
    assertFiniteNumber(endParam, 'ELLIPSE endParam')
    let extrusion: [number, number, number] | undefined
    if (attribs?.extrusion !== undefined) {
      const ext = attribs.extrusion
      if (!Array.isArray(ext) || ext.length !== 3 || ext.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
        dxfError(DxfErrorCode.BAD_ARGS, 'ELLIPSE extrusion must be [x, y, z] of finite numbers', 'Pass [0, 0, 1] for the default OCS.')
      }
      extrusion = [ext[0], ext[1], ext[2]]
    }
    const e: DxfEllipse = {
      type: 'ELLIPSE',
      ...this.normalizeAttribs(attribs),
      center: clonePoint(center),
      majorAxis: clonePoint(majorAxis),
      ratio,
      startParam,
      endParam,
      ...(extrusion !== undefined ? { extrusion } : {}),
    }
    this.entities.push(e)
    return e
  }

/**
 * Add a `POINT` entity.
 * @param position - position
 * @param attribs - attribs
 * @returns DxfPoint
 */
  addPoint(position: DxfPoint2, attribs?: DxfAttribs): DxfPoint {
    assertPoint(position, 'POINT position')
    const e: DxfPoint = { type: 'POINT', ...this.normalizeAttribs(attribs), position: clonePoint(position) }
    this.entities.push(e)
    return e
  }

/**
 * Add a `POLYLINE` entity (R12-style vertex list).
 * @param points - points
 * @param attribs - attribs
 * @returns DxfPolyline
 */
  addPolyline(points: DxfPolyVertex[], attribs?: DxfAttribs & { closed?: boolean; elevation?: number; threeD?: boolean }): DxfPolyline {
    if (attribs?.elevation !== undefined) assertFiniteNumber(attribs.elevation, 'POLYLINE elevation')
    const e: DxfPolyline = {
      type: 'POLYLINE',
      ...this.normalizeAttribs(attribs),
      points: cloneVertices(points, 'POLYLINE points'),
      closed: attribs?.closed === true,
      ...(attribs?.elevation !== undefined ? { elevation: attribs.elevation } : {}),
      ...(attribs?.threeD === true ? { threeD: true } : {}),
    }
    this.entities.push(e)
    return e
  }

/**
 * Add an `LWPOLYLINE` entity (R2000; converted to `POLYLINE` when writing R12).
 * @param points - points
 * @param attribs - attribs
 * @returns DxfLwpolyline
 */
  addLwPolyline(points: DxfPolyVertex[], attribs?: DxfAttribs & { closed?: boolean; elevation?: number; threeD?: boolean }): DxfLwpolyline {
    if (attribs?.elevation !== undefined) assertFiniteNumber(attribs.elevation, 'LWPOLYLINE elevation')
    const e: DxfLwpolyline = {
      type: 'LWPOLYLINE',
      ...this.normalizeAttribs(attribs),
      points: cloneVertices(points, 'LWPOLYLINE points'),
      closed: attribs?.closed === true,
      ...(attribs?.elevation !== undefined ? { elevation: attribs.elevation } : {}),
      ...(attribs?.threeD === true ? { threeD: true } : {}),
    }
    this.entities.push(e)
    return e
  }

  /**
   * Add a `SPLINE` entity. Accepts a control-point array or an options object
   * `{ controlPoints?, fitPoints?, degree?, knots?, weights?, closed? }`.
   * Control points and fit points are stored independently: a fit-only spline
   * keeps `controlPoints: []` and is sampled through its fit polygon. When
   * `controlPoints` is given and `knots` is omitted a clamped uniform knot
   * vector is generated.
   * @param input - control points array or spline options object
   * @param attribs - common DXF attributes
   * @returns the created spline entity
   */
  addSpline(
    input:
      | DxfPoint2[]
      | { controlPoints?: DxfPoint2[]; fitPoints?: DxfPoint2[]; degree?: number; knots?: number[]; weights?: number[]; closed?: boolean },
    attribs?: DxfAttribs,
  ): DxfSpline {
    const opts = Array.isArray(input) ? { controlPoints: input } : input
    const ctrlRaw = opts.controlPoints
    const fitRaw = opts.fitPoints
    if (ctrlRaw !== undefined && (!Array.isArray(ctrlRaw))) {
      dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE controlPoints must be an array of [x, y] points', 'Pass [[x, y], ...] or omit controlPoints.')
    }
    if (fitRaw !== undefined && (!Array.isArray(fitRaw))) {
      dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE fitPoints must be an array of [x, y] points', 'Pass [[x, y], ...] or omit fitPoints.')
    }
    const hasCtrl = Array.isArray(ctrlRaw) && ctrlRaw.length >= 2
    const hasFit = Array.isArray(fitRaw) && fitRaw.length >= 2
    if (!hasCtrl && !hasFit) {
      dxfError(
        DxfErrorCode.BAD_ARGS,
        'SPLINE needs at least 2 control points or 2 fit points',
        'Pass control points [[x, y], ...], or { controlPoints } / { fitPoints } with at least two points.',
      )
    }
    if (hasCtrl && ctrlRaw.some((p) => !Array.isArray(p))) {
      dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE controlPoints must be an array of [x, y] points', 'Pass finite [x, y] pairs.')
    }
    if (hasFit && fitRaw.some((p) => !Array.isArray(p))) {
      dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE fitPoints must be an array of [x, y] points', 'Pass finite [x, y] pairs.')
    }
    const fitPoints = hasFit
      ? fitRaw.map((p, i) => {
          assertPoint(p, `SPLINE fitPoints[${i}]`)
          return clonePoint(p)
        })
      : undefined
    if (!hasCtrl) {
      if (opts.weights !== undefined) {
        dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE weights require control points', 'Weights apply to control points; omit weights for a fit-only spline.')
      }
      const degree = opts.degree ?? 3
      assertFiniteNumber(degree, 'SPLINE degree')
      if (!Number.isInteger(degree) || degree < 1) {
        dxfError(DxfErrorCode.BAD_ARGS, `SPLINE degree must be a positive integer (got ${String(degree)})`, 'Pass degree 3 for a cubic fit spline.')
      }
      let knots: number[] = []
      if (opts.knots !== undefined) {
        if (!Array.isArray(opts.knots)) {
          dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE knots must be a number array', 'Omit knots for a fit-only spline.')
        }
        opts.knots.forEach((k, i) => assertFiniteNumber(k, `SPLINE knots[${i}]`))
        knots = [...opts.knots]
      }
      const e: DxfSpline = {
        type: 'SPLINE',
        ...this.normalizeAttribs(attribs),
        controlPoints: [],
        degree,
        knots,
        fitPoints: fitPoints as DxfPoint2[],
        ...(opts.closed === true ? { closed: true } : {}),
      }
      this.entities.push(e)
      return e
    }
    const controlPoints = ctrlRaw.map((p, i) => {
      assertPoint(p, `SPLINE controlPoints[${i}]`)
      return clonePoint(p)
    })
    const degree = opts.degree ?? Math.min(3, controlPoints.length - 1)
    assertFiniteNumber(degree, 'SPLINE degree')
    if (!Number.isInteger(degree) || degree < 1 || degree >= controlPoints.length) {
      dxfError(DxfErrorCode.BAD_ARGS, `SPLINE degree must be an integer in [1, ${controlPoints.length - 1}] (got ${String(degree)})`, 'Omit degree to use the clamped cubic default.')
    }
    let knots: number[]
    if (opts.knots !== undefined) {
      if (!Array.isArray(opts.knots) || opts.knots.length !== controlPoints.length + degree + 1) {
        dxfError(DxfErrorCode.BAD_ARGS, `SPLINE knots length must be controlPoints.length + degree + 1 (${controlPoints.length + degree + 1})`, 'Omit knots to generate a clamped uniform vector.')
      }
      opts.knots.forEach((k, i) => assertFiniteNumber(k, `SPLINE knots[${i}]`))
      knots = [...opts.knots]
    } else {
      knots = clampedUniformKnots(controlPoints.length, degree)
    }
    if (opts.weights !== undefined) {
      if (!Array.isArray(opts.weights) || opts.weights.length !== controlPoints.length) {
        dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE weights length must equal controlPoints.length', 'Pass one weight per control point or omit weights.')
      }
      opts.weights.forEach((w, i) => {
        assertFiniteNumber(w, `SPLINE weights[${i}]`)
        if (w <= 0) dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE weights must be > 0', 'Pass positive rational weights.')
      })
    }
    const e: DxfSpline = {
      type: 'SPLINE',
      ...this.normalizeAttribs(attribs),
      controlPoints,
      degree,
      knots,
      ...(opts.weights !== undefined ? { weights: [...opts.weights] } : {}),
      ...(fitPoints !== undefined ? { fitPoints } : {}),
      ...(opts.closed === true ? { closed: true } : {}),
    }
    this.entities.push(e)
    return e
  }

  /**
   * Add a `TEXT` entity. `height` is the text height in mm (default 3.5).
   * @param text - label content
   * @param position - insertion point `[x, y]`
   * @param attribs - common DXF attributes plus `{ height, rotation, style, halign, valign }`
   * @returns the created text entity
   */
  addText(
    text: string,
    position: DxfPoint2,
    attribs?: DxfAttribs & { height?: number; rotation?: number; style?: string; halign?: number; valign?: number },
  ): DxfText {
    if (typeof text !== 'string') dxfError(DxfErrorCode.BAD_ARGS, 'TEXT content must be a string', 'Pass the text as the first argument.')
    assertPoint(position, 'TEXT position')
    const height = attribs?.height ?? 3.5
    assertFiniteNumber(height, 'TEXT height')
    if (height <= 0) dxfError(DxfErrorCode.BAD_ARGS, 'TEXT height must be > 0', 'Pass a positive height in mm.')
    const rotation = attribs?.rotation ?? 0
    assertFiniteNumber(rotation, 'TEXT rotation')
    const e: DxfText = {
      type: 'TEXT',
      ...this.normalizeAttribs(attribs),
      text,
      position: clonePoint(position),
      height,
      rotation,
      style: attribs?.style ?? 'STANDARD',
      halign: attribs?.halign ?? 0,
      valign: attribs?.valign ?? 0,
    }
    this.entities.push(e)
    return e
  }

  /**
   * Add an `MTEXT` entity.
   * @param text - label content (may contain `\P` line breaks)
   * @param position - insertion point `[x, y]`
   * @param attribs - common DXF attributes plus `{ height, width, rotation, attachment, style }`
   * @returns the created mtext entity
   */
  addMText(
    text: string,
    position: DxfPoint2,
    attribs?: DxfAttribs & { height?: number; width?: number; rotation?: number; attachment?: number; style?: string },
  ): DxfMText {
    if (typeof text !== 'string') dxfError(DxfErrorCode.BAD_ARGS, 'MTEXT content must be a string', 'Pass the text as the first argument.')
    assertPoint(position, 'MTEXT position')
    const height = attribs?.height ?? 3.5
    assertFiniteNumber(height, 'MTEXT height')
    if (height <= 0) dxfError(DxfErrorCode.BAD_ARGS, 'MTEXT height must be > 0', 'Pass a positive height in mm.')
    const width = attribs?.width ?? 0
    assertFiniteNumber(width, 'MTEXT width')
    if (width < 0) dxfError(DxfErrorCode.BAD_ARGS, 'MTEXT width must be >= 0', 'Pass 0 for unlimited width.')
    const rotation = attribs?.rotation ?? 0
    assertFiniteNumber(rotation, 'MTEXT rotation')
    const attachment = attribs?.attachment ?? 1
    assertFiniteNumber(attachment, 'MTEXT attachment')
    if (!Number.isInteger(attachment) || attachment < 1 || attachment > 9) {
      dxfError(DxfErrorCode.BAD_ARGS, 'MTEXT attachment must be an integer in [1, 9]', 'Use 1 (top-left) through 9 (bottom-right).')
    }
    const e: DxfMText = {
      type: 'MTEXT',
      ...this.normalizeAttribs(attribs),
      text,
      position: clonePoint(position),
      height,
      width,
      rotation,
      attachment,
      style: attribs?.style ?? 'STANDARD',
    }
    this.entities.push(e)
    return e
  }

/**
 * @param attribs - attribs
 * @returns DxfAttribs
 * @internal validate and fill defaults for common DXF attribs.
 */
  private normalizeAttribs(attribs?: DxfAttribs): DxfAttribs {
    const a = attribs ?? {}
    const layer = a.layer ?? '0'
    if (a.layer !== undefined && !this.owner.layers.has(layer)) {
      dxfError(DxfErrorCode.BAD_LAYER, `unknown layer "${layer}"`, 'Create the layer with doc.layers.add(name, opts) before adding entities on it.')
    }
    if (a.layer !== undefined && layer === '0' && !this.owner.layers.has('0')) {
      dxfError(DxfErrorCode.BAD_LAYER, 'layer "0" is missing from the layer table', 'Create the document via dxf.new().')
    }
    const linetype = a.linetype ?? LINETYPE_BYLAYER
    const ltUpper = linetype.toUpperCase()
    if (ltUpper !== LINETYPE_BYLAYER && ltUpper !== LINETYPE_BYBLOCK && !this.owner.hasLinetype(linetype)) {
      dxfError(DxfErrorCode.BAD_LINETYPE, `unknown linetype "${linetype}"`, 'Define the linetype with doc.linetypes.add(name, { pattern }) first.')
    }
    const lineweight = a.lineweight ?? DXF_LINEWEIGHT_BYLAYER
    assertFiniteNumber(lineweight, 'entity lineweight')
    const color = a.color ?? DXF_COLOR_BYLAYER
    assertFiniteNumber(color, 'entity color')
    if (!Number.isInteger(color) || color < 0 || color > 256) {
      dxfError(DxfErrorCode.BAD_ARGS, `entity color must be an integer ACI value in [0, 256] (got ${String(color)})`, 'Use 256 for BYLAYER, 0 for BYBLOCK, or an ACI index 1..255.')
    }
    if (a.trueColor !== undefined) assertFiniteNumber(a.trueColor, 'entity trueColor')
    if (a.lineTypeScale !== undefined) assertFiniteNumber(a.lineTypeScale, 'entity lineTypeScale')
    return {
      layer,
      linetype: ltUpper === LINETYPE_BYLAYER ? LINETYPE_BYLAYER : ltUpper === LINETYPE_BYBLOCK ? LINETYPE_BYBLOCK : linetype.toUpperCase(),
      lineweight,
      color,
      ...(a.trueColor !== undefined ? { trueColor: a.trueColor } : {}),
      ...(a.lineTypeScale !== undefined ? { lineTypeScale: a.lineTypeScale } : {}),
      ...(a.invisible !== undefined ? { invisible: a.invisible } : {}),
    }
  }
}

/**
 * Generate a clamped uniform knot vector for `n` control points and degree `p`.
 * @param n - n
 * @param p - p
 * @returns number[]
 */
export function clampedUniformKnots(n: number, p: number): number[] {
  const inner = n - p - 1
  const knots: number[] = []
  for (let i = 0; i < p + 1; i++) knots.push(0)
  for (let i = 1; i <= inner; i++) knots.push(i / (inner + 1))
  for (let i = 0; i < p + 1; i++) knots.push(1)
  return knots
}

/**
 * Expand `bounds()` to include the analytic extrema of the bulge arc from `a`
 * to `b`. Bulge follows the DXF convention `tan(sweep / 4)`: positive sweeps
 * counter-clockwise from `a` to `b`, so a positive bulge on a left-to-right
 * chord dips below the chord. Endpoints are already included by the caller;
 * cardinal points (0, π/2, π, 3π/2) inside the sweep are added here.
 */
function includeBulgeArc(
  include: (x: number, y: number) => void,
  a: DxfPolyVertex,
  b: DxfPolyVertex,
  bulge: number,
): void {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const chord = Math.hypot(dx, dy)
  if (chord === 0 || !Number.isFinite(bulge)) return
  // Center from the bulge (ezdxf bulge_center / Lee Mac formula).
  const centerAngle = Math.atan2(dy, dx) + (Math.PI / 2 - 2 * Math.atan(bulge))
  const signedRadius = (chord * (1 + bulge * bulge)) / (4 * bulge)
  const cx = a[0] + signedRadius * Math.cos(centerAngle)
  const cy = a[1] + signedRadius * Math.sin(centerAngle)
  const radius = Math.abs(signedRadius)
  const startAngle = Math.atan2(a[1] - cy, a[0] - cx)
  const sweep = 4 * Math.atan(bulge)
  const absSweep = Math.abs(sweep)
  const twoPi = 2 * Math.PI
  const norm = (v: number): number => ((v % twoPi) + twoPi) % twoPi
  const cardinal = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]
  for (const angle of cardinal) {
    const delta = sweep >= 0 ? norm(angle - startAngle) : norm(startAngle - angle)
    if (delta <= absSweep + 1e-12) include(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle))
  }
}

/**
 * Expand bounds to include the analytic extrema of an ELLIPSE entity,
 * including partial ellipses.
 */
function includeEllipseBounds(include: (x: number, y: number) => void, e: DxfEllipse): void {
  const [cx, cy] = e.center
  const [ax, ay] = e.majorAxis
  const r = e.ratio
  const rawSweep = e.endParam - e.startParam
  const sweep = rawSweep > 1e-12 ? rawSweep : rawSweep + 2 * Math.PI
  const pointAt = (t: number): [number, number] => [
    cx + ax * Math.cos(t) - ay * r * Math.sin(t),
    cy + ay * Math.cos(t) + ax * r * Math.sin(t),
  ]
  const includeParam = (t: number): void => {
    const p = pointAt(t)
    include(p[0], p[1])
  }
  includeParam(e.startParam)
  includeParam(e.startParam + sweep)
  const full = sweep >= 2 * Math.PI - 1e-12
  const inSweep = (t: number): boolean => {
    if (full) return true
    const twoPi = 2 * Math.PI
    const delta = (((t - e.startParam) % twoPi) + twoPi) % twoPi
    return delta <= sweep + 1e-9
  }
  // x'(t) = -ax sin t - ay r cos t = 0  ->  t = atan2(-ay r, ax) + kπ
  const tx = Math.atan2(-ay * r, ax)
  // y'(t) = -ay sin t + ax r cos t = 0  ->  t = atan2(ax r, ay) + kπ
  const ty = Math.atan2(ax * r, ay)
  for (const t of [tx, tx + Math.PI, ty, ty + Math.PI]) {
    if (inSweep(t)) includeParam(t)
  }
}

/**
 * Parse a tiny query expression: `TYPE`, `*`, `TYPE[layer=="name"]`, `[layer=="name"]`, `[linetype=="name"]`.
 * @param expr - expr
 * @returns DxfQueryFilter
 */
function parseQueryExpression(expr: string): DxfQueryFilter {
  const trimmed = expr.trim()
  const m = /^(\*|[A-Za-z_][A-Za-z0-9_]*)?(?:\[(.*)\])?$/.exec(trimmed)
  if (!m) dxfError(DxfErrorCode.BAD_ARGS, `invalid query expression "${expr}"`, 'Use "LINE", "*", or \'LINE[layer=="visible"]\'.')
  const filter: DxfQueryFilter = {}
  const type = m[1]
  if (type && type !== '*') filter.type = type.toUpperCase() as DxfEntityType
  const body = m[2]
  if (body !== undefined) {
    for (const part of body.split(',')) {
      const pm = /^\s*(layer|linetype|type)\s*==\s*"([^"]*)"\s*$/.exec(part)
      if (!pm) dxfError(DxfErrorCode.BAD_ARGS, `invalid query predicate "${part}"`, 'Supported predicates: layer=="name", linetype=="name", type=="NAME".')
      if (pm[1] === 'layer') filter.layer = pm[2]
      else if (pm[1] === 'linetype') filter.linetype = pm[2]
      else filter.type = pm[2].toUpperCase() as DxfEntityType
    }
  }
  return filter
}

/**
 * A DXF document: header variables, layer / linetype tables, modelspace.
 *
 * Create via `dxf.new(version?)`, or read via `dxf.readDXF(text)`.
 */
export class DxfDocument {
  /** DXF release tag (`'AC1009'` for R12, `'AC1015'` for R2000). */
  readonly dxfversion: DxfAcadRelease
  /** Short version label (`'R12'` or `'R2000'`). */
  readonly acadRelease: DxfVersion
  /** Header variables (`INSUNITS`, `LTSCALE`, `MEASUREMENT`, read `$EXTMIN`/`$EXTMAX`, ...). */
  readonly header: DxfHeader
  /** Layer table. */
  readonly layers: DxfLayerTable
  /** Linetype table. */
  readonly linetypes: DxfLinetypeTable
  /** Source `$ACADVER` read from a file; equals `dxfversion` for newly created documents. */
  private _sourceAcadRelease: DxfSourceAcadRelease
  /** Warnings collected while reading (unsupported entities, unknown tables, ...). */
  readonly warnings: DxfReadWarning[] = []
  private msp: DxfModelspace | undefined

  constructor(version: DxfVersion = 'R12') {
    if (version === 'R12') {
      this.dxfversion = 'AC1009'
      this.acadRelease = 'R12'
    } else if (version === 'R2000') {
      this.dxfversion = 'AC1015'
      this.acadRelease = 'R2000'
    } else {
      dxfError(DxfErrorCode.UNSUPPORTED_VERSION, `unsupported DXF version "${String(version)}"`, 'Use "R12" (default) or "R2000".')
    }
    this._sourceAcadRelease = this.dxfversion
    this.header = { INSUNITS: 4, LTSCALE: 1, MEASUREMENT: 1 }
    this.layers = new DxfLayerTable(this)
    this.linetypes = new DxfLinetypeTable()
    for (const lt of STANDARD_LINETYPES) {
      if (!this.linetypes.has(lt.name)) this.linetypes.add(lt.name, { description: lt.description, pattern: lt.pattern })
    }
    this.layers.add('0', { color: 7, linetype: 'CONTINUOUS', lineweight: -3 })
  }

/**
 * Return the modelspace layout (single shared instance per document).
 * @returns DxfModelspace
 */
  modelspace(): DxfModelspace {
    if (!this.msp) this.msp = new DxfModelspace(this)
    return this.msp
  }

  /**
   * Source `$ACADVER` read from a file; equals `dxfversion` for newly created documents.
   * @returns DxfSourceAcadRelease
   */
  get sourceAcadRelease(): DxfSourceAcadRelease {
    return this._sourceAcadRelease
  }

  /**
   * Record the source `$ACADVER` when reading a higher DXF release.
   * @param release - source release tag
   * @internal
   */
  _setSourceAcadRelease(release: DxfSourceAcadRelease): void {
    this._sourceAcadRelease = release
  }

/**
 * Whether a linetype exists (case-insensitive).
 * @param name - name
 * @returns boolean
 */
  hasLinetype(name: string): boolean {
    return this.linetypes.has(name)
  }

/**
 * Query modelspace entities by object filter or a tiny DXF-like expression.
 * @param filter - filter
 * @returns DxfEntity[]
 */
  query(filter?: DxfQueryFilter | string): DxfEntity[] {
    const f: DxfQueryFilter = typeof filter === 'string' ? parseQueryExpression(filter) : (filter ?? {})
    const types = f.type === undefined ? undefined : new Set(Array.isArray(f.type) ? f.type.map((t) => t.toUpperCase()) : [f.type.toUpperCase()])
    return this.modelspace().entities.filter((e) => {
      if (types && !types.has(e.type)) return false
      if (f.layer !== undefined && (e.layer ?? '0').toLowerCase() !== f.layer.toLowerCase()) return false
      if (f.linetype !== undefined && (e.linetype ?? LINETYPE_BYLAYER).toLowerCase() !== f.linetype.toLowerCase()) return false
      return true
    })
  }

  /**
   * 2D bounding box of all modelspace entities `[minX, minY, maxX, maxY]`,
   * or `null` when the modelspace is empty. Polyline bounding boxes include
   * the exact extrema of bulge arcs (including the closing segment).
   * `SPLINE` bounds use the control-point hull (an upper bound); `TEXT` uses
   * an approximate `0.7 × height × length` box.
   * @returns [number, number, number, number] | null
   */
  bounds(): [number, number, number, number] | null {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    const include = (x: number, y: number): void => {
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
    for (const e of this.modelspace().entities) {
      switch (e.type) {
        case 'LINE':
          include(e.start[0], e.start[1])
          include(e.end[0], e.end[1])
          break
        case 'CIRCLE':
          include(e.center[0] - e.radius, e.center[1] - e.radius)
          include(e.center[0] + e.radius, e.center[1] + e.radius)
          break
        case 'ARC': {
          const sweep = normalizeSweep(e.startAngle, e.endAngle)
          const steps = Math.max(8, Math.ceil(sweep / (Math.PI / 16)))
          for (let i = 0; i <= steps; i++) {
            const a = e.startAngle + (sweep * i) / steps
            include(e.center[0] + e.radius * Math.cos(a), e.center[1] + e.radius * Math.sin(a))
          }
          break
        }
        case 'POINT':
          include(e.position[0], e.position[1])
          break
        case 'ELLIPSE':
          includeEllipseBounds(include, e)
          break
        case 'POLYLINE':
        case 'LWPOLYLINE': {
          const pts = e.points
          for (const p of pts) include(p[0], p[1])
          const segCount = e.closed ? pts.length : pts.length - 1
          for (let i = 0; i < segCount; i++) {
            const a = pts[i]!
            const b = pts[(i + 1) % pts.length]!
            const bulge = a[2]
            if (bulge !== undefined && bulge !== 0) includeBulgeArc(include, a, b, bulge)
          }
          break
        }
        case 'SPLINE':
          for (const p of e.controlPoints) include(p[0], p[1])
          if (e.fitPoints) for (const p of e.fitPoints) include(p[0], p[1])
          break
        case 'TEXT':
        case 'MTEXT': {
          const lineText = e.type === 'MTEXT' ? e.text.split('\\P').reduce((m, s) => (s.length > m.length ? s : m), '') : e.text
          const w = 0.7 * e.height * Math.max(1, lineText.length)
          const cos = Math.cos(e.rotation)
          const sin = Math.sin(e.rotation)
          for (const [dx, dy] of [[0, 0], [w, 0], [w, e.height], [0, e.height]] as Array<[number, number]>) {
            include(e.position[0] + dx * cos - dy * sin, e.position[1] + dx * sin + dy * cos)
          }
          break
        }
      }
    }
    if (!Number.isFinite(minX)) return null
    return [minX, minY, maxX, maxY]
  }

/**
 * Serialize the document to DXF ASCII text (R12 by default, R2000 for R2000 docs).
 * @returns string
 */
  toDXF(): string {
    return writeDXF(this)
  }

  /**
   * Plain JSON snapshot (deterministic order).
   * @returns document snapshot object
   */
  toJSON(): {
    schema: 'faijs/dxf-document/1'
    dxfversion: string
    acadRelease: string
    sourceAcadRelease: string
    header: Record<string, unknown>
    layers: DxfLayer[]
    linetypes: DxfLinetype[]
    entities: DxfEntity[]
  } {
    return JSON.parse(
      JSON.stringify({
        schema: 'faijs/dxf-document/1',
        dxfversion: this.dxfversion,
        acadRelease: this.acadRelease,
        sourceAcadRelease: this.sourceAcadRelease,
        header: this.header,
        layers: this.layers.list(),
        linetypes: this.linetypes.list(),
        entities: this.modelspace().entities,
      }),
    ) as {
      schema: 'faijs/dxf-document/1'
      dxfversion: string
      acadRelease: string
      sourceAcadRelease: string
      header: Record<string, unknown>
      layers: DxfLayer[]
      linetypes: DxfLinetype[]
      entities: DxfEntity[]
    }
  }
}

/**
 * Normalise an ARC sweep to a positive counter-clockwise angle in (0, 2π].
 * @param startAngle - startAngle
 * @param endAngle - endAngle
 * @returns number
 */
export function normalizeSweep(startAngle: number, endAngle: number): number {
  let sweep = (endAngle - startAngle) % (2 * Math.PI)
  if (sweep <= 0) sweep += 2 * Math.PI
  return sweep
}

/**
 * Normalise a DXF degree angle to radians in [0, 2π).
 * @param deg - deg
 * @returns number
 */
export function degToRad(deg: number): number {
  const rad = (deg * Math.PI) / 180
  const twoPi = 2 * Math.PI
  return ((rad % twoPi) + twoPi) % twoPi
}

/**
 * Convert radians to DXF degrees in [0, 360).
 * @param rad - rad
 * @returns number
 */
export function radToDeg(rad: number): number {
  const deg = (rad * 180) / Math.PI
  return ((deg % 360) + 360) % 360
}

export { DXF_COLOR_BYBLOCK, DXF_COLOR_BYLAYER, DXF_LINEWEIGHT_BYLAYER }
