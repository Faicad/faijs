/**
 * Role normalization, constructors, compatibility matrix and JSON boundary.
 *
 * Runtime roles carry nested `TopoKey.origin` as Shape objects. Only
 * `exportTopoKey` / `encodeRole` and `importTopoKey` / `decodeRole` convert
 * between Shape objects and exported variable-name strings.
 */
import type { Shape } from '../../shape/types'
import type { ExportedTopoKey, FeatureOrigin, Role, TopoKey, TopoKeyKind } from './types'
import { failTopo, isPlainRecord } from './types'
import { assertRuntimeOriginShape, normalizeExportedOriginName } from './origin-validation'
import { shapeVariableNameOf } from './origin'
import { getRuntimeState, shapeIdentityId } from '../../runtime-state'
import { isShape } from '../../shape'

/** Maximum nesting depth for Role / nested TopoKey trees. */
export const MAX_ROLE_DEPTH = 64

/** Allowed role families for each outer key kind. */
export const ROLE_KIND_MATRIX: Readonly<Record<TopoKeyKind, readonly Role['type'][]>> = Object.freeze({
  face: ['named', 'indexed', 'instance', 'fillet-face'],
  edge: ['named', 'indexed', 'instance', 'adjacent', 'xsect', 'fillet-rim'],
  vertex: ['named', 'indexed', 'instance', 'adjacent', 'incident'],
})

const KINDS: readonly TopoKeyKind[] = ['face', 'edge', 'vertex']

/** Resolves an exported variable name to its runtime Shape object (caller-supplied boundary resolver). */
export type ExportedOriginResolver = (name: string) => Shape | undefined

/** Maps a runtime Shape origin to its canonical export variable name. */
export type OriginToExportName = (origin: FeatureOrigin) => string

/**
 *  Validates a topology key kind.
 * @param kind - kind value.
 * @returns asserts kind is TopoKeyKind
 */
export function assertTopoKind(kind: unknown): asserts kind is TopoKeyKind {
  if (kind !== 'face' && kind !== 'edge' && kind !== 'vertex') {
    failTopo('E_TOPO_UNKNOWN_KIND', `unknown topology kind ${JSON.stringify(kind)}`, 'allowed kinds: face, edge, vertex')
  }
}

/**
 *  Returns true when the role family is allowed for the outer key kind.
 * @param role - role value.
 * @param kind - kind value.
 * @returns boolean
 */
export function roleAllowsKind(role: Role, kind: TopoKeyKind): boolean {
  return ROLE_KIND_MATRIX[kind].includes(role.type)
}

function assertNonEmptyString(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    failTopo('E_TOPO_ROLE_INVALID', `${label} must be a non-empty string`)
  }
  if (value.includes('\0')) failTopo('E_TOPO_ROLE_INVALID', `${label} must not contain NUL`)
}

function assertIndex(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    failTopo('E_TOPO_ROLE_INVALID', `${label} must be a non-negative integer`)
  }
}

/**
 * Recursively validates and normalizes a topology key.
 * @param key - raw topology key.
 * @param expectedKind - optional required outer kind.
 * @param depth - current recursion depth.
 * @returns canonical key (fixed property order).
 */
export function normalizeTopoKey(key: unknown, expectedKind?: TopoKeyKind, depth = 0): TopoKey {
  if (depth > MAX_ROLE_DEPTH) failTopo('E_TOPO_ROLE_INVALID', `topology nesting exceeds ${MAX_ROLE_DEPTH}`)
  if (!isPlainRecord(key)) failTopo('E_TOPO_ROLE_INVALID', 'TopoKey must be a plain object')
  const kind = key.kind
  assertTopoKind(kind)
  if (expectedKind !== undefined && kind !== expectedKind) {
    failTopo('E_TOPO_ROLE_INVALID', `TopoKey kind must be ${expectedKind}, got ${kind}`)
  }
  const origin = key.origin
  assertRuntimeOriginShape(origin)
  if (typeof key.role === 'string') {
    failTopo('E_TOPO_ROLE_INVALID', 'TopoKey.role must be a structured Role object; importTopoKey converts external JSON strings')
  }
  const role = normalizeRole(key.role as Role, kind, depth)
  return { kind, origin, role }
}

