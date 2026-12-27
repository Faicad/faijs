/**
 * Capability table for persistent topology roles (OCCT first).
 *
 * R2.1: `hasRoleSupport` is the single runtime gate. Every rule is scoped by
 * `(opKind, engineId, kind)` and restricts `role.type`, `named.name`,
 * `indexed.base` and nested `Role` trees. No wildcard / bare-kind base is ever
 * allowed. Unsupported combinations return false rather than guessing roles.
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
const CYLINDER_FACE_NAMES = new Set(['top', 'bottom', 'lateral'])
const CONE_FACE_NAMES = new Set(['bottom', 'lateral'])
const WEDGE_FACE_NAMES = new Set(['top', 'bottom', 'left', 'right', 'front', 'back'])
const SURFACE_FACE_NAMES = new Set(['surface'])
const EXTRUDE_FACE_NAMES = new Set(['cap-top', 'cap-bottom'])
const EXTRUDE_FACE_BASES = new Set(['wall'])
const EXTRUDE_EDGE_BASES = new Set(['prof-bottom', 'prof-top', 'side-edge'])
const EXTRUDE_VERTEX_BASES = new Set(['corner-bottom', 'corner-top'])
const REVOLVE_FACE_NAMES = new Set(['bottom', 'top'])
const REVOLVE_FACE_BASES = new Set(['rev-face'])
const REVOLVE_EDGE_BASES = new Set(['rev-rim-start', 'rev-rim-end'])
const REVOLVE_VERTEX_BASES = new Set(['rev-corner-start', 'rev-corner-end'])

/** Union of all declared construct vocabularies, used for roles inherited from inputs. */
const INHERITED_FACE_NAMES = new Set([
  ...BOX_FACE_NAMES,
  ...CYLINDER_FACE_NAMES,
  ...SURFACE_FACE_NAMES,
  ...EXTRUDE_FACE_NAMES,
])
const INHERITED_EDGE_NAMES = new Set<string>()
const INHERITED_VERTEX_NAMES = new Set(['apex'])
const INHERITED_FACE_BASES = new Set([...EXTRUDE_FACE_BASES, ...REVOLVE_FACE_BASES])
const INHERITED_EDGE_BASES = new Set([...EXTRUDE_EDGE_BASES, ...REVOLVE_EDGE_BASES])
const INHERITED_VERTEX_BASES = new Set([...EXTRUDE_VERTEX_BASES, ...REVOLVE_VERTEX_BASES])

/** Bare kind names are never legal `indexed.base` — they denote fabricated ordinal roles. */
const BARE_KIND_BASES = new Set(['face', 'edge', 'vertex'])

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

const INHERIT_RULE: Readonly<Record<TopoKeyKind, RoleRule>> = {
  face: { types: INHERITING_TYPES, names: INHERITED_FACE_NAMES, indexedBases: INHERITED_FACE_BASES },
  edge: { types: INHERITING_TYPES, names: INHERITED_EDGE_NAMES, indexedBases: INHERITED_EDGE_BASES },
  vertex: { types: INHERITING_TYPES, names: INHERITED_VERTEX_NAMES, indexedBases: INHERITED_VERTEX_BASES },
}

const RULES: Readonly<Record<string, Partial<Record<TopoKeyKind, RoleRule>>>> = {
  box: {
    face: { types: ['named'], names: BOX_FACE_NAMES },
    edge: { types: ['adjacent'] },
    vertex: { types: ['adjacent'] },
  },
  cylinder: {
    face: { types: ['named'], names: CYLINDER_FACE_NAMES },
    edge: { types: ['adjacent'] },
  },
  cone: {
    face: { types: ['named'], names: CONE_FACE_NAMES },
    edge: { types: ['adjacent'] },
    vertex: { types: ['named'], names: new Set(['apex']) },
  },
  sphere: {
    face: { types: ['named'], names: SURFACE_FACE_NAMES },
  },
  wedge: {
    face: { types: ['named'], names: WEDGE_FACE_NAMES },
    edge: { types: ['adjacent'] },
    vertex: { types: ['adjacent'] },
  },
  torus: {
    face: { types: ['named'], names: SURFACE_FACE_NAMES },
  },
  ellipsoid: {
    face: { types: ['named'], names: SURFACE_FACE_NAMES },
  },
  // R3.6: shell / fai_drill propagate face + edge channels through OCCT
  // `*Indexed` history (`decodeDirectEditHistory`).
  shell: { face: INHERIT_RULE.face, edge: INHERIT_RULE.edge },
  fai_drill: { face: INHERIT_RULE.face, edge: INHERIT_RULE.edge },
  extrude: {
    face: { types: ['named', 'indexed'], names: EXTRUDE_FACE_NAMES, indexedBases: EXTRUDE_FACE_BASES },
    edge: { types: ['indexed'], indexedBases: EXTRUDE_EDGE_BASES },
    vertex: { types: ['indexed'], indexedBases: EXTRUDE_VERTEX_BASES },
  },
  pad: {
    face: { types: ['named', 'indexed'], names: EXTRUDE_FACE_NAMES, indexedBases: EXTRUDE_FACE_BASES },
    edge: { types: ['indexed'], indexedBases: EXTRUDE_EDGE_BASES },
    vertex: { types: ['indexed'], indexedBases: EXTRUDE_VERTEX_BASES },
  },
  revolve: {
    face: { types: ['named', 'indexed'], names: REVOLVE_FACE_NAMES, indexedBases: REVOLVE_FACE_BASES },
    edge: { types: ['indexed'], indexedBases: REVOLVE_EDGE_BASES },
    vertex: { types: ['indexed'], indexedBases: REVOLVE_VERTEX_BASES },
  },
  // R3.3: pattern ops map definition slots k -> `instance(baseRole, k)`.
  linearPattern: { face: { types: ['instance'] }, edge: { types: ['instance'] }, vertex: { types: ['instance'] } },
  circularPattern: { face: { types: ['instance'] }, edge: { types: ['instance'] }, vertex: { types: ['instance'] } },
  gridPattern: { face: { types: ['instance'] }, edge: { types: ['instance'] }, vertex: { types: ['instance'] } },
  rectangularPattern: { face: { types: ['instance'] }, edge: { types: ['instance'] }, vertex: { types: ['instance'] } },
  mirrorJoin: { face: { types: ['instance'] }, edge: { types: ['instance'] }, vertex: { types: ['instance'] } },
}

