/**
 * STEP text entry points: parse, byte-limit, and summarize for AI tool output.
 *
 * Pure data layer (no kernel, no `node:*`). Byte-level inputs are decoded as
 * UTF-8 with replacement characters instead of failing: geometry data is ASCII,
 * and Chinese part names exported by domestic CAD tools are often not valid
 * UTF-8. Nothing here may reject such a file.
 */

import { parseP21, StepParseError } from './p21-parser'
import type { StepDiagnostic, StepEntity } from './p21-parser'

/** Options for `parseStepText` / `parseStepBuffer`. */
export interface ParseStepTextOptions {
  /** Strict syntax; default false (informational parsing). Tests may set true. */
  strict?: boolean
  /** Over this many bytes the call throws `E_STEP_TOO_LARGE`. Default 33554432 (32 MiB); must be a finite positive number (`Infinity` is rejected with `E_STEP_BAD_LIMIT`). */
  maxTextBytes?: number
  /** Keep each entity's raw source slice. Default false; tool output should not. */
  includeRaw?: boolean
  /** Build the by-type index. Default true. */
  buildTypeIndex?: boolean
}

/** Parsed STEP model: header, entity table, type index and diagnostics. */
export interface StepTextModel {
  header: {
    schema?: string
    fileName?: Record<string, string>
    description?: string[]
  }
  entities: ReadonlyMap<number, StepEntity>
  byType: ReadonlyMap<string, readonly StepEntity[]>
  diagnostics: StepDiagnostic[]
}

/** A declared unit, e.g. `{ name: 'METRE', prefix: 'MILLI' }` for millimetres. */
export interface StepUnitRef {
  name: string
  prefix?: string
}

/** Default output of `parse_step`-style tools: small and stable. */
export interface StepTextDescription {
  schema?: string
  /** Byte length of the input (decoded UTF-8 length for text inputs). */
  bytes: number
  entityCount: number
  countsByType: Record<string, number>
  units: StepUnitRef[]
  solids: number
  faces: number
  edges: number
  /** Explicit 3D point bounds from the TEXT — never a kernel-exact bbox. */
  approximateExplicitPointBounds?: { min: [number, number, number]; max: [number, number, number] }
  /** Cylinder / circle radii vocabulary: the most useful cue for rebuilding. */
  radii: number[]
  diagnostics: StepDiagnostic[]
}

/** Options for `describeStepForAi`. */
export interface DescribeStepOptions extends ParseStepTextOptions {
  /** Cap the number of diagnostics copied out. Default 20. */
  maxDiagnostics?: number
}

const DEFAULT_MAX_TEXT_BYTES = 32 * 1024 * 1024

/** UTF-8 byte length of a string, without allocating the encoded copy. */
function utf8Length(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4 // surrogate pair = one 4-byte sequence
      i += 1
    } else bytes += 3
  }
  return bytes
}

function assertSize(bytes: number, options: ParseStepTextOptions): void {
  const raw = options.maxTextBytes
  if (raw !== undefined && (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0)) {
    throw new StepParseError(
      'E_STEP_BAD_LIMIT',
      `maxTextBytes must be a finite positive number, got ${String(raw)}`,
    )
  }
  const limit = raw ?? DEFAULT_MAX_TEXT_BYTES
  if (bytes > limit) {
    throw new StepParseError(
      'E_STEP_TOO_LARGE',
      `E_STEP_TOO_LARGE: STEP text is ${bytes} bytes, over the ${limit} byte limit (maxTextBytes); pass { maxTextBytes: ${bytes} } to parseStepText()/describeStepForAi() to override; no partial result is returned`,
      undefined,
      bytes,
      limit,
    )
  }
}

function buildTypeIndex(entities: Map<number, StepEntity>): Map<string, StepEntity[]> {
  const byType = new Map<string, StepEntity[]>()
  for (const entity of entities.values()) {
    const bucket = byType.get(entity.type)
    if (bucket) bucket.push(entity)
    else byType.set(entity.type, [entity])
  }
  return byType
}

/**
 * Parse a decoded STEP text.
 *
 * @param text - STEP text (already decoded).
 * @param options - Byte limit, strictness, raw retention, type index.
 * @returns The model; malformed entities are reported in `diagnostics`.
 * @throws StepParseError `E_STEP_TOO_LARGE` above the limit, `E_STEP_SYNTAX` in strict mode.
 */
export function parseStepText(text: string, options: ParseStepTextOptions = {}): StepTextModel {
  assertSize(utf8Length(text), options)
  const parsed = parseP21(text, { strict: options.strict, includeRaw: options.includeRaw })
  return {
    header: parsed.header,
    entities: parsed.entities,
    byType: options.buildTypeIndex === false ? new Map() : buildTypeIndex(parsed.entities),
    diagnostics: parsed.diagnostics,
  }
}

/**
 * Parse STEP bytes.
 *
 * Non-UTF-8 bytes become U+FFFD instead of throwing: a GBK-encoded part name
 * must not make an otherwise valid geometry file unreadable.
 *
 * @param data - STEP payload.
 * @param options - Byte limit, strictness, raw retention, type index.
 * @returns The model.
 * @throws StepParseError `E_STEP_TOO_LARGE` above the limit, `E_STEP_SYNTAX` in strict mode.
 */
