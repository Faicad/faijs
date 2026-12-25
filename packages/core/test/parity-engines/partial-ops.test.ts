/**
 * @vitest-environment node
 *
 * P2-2 partial op 收敛：`CAD_PARTIAL_MEMBERS` 目前只有 chamfer / loft 两项。
 * 本文件把两类事实钉死：
 * 1. 静态预检 `analyzeEngineCompatibility`：smlib 上返回 partial，occt 上返回 ok；
 *    `--strict` 必须把 partial 作为阻塞项（CLI 非零退出 + JSON 带 engine 段）；
 * 2. 运行期输入子空间分类器：逐项枚举已支持 / 明确拒绝 / 已知语义差异输入，
 *    避免「能跑就算支持」；新增输入子空间时在此登记预期结果。
 */

import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAD_PARTIAL_MEMBERS } from '../../src/api/cad-kernel-map'
import { analyzeEngineCompatibility } from '../../src/cad-runtime/engine-check'
import { cliMain } from '../../src/node-host/cli'
import { runScriptOnEngine, type EngineRunResult } from '../support/engine-parity'

const CHAMFER_SUBSET = [
  'let a = cad.box(20, 10, 10)',
  "let part = cad.chamfer(a, { edges: '>Z', type: 'equal', width: 1.5 })",
  'part.keep()',
].join('\n')

const CHAMFER_FULL_SET = [
  'let a = cad.box(20, 10, 10)',
  'let es = cad.edges(a)',
  "let part = cad.chamfer(a, { edges: es, type: 'equal', width: 1.5 })",
  'part.keep()',
].join('\n')

const LOFT_OPEN = [
  'let s0 = cad.wire([[-4,-3,0],[4,-3,0],[4,3,0],[-4,3,0]], { closed: true })',
  'let s1 = cad.wire([[-6,-4,8],[6,-4,8],[6,4,8],[-6,4,8]], { closed: true })',
  'let part = cad.loft([s0, s1])',
  'part.keep()',
].join('\n')

const LOFT_CLOSED_TWO = [
  'let s0 = cad.wire([[-4,-3,0],[4,-3,0],[4,3,0],[-4,3,0]], { closed: true })',
  'let s1 = cad.wire([[-6,-4,8],[6,-4,8],[6,4,8],[-6,4,8]], { closed: true })',
  'let part = cad.loft([s0, s1], { closed: true })',
  'part.keep()',
].join('\n')

function errorText(r: Extract<EngineRunResult, { ok: false }>): string {
  return `${r.code ?? ''} ${r.message}`
}

