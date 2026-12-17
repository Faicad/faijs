/**
 * meshdata-parametric — 参数化几何与 three r162 的逐位一致性测试。
 *
 * 面序契约（`faceRanges`）建立在顶点/索引生成顺序之上，因此这里必须逐位对照：
 * three 生成的 position/index 已由 `three-r162.golden.ts` 预采集为固定输入的
 * (输入 → 输出) 用例，本测试把同一输入喂给自研 meshdata，逐位比对，不依赖 three 包。
 * golden 来源与重采集见 golden 文件头 / scripts/collect-three-r162-golden.mjs。
 */

import { describe, it, expect } from 'vitest'
import { boxGeometry, cylinderGeometry, coneGeometry, sphereGeometry } from '@faicad/faijs-mesh/mesh/meshdata'
import { GOLDEN } from './meshdata-parametric.golden'

function expectExact(actual: ArrayLike<number>, expected: ArrayLike<number>): void {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < actual.length; i++) {
    if (!Object.is(actual[i], expected[i])) {
      throw new Error(`bit mismatch at [${i}]: ${actual[i]} !== ${expected[i]}`)
    }
  }
}

const BUILDERS: Record<string, (i: number[]) => { positions: ArrayLike<number>; indices: ArrayLike<number> }> = {
  BOX: (i) => boxGeometry(i[0], i[1], i[2], i[3], i[4], i[5]),
  CYL: (i) => cylinderGeometry(i[0], i[1], i[2], i[3]),
  CONE: (i) => coneGeometry(i[0], i[1], i[2]),
  SPHERE: (i) => sphereGeometry(i[0], i[1], i[2]),
}

describe('meshdata parametric ≡ three r162 golden (bit-for-bit)', () => {
  for (const [group, cases] of Object.entries(GOLDEN)) {
    it(`${group} — ${cases.length} fixed-input cases`, () => {
      const build = BUILDERS[group]
      expect(build, `no builder for golden group ${group}`).toBeTruthy()
      for (const c of cases) {
        const mine = build(c.inputs)
        expectExact(mine.positions, c.positions)
        expectExact(mine.indices, c.indices)
      }
    })
  }
})