export function parseStepBuffer(data: ArrayBuffer | Uint8Array, options: ParseStepTextOptions = {}): StepTextModel {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  assertSize(bytes.byteLength, options)
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  const parsed = parseP21(text, { strict: options.strict, includeRaw: options.includeRaw })
  return {
    header: parsed.header,
    entities: parsed.entities,
    byType: options.buildTypeIndex === false ? new Map() : buildTypeIndex(parsed.entities),
    diagnostics: parsed.diagnostics,
  }
}

const UNIT_TYPES = new Set(['SI_UNIT', 'CONVERSION_BASED_UNIT', 'CONTEXT_DEPENDENT_UNIT'])

/** A unit declaration, resolved out of simple OR complex instances. */
/**
 * Read the unit vocabulary from a parsed model.
 *
 * Real exports declare units as complex instances —
 * `#346 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );` — so the
 * typed items inside a `COMPLEX` entity must be inspected, not just the entity
 * type. Numbers are never reinterpreted here: a non-mm file must surface its
 * unit rather than silently be read as mm.
 *
 * @param model - Result of `parseStepText` / `parseStepBuffer`.
 * @returns Declared units, in file order.
 */
export function readStepUnits(model: StepTextModel): StepUnitRef[] {
  const units: StepUnitRef[] = []
  for (const entity of model.entities.values()) {
    const typed =
      entity.type === 'COMPLEX'
        ? entity.params.flatMap((p) => (p.kind === 'typed' ? [{ name: p.name, items: p.items }] : []))
        : [{ name: entity.type, items: entity.params }]
    for (const item of typed) {
      if (!UNIT_TYPES.has(item.name)) continue
      if (item.name === 'SI_UNIT') {
        const [prefix, name] = item.items
        units.push({
          name: name?.kind === 'enum' ? name.value : 'UNKNOWN',
          ...(prefix?.kind === 'enum' && prefix.value !== 'UNSPECIFIED' ? { prefix: prefix.value } : {}),
        })
      } else {
        const name = item.items[0]
        units.push({ name: name?.kind === 'string' ? name.value : item.name })
      }
    }
  }
  return units
}

/** Radii vocabulary: circles plus analytically parameterized surfaces. */
function collectRadii(model: StepTextModel): number[] {
  const radii = new Set<number>()
  const push = (value: unknown): void => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) radii.add(Number(value.toFixed(6)))
  }
  for (const entity of model.entities.values()) {
    const p = entity.params
    switch (entity.type) {
      case 'CIRCLE':
      case 'CYLINDRICAL_SURFACE':
      case 'SPHERICAL_SURFACE':
      case 'CONICAL_SURFACE':
        // TYPE(name, position, radius): radius is the THIRD parameter.
        push(p[2]?.kind === 'number' ? p[2].value : undefined)
        break
      case 'TOROIDAL_SURFACE':
        // TYPE(name, position, major_radius, minor_radius)
        push(p[2]?.kind === 'number' ? p[2].value : undefined)
        push(p[3]?.kind === 'number' ? p[3].value : undefined)
        break
      default:
        break
    }
  }
  return [...radii].sort((a, b) => a - b)
}

/** Explicit 3D point bounds; `undefined` when the file has no 3D points. */
function explicitPointBounds(model: StepTextModel): { min: [number, number, number]; max: [number, number, number] } | undefined {
  let min: [number, number, number] | undefined
  let max: [number, number, number] | undefined
  for (const entity of model.entities.values()) {
    if (entity.type !== 'CARTESIAN_POINT') continue
    const coords = entity.params[1]
    if (coords?.kind !== 'list' || coords.items.length !== 3) continue
    const values = coords.items.map((v) => (v.kind === 'number' ? v.value : Number.NaN))
    if (values.some((v) => !Number.isFinite(v))) continue
    const [x, y, z] = values as [number, number, number]
    if (!min || !max) {
      min = [x, y, z]
      max = [x, y, z]
      continue
    }
    min = [Math.min(min[0], x), Math.min(min[1], y), Math.min(min[2], z)]
    max = [Math.max(max[0], x), Math.max(max[1], y), Math.max(max[2], z)]
  }
  return min && max ? { min, max } : undefined
}

/**
 * Summarize a STEP text for an AI tool result.
 *
 * @param text - STEP text (decoded).
 * @param options - Parse options plus `maxDiagnostics` (default 20).
 * @returns A compact, stable description; never kernel measurements.
 */
export function describeStepForAi(text: string, options: DescribeStepOptions = {}): StepTextDescription {
  const model = parseStepText(text, options)
  const countsByType: Record<string, number> = {}
  for (const [type, list] of model.byType) countsByType[type] = list.length
  const solids = countsByType.MANIFOLD_SOLID_BREP ?? 0
  const faces = countsByType.ADVANCED_FACE ?? 0
  const edges = countsByType.EDGE_CURVE ?? 0
  const limit = options.maxDiagnostics ?? 20
  return {
    ...(model.header.schema ? { schema: model.header.schema } : {}),
    bytes: utf8Length(text),
    entityCount: model.entities.size,
    countsByType,
    units: readStepUnits(model),
    solids,
    faces,
    edges,
    ...(() => {
      const bounds = explicitPointBounds(model)
      return bounds ? { approximateExplicitPointBounds: bounds } : {}
    })(),
    radii: collectRadii(model),
    diagnostics: model.diagnostics.slice(0, limit),
  }
}
