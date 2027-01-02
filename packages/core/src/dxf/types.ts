/**
 * dxf — public types for the pure-JS DXF document model.
 *
 * The `dxf` namespace is a script-visible, kernel-free 2D drawing namespace:
 * it models a DXF document (header, tables, modelspace entities) and reads /
 * writes DXF ASCII text. Coordinates are millimetres, angles are radians in
 * memory and converted to DXF degrees only at the codec boundary.
 *
 * @module
 */

/** Supported DXF output versions. */
export type DxfVersion = 'R12' | 'R2000'

/** AutoCAD release name for a supported DXF output version. */
export type DxfAcadRelease = 'AC1009' | 'AC1015'

/** DXF `$ACADVER` values accepted on read (high releases are normalized to the R2000 output subset). */
export type DxfSourceAcadRelease =
  | 'AC1009'
  | 'AC1015'
  | 'AC1018'
  | 'AC1021'
  | 'AC1024'
  | 'AC1027'
  | 'AC1032'

/** 2D point `[x, y]` in millimetres (z is always 0 in this model). */
export type DxfPoint2 = [number, number]

/** ACI colour sentinel: BYBLOCK. */
export const DXF_COLOR_BYBLOCK = 0
/** ACI colour sentinel: BYLAYER. */
export const DXF_COLOR_BYLAYER = 256
/** Lineweight sentinel: BYLAYER (1/100 mm). */
export const DXF_LINEWEIGHT_BYLAYER = -1
/** Lineweight sentinel: BYBLOCK (1/100 mm). */
export const DXF_LINEWEIGHT_BYBLOCK = -2
/** Lineweight sentinel: default (1/100 mm). */
export const DXF_LINEWEIGHT_DEFAULT = -3

/** Common DXF attributes accepted by every entity factory. */
export interface DxfAttribs {
  layer?: string
  linetype?: string
  /** Lineweight in 1/100 mm (50 = 0.50 mm, 25 = 0.25 mm, -1 BYLAYER). */
  lineweight?: number
  /** ACI colour index (256 = BYLAYER, 0 = BYBLOCK). */
  color?: number
  /** 24-bit RGB true colour. */
  trueColor?: number
  /** Linetype scale factor. */
  lineTypeScale?: number
  /** Invisible entity flag. */
  invisible?: boolean
}

/** Shared entity properties. */
export interface DxfEntityBase extends DxfAttribs {
  /** Entity type name (DXF entity type, e.g. `LINE`, `CIRCLE`). */
  readonly type: DxfEntityType
  /** Source DXF handle when read from a file (informational; R2000 writes regenerate handles). */
  handle?: string
}

/** Entity type names supported by the model. */
export type DxfEntityType =
  | 'LINE'
  | 'CIRCLE'
  | 'ARC'
  | 'ELLIPSE'
  | 'POINT'
  | 'LWPOLYLINE'
  | 'POLYLINE'
  | 'SPLINE'
  | 'TEXT'
  | 'MTEXT'

/** `LINE` entity. */
export interface DxfLine extends DxfEntityBase {
  type: 'LINE'
  start: DxfPoint2
  end: DxfPoint2
}

/** `CIRCLE` entity. */
export interface DxfCircle extends DxfEntityBase {
  type: 'CIRCLE'
  center: DxfPoint2
  radius: number
}

/** `ARC` entity (counter-clockwise from `startAngle` to `endAngle`, radians). */
export interface DxfArc extends DxfEntityBase {
  type: 'ARC'
  center: DxfPoint2
  radius: number
  /** Radians. */
  startAngle: number
  /** Radians. */
  endAngle: number
}

/** `ELLIPSE` entity; parameters are radians in memory (DXF groups 41/42 are also radians). */
export interface DxfEllipse extends DxfEntityBase {
  type: 'ELLIPSE'
  /** Ellipse centre `[x, y]`. */
  center: DxfPoint2
  /** Major-axis vector offset from `center` (DXF group 11/21), NOT an absolute endpoint. */
  majorAxis: DxfPoint2
  /** Minor-axis length / major-axis length, `0 < ratio <= 1` (DXF group 40). */
  ratio: number
  /** Start parameter in radians (DXF group 41). */
  startParam: number
  /** End parameter in radians (DXF group 42); full ellipse is `0 .. 2π`. */
  endParam: number
  /** Non-default extrusion vector preserved for diagnostics (model geometry stays in XY). */
  extrusion?: [number, number, number]
}

/** Options for {@link DxfModelspace.addEllipse}. */
export interface DxfEllipseOptions extends DxfAttribs {
  startParam?: number
  endParam?: number
  extrusion?: [number, number, number]
}

/** `POINT` entity. */
export interface DxfPoint extends DxfEntityBase {
  type: 'POINT'
  position: DxfPoint2
}

