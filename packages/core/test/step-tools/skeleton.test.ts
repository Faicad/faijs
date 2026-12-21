/** @vitest-environment node */
import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine, createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { asPartName } from '../../src/identity'
import { generateFaijsSkeleton, checkStaticGate, type FaijsSkeletonInput } from '../../src/step-tools'

beforeAll(async () => {
  await registerOcctBrepEngine()
})

async function runSkeleton(code: string) {
  const runtime = createRuntime(createNodePorts())
  const res = await runtime.execute(code)
  expect(res.failedAt, JSON.stringify(res.failedAt)).toBeUndefined()
  const shape = res.outputs.get(asPartName('part')) ?? [...res.outputs.values()][0]
  expect(shape).toBeTruthy()
  return shape
}

describe('generateFaijsSkeleton', () => {
  it('generates runnable skeleton passing static gate for multi-solid overview', async () => {
    const overview = {
      schemaVersion: 'step-overview@1' as const,
      source: { filename: 'demo.step', bytes: 10, sha256: 'a'.repeat(64), sourceUnits: 'mm', solidCount: 4 },
      solids: [
        // 两个等尺寸重复件（不同质心位置）：应共享唯一原型函数 + 平移实例
        { index: 0, volume: 1000, area: 600, com: [5, 5, 5] as [number, number, number], bbox: [0, 0, 0, 10, 10, 10] as [number, number, number, number, number, number], faceCount: 6, edgeCount: 12 },
        { index: 1, volume: 1000, area: 600, com: [25, 5, 5] as [number, number, number], bbox: [20, 0, 0, 30, 10, 10] as [number, number, number, number, number, number], faceCount: 6, edgeCount: 12 },
        // 一个显式原型重复件
        { index: 2, name: 'pin', prototype: 'pin', volume: 78.54, com: [0, 0, 0] as [number, number, number], bbox: [-1, -1, 0, 1, 1, 3] as [number, number, number, number, number, number], faceCount: 3, edgeCount: 2 },
        { index: 3, name: 'pin2', prototype: 'pin', volume: 78.54, com: [10, 0, 0] as [number, number, number], bbox: [9, -1, 0, 11, 1, 3] as [number, number, number, number, number, number], faceCount: 3, edgeCount: 2 },
      ],
    } as unknown as FaijsSkeletonInput & { schemaVersion: string }

    const code = generateFaijsSkeleton(overview as never)
    expect(checkStaticGate(code)).toEqual({ ok: true, violations: [] })
    expect(code).toContain('const PARAMS = {')
    expect(code).toContain('const solidIndex = {')
    expect(code).toContain('cad.compound({ members })')
    expect(code).toContain('const part = cad.compound({ members })')
    // 重复件只生成一个共享原型函数（无复制粘贴）
    const protoFns = code.match(/^function make_prototype\d+\(p\) \{/gm) ?? []
    expect(protoFns).toHaveLength(1)
    const pinFns = code.match(/^function make_pin\(p\) \{/gm) ?? []
    expect(pinFns).toHaveLength(1)
    // 2 个 box 实例 + 2 个 pin 实例
    expect(code).toContain('cad.translate(make_prototype0(PARAMS.proto0), [20, 0, 0])')
    expect(code).toContain('cad.translate(make_pin(PARAMS.proto1), [10, 0, 0])')
    // 禁用语法
    expect(code).not.toMatch(/\b(?:for|while)\s*\(/)
    expect(code).not.toContain('console.log(')
    // 弧度契约注释
    expect(code).toContain('radians')

    const shape = await runSkeleton(code)
    expect(shape).toBeTruthy()
  })

  it('generates single-solid skeleton without compound wrapper', async () => {
    const input: FaijsSkeletonInput = {
      solids: [{ index: 0, name: 'base', volume: 1000, bbox: [0, 0, 0, 10, 10, 10], com: [5, 5, 5], faceCount: 6 }],
    }
    const code = generateFaijsSkeleton(input)
    expect(checkStaticGate(code).ok).toBe(true)
    expect(code).toContain('const part = members[0]')
    expect(code).not.toContain('cad.compound({ members })')
    await runSkeleton(code)
  })

  it('rejects empty solid list with clear error', () => {
    expect(() => generateFaijsSkeleton({ solids: [] })).toThrow(/E_SKELETON_NO_SOLIDS/)
  })
})