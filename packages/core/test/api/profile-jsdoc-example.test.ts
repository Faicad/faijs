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
    expect(src).toContain('// 角度槽位显式带单位：脚本面角度基准是弧度；按度写请用 DEGREE(x) 或 x * DEGREE。')
    expect(src).not.toContain('startAngle: 0,')
  })
})