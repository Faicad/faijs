/**
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

describe('FA-10: profile arc example JSDoc', () => {
  it('documents explicit DEGREE on arc angles with the fixed note', () => {
    const src = readFileSync(fileURLToPath(new URL('../../src/api/profile.ts', import.meta.url)), 'utf8')
    expect(src).toContain('startAngle: 0 * DEGREE, endAngle: 180 * DEGREE')
    expect(src).toContain('kind: \'line\', x1: -10, y1: 0, x2: 10, y2: 0')
    expect(src).toContain('const f = cad.profile({ contours: [loop] })')
    expect(src).toContain('// 角度槽位显式带单位：脚本面角度基准是度（DEGREE），* RADIAN 也可用于显式弧度；裸数字/裸弧度表达式会走角度猜测并可能产生 W_ANGLE_GUESS。')
    expect(src).not.toContain('startAngle: 0,')
  })
})