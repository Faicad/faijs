/**
 * migrate.ts — TopoRef V1→V2 迁移器（计划 §2.3，Phase 1.11）
 *
 * Phase 1.6/1.7 换型后，存量 `.faijs` / 3d_editor 场景里的 TopoRef 字面量仍是旧形态：
 * - `role` 带 op 前缀（`'box:top'` / `'cylinder:lateral'` / `'extrude:face_3'`）
 * - `origin` 是 PartName / 资产名（`'part0'` / `'MyAsset.step'`），非 StmtId
 *
 * 本迁移器是**纯函数**，只处理能纯函数判定的部分：
 * - **role**：删 op 前缀（`'box:top'` → `'top'`）。用 `parseRoleName` 判定——
 *   解析成功即为新形态（`'top'` / `'wall:3'` / `'gen:fillet:0'` / `'hole:1/wall:2'`），
 *   保留；解析失败即为旧形态，按 `/^[a-zA-Z_]+:/` 删前缀。`wall:`/`hole:`/`gen:`/
 *   `replica[`/`splinter(`/`imported:` 等合法新前缀不会被误删（parseRoleName 已认）。
 * - **origin**：**保留原值**。旧 origin（PartName / 资产名）→ 新 origin（StmtId）的映射
 *   需要场景上下文（part0 是哪条语句的输出），纯函数无从得知 ⇒ 由 3d_editor 载入场景时
 *   用自己的 `partToStmt` 映射完成。本函数只保证 role 迁移 + 幂等。
 *
 * **幂等**：`migrateRole` 二次不动——第一次删前缀后 `parseRoleName` 成功，第二次保留。
 *
 * **旧位置名**（`'extrude:face_3'`）删前缀得 `'face_3'`——这不是合法 RoleName，
 * 解析时会 `E_TOPO_NOT_FOUND`。这是**正确行为**（那些名字本就违反 R3、抗重放能力为零），
 * 迁移器**报告而非伪造**（§2.3 警告：迁移器只处理数据，不处理行为）。
 *
 * 结构守卫：输入需有合法 `kind` 字段，否则抛错——绝不静默透传残缺引用。
 */

import { parse as acornParse } from 'acorn'
import { parseRoleName } from './role-name'
import type {
  DerivedFaceTopoRef,
  EdgeTopoRef,
  FaceTopoRef,
  RoleQualifier,
  TopoRef,
  VertexTopoRef,
} from './types'
import type { Role, TopoKey, TopoKeyKind } from '../journal/types'
import { indexedRole, namedRole, normalizeTopoKey } from '../journal/role'
import { isRuntimeOrigin, isValidVariableName } from '../journal/origin-validation'

/** 旧形态 op 前缀：`box:` / `cylinder:` / `extrude:` 等（字母/下划线 + 冒号）。 */
const LEGACY_OP_PREFIX = /^[a-zA-Z_]+:/

/**
 * 迁移单个 role 串：新形态保留，旧形态删 op 前缀。
 *
 * @param role - the role string to migrate (may be legacy `'box:top'` or new `'top'`/`'wall:3'`).
 * @returns the migrated role string (new shape, idempotent).
 */
export function migrateRole(role: string): string {
  if (parseRoleName(role) !== null) return role
  const m = role.match(LEGACY_OP_PREFIX)
  if (m) return role.slice(m[0].length)
  return role
}

/** 迁移 RoleQualifier：role 迁移，origin 保留（纯函数不映射，见文件头注）。 */
function migrateQualifier(q: RoleQualifier): RoleQualifier {
  return { origin: q.origin, role: migrateRole(q.role) }
}

/**
 * 迁移 TopoRef V1→V2（纯函数、幂等）。
 *
 * @param input - 任意值（结构守卫失败抛错）。
 * @returns 迁移后的 TopoRef（role 已删 op 前缀；origin 保留原值待 3d_editor 映射）。
 * @throws {Error} 当 `input` 不是合法 TopoRef 结构时。
 */
