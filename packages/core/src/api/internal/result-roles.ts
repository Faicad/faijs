/**
 * result-roles — 生成型 brep-op 的结果角色表补齐（P2-3）。
 *
 * 背景：compat 投影（`api/generated/*.ts`）里的 brep-op 直接返回裸 BREP 句柄/Result，
 * 经 `defineOp.wrapBrepOne` → `fromHandle` 包成 Shape 时不带 roleTable，结果实体的
 * 每个面在 naming 行上都是 `origin=null / role=null`（面/边引用 `faceRef` 不可用）。
 * 这些 op 都在 arg-spec 里声明了自己的 `naming` 血统，本模块按该声明把角色表补上：
 *
 * - `construct`：链根语义命名器（`assignRoles`，torus/ellipsoid/makeBaseBox 等）；
 *   无语义命名器的构造 op → 每个面 `gen:<op>:<i>`（`constructRoleTable`）。
 * - `kernel`：按输入 role 表对账（`stampRoleTableByGeom`）——幸存面继承原语义 role，
 *   新造面挂 `gen:<op>:<i>`。
 * - `identity`：输入面序 1:1 保持（clone / applyMatrix / locate），沿
 *   `identityHashEvolution` 推进整张表（面数不等则安全降级到 `gen:<op>:<i>`）。
 *
 * 只在结果 Shape 还没有 roleTable 时兜底（已有表的实现原样通过，绝不覆盖）；
 * 非 Shape / 非句柄结果（数组、纯数据）原样返回。
 *
 * @see api/generated/*.ts（生成器在 `scripts/gen-l3-surface.ts`，按 naming.kind 包本模块）
 * @see brep/face-evolution.ts（`stampRoleTableByGeom` / `constructRoleTable`）
 */

import type { Shape } from '../../shape/types'
import type { BrepHandle } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { HashEvolution } from '../../topology/evolution-types'
import { brepOf, fromBrep, inputRoleTable, isShape } from '../../shape'
import { solidToShape } from '../../brep/brep-ops'
import { getBrepApi } from '../../brep/handle-bridge'
import { getCurrentStmt } from '../../runtime-state'
import { asStmtId, type StmtId } from '../../identity'
import { runtimeLineage } from '../../topology/naming/lineage'
import type { RoleTable, RoleValue } from '../../topology/naming/types'
import { geomKeysOf, hashesOf, makeRoleValue } from '../../topology/naming/types'
import { assignRoles, propagateAllOrigins } from '../../topology/naming/roles'
import { buildPrimitiveBirthJournal } from './topo-tracking'
import { resolveOpOrigin } from '../../topology/journal/origin-context'
import { createNoTrackingJournal } from '../../topology/journal/overlay-journal'
import { journalOfShape, setJournalOfShape } from '../../topology/journal/shape-journal'
import {
  constructRoleTable,
  getFaceHashes,
  identityHashEvolution,
  stampRoleTableByGeom,
} from '../../brep/face-evolution'

/** 结果角色表的补齐方式（与 arg-spec 的 naming.kind 一一对应）。 */
export type ResultRoleMode = 'identity' | 'reconcile' | 'construct'

/** 收集一次 op 调用里所有几何输入（含嵌套数组/对象里的 Shape）。 */
function collectShapes(args: readonly unknown[], out: Shape[]): void {
  for (const a of args) {
    if (isShape(a)) out.push(a)
    else if (Array.isArray(a)) collectShapes(a, out)
  }
}

/** 把多张输入 role 表并成一张（同 origin+role 取并集）。 */
function mergeInputTables(tables: readonly RoleTable[]): RoleTable | undefined {
  if (tables.length === 0) return undefined
  if (tables.length === 1) return tables[0]
  const merged = new Map<StmtId, Map<string, RoleValue>>()
  for (const table of tables) {
    for (const [origin, roles] of table) {
      const sub = merged.get(origin) ?? new Map<string, RoleValue>()
      for (const [role, value] of roles) {
        const prev = sub.get(role)
        sub.set(
          role,
          prev
            ? makeRoleValue(
                [...new Set([...hashesOf(prev), ...hashesOf(value)])],
                [...new Set([...geomKeysOf(prev), ...geomKeysOf(value)])],
              )
            : makeRoleValue(hashesOf(value), geomKeysOf(value)),
        )
      }
      merged.set(origin, sub)
    }
  }
  const out = new Map<StmtId, ReadonlyMap<string, RoleValue>>()
  for (const [origin, roles] of merged) out.set(origin, roles)
  return out
}

/**
 * 按 op 的 naming 血统给结果实体合成 role 表；无可用输入或结果无面时返回 undefined。
 *
 * @param op - the op name (`gen:<op>:<i>` prefix).
 * @param mode - the synthesis mode derived from the op's provenance kind.
 * @param args - the raw op arguments (geometry inputs are collected from them).
 * @param resultSolid - the result BREP solid handle.
 * @param outOrigin - the owning statement id (new-face origin).
 * @returns the synthesized role table, or undefined when nothing can be named.
 */