describe('P2-2 partial op 分类器（chamfer / loft）', () => {
  it('CAD_PARTIAL_MEMBERS 与静态预检：smlib 上为 partial，occt 上为 ok', () => {
    expect([...CAD_PARTIAL_MEMBERS].sort()).toEqual(['chamfer', 'loft'])
    const calls = [
      { callee: 'chamfer', namespace: 'cad', line: 2 },
      { callee: 'loft', namespace: 'cad', line: 3 },
      { callee: 'box', namespace: 'cad', line: 1 },
    ]
    const smlib = analyzeEngineCompatibility(calls, 'smlib')
    expect(smlib.verdict).toBe('partial')
    expect(smlib.statements.find((s) => s.callee === 'chamfer')?.status).toBe('partial')
    expect(smlib.statements.find((s) => s.callee === 'loft')?.status).toBe('partial')
    expect(smlib.statements.find((s) => s.callee === 'box')?.status).toBe('ok')

    const occt = analyzeEngineCompatibility(calls, 'occt')
    expect(occt.verdict).toBe('ok')
    expect(occt.statements.every((s) => s.status === 'ok')).toBe(true)
  })

  it('chamfer 局部选边：occt 成功且解析体积 1937 / 10 面；smlib 明确拒绝 E_CHAMFER_NO_PER_EDGE', async () => {
    const occt = await runScriptOnEngine('occt', CHAMFER_SUBSET)
    expect(occt.ok, occt.ok ? '' : errorText(occt)).toBe(true)
    if (!occt.ok) return
    // 20×10×10 = 2000；顶面 4 条边 chamfer(1.5, equal) 去 4 个角修正后体积 1937，面数 6+4=10。
    expect(occt.metrics.volume).toBeCloseTo(1937, 3)
    expect(occt.metrics.nFaces).toBe(10)
    expect(occt.metrics.nEdges).toBe(20)
    expect(occt.metrics.isValid).toBe(true)

    const smlib = await runScriptOnEngine('smlib', CHAMFER_SUBSET)
    expect(smlib.ok).toBe(false)
    if (smlib.ok) return
    expect(errorText(smlib)).toContain('E_CHAMFER_NO_PER_EDGE')
    expect(smlib.message).toMatch(/请求 4 条边.*共 12 条/)
  })

  it('chamfer 全边集合裁决：OCCT 26 面/体积符合解析真值（权威），smlib 18 面/体积偏大属错误几何 → 维持 partial、不参与对拍', async () => {
    const occt = await runScriptOnEngine('occt', CHAMFER_FULL_SET)
    expect(occt.ok, occt.ok ? '' : errorText(occt)).toBe(true)
    if (!occt.ok) return
    const smlib = await runScriptOnEngine('smlib', CHAMFER_FULL_SET)
    expect(smlib.ok, smlib.ok ? '' : errorText(smlib)).toBe(true)
    if (!smlib.ok) return

    // 解析真值（20×10×10 盒，12 条棱全倒角 width=1.5）：
    //   V = abc − 2w²(a+b+c) + (16/3)w³ = 2000 − 180 + 18 = 1838
    //   面数 = 6 八边形大面 + 12 倒角矩形面 + 8 顶角三角面 = 26
    //   已用 40×30×20 / width=2 交叉验证：24000 − 720 + 128/3 = 23322.6667（OCCT 实测一致）
    const a = 20, b = 10, c = 10, w = 1.5
    const truthVolume = a * b * c - 2 * w * w * (a + b + c) + (16 / 3) * w ** 3
    expect(truthVolume).toBeCloseTo(1838, 9)
    expect(occt.metrics.nFaces).toBe(26)
    expect(occt.metrics.volume).toBeCloseTo(truthVolume, 4)
    expect(occt.metrics.isValid).toBe(true)

    // smlib：18 面（缺 8 个顶角三角面），体积 1917.1595 偏离解析真值 4.3% —— 判定为 smlib 侧错误几何，
    // 不修改 OCCT 去迁就；chamfer 在 smlib 上保持 partial，不作为双引擎对拍通过项。
    expect(smlib.metrics.nFaces).toBe(18)
    expect(smlib.metrics.isValid).toBe(true)
    const smlibRel = Math.abs(smlib.metrics.volume - truthVolume) / truthVolume
    expect(smlibRel).toBeGreaterThan(0.04)
    const rel = Math.abs(smlib.metrics.volume - occt.metrics.volume) / occt.metrics.volume
    expect(rel).toBeGreaterThan(0.02)
  })

  it('loft 两截面 open：双引擎成功且体积/面积/质心/bbox/面边数完整一致', async () => {
    const occt = await runScriptOnEngine('occt', LOFT_OPEN)
    expect(occt.ok, occt.ok ? '' : errorText(occt)).toBe(true)
    if (!occt.ok) return
    const smlib = await runScriptOnEngine('smlib', LOFT_OPEN)
    expect(smlib.ok, smlib.ok ? '' : errorText(smlib)).toBe(true)
    if (!smlib.ok) return

    const o = occt.metrics
    const s = smlib.metrics
    expect(Math.abs(s.volume - o.volume) / Math.max(Math.abs(o.volume), 1)).toBeLessThanOrEqual(2e-4)
    expect(Math.abs(s.area - o.area) / Math.max(Math.abs(o.area), 1)).toBeLessThanOrEqual(1e-3)
    expect(Math.abs(s.centroid.x - o.centroid.x)).toBeLessThanOrEqual(5e-3)
    expect(Math.abs(s.centroid.y - o.centroid.y)).toBeLessThanOrEqual(5e-3)
    expect(Math.abs(s.centroid.z - o.centroid.z)).toBeLessThanOrEqual(5e-3)
    expect(s.nFaces).toBe(o.nFaces)
    expect(s.nEdges).toBe(o.nEdges)
    expect(s.nSolids).toBe(o.nSolids)
    expect(o.isValid).toBe(true)
    expect(s.isValid).toBe(true)
  })

  it('loft closed 两截面：双引擎给同一稳定错误码 E_LOFT_CLOSED_SECTIONS', async () => {
    const occt = await runScriptOnEngine('occt', LOFT_CLOSED_TWO)
    expect(occt.ok).toBe(false)
    if (occt.ok) return
    expect(errorText(occt)).toContain('E_LOFT_CLOSED_SECTIONS')

    const smlib = await runScriptOnEngine('smlib', LOFT_CLOSED_TWO)
    expect(smlib.ok).toBe(false)
    if (smlib.ok) return
    expect(errorText(smlib)).toContain('E_LOFT_CLOSED_SECTIONS')
  }, 120_000)

  it('CLI check --engine smlib --strict：partial 语句非零退出，JSON 含 engine.verdict=partial', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'faijs-p2-2-'))
    const scriptPath = join(dir, 'partial-chamfer.fjs')
    const jsonPath = join(dir, 'report.json')
    try {
      writeFileSync(scriptPath, CHAMFER_SUBSET, 'utf8')
      const exitCode = await cliMain([
        'node',
        'cli.ts',
        'check',
        scriptPath,
        '--engine',
        'smlib',
        '--strict',
        '--json',
        jsonPath,
      ])
      expect(exitCode).not.toBe(0)
      const report = JSON.parse(readFileSync(jsonPath, 'utf8')) as {
        ok: boolean
        errors: Array<{ stage: string; message: string }>
        engine?: { engine: string; verdict: string; statements: Array<{ callee: string; status: string }> }
      }
      expect(report.ok).toBe(false)
      expect(report.engine?.engine).toBe('smlib')
      expect(report.engine?.verdict).toBe('partial')
      expect(report.engine?.statements.some((s) => s.callee === 'chamfer' && s.status === 'partial')).toBe(true)
      expect(report.errors.some((e) => e.stage === 'engine' && e.message.includes('partial'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})