/**
 * Validates and canonicalizes a structured Role.
 * @param role - raw role value.
 * @param kind - optional outer kind for compatibility validation.
 * @param depth - current recursion depth.
 * @returns canonical Role with deterministic property and array ordering.
 */
export function normalizeRole(role: Role, kind?: TopoKeyKind, depth = 0): Role {
  if (depth > MAX_ROLE_DEPTH) failTopo('E_TOPO_ROLE_INVALID', `Role nesting exceeds ${MAX_ROLE_DEPTH}`)
  if (!isPlainRecord(role)) {
    failTopo('E_TOPO_ROLE_INVALID', 'role must be a structured Role object, not a string', 'runtime roles are objects; use importTopoKey at JSON boundaries')
  }
  const type = role.type
  let normalized: Role
  switch (type) {
    case 'named': {
      const name = role.name
      assertNonEmptyString(name, 'role.name')
      normalized = { type: 'named', name }
      break
    }
    case 'indexed': {
      const base = role.base
      assertNonEmptyString(base, 'role.base')
      const index = role.index
      assertIndex(index, 'role.index')
      normalized = { type: 'indexed', base, index }
      break
    }
    case 'instance': {
      const base = normalizeRole(role.base as Role, undefined, depth + 1)
      const index = role.index
      assertIndex(index, 'role.index')
      normalized = { type: 'instance', base, index }
      break
    }
    case 'adjacent': {
      if (!Array.isArray(role.faces) || role.faces.length < 2) {
        failTopo('E_TOPO_ROLE_INVALID', 'adjacent.faces must be an array with at least 2 entries')
      }
      const byKey = new Map<string, Role>()
      for (const raw of role.faces) {
        const r = normalizeRole(raw as Role, undefined, depth + 1)
        byKey.set(roleIndexKey(r), r)
      }
      const faces = [...byKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, r]) => r)
      if (faces.length < 2) failTopo('E_TOPO_ROLE_INVALID', 'adjacent.faces must contain at least 2 distinct faces after normalization')
      if (kind === 'edge' && faces.length !== 2) failTopo('E_TOPO_ROLE_INVALID', 'adjacent edge role requires exactly 2 distinct faces')
      if (kind === 'vertex' && faces.length < 3) failTopo('E_TOPO_ROLE_INVALID', 'adjacent vertex role requires at least 3 distinct faces')
      normalized = { type: 'adjacent', faces }
      break
    }
    case 'xsect': {
      if (!Array.isArray(role.faces) || role.faces.length !== 2) {
        failTopo('E_TOPO_ROLE_INVALID', 'xsect.faces must be a two-entry array of face TopoKeys')
      }
      const a = normalizeTopoKey(role.faces[0], 'face', depth + 1)
      const b = normalizeTopoKey(role.faces[1], 'face', depth + 1)
      const fa = topoKeyIndexKey(a)
      const fb = topoKeyIndexKey(b)
      if (fa === fb) failTopo('E_TOPO_ROLE_INVALID', 'xsect.faces must refer to two distinct faces')
      normalized = { type: 'xsect', faces: fa <= fb ? [a, b] : [b, a] }
      break
    }
    case 'incident': {
      if (!Array.isArray(role.edges)) failTopo('E_TOPO_ROLE_INVALID', 'incident.edges must be an array of edge TopoKeys')
      const byKey = new Map<string, TopoKey>()
      for (const raw of role.edges) {
        const k = normalizeTopoKey(raw, 'edge', depth + 1)
        byKey.set(topoKeyIndexKey(k), k)
      }
      const edges = [...byKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, k]) => k)
      if (edges.length < 2) failTopo('E_TOPO_ROLE_INVALID', 'incident.edges must contain at least 2 distinct edges')
      normalized = { type: 'incident', edges }
      break
    }
    case 'fillet-face': {
      const parent = normalizeTopoKey(role.parent, 'edge', depth + 1)
      normalized = { type: 'fillet-face', parent }
      break
    }
    case 'fillet-rim': {
      const parent = normalizeTopoKey(role.parent, 'edge', depth + 1)
      const side = role.side
      if (side !== 'a' && side !== 'b' && side !== 'rim') {
        failTopo('E_TOPO_ROLE_INVALID', "fillet-rim.side must be 'a', 'b' or 'rim'")
      }
      normalized = { type: 'fillet-rim', parent, side }
      break
    }
    default:
      failTopo('E_TOPO_ROLE_INVALID', `unknown role type ${JSON.stringify(type)}`)
  }
  if (kind !== undefined) {
    assertTopoKind(kind)
    if (!roleAllowsKind(normalized, kind)) {
      failTopo('E_TOPO_ROLE_INVALID', `role type '${normalized.type}' is not allowed for kind '${kind}'`)
    }
  }
  return normalized
}