function synthesizeRoleTable(
  op: string,
  mode: ResultRoleMode,
  args: readonly unknown[],
  resultSolid: BrepHandle,
  outOrigin: string,
): RoleTable | undefined {
  const kernel = getBrepApi()
  const prefix = `gen:${op}`
  const shapes: Shape[] = []
  collectShapes(args, shapes)
  const inputs: Array<{ solid: BrepHandle; table: RoleTable }> = []
  for (const s of shapes) {
    const solid = brepOf(s) as BrepHandle | undefined
    const table = inputRoleTable(s) as RoleTable | undefined
    if (solid !== undefined && table !== undefined) inputs.push({ solid, table })
  }
  const inputTable = mergeInputTables(inputs.map((i) => i.table))

  if (mode === 'construct' || inputs.length === 0) {
    return roleTableForConstruct(kernel, resultSolid, op, outOrigin)
  }

  if (mode === 'identity') {
    let evolution: HashEvolution | undefined
    let propagated: RoleTable | undefined
    if (inputs.length === 1) {
      const inHashes = getFaceHashes(kernel, inputs[0]!.solid)
      const outHashes = getFaceHashes(kernel, resultSolid)
      if (inHashes.length === outHashes.length && outHashes.length > 0) {
        evolution = identityHashEvolution(kernel, inputs[0]!.solid, resultSolid)
        propagated = propagateAllOrigins(inputs[0]!.table, evolution)
      }
    }
    if (propagated !== undefined) return propagated
    return stampRoleTableByGeom(
      kernel,
      inputs.map((i) => i.solid),
      inputTable!,
      resultSolid,
      outOrigin,
      prefix,
    ) as RoleTable
  }

  // mode === 'reconcile'
  return stampRoleTableByGeom(
    kernel,
    inputs.map((i) => i.solid),
    inputTable!,
    resultSolid,
    outOrigin,
    prefix,
  ) as RoleTable
}

/**
 * 构造型 op 的 role 表：语义命名器优先（torus/ellipsoid/makeBaseBox/screw/wedge），
 * 其余面补 `gen:<op>:<i>`；没有语义命名器时整表走 `gen:<op>:<i>`。
 *
 * @param kernel - the BREP kernel.
 * @param resultSolid - the freshly constructed solid.
 * @param op - the op name (semantic assigner key + `gen:<op>:<i>` prefix).
 * @param outOrigin - the origin key that owns the new faces (statement id).
 * @returns the role table (single origin).
 */
export function roleTableForConstruct(
  kernel: BrepEngineApi,
  resultSolid: BrepHandle,
  op: string,
  outOrigin: string,
): RoleTable {
  const prefix = `gen:${op}`
  const roles = assignRoles(kernel, resultSolid, op)
  if (roles.size === 0) return constructRoleTable(kernel, resultSolid, outOrigin, prefix) as RoleTable
  // 语义命中的面走原名；未命中的面（若有）补 gen:<op>:<i>，保证每个面都有身份。
  const semantic = new Map<string, RoleValue>(roles)
  const covered = new Set<number>()
  for (const v of semantic.values()) for (const h of hashesOf(v)) covered.add(h)
  const genAll = constructRoleTable(kernel, resultSolid, outOrigin, prefix) as Map<string, ReadonlyMap<string, RoleValue>>
  for (const [name, value] of genAll.get(outOrigin) ?? []) {
    const hs = hashesOf(value)
    if (hs.length > 0 && hs.every((h) => covered.has(h))) continue
    semantic.set(name, value)
  }
  const table = new Map<StmtId, ReadonlyMap<string, RoleValue>>()
  table.set(asStmtId(outOrigin), semantic)
  return table
}

/**
 * 按「输入形状组 + 结果实体」给一次调和/布尔/剖分类结果补 role 表：
 * 有输入 role 表 → 对账继承（幸存面保原 role、新面 `gen:<op>:<i>`）；
 * 输入都没有 role 表（如导入件）→ 全部面 `gen:<op>:<i>`。
 *
 * @param op - the op name (generated-face prefix).
 * @param shapes - the input shapes (role tables are read from them).
 * @param resultSolid - the result BREP solid handle.
 * @param outOrigin - the owning statement id (new-face origin).
 * @returns the stamped role table (never empty when the result has faces).
 */
export function stampResultRolesFromShapes(
  op: string,
  shapes: readonly Shape[],
  resultSolid: BrepHandle,
  outOrigin: string,
): RoleTable {
  const kernel = getBrepApi()
  const solids: BrepHandle[] = []
  const tables: RoleTable[] = []
  for (const s of shapes) {
    const solid = brepOf(s) as BrepHandle | undefined
    const table = inputRoleTable(s) as RoleTable | undefined
    if (solid === undefined) continue
    solids.push(solid)
    if (table !== undefined) tables.push(table)
  }
  const inputTable = mergeInputTables(tables)
  if (inputTable === undefined || solids.length === 0) {
    return roleTableForConstruct(kernel, resultSolid, op, outOrigin)
  }
  return stampRoleTableByGeom(kernel, solids, inputTable, resultSolid, outOrigin, `gen:${op}`) as RoleTable
}

