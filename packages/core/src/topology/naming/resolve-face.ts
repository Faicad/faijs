/**
 * resolve-face.ts — 面 TopoRef 解析（移植 brepjs shapeRefFns.resolveRef，§2.5）
 *
 * 解析策略：
 * 1. 精确：roleTable[origin][role] 的 hash 命中当前面
 *    - 恰好 1 → exact；0 → deleted；多个（1→多分裂）→ 只在这几个候选间用 hint 打分
 * 2. 几何兜底（role 缺失 / 分裂打分未命中）：在当前全部面上按 hint 打分
 *    - BREP：kernel 现场几何；mesh/primitive：命名槽面 hint 快照
 * 3. 最优分 > MIN_SCORE 且与次优差 ≥ AMBIGUITY_THRESHOLD → geometric-fallback；
 *    否则 ambiguous（并列）/ not-found（无超阈值候选）
 *
 * 任何一步定不了案就返回三态（调用方抛 TopoRefError），绝不静默拿序号硬取。
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import type { FaceHint, FaceTopoRef, RoleTable, TopoResolution } from './types'
import { geomKeysOf, hashesOf } from './types'
import { scoreCandidate, MIN_SCORE, AMBIGUITY_THRESHOLD } from './score'

/** 单个面候选：枚举序号 + 会话内 hash +（BREP 句柄 或 面行快照）。 */
export interface FaceCandidateEntry {
  /** 面枚举序号（1 起，TopExp::MapShapes 序；与 FaceRow.id 的 `o1.fN` 同序）。 */
  ordinal: number
  /** 会话内 hash（BREP：subShapeHashes；exact 匹配用）。 */
  hash?: number
  /**
   * 几何键（`geom-key.ts`；跨内核 / 跨轮的稳定身份，S3）。
   *
   * hash 只在 occt 同一轮内有意义（smlib 的 `ordinalHash` 跨 op 必变），所以
   * exact 匹配的每一级都要「先 hash、miss 再几何键」——几何键命中即为命中，
   * 不是兜底打分。
   */
  geomKey?: string
  /** BREP 现场句柄（exact 匹配 + 命中后回传活句柄用；打分不再优先走它）。 */
  handle?: BrepHandle
  /**
   * 面行快照（存在 → 打分走 scoreCandidate row 路径）。
   *
   * BREP 路径也带（slot.faceHints，§3.6）：行几何与 handle 同一次 execute 产出
   * （同帧），且 brepkit 的 kernel 现场 center 会退化（uvBounds ±1e6 哨兵 →
   * surfaceCenterOfMass 在参数原点求值），故 `toScoringCandidate` 改为 row 优先。
   * `axis` 与 `faceRowToHint` 入参对齐——圆柱面的轴 hint 不能丢。
   */
  row?: Readonly<{
    surfaceType?: string
    normal?: readonly number[]
    center?: readonly number[]
    area?: number
    axis?: { origin?: readonly number[] | null; direction?: readonly number[] | null }
  }>
}

/** 面解析上下文：候选表 + role 表 + kernel（BREP 现场打分用，可为 null）+ 邻接（M3）。 */
export interface ResolutionContext {
  /** OCCT 内核（mesh/primitive 路径为 null——打分走 row 快照）。 */
  readonly kernel: BrepEngineApi | null
  /** 当前快照的全部面候选（按枚举序，ordinal 1 起）。 */
  readonly faces: readonly FaceCandidateEntry[]
  /** 该 part 的 RoleTable（BREP 链上的 part 有；mesh/primitive 无 → 只走几何兜底）。 */
  readonly roleTable?: RoleTable
  /** 边候选表（ordinal 1 起 ↔ 数组下标 0 起；edge lineage 解析用，M3）。 */
  readonly edges?: readonly EdgeCandidateEntry[]
  /** 顶点候选表（ordinal 1 起 ↔ 数组下标 0 起；vertex lineage 解析用，M3）。 */
  readonly vertices?: readonly VertexCandidateEntry[]
  /** face ordinal(1 起) → 邻接 face ordinal 列表（derived/布尔缝解析用，M3）。 */
  readonly faceAdjacency?: ReadonlyArray<readonly number[]>
  /** face ordinal(1 起) → 邻接 edge ordinal 列表（edge lineage 用，M3；mesh 为空 → 边 lineage 不可用）。 */
  readonly faceEdgeAdjacency?: ReadonlyArray<readonly number[]>
  /** edge ordinal(1 起) → 邻接 face ordinal 列表（edge lineage 用，M3）。 */
  readonly edgeFaceAdjacency?: ReadonlyArray<readonly number[]>
  /** face ordinal(1 起) → 邻接 vertex ordinal 列表（vertex lineage 用，M3）。 */
  readonly faceVertexAdjacency?: ReadonlyArray<readonly number[]>
  /** Structured topology journal for resolving durable TopoKey inputs. */
  readonly journal?: import('../journal/types').TopoJournal
  /** Shape object backing this context, used to resolve journal ordinals to live handles. */
  readonly shape?: import('../../shape/types').Shape
}

