/**
 * Capability table for persistent topology roles (OCCT first).
 */
import type { Role, TopoKeyKind } from './types'
import { normalizeRole, roleIndexKey, assertTopoKind } from './role'

/** EngineId declaration. */
export type EngineId = 'occt' | 'smlib' | 'brepkit'

interface RoleRule {
  readonly types: readonly Role['type'][]
  readonly names?: ReadonlySet<string>
  readonly indexedBases?: ReadonlySet<string>
}

const BOX_FACE_NAMES = new Set(['top', 'bottom', 'front', 'back', 'left', 'right'])
const WEDGE_FACE_NAMES = new Set(['top', 'bottom', 'left', 'right', 'front', 'back'])
const SPHERE_FACE_NAMES = new Set(['surface'])
const PRIMITIVE_FACE_NAMES = new Set(['top', 'bottom', 'lateral', 'apex'])
const EXTRUDE_FACE_NAMES = new Set(['cap-top', 'cap-bottom'])
const EXTRUDE_EDGE_BASES = new Set(['prof-bottom', 'prof-top', 'side-edge'])
const EXTRUDE_VERTEX_BASES = new Set(['corner-bottom', 'corner-top'])
const REVOLVE_EDGE_BASES = new Set(['rev-rim-start', 'rev-rim-end'])
const REVOLVE_VERTEX_BASES = new Set(['rev-corner-start', 'rev-corner-end'])

const INHERITING_TYPES: readonly Role['type'][] = [
  'named',
  'indexed',
  'instance',
  'adjacent',
  'xsect',
  'incident',
  'fillet-face',
  'fillet-rim',
]

const RULES: Readonly<Record<string, Partial<Record<TopoKeyKind, RoleRule>>>> = {
  box: {
    face: { types: ['named'], names: BOX_FACE_NAMES },
    edge: { types: ['adjacent'] },
    vertex: { types: ['adjacent'] },
  },
  cylinder: {
    face: { types: ['named'], names: PRIMITIVE_FACE_NAMES },
    edge: { types: ['adjacent'] },
  },
  cone: {
    face: { types: ['named'], names: PRIMITIVE_FACE_NAMES },
    edge: { types: ['adjacent'] },
    vertex: { types: ['named'], names: new Set(['apex']) },
  },
  sphere: {
    face: { types: ['named'], names: SPHERE_FACE_NAMES },
    edge: { types: ['adjacent'] },
  },
  wedge: {
    face: { types: ['named'], names: WEDGE_FACE_NAMES },
    edge: { types: ['adjacent'] },
    vertex: { types: ['adjacent'] },
  },
  torus: {
    face: { types: ['named'], names: SPHERE_FACE_NAMES },
  },
  ellipsoid: {
    face: { types: ['named'], names: SPHERE_FACE_NAMES },
  },
  shell: {
    face: { types: INHERITING_TYPES },
    edge: { types: INHERITING_TYPES },
    vertex: { types: INHERITING_TYPES },
  },
  fai_drill: {
    face: { types: INHERITING_TYPES },
    edge: { types: INHERITING_TYPES },
    vertex: { types: INHERITING_TYPES },
  },
  extrude: {
    face: { types: ['named', 'indexed'], names: EXTRUDE_FACE_NAMES, indexedBases: new Set(['wall']) },
    edge: { types: ['indexed'], indexedBases: EXTRUDE_EDGE_BASES },
    vertex: { types: ['indexed'], indexedBases: EXTRUDE_VERTEX_BASES },
  },
  pad: {
    face: { types: ['named', 'indexed'], names: EXTRUDE_FACE_NAMES, indexedBases: new Set(['wall']) },
    edge: { types: ['indexed'], indexedBases: EXTRUDE_EDGE_BASES },
    vertex: { types: ['indexed'], indexedBases: EXTRUDE_VERTEX_BASES },
  },
  revolve: {
    face: { types: ['named', 'indexed'], indexedBases: new Set(['rev-face']) },
    edge: { types: ['indexed'], indexedBases: REVOLVE_EDGE_BASES },
    vertex: { types: ['indexed'], indexedBases: REVOLVE_VERTEX_BASES },
  },
  pattern: {
    face: { types: ['instance'] },
    edge: { types: ['instance'] },
    vertex: { types: ['instance'] },
  },
}

const INHERIT_OPS = new Set([
  'translate', 'rotate', 'scale', 'alignTo', 'locate', 'place',
  'copy', 'clone', 'mirror',
])

const BOOLEAN_OPS = new Set(['union', 'subtract', 'intersect', 'fuse', 'cut', 'common'])
const DRESSUP_OPS = new Set(['fillet', 'chamfer'])

function matchRule(rule: RoleRule | undefined, role: Role): boolean {
  if (!rule || !rule.types.includes(role.type)) return false
  if (role.type === 'named' && rule.names && !rule.names.has(role.name)) return false
  if (role.type === 'indexed' && rule.indexedBases && !rule.indexedBases.has(role.base)) return false
  return true
}

/**
 * Reports whether an op supports persisting a concrete role on an engine.
 * @param opKind - op name (e.g. box, extrude, union).
 * @param kind - target sub-shape kind.
 * @param role - structured role to check.
 * @param engineId - BREP engine id.
 * @returns boolean
 */
export function hasRoleSupport(
  opKind: string,
  kind: TopoKeyKind,
  role: Role,
  engineId: EngineId,
): boolean {
  assertTopoKind(kind)
  const normalized = normalizeRole(role, kind)
  if (engineId !== 'occt') return false
  const direct = RULES[opKind]?.[kind]
  if (matchRule(direct, normalized)) return true
  if (INHERIT_OPS.has(opKind)) return INHERITING_TYPES.includes(normalized.type)
  if (BOOLEAN_OPS.has(opKind)) {
    if (kind === 'edge' && normalized.type === 'xsect') return true
    if (kind === 'vertex' && normalized.type === 'incident') return true
    return INHERITING_TYPES.includes(normalized.type)
  }
  if (DRESSUP_OPS.has(opKind)) {
    if (kind === 'face' && normalized.type === 'fillet-face') return true
    if (kind === 'edge' && normalized.type === 'fillet-rim') return true
    return INHERITING_TYPES.includes(normalized.type)
  }
  return false
}

/**
 *  Returns the stable role key for diagnostics and tests.
 * @param role - role value.
 * @returns string
 */
export function supportedRoleKey(role: Role): string {
  return roleIndexKey(role)
}