function shapeOriginReplacer(convert: (origin: FeatureOrigin) => unknown): (key: string, value: unknown) => unknown {
  return (key, value) => {
    if (key === 'origin' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return convert(value as FeatureOrigin)
    }
    return value
  }
}

/**
 *  Stable serialization key for a canonical Role (nested Shape origins are
 *  represented by process-local numeric shape ids; never string origin names).
 * @param role - role value.
 * @returns string
 */
export function roleIndexKey(role: Role): string {
  return JSON.stringify(normalizeRole(role), shapeOriginReplacer((origin) => ({ '#shape': shapeIdentityId(origin) })))
}

/**
 *  Stable serialization key for a canonical TopoKey.
 * @param key - key value.
 * @returns string
 */
export function topoKeyIndexKey(key: TopoKey): string {
  const k = normalizeTopoKey(key)
  return `${k.kind}\0${shapeIdentityId(k.origin)}\0${roleIndexKey(k.role)}`
}

/**
 *  Structural equality for roles.
 * @param a - a value.
 * @param b - b value.
 * @returns boolean
 */
export function sameRole(a: Role, b: Role): boolean {
  return roleIndexKey(a) === roleIndexKey(b)
}

/**
 *  Canonical named role constructor.
 * @param name - name value.
 * @returns Role
 */
export function namedRole(name: string): Role {
  return normalizeRole({ type: 'named', name })
}

/**
 *  Canonical indexed role constructor.
 * @param base - base value.
 * @param index - index value.
 * @returns Role
 */
export function indexedRole(base: string, index: number): Role {
  return normalizeRole({ type: 'indexed', base, index })
}

/**
 *  Canonical instance-slot role constructor.
 * @param base - base value.
 * @param index - index value.
 * @returns Role
 */
export function instanceRole(base: Role, index: number): Role {
  return normalizeRole({ type: 'instance', base, index })
}

/**
 *  Canonical adjacent-faces role constructor.
 * @param faces - faces value.
 * @returns Role
 */
export function adjacentRole(faces: readonly Role[]): Role {
  return normalizeRole({ type: 'adjacent', faces })
}

/**
 *  Canonical boolean intersection role constructor.
 * @param faceA - faceA value.
 * @param faceB - faceB value.
 * @returns Role
 */
export function xsectRole(faceA: TopoKey, faceB: TopoKey): Role {
  return normalizeRole({ type: 'xsect', faces: [faceA, faceB] })
}

/**
 *  Canonical fillet/chamfer face role constructor.
 * @param parent - parent value.
 * @returns Role
 */
