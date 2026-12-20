/**
 * KnurlGenerator — 滚花纹理位移管线编排器
 *
 * 完全照搬 stlTexturizer 的管线：subdivide → applyDisplacement。
 * 使用 knurling.jpg 作为位移纹理。
 *
 * 全程在 mesh 局部空间工作，不需要 world matrix 变换。
 */

import { Vec3 as Vec3C } from '@faicad/faijs/math3d'
import { subdivide } from './subdivision'
import { applyDisplacement, type DisplacementSettings } from './displacement'
import { loadKnurlingTexture, type TextureData } from './textureLoader'
import { MODE_TRIPLANAR } from './mapping'
import { boundingBox } from '../query'
import type { Shape } from '@faicad/faijs/shape/types'
import { resolveAnglePair } from '@faicad/faijs/units'

// ── Types ──

/**
 * Knurling texture-displacement parameters: texture height, inversion,
 * subdivision resolution, UV scale/offset/rotation, mapping mode, seam
 * blending, and angle-based face masking limits.
 */
/**
 * Knurl angle parameters shared by KnurlParams / MappingSettings / DisplacementSettings.
 * 每个角度均为双输入互斥（`*Deg` 度 / `*Rad` 弧度），旧裸名已删除。
 */
export interface KnurlAngleParams {
  /** UV 旋转（度），与 `rotationRad` 互斥；默认 0。 */
  rotationDeg?: number
  /** UV 旋转（弧度），与 `rotationDeg` 互斥；默认 0。 */
  rotationRad?: number
  /** 底面角度遮罩（度），与 `bottomAngleLimitRad` 互斥；默认 5°。 */
  bottomAngleLimitDeg?: number
  /** 底面角度遮罩（弧度），与 `bottomAngleLimitDeg` 互斥；默认 5°。 */
  bottomAngleLimitRad?: number
  /** 顶面角度遮罩（度），与 `topAngleLimitRad` 互斥；默认 0（不遮罩）。 */
  topAngleLimitDeg?: number
  /** 顶面角度遮罩（弧度），与 `topAngleLimitDeg` 互斥；默认 0（不遮罩）。 */
  topAngleLimitRad?: number
}

/**
 * 纹理参数：每个角度均为 `*Deg`/`*Rad` 双输入互斥，旧裸名已删除。
 */
export interface KnurlParams extends KnurlAngleParams {
  /** 纹理高度 (mm)，默认 0.5 */
  textureHeight: number
  /** 反向（内推而非外推），默认 false */
  invertDisplacement: boolean
  /** 分辨率 (mm) — 细分后最大边长，默认 1.0 */
  refineLength: number
  /** U 缩放，默认 0.15（knurling 专用） */
  scaleU: number
  /** V 缩放，默认 0.15 */
  scaleV: number
  /** 投影模式，默认 5 (Triplanar) */
  mappingMode: number
  /** UV 偏移 U，默认 0 */
  offsetU?: number
  /** UV 偏移 V，默认 0 */
  offsetV?: number
  /** 接缝混合，默认 1 */
  mappingBlend?: number
  /** 接缝带宽，默认 0.5 */
  seamBandWidth?: number
  /** 面排除权重（By Surface 用），null = 不排除 */
  faceWeights?: Float32Array | null
}

/** 包围盒（与 mapping.ts / displacement.ts 的 Bounds 同构） */
export interface KnurlBounds {
  min: Vec3C
  max: Vec3C
  size: Vec3C
  center: Vec3C
}

/** Default knurling parameters, used for every field the caller leaves unset. */
export const KNURL_DEFAULTS: KnurlParams = {
  textureHeight: 0.5,
  invertDisplacement: false,
  refineLength: 1.0,
  scaleU: 0.15,
  scaleV: 0.15,
  mappingMode: MODE_TRIPLANAR,
  offsetU: 0,
  offsetV: 0,
  rotationRad: 0,
  bottomAngleLimitRad: (5 * Math.PI) / 180,
  topAngleLimitRad: 0,
  mappingBlend: 1,
  seamBandWidth: 0.5,
  faceWeights: null,
}

/**
 * Apply a knurling texture displacement to a geometry, entirely in mesh-local
 * space. Pipeline:
 *   1. Load the knurling texture as ImageData.
 *   2. Subdivide the geometry to the effective refine length.
 *   3. Displace the subdivided vertices along their smoothed normals.
 *
 * The effective refine length is never coarser than the caller's
 * `refineLength`: it is clamped so each texture tile keeps ~8 segments when
 * the requested resolution would alias the fine diamond pattern.
 *
 * @param geometry - the source geometry (mesh-local space).
 * @param params - knurl parameters.
 * @param onProgress - optional callback reporting stage and progress ('texture' | 'subdivide' | 'displace').
 * @param boundsOverride - optional whole-part bounds keeping texture density consistent with the GPU preview.
 * @returns the displaced geometry.
 */