export function migrateTopoRef(input: unknown): TopoRef {
  if (typeof input !== 'object' || input === null) {
    throw new Error('migrateTopoRef: input is not an object')
  }
  const ref = input as { kind?: unknown }
  switch (ref.kind) {
    case 'face': {
      const f = input as FaceTopoRef
      return { kind: 'face', origin: f.origin, role: migrateRole(f.role), hint: f.hint }
    }
    case 'edge': {
      const e = input as EdgeTopoRef
      return {
        kind: 'edge',
        faces: [migrateQualifier(e.faces[0]), migrateQualifier(e.faces[1])],
        hint: e.hint,
      }
    }
    case 'vertex': {
      const v = input as VertexTopoRef
      return { kind: 'vertex', faces: v.faces.map(migrateQualifier), hint: v.hint }
    }
    case 'derived-face': {
      const d = input as DerivedFaceTopoRef
      return {
        kind: 'derived-face',
        op: d.op,
        between: [migrateQualifier(d.between[0]), migrateQualifier(d.between[1])],
        hint: d.hint,
      }
    }
    default:
      throw new Error(`migrateTopoRef: unknown kind ${String(ref.kind)}`)
  }
}

const LEGACY_NAMED_ROLE_RE = /^[A-Za-z][A-Za-z0-9_]*$/
const LEGACY_INDEXED_ROLE_RE = /^([A-Za-z][A-Za-z0-9_]*):(\d+)$/
const LEGACY_STMT_ORIGIN_RE = /^s(\d+)$/

/**
 * Converts an unambiguous legacy role string into a structured runtime `Role`.
 *
 * Only two legacy spellings are converted: a plain identifier (`'top'`) becomes
 * `namedRole('top')`, and `'<base>:<non-negative integer>'` (`'wall:3'`) becomes
 * `indexedRole('wall', 3)`. Anything else (for example `'box:top'`, `'replica[2]'`,
 * `'face_3'` or hint-guessed shapes) returns `undefined` so the caller can record
 * the reference as unmigrated instead of guessing.
 *
 * @param text - legacy role string.
 * @returns the structured role, or undefined when the string is ambiguous.
 */
export function legacyRoleToRole(text: string): Role | undefined {
  if (LEGACY_NAMED_ROLE_RE.test(text)) return namedRole(text)
  const indexed = LEGACY_INDEXED_ROLE_RE.exec(text)
  if (indexed !== null) {
    const base = indexed[1]
    const index = Number(indexed[2])
    if (base !== undefined && Number.isSafeInteger(index) && index >= 0) return indexedRole(base, index)
  }
  return undefined
}

/**
 * Options for the offline legacy-reference migration helper.
 */
export interface MigrateLegacyRefsOptions {
  /** Maps legacy PartName origins (`'part0'`) to runtime origins (`'var:part0'` or an explicit originKey). */
  readonly partNameToOrigin?: ReadonlyMap<string, string>
  /** Maps legacy role strings to structured roles before the built-in unambiguous conversion. */
  readonly roleMap?: ReadonlyMap<string, Role>
}

/**
 * Result of `migrateLegacyRefs`.
 */
export interface MigrateLegacyRefsResult {
  /** Successfully converted runtime topology keys, in input order. */
  readonly migrated: TopoKey[]
  /** Input indices of references that could not be converted without guessing. */
  readonly unmigrated: number[]
}

interface AstNodeLike {
  readonly type?: unknown
  readonly loc?: { readonly start?: { readonly line?: unknown } }
  readonly start?: unknown
  readonly end?: unknown
  readonly [key: string]: unknown
}

function collectNodesAtLine(node: unknown, line: number, out: AstNodeLike[]): void {
  if (node === null || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collectNodesAtLine(item, line, out)
    return
  }
  const rec = node as AstNodeLike
  if (typeof rec.type === 'string') {
    const startLine = rec.loc?.start?.line
    if (startLine === line) out.push(rec)
  }
  for (const [key, value] of Object.entries(rec)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue
    if (value !== null && typeof value === 'object') collectNodesAtLine(value, line, out)
  }
}