export function filletFaceRole(parent: TopoKey): Role {
  return normalizeRole({ type: 'fillet-face', parent })
}

/**
 *  Canonical fillet/chamfer boundary-rim role constructor.
 * @param parent - parent value.
 * @param side - side value.
 * @returns Role
 */
export function filletRimRole(parent: TopoKey, side: 'a' | 'b' | 'rim'): Role {
  return normalizeRole({ type: 'fillet-rim', parent, side })
}

/**
 *  Canonical incident-edge vertex role constructor.
 * @param edges - edges value.
 * @returns Role
 */
export function incidentRole(edges: readonly TopoKey[]): Role {
  return normalizeRole({ type: 'incident', edges })
}

/**
 *  Maps the origin of a nested topology key immutably.
 * @param key - key value.
 * @param mapOrigin - mapOrigin value.
 * @returns TopoKey
 */
export function mapTopoKeyOrigin(key: TopoKey, mapOrigin: (origin: FeatureOrigin) => FeatureOrigin): TopoKey {
  const k = normalizeTopoKey(key)
  return { kind: k.kind, origin: mapOrigin(k.origin), role: mapRoleOrigin(k.role, mapOrigin) }
}

/**
 *  Maps all origins in a Role tree immutably.
 * @param role - role value.
 * @param mapOrigin - mapOrigin value.
 * @returns Role
 */
export function mapRoleOrigin(role: Role, mapOrigin: (origin: FeatureOrigin) => FeatureOrigin): Role {
  const r = normalizeRole(role)
  switch (r.type) {
    case 'named':
      return { type: 'named', name: r.name }
    case 'indexed':
      return { type: 'indexed', base: r.base, index: r.index }
    case 'instance':
      return { type: 'instance', base: mapRoleOrigin(r.base, mapOrigin), index: r.index }
    case 'adjacent':
      return { type: 'adjacent', faces: r.faces.map((f) => mapRoleOrigin(f, mapOrigin)) }
    case 'xsect':
      return { type: 'xsect', faces: [mapTopoKeyOrigin(r.faces[0], mapOrigin), mapTopoKeyOrigin(r.faces[1], mapOrigin)] }
    case 'incident':
      return { type: 'incident', edges: r.edges.map((e) => mapTopoKeyOrigin(e, mapOrigin)) }
    case 'fillet-face':
      return { type: 'fillet-face', parent: mapTopoKeyOrigin(r.parent, mapOrigin) }
    case 'fillet-rim':
      return { type: 'fillet-rim', parent: mapTopoKeyOrigin(r.parent, mapOrigin), side: r.side }
  }
}

/**
 * Resolves an exported origin name to a runtime Shape with a canonical export name.
 * @param name - bare variable name at the export boundary.
 * @param resolveShape - caller-provided resolver.
 * @returns resolved Shape.
 */
export function resolveExportedOriginToShape(name: string, resolveShape: ExportedOriginResolver): Shape {
  const canonical = normalizeExportedOriginName(name)
  let shape: Shape | undefined
  try {
    shape = resolveShape(canonical)
  } catch {
    shape = undefined
  }
  const journal = shape === undefined ? undefined : getRuntimeState().slots.get(shape)?.topoJournal
  if (
    !isShape(shape) ||
    journal === undefined ||
    journal.noTracking === true ||
    shapeVariableNameOf(shape) !== canonical
  ) {
    failTopo(
      'E_TOPO_ORIGIN_UNRESOLVED',
      `cannot resolve exported origin ${JSON.stringify(canonical)} to a tracked Shape with canonical export name`,
      'pass the current script Shape variable resolver to importTopoKey',
    )
  }
  return shape
}

/**
 *  Encodes a role to its external JSON string, converting nested Shape origins
 *  to their canonical export variable names.
 * @param role - role value.
 * @param originToName - Shape → canonical export variable name converter.
 * @returns string
 */