export async function applyKnurlDisplacement(
  geometry: Shape,
  params: KnurlParams,
  onProgress?: (stage: string, p: number) => void,
  /** External whole-part bounds (defaults to the geometry's own bounds).
   *  Passing the whole part's bounds keeps texture density consistent with the
   *  GPU preview, which normalizes against the part bbox while this geometry
   *  is often only the selected-face subset. */
  boundsOverride?: KnurlBounds,
): Promise<Shape> {
  const {
    textureHeight,
    invertDisplacement,
    refineLength,
    scaleU,
    scaleV,
    mappingMode,
    offsetU = 0,
    offsetV = 0,
    mappingBlend = 1,
    seamBandWidth = 0.5,
    faceWeights = null,
  } = params
  const rotationRad = resolveAnglePair(params, 'rotation', { defaultRad: 0, label: 'knurl' })!
  const bottomAngleLimitRad = resolveAnglePair(params, 'bottomAngleLimit', { defaultDeg: 5, label: 'knurl' })!
  const topAngleLimitRad = resolveAnglePair(params, 'topAngleLimit', { defaultRad: 0, label: 'knurl' })!

  // 1. 加载纹理
  onProgress?.('texture', 0)
  let texData: TextureData | null
  try {
    texData = await loadKnurlingTexture()
  } catch (err) {
    console.error('[KnurlGenerator] Failed to load texture:', err)
    throw new Error(`Failed to load knurling texture: ${err instanceof Error ? err.message : String(err)}`, { cause: err })
  }

  if (!texData) {
    throw new Error('[KnurlGenerator] No texture data available — TextureSampler port not injected')
  }

  // 2. 计算几何体边界（优先使用整块部件包围盒，使密度与预览一致）
  const bounds: KnurlBounds = boundsOverride
    ? { min: boundsOverride.min, max: boundsOverride.max, size: boundsOverride.size, center: boundsOverride.center }
    : (() => {
        const bb = boundingBox(geometry)
        const bbMin = new Vec3C(bb.min[0], bb.min[1], bb.min[2])
        const bbMax = new Vec3C(bb.max[0], bb.max[1], bb.max[2])
        return {
          min: bbMin,
          max: bbMax,
          size: new Vec3C().subVectors(bbMax, bbMin),
          center: new Vec3C().addVectors(bbMin, bbMax).multiplyScalar(0.5),
        }
      })()

  // 3. 自适应细分：GPU 预览是逐像素 bump（无限分辨率），
  //    而实刻是真几何位移，受三角形密度限制。若 refineLength 大于滚花纹理
  //    的物理周期，网格采样不足会把细密菱形混叠成更低频、更稀疏的图案，
  //    看起来就比预览"密度低"。这里保证每瓦片至少 ~8 段，只在用户设得太
  //    粗时才自动加密——绝不会比用户设定的 refineLength 更粗。
  const maxDim = Math.max(bounds.size.x, bounds.size.y, bounds.size.z, 1e-6)
  const knurlPeriod = Math.max(maxDim * scaleU, 1e-6) // 单个纹理瓦片的物理尺寸 (mm)
  const minRefineForPattern = knurlPeriod / 8
  const effectiveRefine = Math.min(refineLength, Math.max(minRefineForPattern, 0.1))

  // 3. 细分
  onProgress?.('subdivide', 0)
  const { geometry: subdivided } = await subdivide(
    geometry,
    effectiveRefine,
    (p) => onProgress?.('subdivide', p),
    faceWeights,
  )

  // 4. 位移
  onProgress?.('displace', 0)
  const settings: DisplacementSettings = {
    mappingMode,
    scaleU,
    scaleV,
    offsetU,
    offsetV,
    rotationRad,
    // 与预览着色器 (knurlPreviewMaterial: h = h - 0.5) 保持一致：
    // 纹理以中灰为 0 的对称高度图，位移范围 [-amplitude/2, +amplitude/2]。
    amplitude: (invertDisplacement ? -1 : 1) * textureHeight,
    symmetricDisplacement: true,
    bottomAngleLimitRad,
    topAngleLimitRad,
    mappingBlend,
    seamBandWidth,
  }

  const result = applyDisplacement(
    subdivided,
    texData,
    texData.width,
    texData.height,
    settings,
    bounds,
    (p) => onProgress?.('displace', p),
  )


  return result
}
