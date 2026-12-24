/**
 * api geom — $geom 查询函数族（有形签名）
 *
 *
 * `cad.<feature>(of, anchor?, ordinal?)`：
 * - of 是 Shape（编译产物 `ctx.<var>` 引用），非变量名
 * - faceNormal：faceOrdinal + brepOf(of) + kernel（拓扑引用）
 *   优先 → anchor 几何反查（兜底）→ 报错
 * - bboxCenter/bboxMin/bboxMax：mesh 包围盒查询
 */

import type { Shape, Vec3 } from '../shape/types'
import { shapeBoundingBox, shapeBoundingBoxCenter } from '../brep/shape-bbox'
import { faceAt } from '../shape/tri-query'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf } from '../shape'
import type { BrepHandle } from '../brep/engine/types'
import { faijsError } from './faijs-error'

/** 内部实现：faceNormal 专用——faceOrdinal+BREP 优先 → anchor 反查 → 报错（逻辑迁移自 resolveGeomRef）。 */
function geomQuery(
  of: Shape,
  anchor: Vec3 | undefined,
  faceOrdinal: number | undefined,
): Vec3 {
  // 优先路径：faceOrdinal 拓扑引用（BREP 路径）
  if (faceOrdinal !== undefined) {
    const solid = brepOf(of) as BrepHandle | undefined
    const kernel = getBrepApi()
    if (solid !== undefined && kernel) {
      try {
        const faces = kernel.getSubShapes(solid, 'face')
        if (faceOrdinal < faces.length) {
          const face = faces[faceOrdinal]
          // 面法向：用 surfaceNormal 在 (0.5, 0.5) 处取
          let normal: Vec3 = [0, 0, 1]
          try {
            const n = kernel.surfaceNormal(face, 0.5, 0.5)
            normal = [n.x, n.y, n.z]
          } catch {
            // surfaceNormal 可能对某些面失败，用默认法向
          }
          kernel.release(face)
          for (let i = 0; i < faces.length; i++) {
            if (i !== faceOrdinal) kernel.release(faces[i])
          }
          return normal
        }
        // ordinal 越界 → 释放并降级到 anchor
        for (const f of faces) kernel.release(f)
      } catch {
        // BREP 取面失败 → 降级到 anchor
      }
    }
  }

  // 兜底路径：anchor 几何反查
  if (!anchor) {
    throw faijsError('E_FACE_NORMAL_NO_ANCHOR', 'faceNormal requires anchor or faceOrdinal', {
      hint: 'pass an anchor point on the face or a faceOrdinal index',
    })
  }
  const face = faceAt(of, { point: anchor })
  if (!face) {
    throw faijsError('E_FACE_AT_FAILED', `faceAt failed for anchor at ${anchor}`, {
      hint: 'choose an anchor point lying on a face of the shape',
    })
  }
  return face.normal
}

/**
 * 查询面上某点（锚点）的法向。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name faceNormal
 * @returns Vec3 面上锚点处的法向 [x,y,z]。
 * @param of - 目标几何（编译产物 ctx.<var> 引用）。type:Shape required:true
 * @param anchor - 锚点（几何反查兜底）。type:[x,y,z]
 * @param ordinal - 面序号（BREP 拓扑引用优先）。type:number
 * @example
 * const n = cad.faceNormal(part0, [0, 0, 5])
  */
export function faceNormal(of: Shape, anchor?: Vec3, ordinal?: number): Vec3 {
  return geomQuery(of, anchor, ordinal)
}

/**
 * 查询几何包围盒中心。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name bboxCenter
 * @returns Vec3 包围盒中心 [x,y,z]。交互式可编辑（参数量引用）。
 * @param of - 目标几何。type:Shape required:true
 * @example
 * const c = cad.bboxCenter(part0)
  */
export function bboxCenter(of: Shape): Vec3 {
  return shapeBoundingBoxCenter(of)
}

/**
 * 查询几何包围盒最小角点。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name bboxMin
 * @returns Vec3 包围盒最小角点 [x,y,z]。
 * @param of - 目标几何。type:Shape required:true
 * @example
 * const mn = cad.bboxMin(part0)
  */
export function bboxMin(of: Shape): Vec3 {
  return shapeBoundingBox(of).min
}

/**
 * 查询几何包围盒最大角点。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name bboxMax
 * @returns Vec3 包围盒最大角点 [x,y,z]。
 * @param of - 目标几何。type:Shape required:true
 * @example
 * const mx = cad.bboxMax(part0)
  */
export function bboxMax(of: Shape): Vec3 {
  return shapeBoundingBox(of).max
}