/** 边候选：序号 + length/midpoint hint（edge lineage 解析用，M3）。 */
export interface EdgeCandidateEntry {
  /** 边枚举序号（1 起）。 */
  ordinal: number
  /** 会话内 hash（exact 匹配预留）。 */
  hash?: number
  /** 几何键（`geom-key.ts`；跨内核 / 跨轮的稳定身份，S3）。 */
  geomKey?: string
  /** BREP 现场句柄（存在 → 打分走 kernel 现场几何）。 */
  handle?: BrepHandle
  /** 边几何 hint（length/midpoint；候选裁决用）。 */
  hint?: {
    length?: number
    midpoint?: readonly number[]
  }
}

/** 顶点候选：序号 + position hint（vertex lineage 解析用，M3）。 */
export interface VertexCandidateEntry {
  /** 顶点枚举序号（1 起）。 */
  ordinal: number
  /** 会话内 hash。 */
  hash?: number
  /** BREP 现场句柄。 */
  handle?: BrepHandle
  /** 顶点坐标。 */
  position?: readonly number[]
}

/**
 * 打分候选 → 候选条目（**row 优先**、kernel 现场兜底，与 score.ts FaceCandidate 同构）。
 *
 * 曾经是 handle 优先（`c.handle !== undefined ? { handle } : { row }`），那让 BREP
 * 路径的打分一律走 kernel 现场——而 brepkit 的 `uvBounds` 对平面返回 ±1e6 哨兵，
 * `surfaceCenterOfMass` 在参数原点求值：非居中模型上 center 全错（`[20,20,0]` 退
 * 化成 `[0,0,0]`），距 hint 质心 28mm > 10mm 硬门 → 全候选被拒 →
 * `topo ref (face) not found in the current shape`（2026-10-16 装配选面 bug）。
 * 居中模型只因"参数原点恰好等于质心"而侥幸通过——是巧合，不是正确性。
 *
 * 行快照与 handle 同一次 execute 产出（同帧不陈旧），几何就是命名行的同一来源
 * （`geom-hint.ts` 的 `faceRowToHint`），且 derived 解析（`resolve-derived.ts` 的
 * `normalOf`）早已走 row——这里把主解析路径对齐过来。
 *
 * @param c - the face candidate entry.
 * @returns the scoring candidate (row first, live handle as fallback).
 */
function toScoringCandidate(c: FaceCandidateEntry): { handle?: BrepHandle; row?: FaceCandidateEntry['row'] } {
  return c.row !== undefined ? { row: c.row } : { handle: c.handle }
}

/** 一组候选对 hint 打分：best / secondBest / scored。 */
function scoreCandidates(
  hint: FaceHint,
  candidates: readonly FaceCandidateEntry[],
  ctx: ResolutionContext,
): { scored: Array<{ candidate: FaceCandidateEntry; score: number }>; best?: FaceCandidateEntry; bestScore: number; secondBestScore: number } {
  let bestScore = -Infinity
  let secondBestScore = -Infinity
  let best: FaceCandidateEntry | undefined
  const scored: Array<{ candidate: FaceCandidateEntry; score: number }> = []
  for (const c of candidates) {
    const score = scoreCandidate(ctx.kernel, hint, toScoringCandidate(c))
    if (score > MIN_SCORE) scored.push({ candidate: c, score })
    if (score > bestScore) {
      secondBestScore = bestScore
      bestScore = score
      best = c
    } else if (score > secondBestScore) {
      secondBestScore = score
    }
  }
  return { scored, best, bestScore, secondBestScore }
}