/** 写回结果 Shape：对象键出生表 + 语句键输出表（与 fromBrep 的登记同源）。 */
function attachTable(shape: Shape, solid: BrepHandle, table: RoleTable): void {
  runtimeLineage.attachShapeTable(shape, table)
  const stmt = getCurrentStmt()
  if (stmt?.id !== undefined) {
    runtimeLineage.recordOutput(asStmtId(String(stmt.id)), table, solid, undefined)
  }
}

/** Construct ops whose semantic face vocabulary is fully determined at birth. */
const CONSTRUCT_BIRTH_OPS = new Set(['torus', 'ellipsoid'])

/**
 * Builds the birth TopoJournal for a construct op (torus/ellipsoid) from the
 * same semantic face roles that feed the legacy table. Marks the shape as
 * no-tracking when the result is anonymous (no origin is available).
 */
function attachConstructBirthJournal(op: string, shape: Shape): void {
  if (journalOfShape(shape) !== undefined) return
  const solid = brepOf(shape) as BrepHandle | undefined
  if (solid === undefined) return
  const kernel = getBrepApi()
  const roles = assignRoles(kernel, solid, op)
  const journal = buildPrimitiveBirthJournal(op, kernel, solid, resolveOpOrigin(), roles)
  if (journal.noTracking === true) setJournalOfShape(shape, createNoTrackingJournal())
  else setJournalOfShape(shape, journal)
}

/** `{ ok: true, value }` 判定（Result 形态；与 define-op 的 unwrapResult 契约一致）。 */
function resultOkValue(v: unknown): { matched: boolean; value?: unknown } {
  if (v === null || typeof v !== 'object') return { matched: false }
  const r = v as { ok?: unknown; value?: unknown }
  if (r.ok === true && 'value' in r) return { matched: true, value: r.value }
  if (r.ok === false) return { matched: true, value: undefined }
  return { matched: false }
}

/**
 * 包一层 op 实现：调用后给缺 roleTable 的 BREP 结果补表（P2-3 兜底）。
 *
 * @param op - the op name (also the `gen:<op>:<i>` prefix).
 * @param impl - the raw brep-op implementation (returns Shape / handle / Result / …).
 * @param mode - the synthesis mode derived from the op's provenance kind.
 * @returns a wrapped implementation with identical call signature.
 */
export function withResultRoles<F extends (...args: never[]) => unknown>(
  op: string,
  impl: F,
  mode: ResultRoleMode,
): F {
  const wrapped = (...args: unknown[]): unknown => {
    const raw = (impl as unknown as (...a: unknown[]) => unknown)(...args)
    const decorate = (settled: unknown): unknown => {
      const unwrapped = resultOkValue(settled)
      const value = unwrapped.matched ? unwrapped.value : settled
      const stmt = getCurrentStmt()
      const outOrigin = stmt?.id !== undefined ? String(stmt.id) : op

      if (isShape(value)) {
        if (runtimeLineage.tableOfShape(value) !== undefined) {
          if (CONSTRUCT_BIRTH_OPS.has(op)) attachConstructBirthJournal(op, value)
          return settled
        }
        const solid = brepOf(value) as BrepHandle | undefined
        if (solid === undefined) return settled
        const table = synthesizeRoleTable(op, mode, args, solid, outOrigin)
        if (table !== undefined) attachTable(value, solid, table)
        if (CONSTRUCT_BIRTH_OPS.has(op)) attachConstructBirthJournal(op, value)
        return settled
      }
      if (typeof value === 'number') {
        const handle = value as BrepHandle
        const table = synthesizeRoleTable(op, mode, args, handle, outOrigin)
        if (table === undefined) return settled
        const shape = fromBrep(solidToShape(getBrepApi(), handle), { solid: handle, roleTable: table })
        if (CONSTRUCT_BIRTH_OPS.has(op)) attachConstructBirthJournal(op, shape)
        return shape
      }
      // `{ solid, faceEvolution }` 产物（brep-operations 兼容层 Result 值，如 offset）：
      // 补 roleTable 后原样交回 define-op 的 wrapBrepOne（它会 fromBrep(…, holder)）。
      if (
        value !== null &&
        typeof value === 'object' &&
        typeof (value as { solid?: unknown }).solid === 'number' &&
        !isShape(value)
      ) {
        const v = value as { solid: BrepHandle; roleTable?: unknown }
        if (v.roleTable !== undefined) return settled
        const table = synthesizeRoleTable(op, mode, args, v.solid, outOrigin)
        if (table === undefined) return settled
        return { ...v, roleTable: table }
      }
      return settled
    }
    if (raw !== null && typeof raw === 'object' && typeof (raw as { then?: unknown }).then === 'function') {
      return (raw as Promise<unknown>).then(decorate)
    }
    return decorate(raw)
  }
  const wrappedBase: (...args: never[]) => unknown = wrapped
  return wrappedBase as F
}