/**
 * Polyline vertex `[x, y, bulge?, z?]`.
 * `bulge = tan(sweep/4)` for an arc segment; the optional fourth entry keeps
 * the source vertex Z coordinate (POLYLINE group 30 / 3D polyline).
 */
export type DxfPolyVertex = [number, number, number?, number?]

/** Common polyline metadata. */
export interface DxfPolylineBase extends DxfEntityBase {
  points: DxfPolyVertex[]
  closed: boolean
  /** Constant elevation (POLYLINE group 30 / LWPOLYLINE group 38), mm. */
  elevation?: number
  /** True for a 3D POLYLINE (group 70 bit 8). */
  threeD?: boolean
}

/** `POLYLINE` entity (R12-style vertex list; also used for R12 output of LWPOLYLINE). */
export interface DxfPolyline extends DxfPolylineBase {
  type: 'POLYLINE'
}

/** `LWPOLYLINE` entity (R2000). */
export interface DxfLwpolyline extends DxfPolylineBase {
  type: 'LWPOLYLINE'
}

/**
 * `SPLINE` entity. Either `controlPoints` (with `knots`) or `fitPoints` must
 * be non-empty; a fit-only spline has `controlPoints: []` and is sampled
 * through its fit polygon, never by treating fit points as control points.
 */
export interface DxfSpline extends DxfEntityBase {
  type: 'SPLINE'
  controlPoints: DxfPoint2[]
  degree: number
  knots: number[]
  weights?: number[]
  fitPoints?: DxfPoint2[]
  /** Closed spline flag (DXF group 70 bit 0). */
  closed?: boolean
}

/** `TEXT` entity. */
export interface DxfText extends DxfEntityBase {
  type: 'TEXT'
  text: string
  position: DxfPoint2
  height: number
  /** Radians in memory; written as degrees. */
  rotation: number
  style: string
  halign: number
  valign: number
}

/** `MTEXT` entity (single string with optional `\P` line breaks). */
export interface DxfMText extends DxfEntityBase {
  type: 'MTEXT'
  text: string
  position: DxfPoint2
  height: number
  /** Reference rectangle width (DXF group 41); 0 means unlimited. */
  width: number
  /** Radians in memory; written as degrees. */
  rotation: number
  /** Attachment point 1..9 (DXF group 71). */
  attachment: number
  style: string
}

/** Union of every supported entity. */
export type DxfEntity =
  | DxfLine
  | DxfCircle
  | DxfArc
  | DxfEllipse
  | DxfPoint
  | DxfPolyline
  | DxfLwpolyline
  | DxfSpline
  | DxfText
  | DxfMText

/** A layer table entry. */
export interface DxfLayer {
  name: string
  color: number
  trueColor?: number
  linetype: string
  /** 1/100 mm; -3 default, -1 BYLAYER. */
  lineweight: number
  plot: boolean
  /** True when the layer is off (DXF group 62 negative colour). */
  off: boolean
  /** DXF layer flags (bit 1 = frozen, bit 4 = locked). */
  flags: number
}

/** Options for `doc.layers.add`. */
export interface DxfLayerOptions {
  color?: number
  trueColor?: number
  linetype?: string
  lineweight?: number
  plot?: boolean
  off?: boolean
  flags?: number
}

/** A linetype table entry. Positive pattern element = dash, negative = gap, 0 = dot (mm). */
export interface DxfLinetype {
  name: string
  description: string
  pattern: number[]
}

/** Options for `doc.linetypes.add`. */
export interface DxfLinetypeOptions {
  description?: string
  pattern: number[]
}

/** Header variables exposed on the document. */
export interface DxfHeader {
  INSUNITS: number
  LTSCALE: number
  MEASUREMENT: number
  [key: string]: number | string | number[] | undefined
}

/** One ignored-entity warning collected by `readDXF`. */
export interface DxfReadWarning {
  code: string
  message: string
  entityType?: string
  handle?: string
  line?: number
}

/** Options for `dxf.readDXF`. */
export interface ReadDxfOptions {
  /** Return an error instead of a warning when an unsupported entity is met. */
  strict?: boolean
  /** Text encoding used when a byte array is passed (default utf-8). */
  encoding?: string
}

/** Plain JSON snapshot of a document. */
export interface DxfDocumentSnapshot {
  schema: 'faijs/dxf-document/1'
  dxfversion: string
  acadRelease: string
  sourceAcadRelease: string
  header: DxfHeader
  layers: DxfLayer[]
  linetypes: DxfLinetype[]
  entities: DxfEntity[]
}

/** Query filter for `doc.query`: an object filter or a tiny DXF-like expression. */
export interface DxfQueryFilter {
  type?: DxfEntityType | DxfEntityType[]
  layer?: string
  linetype?: string
}

/** Result of `dxf.readDXF` when warnings are inspected separately. */
export interface ReadDxfResult {
  document: unknown
  warnings: DxfReadWarning[]
}