function boundNameAtLine(sourceAtCapture: string, lineNo: number): string | undefined {
  if (lineNo < 1) return undefined
  let program: unknown
  try {
    program = acornParse(sourceAtCapture, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
    })
  } catch {
    return undefined
  }
  const nodes: AstNodeLike[] = []
  collectNodesAtLine(program, lineNo, nodes)
  for (const node of nodes) {
    if (node.type === 'VariableDeclaration' && Array.isArray(node.declarations)) {
      const decls = node.declarations as Array<{ id?: { type?: unknown; name?: unknown }; init?: unknown }>
      if (decls.length === 1) {
        const only = decls[0]
        if (only?.init !== null && only?.init !== undefined && only.id?.type === 'Identifier' && typeof only.id.name === 'string') {
          return only.id.name
        }
      }
    }
    if (node.type === 'ExpressionStatement') {
      const expr = node.expression as { type?: unknown; operator?: unknown; left?: { type?: unknown; name?: unknown } } | undefined
      if (expr?.type === 'AssignmentExpression' && expr.operator === '=' && expr.left?.type === 'Identifier' && typeof expr.left.name === 'string') {
        return expr.left.name
      }
    }
  }
  return undefined
}

function resolveLegacyOrigin(
  origin: string,
  sourceAtCapture: string | undefined,
  options: MigrateLegacyRefsOptions,
): string | undefined {
  const stmt = LEGACY_STMT_ORIGIN_RE.exec(origin)
  if (stmt !== null) {
    if (typeof sourceAtCapture !== 'string' || sourceAtCapture.length === 0) return undefined
    const lineNo = Number(stmt[1])
    const name = boundNameAtLine(sourceAtCapture, lineNo)
    if (name === undefined || !isValidVariableName(name)) return undefined
    return `var:${name}`
  }
  const mappedByPart = options.partNameToOrigin?.get(origin)
  if (mappedByPart !== undefined) return isRuntimeOrigin(mappedByPart) ? mappedByPart : undefined
  if (origin.startsWith('stmt:')) return undefined
  return isRuntimeOrigin(origin) ? origin : undefined
}

/**
 * Offline migration helper for legacy topology references. Not used by runtime
 * resolution: `resolveTopoKey` and `resolveTopoRef` never call this function.
 *
 * Legacy `sN` origins are rewritten to `var:<name>` only when `sourceAtCapture`
 * (the original script source captured at the time the legacy reference was
 * produced) parses cleanly and the physical line `N` is a single left-hand
 * binding statement (`let/const/var x = ...` or `x = <op>`). Missing or edited
 * sources, out-of-range lines, anonymous statements, ambiguous roles and
 * unmapped PartName origins are returned in `unmigrated`.
 *
 * @param refs - legacy references to convert.
 * @param sourceAtCapture - original script source captured alongside the legacy refs, if any.
 * @param options - explicit PartName/origin and role mappings.
 * @returns converted runtime keys and the indices that stayed unmigrated.
 */
export function migrateLegacyRefs(
  refs: readonly unknown[],
  sourceAtCapture: string | undefined,
  options: MigrateLegacyRefsOptions = {},
): MigrateLegacyRefsResult {
  const migrated: TopoKey[] = []
  const unmigrated: number[] = []
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i]
    if (ref === null || typeof ref !== 'object' || Array.isArray(ref)) {
      unmigrated.push(i)
      continue
    }
    const rec = ref as { kind?: unknown; origin?: unknown; role?: unknown }
    if (rec.kind !== 'face' && rec.kind !== 'edge' && rec.kind !== 'vertex') {
      unmigrated.push(i)
      continue
    }
    const kind: TopoKeyKind = rec.kind
    if (typeof rec.origin !== 'string') {
      unmigrated.push(i)
      continue
    }
    const origin = resolveLegacyOrigin(rec.origin, sourceAtCapture, options)
    if (origin === undefined) {
      unmigrated.push(i)
      continue
    }
    let role: Role | undefined
    if (typeof rec.role === 'string') {
      role = options.roleMap?.get(rec.role) ?? legacyRoleToRole(rec.role)
    } else if (rec.role !== null && typeof rec.role === 'object') {
      role = rec.role as Role
    }
    if (role === undefined) {
      unmigrated.push(i)
      continue
    }
    try {
      migrated.push(normalizeTopoKey({ kind, origin, role }, kind))
    } catch {
      unmigrated.push(i)
    }
  }
  return { migrated, unmigrated }
}