/** 打分结果 → 三态（match / ambiguous / none）。 */
function outcomeOf(
  hint: FaceHint,
  candidates: readonly FaceCandidateEntry[],
  ctx: ResolutionContext,
): { kind: 'match'; candidate: FaceCandidateEntry } | { kind: 'ambiguous'; candidates: FaceCandidateEntry[] } | { kind: 'none' } {
  const { scored, best, bestScore, secondBestScore } = scoreCandidates(hint, candidates, ctx)
  if (best !== undefined && bestScore > MIN_SCORE) {
    if (bestScore - secondBestScore < AMBIGUITY_THRESHOLD && scored.length > 1) {
      const competitive = scored
        .filter((e) => e.score >= bestScore - AMBIGUITY_THRESHOLD)
        .map((e) => e.candidate)
      return { kind: 'ambiguous', candidates: competitive }
    }
    return { kind: 'match', candidate: best }
  }
  return { kind: 'none' }
}

/**
 * 解析面 TopoRef 到当前快照的序号/句柄。
 *
 * @param ref - the face TopoRef to resolve.
 * @param ctx - the resolution context (candidates + role table + kernel).
 * @returns the three-state TopoResolution.
 */
export function resolveFaceTopo(
  ref: FaceTopoRef,
  ctx: ResolutionContext,
): TopoResolution<{ handle?: BrepHandle }> {
  // 1. 精确：role 的追踪身份在候选面中命中。两级——先 hash（occt 同轮加速），
  //    miss 再几何键（smlib 唯一可用的身份；跨内核也成立，S3）。
  const tracked = ctx.roleTable?.get((ref as unknown as {origin: any}).origin)?.get((ref as unknown as {role: any}).role)
  const targetHashes = tracked === undefined ? [] : hashesOf(tracked)
  const targetGeomKeys = tracked === undefined ? [] : geomKeysOf(tracked)
  if (targetHashes.length > 0 || targetGeomKeys.length > 0) {
    let survivors = ctx.faces.filter((f) => f.hash !== undefined && targetHashes.includes(f.hash))
    if (survivors.length === 0 && targetGeomKeys.length > 0) {
      survivors = ctx.faces.filter((f) => f.geomKey !== undefined && targetGeomKeys.includes(f.geomKey))
    }
    if (survivors.length === 1) {
      const [only] = survivors
      if (only) {
        return { ok: true, entity: { handle: only.handle }, ordinal: only.ordinal, confidence: 'exact' }
      }
    } else if (survivors.length === 0) {
      return { ok: false, reason: 'deleted' }
    } else {
      // 1→多分裂：只在后继内裁决，不与全形状竞争。
      // hint 缺失时不做几何裁决——返回显式三态而非空引用崩溃（仓规：报错好于掩盖）。
      if ((ref as unknown as {hint?: FaceHint}).hint === undefined) return { ok: false, reason: 'no-hint' }
      const split = outcomeOf((ref as unknown as {hint?: FaceHint}).hint!, survivors, ctx)
      if (split.kind === 'match') {
        return {
          ok: true,
          entity: { handle: split.candidate.handle },
          ordinal: split.candidate.ordinal,
          confidence: 'geometric-fallback',
        }
      }
      if (split.kind === 'ambiguous') {
        return { ok: false, reason: 'ambiguous', candidatesOrdinal: split.candidates.map((c) => c.ordinal) }
      }
      // 'none' → 落到全形状几何兜底
    }
  }

  // 2. 几何兜底：全形状打分。
  // 无 hint 且 role 未追踪（例如 mesh 链没有 role 层）→ 无法定位：显式报 'no-hint'，
  // 不再让 scoreCandidate 读 `hint.surfaceType` 空引用崩溃。
  if ((ref as unknown as {hint?: FaceHint}).hint === undefined) return { ok: false, reason: 'no-hint' }
  const all = outcomeOf((ref as unknown as {hint?: FaceHint}).hint!, ctx.faces, ctx)
  if (all.kind === 'match') {
    return {
      ok: true,
      entity: { handle: all.candidate.handle },
      ordinal: all.candidate.ordinal,
      confidence: 'geometric-fallback',
    }
  }
  if (all.kind === 'ambiguous') {
    return { ok: false, reason: 'ambiguous', candidatesOrdinal: all.candidates.map((c) => c.ordinal) }
  }
  return { ok: false, reason: 'not-found' }
}
