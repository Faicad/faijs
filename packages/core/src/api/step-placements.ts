/**
 * api/step-placements — 只读读取 import_step 装配成员放置元数据（I-08）
 *
 * 内核句柄已是世界坐标；本函数只回读 `faijs:assemblyMembers` 元数据，不做
 * 任何坐标变换、不消费形状。无装配元数据时返回空数组。
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name stepPlacements
 * @returns object[] 每项 `{ name, path, location: number[12] | null, bbox, centerOfMass, volume, faceCount }`；`location` 为 3×4 行主序 `[r00,r01,r02,tx,r10,r11,r12,ty,r20,r21,r22,tz]`。
 * @param shape - `import_step` 产出的 Shape。type:Shape required:true
 * @note 只读元数据；内核几何/faceDetails/edgeDetails 已经是世界坐标，切勿再把 `location` 乘到它们上面。
 * @example
 * const placements = cad.stepPlacements(imported)
 * console.log(placements[0]?.location)
 */
import type { Shape } from '../shape/types'
import type { BrepBoundingBox, BrepVec3 } from '../brep/engine/types'

/** One STEP assembly member's stored placement metadata (world coords already baked into kernel handles). */
export interface StepPlacement {
  name: string
  path?: string
  location: number[] | null
  bbox?: BrepBoundingBox | null
  centerOfMass?: BrepVec3 | null
  volume?: number | null
  faceCount?: number | null
}

/**
 * Read `faijs:assemblyMembers` placements from an imported STEP shape.
 * @param shape - shape produced by `import_step`.
 * @returns placement entries in member order (empty when no assembly metadata).
 */
export function stepPlacements(shape: Shape): StepPlacement[] {
  const raw = (shape as { meta?: { metadata?: Record<string, unknown> } }).meta?.metadata?.['faijs:assemblyMembers']
  if (typeof raw !== 'string' || raw.length === 0) return []
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(parsed)) return []
  const out: StepPlacement[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const m = item as Record<string, unknown>
    const loc = Array.isArray(m.location) && m.location.length === 12
      ? m.location.map((v) => Number(v)) as number[]
      : null
    out.push({
      name: typeof m.name === 'string' ? m.name : '',
      ...(typeof m.path === 'string' ? { path: m.path } : {}),
      location: loc,
      ...(m.bbox !== undefined ? { bbox: m.bbox as BrepBoundingBox | null } : {}),
      ...(m.centerOfMass !== undefined ? { centerOfMass: m.centerOfMass as BrepVec3 | null } : {}),
      ...(m.volume !== undefined ? { volume: m.volume as number | null } : {}),
      ...(m.faceCount !== undefined ? { faceCount: m.faceCount as number | null } : {}),
    })
  }
  return out
}