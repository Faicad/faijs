/**
 * three-parity — math3d 与 three r162 的逐位一致性测试（本重构的生命线）。
 *
 * 参照基准来自 `three-r162.golden.ts`：由 three r162（npm three@0.162.0,
 * REVISION=162）在固定种子输入下预先采集的 (输入 → 输出) 用例。每个用例自带输入，
 * 本测试把同一输入喂给自研 math3d，断言输出逐位相等（Object.is，不做 epsilon）。
 * 因此测试**不依赖 three 包**，也不依赖 PRNG 调用顺序——用例自包含、可独立复跑。
 *
 * golden 来源与重采集方法见 `three-r162.golden.ts` 头部与
 * `scripts/collect-three-r162-golden.mjs`。测试与被测源码目录分离：本文件在
 * `packages/core/test/`，被测在 `src/math3d/`。
 */

import { describe, it, expect } from 'vitest'
import { Vec3, Vec2, Quat, Mat4, Euler, Plane, Box3 } from '../../src/math3d'
import { GOLDEN, type GCase } from './three-r162.golden'

/** 逐位比较两个数值数组（Object.is，含 -0/NaN 语义）。 */
function expectExact(actual: ArrayLike<number>, expected: ArrayLike<number>): void {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < actual.length; i++) {
    if (!Object.is(actual[i], expected[i])) {
      throw new Error(`bit mismatch at [${i}]: ${actual[i]} !== ${expected[i]}`)
    }
  }
}

const n = (c: GCase, k: number): number => c.i[k] as number
const s = (c: GCase, k: number): string => c.i[k] as string
const out = (c: GCase): number | number[] => c.o