/** Inheriting transform ops (uniform `scale` only; non-uniform enforced at runtime). */
const INHERIT_OPS = new Set([
  'translate', 'rotate', 'scale', 'alignTo', 'locate', 'place',
  'copy', 'clone', 'mirror',
])

/** Boolean ops including `cad.boolean`'s `lastOp.op = 'boolean'`. */
const BOOLEAN_OPS = new Set([
  'union', 'subtract', 'intersect', 'boolean',
  'fuse', 'cut', 'common',
])

const DRESSUP_OPS = new Set(['fillet', 'chamfer'])

/** Ops without any authoritative identity channel must never declare support. */
const UNSUPPORTED_OPS = new Set([
  'applyMatrix', 'generalTransform', 'pocket', 'boss', 'splitByPlane',
  'loft', 'sweep', 'unifySameDomain', 'heal', 'simplify',
])

function matchRule(rule: RoleRule | undefined, role: Role, depth: number): boolean {
  if (!rule || !rule.types.includes(role.type)) return false
  if (role.type === 'named' && rule.names && !rule.names.has(role.name)) return false
  if (role.type === 'indexed') {
    if (BARE_KIND_BASES.has(role.base)) return false
    if (rule.indexedBases && !rule.indexedBases.has(role.base)) return false
  }
  if (depth > 8) return false
  // Recursively validate embedded Role / TopoKey trees, including inherited roles.
  switch (role.type) {
    case 'instance':
      return matchInheritedRole(role.base, 'face', depth + 1) ||
        matchInheritedRole(role.base, 'edge', depth + 1) ||
        matchInheritedRole(role.base, 'vertex', depth + 1)
    case 'adjacent':
      return role.faces.every((f) => matchInheritedRole(f, 'face', depth + 1))
    case 'xsect':
      return role.faces.every((k) => k.kind === 'face' && matchInheritedRole(k.role, 'face', depth + 1))
    case 'incident':
      return role.edges.every((k) => k.kind === 'edge' && matchInheritedRole(k.role, 'edge', depth + 1))
    case 'fillet-face':
    case 'fillet-rim':
      return role.parent.kind === 'edge' && matchInheritedRole(role.parent.role, 'edge', depth + 1)
    default:
      return true
  }
}

function matchInheritedRole(role: Role, kind: TopoKeyKind, depth: number): boolean {
  return matchRule(INHERIT_RULE[kind], role, depth)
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
  // brepkit always false; smlib default false (set-diff history is not authoritative).
  if (engineId !== 'occt') return false
  if (UNSUPPORTED_OPS.has(opKind)) return false
  const direct = RULES[opKind]?.[kind]
  if (matchRule(direct, normalized, 0)) return true
  if (INHERIT_OPS.has(opKind)) return matchRule(INHERIT_RULE[kind], normalized, 0)
  if (BOOLEAN_OPS.has(opKind)) return matchRule(INHERIT_RULE[kind], normalized, 0)
  if (DRESSUP_OPS.has(opKind)) return matchRule(INHERIT_RULE[kind], normalized, 0)
  return false
}

/**
 * Reports whether an op declares any supportable role family for one kind on
 * an engine. Used as the operator-level gate before per-role checks.
 * @param opKind - op name.
 * @param kind - target sub-shape kind.
 * @param engineId - BREP engine id.
 * @returns boolean
 */
export function hasRoleSupportForKind(
  opKind: string,
  kind: TopoKeyKind,
  engineId: EngineId,
): boolean {
  if (engineId !== 'occt') return false
  if (UNSUPPORTED_OPS.has(opKind)) return false
  const direct = RULES[opKind]?.[kind]
  if (direct && direct.types.length > 0) return true
  if (INHERIT_OPS.has(opKind)) return true
  if (BOOLEAN_OPS.has(opKind)) return true
  if (DRESSUP_OPS.has(opKind)) return kind === 'face' || kind === 'edge'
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
