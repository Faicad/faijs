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
import type { Shape } from '../../shape/types'
import { isShape } from '../../shape'
import type { Role, TopoKey, TopoKeyKind } from '../journal/types'
import { adjacentRole, indexedRole, namedRole, normalizeTopoKey, roleAllowsKind } from '../journal/role'
import { isValidVariableName } from '../journal/origin-validation'

const LEGACY_STMT_ORIGIN_RE = /^s(\d+)$/
const LEGACY_NAMED_ROLE_WHITELIST: ReadonlySet<string> = new Set([
  'top', 'bottom', 'left', 'right', 'front', 'back', 'lateral', 'side', 'start', 'end', 'outer', 'inner',
])
const LEGACY_INDEXED_WALL_RE = /^wall:(0|[1-9]\d*)$/

/** Internal strict whitelist conversion for offline migration only. */
function legacyRoleToRole(text: string): Role | undefined {
  if (LEGACY_NAMED_ROLE_WHITELIST.has(text)) return namedRole(text)
  const m = LEGACY_INDEXED_WALL_RE.exec(text)
  if (m !== null) return indexedRole('wall', Number(m[1]))
  return undefined
}

/**
 * Options for the offline legacy-reference migration helper.
 */
export interface MigrateLegacyRefsOptions {
  /** Maps legacy variable/PartName origins (`'part0'`) to their current runtime Shape objects. */
  readonly partNameToOrigin?: ReadonlyMap<string, Shape>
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

function isOpCall(node: unknown): boolean {
  if (node === null || typeof node !== 'object') return false
  let rec = node as { type?: unknown; callee?: unknown; argument?: unknown; expression?: unknown }
  if (rec.type === 'AwaitExpression' || rec.type === 'ChainExpression') rec = rec.argument as typeof rec
  if (rec?.type !== 'CallExpression') return false
  let callee = rec.callee as { type?: unknown; object?: unknown; property?: unknown; expression?: unknown } | undefined
  if (callee?.type === 'ChainExpression') callee = callee.expression as typeof callee
  if (callee?.type === 'MemberExpression') return true
  return callee?.type === 'Identifier'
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
  const body = (program as { body?: AstNodeLike[] }).body ?? []
  // Physical line must contain exactly one top-level statement starting on that line.
  const onLine = body.filter((stmt) => stmt.loc?.start?.line === lineNo)
  if (onLine.length !== 1) return undefined
  const stmt = onLine[0]!
  if (stmt.type === 'VariableDeclaration') {
    const decls = (stmt.declarations ?? []) as Array<{ id?: { type?: unknown; name?: unknown }; init?: unknown }>
    if (decls.length !== 1) return undefined
    const only = decls[0]
    if (only?.id?.type === 'Identifier' && typeof only.id.name === 'string' && isOpCall(only.init)) {
      return only.id.name
    }
    return undefined
  }
  if (stmt.type === 'ExpressionStatement') {
    const expr = stmt.expression as {
      type?: unknown
      operator?: unknown
      left?: { type?: unknown; name?: unknown }
      right?: unknown
    } | undefined
    if (expr?.type === 'AssignmentExpression' && expr.operator === '=' && expr.left?.type === 'Identifier' && typeof expr.left.name === 'string' && isOpCall(expr.right)) {
      return expr.left.name
    }
  }
  return undefined
}

function resolveLegacyOrigin(
  origin: string,
  sourceAtCapture: string | undefined,
  options: MigrateLegacyRefsOptions,
): Shape | undefined {
  const stmt = LEGACY_STMT_ORIGIN_RE.exec(origin)
  if (stmt !== null) {
    if (typeof sourceAtCapture !== 'string' || sourceAtCapture.length === 0) return undefined
    const lineNo = Number(stmt[1])
    const name = boundNameAtLine(sourceAtCapture, lineNo)
    if (name === undefined || !isValidVariableName(name)) return undefined
    const shape = options.partNameToOrigin?.get(name)
    return isShape(shape) ? shape : undefined
  }
  const mappedByPart = options.partNameToOrigin?.get(origin)
  return isShape(mappedByPart) ? mappedByPart : undefined
}

/**
 * Offline migration utility only; never call in runtime resolution.
 * `resolveTopoKey` and `resolveTopoRef` never call this function.
 *
 * Legacy `sN` origins are resolved to their current Shape via `partNameToOrigin` only when `sourceAtCapture`
 * (the original script source captured at the time the legacy reference was
 * produced) parses cleanly and the physical line `N` is a single left-hand
 * binding statement (`let/const/var x = ...` or `x = <op>`). Missing or edited
 * sources, out-of-range lines, anonymous statements, ambiguous roles and
 * unmapped PartName origins are returned in `unmigrated`. Resulting runtime keys
 * always carry Shape origins resolved at the import boundary; unmigratable refs
 * are never assigned string origins.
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
    const rec = ref as { kind?: unknown; origin?: unknown; role?: unknown; faces?: unknown }
    if (rec.kind !== 'face' && rec.kind !== 'edge' && rec.kind !== 'vertex') {
      unmigrated.push(i)
      continue
    }
    const kind: TopoKeyKind = rec.kind
    if (kind !== 'face' && rec.origin === undefined && Array.isArray(rec.faces)) {
      // Edge/vertex legacy refs with adjacent-face qualifiers are only migratable via explicit maps.
      if (options.partNameToOrigin === undefined || options.roleMap === undefined) {
        unmigrated.push(i)
        continue
      }
      const quals = rec.faces as Array<{ origin?: unknown; role?: unknown }>
      if (quals.length === 0) { unmigrated.push(i); continue }
      const roles: Role[] = []
      let firstOrigin: Shape | undefined
      let ok = true
      for (const q of quals) {
        if (q === null || typeof q !== 'object' || typeof q.origin !== 'string' || typeof q.role !== 'string') { ok = false; break }
        const mappedOrigin = options.partNameToOrigin.get(q.origin)
        if (!isShape(mappedOrigin)) { ok = false; break }
        const mappedRole = options.roleMap.get(q.role)
        if (mappedRole === undefined) { ok = false; break }
        if (firstOrigin === undefined) firstOrigin = mappedOrigin
        roles.push(mappedRole)
      }
      if (!ok || firstOrigin === undefined) { unmigrated.push(i); continue }
      const role = adjacentRole(roles)
      if (!roleAllowsKind(role, kind)) { unmigrated.push(i); continue }
      try {
        migrated.push(normalizeTopoKey({ kind, origin: firstOrigin, role }, kind))
      } catch {
        unmigrated.push(i)
      }
      continue
    }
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
      role = options.roleMap?.get(JSON.stringify(rec.role)) ?? (rec.role as Role)
    }
    if (role === undefined) {
      unmigrated.push(i)
      continue
    }
    const candidate = { kind, origin, role }
    try {
      if (!roleAllowsKind(role, kind)) { unmigrated.push(i); continue }
      migrated.push(normalizeTopoKey(candidate, kind))
    } catch {
      unmigrated.push(i)
    }
  }
  return { migrated, unmigrated }
}