export function encodeRole(role: Role, originToName: OriginToExportName): string {
  return JSON.stringify(normalizeRole(role), shapeOriginReplacer((origin) => originToName(origin)))
}

/**
 *  Decodes an external JSON role string, converting nested exported origin
 *  names back to Shape objects through `resolveShape`.
 * @param text - text value.
 * @param resolveShape - caller-provided resolver.
 * @returns Role
 */
export function decodeRole(text: string, resolveShape: ExportedOriginResolver): Role {
  if (typeof text !== 'string') failTopo('E_TOPO_ROLE_INVALID', 'encoded role must be a string')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    failTopo('E_TOPO_ROLE_INVALID', `invalid encoded role JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  const revive = (value: unknown, depth: number): unknown => {
    if (depth > MAX_ROLE_DEPTH) failTopo('E_TOPO_ROLE_INVALID', `Role nesting exceeds ${MAX_ROLE_DEPTH}`)
    if (Array.isArray(value)) return value.map((v) => revive(v, depth + 1))
    if (!isPlainRecord(value)) return value
    if (typeof value.kind === 'string' && 'origin' in value && 'role' in value) {
      if (typeof value.origin !== 'string') {
        failTopo('E_TOPO_ORIGIN_INVALID', `nested exported origin must be a variable name string (got ${JSON.stringify(value.origin)})`)
      }
      return {
        kind: value.kind,
        origin: resolveExportedOriginToShape(value.origin, resolveShape),
        role: revive(value.role, depth + 1),
      }
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = revive(v, depth + 1)
    return out
  }
  return normalizeRole(revive(parsed, 0) as Role)
}

/**
 *  Converts a runtime key to its external JSON form.
 * @param key - runtime TopoKey (origin is a Shape object).
 * @returns ExportedTopoKey
 */
export function exportTopoKey(key: TopoKey): ExportedTopoKey {
  const k = normalizeTopoKey(key)
  const originToName = (origin: FeatureOrigin): string => {
    const name = shapeVariableNameOf(origin)
    if (name === undefined) {
      failTopo('E_TOPO_ORIGIN_UNBOUND', 'Shape origin has no registered export variable name', 'bind the Shape to a script top-level variable before exporting')
    }
    return name
  }
  return { kind: k.kind, origin: originToName(k.origin), role: encodeRole(k.role, originToName) }
}

/**
 *  Converts an external key to runtime form by resolving its variable name to
 *  the actual Shape object. Runtime TopoKeys are rejected.
 * @param exported - external ExportedTopoKey.
 * @param resolveShape - caller-provided canonical name → Shape resolver.
 * @returns TopoKey
 */
export function importTopoKey(exported: ExportedTopoKey, resolveShape: ExportedOriginResolver): TopoKey {
  if (!isPlainRecord(exported)) failTopo('E_TOPO_ROLE_INVALID', 'exported TopoKey must be a plain object')
  if (typeof exported.role !== 'string') {
    if (isShape(exported.origin)) {
      failTopo('E_TOPO_ORIGIN_INVALID', 'runtime TopoKey does not need importTopoKey', 'pass runtime TopoKey directly to cad ops')
    }
    failTopo('E_TOPO_ROLE_INVALID', 'ExportedTopoKey.role must be a string')
  }
  const kind = exported.kind
  assertTopoKind(kind)
  const origin = resolveExportedOriginToShape(exported.origin, resolveShape)
  const role = decodeRole(exported.role as string, resolveShape)
  if (!roleAllowsKind(role, kind)) {
    failTopo('E_TOPO_ROLE_INVALID', `role type '${role.type}' is not allowed for kind '${kind}'`)
  }
  return normalizeTopoKey({ kind, origin, role }, kind)
}

/**
 *  Exposes the canonical allowed kind list for tests and validation.
 * @returns readonly TopoKeyKind[]
 */
export function topoKeyKinds(): readonly TopoKeyKind[] {
  return KINDS
}