/** 每个 golden 组的输入 → 自研实现输出 的映射；输出与 c.o 逐位比对。 */
const CHECKS: Record<string, (c: GCase) => number | number[]> = {
  VEC3_ADD: (c) => new Vec3(n(c, 0), n(c, 1), n(c, 2)).addVectors(new Vec3(n(c, 3), n(c, 4), n(c, 5)), new Vec3(n(c, 0), n(c, 1), n(c, 2))).toArray(),
  VEC3_SUB: (c) => new Vec3(n(c, 0), n(c, 1), n(c, 2)).subVectors(new Vec3(n(c, 3), n(c, 4), n(c, 5)), new Vec3(n(c, 0), n(c, 1), n(c, 2))).toArray(),
  VEC3_CROSS: (c) => new Vec3(n(c, 0), n(c, 1), n(c, 2)).crossVectors(new Vec3(n(c, 3), n(c, 4), n(c, 5)), new Vec3(n(c, 0), n(c, 1), n(c, 2))).toArray(),
  VEC3_DOT: (c) => new Vec3(n(c, 0), n(c, 1), n(c, 2)).dot(new Vec3(n(c, 3), n(c, 4), n(c, 5))),
  VEC3_LEN: (c) => new Vec3(n(c, 0), n(c, 1), n(c, 2)).length(),
  VEC3_DIST2: (c) => new Vec3(n(c, 0), n(c, 1), n(c, 2)).distanceToSquared(new Vec3(n(c, 3), n(c, 4), n(c, 5))),
  VEC3_NORM: (c) => new Vec3(n(c, 0), n(c, 1), n(c, 2)).normalize().toArray(),
  VEC3_MUL: (c) => new Vec3(n(c, 0), n(c, 1), n(c, 2)).multiplyScalar(n(c, 3)).toArray(),
  VEC3_NORM_ZERO: () => new Vec3(0, 0, 0).normalize().toArray(),
  VEC3_CROSS_SELF: () => new Vec3().copy(new Vec3(3, -4, 5)).cross(new Vec3(3, -4, 5)).toArray(),
  VEC3_APPLY_M4: (c) => {
    const m = new Mat4().makeRotationFromEuler(new Euler(n(c, 1), n(c, 2), n(c, 3), s(c, 0) as Euler['order']))
    return new Vec3(n(c, 4), n(c, 5), n(c, 6)).applyMatrix4(m).toArray()
  },
  VEC3_APPLY_Q: (c) => {
    const q = new Quat().setFromEuler(new Euler(n(c, 1), n(c, 2), n(c, 3), s(c, 0) as Euler['order']))
    return new Vec3(n(c, 4), n(c, 5), n(c, 6)).applyQuaternion(q).toArray()
  },
  VEC2_DOT: (c) => new Vec2(n(c, 0), n(c, 1)).dot(new Vec2(n(c, 2), n(c, 3))),
  VEC2_CROSS: (c) => new Vec2(n(c, 0), n(c, 1)).cross(new Vec2(n(c, 2), n(c, 3))),
  VEC2_LEN: (c) => new Vec2(n(c, 0), n(c, 1)).length(),
  VEC2_NORM: (c) => new Vec2(n(c, 0), n(c, 1)).normalize().toArray(),
  VEC2_ADDV: (c) => new Vec2(n(c, 0), n(c, 1)).addVectors(new Vec2(n(c, 2), n(c, 3)), new Vec2(n(c, 1), n(c, 2))).toArray(),
  QUAT_EULER: (c) => new Quat().setFromEuler(new Euler(n(c, 1), n(c, 2), n(c, 3), s(c, 0) as Euler['order'])).toArray(),
  QUAT_AXIS: (c) => new Quat().setFromAxisAngle(new Vec3(n(c, 0), n(c, 1), n(c, 2)), n(c, 3)).toArray(),
  QUAT_UNITVEC: (c) => new Quat().setFromUnitVectors(new Vec3(n(c, 0), n(c, 1), n(c, 2)), new Vec3(n(c, 3), n(c, 4), n(c, 5))).toArray(),
  QUAT_MUL: (c) => {
    const qa = new Quat().setFromEuler(new Euler(n(c, 0), n(c, 1), n(c, 2), 'XYZ'))
    const qb = new Quat().setFromEuler(new Euler(n(c, 2), n(c, 0), n(c, 1), 'ZYX'))
    return qa.clone().multiply(qb).toArray()
  },
  QUAT_SLERP: (c) => {
    const qa = new Quat().setFromEuler(new Euler(n(c, 0), n(c, 1), n(c, 2), 'XYZ'))
    const qb = new Quat().setFromEuler(new Euler(n(c, 2), n(c, 0), n(c, 1), 'ZYX'))
    return qa.clone().slerp(qb, 0.37).toArray()
  },
  QUAT_OPPOSITE: () => new Quat().setFromUnitVectors(new Vec3(0, 1, 0), new Vec3(0, -1, 0)).toArray(),
  M4_ROTX: (c) => new Mat4().makeRotationX(n(c, 0)).elements,
  M4_ROTY: (c) => new Mat4().makeRotationY(n(c, 0)).elements,
  M4_ROTZ: (c) => new Mat4().makeRotationZ(n(c, 0)).elements,
  M4_TRANS: (c) => new Mat4().makeTranslation(n(c, 0), n(c, 1), n(c, 2)).elements,
  M4_SCALE: (c) => new Mat4().makeScale(n(c, 0), n(c, 1), n(c, 2)).elements,
  M4_BASIS: (c) => new Mat4().makeBasis(new Vec3(n(c, 0), n(c, 1), n(c, 2)), new Vec3(n(c, 3), n(c, 4), n(c, 5)), new Vec3(n(c, 6), n(c, 7), n(c, 8))).elements,
  M4_EULER: (c) => new Mat4().makeRotationFromEuler(new Euler(n(c, 1), n(c, 2), n(c, 3), s(c, 0) as Euler['order'])).elements,
  M4_FROMQ: (c) => {
    const q = new Quat().setFromEuler(new Euler(n(c, 1), n(c, 2), n(c, 3), s(c, 0) as Euler['order']))
    return new Mat4().makeRotationFromQuaternion(q).elements
  },
  M4_MUL: (c) => {
    const m = new Mat4().makeRotationFromEuler(new Euler(n(c, 1), n(c, 2), n(c, 3), s(c, 0) as Euler['order']))
    return m.clone().multiply(new Mat4().makeRotationX(n(c, 4))).elements
  },
  M4_PREMUL: (c) => {
    const m = new Mat4().makeRotationFromEuler(new Euler(n(c, 1), n(c, 2), n(c, 3), s(c, 0) as Euler['order']))
    return m.clone().premultiply(new Mat4().makeRotationX(n(c, 4))).elements
  },
  M4_INVERT: (c) => {
    const m = new Mat4().makeRotationFromEuler(new Euler(n(c, 0), n(c, 1), n(c, 2), 'XYZ'))
    m.setPosition(n(c, 3), n(c, 4), n(c, 5))
    return m.clone().invert().elements
  },
  PLANE_CONST: (c) => {
    const plane = new Plane().setFromNormalAndCoplanarPoint(new Vec3(n(c, 0), n(c, 1), n(c, 2)).normalize(), new Vec3(n(c, 3), n(c, 4), n(c, 5)))
    return plane.constant
  },
  PLANE_NORMAL: (c) => {
    const plane = new Plane().setFromNormalAndCoplanarPoint(new Vec3(n(c, 0), n(c, 1), n(c, 2)).normalize(), new Vec3(n(c, 3), n(c, 4), n(c, 5)))
    return plane.normal.toArray()
  },
  PLANE_DIST: (c) => {
    const plane = new Plane().setFromNormalAndCoplanarPoint(new Vec3(n(c, 0), n(c, 1), n(c, 2)).normalize(), new Vec3(n(c, 3), n(c, 4), n(c, 5)))
    return plane.distanceToPoint(new Vec3(n(c, 6), n(c, 7), n(c, 8)))
  },
  BOX3_MIN: (c) => box3(c).min.toArray(),
  BOX3_MAX: (c) => box3(c).max.toArray(),
  BOX3_CENTER: (c) => box3(c).getCenter(new Vec3()).toArray(),
  BOX3_SIZE: (c) => box3(c).getSize(new Vec3()).toArray(),
  BOX3_ARR_MIN: (c) => new Box3().setFromArray(c.i as number[]).min.toArray(),
  BOX3_ARR_MAX: (c) => new Box3().setFromArray(c.i as number[]).max.toArray(),
}

function box3(c: GCase): Box3 {
  const b = new Box3()
  for (let k = 0; k < c.i.length; k += 3) b.expandByPoint(new Vec3(n(c, k), n(c, k + 1), n(c, k + 2)))
  return b
}

describe('math3d ≡ three r162 golden (bit-for-bit)', () => {
  it('golden covers every math3d surface group', () => {
    for (const key of Object.keys(CHECKS)) expect(GOLDEN[key], `missing golden group ${key}`).toBeTruthy()
  })

  for (const [group, cases] of Object.entries(GOLDEN)) {
    it(`${group} — ${cases.length} fixed-input cases`, () => {
      const check = CHECKS[group]
      expect(check, `no self-check mapping for golden group ${group}`).toBeTruthy()
      for (const c of cases) {
        const actual = check(c)
        const expected = out(c)
        if (typeof expected === 'number') {
          expect(actual).toBe(expected)
        } else {
          expectExact(actual as number[], expected)
        }
      }
    })
  }
})
