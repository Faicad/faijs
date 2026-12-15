/**
 * assembly — 装配型 CLI 的契约测试。
 *
 * 钉三件事（都是「包结构改了就会静默坏」的地方）：
 * 1. `createAssembledLibs()` 给出 gears / sheetmetal / fasteners，**且不含 cam**
 *    （cam 在测试阶段，不随 CLI 发布）；
 * 2. `createAssembledPorts()` 真的把网格面端上来了（`meshNamespace` / csg / sdf），
 *    否则 `cad_mesh` 在脚本里是未知标识符；
 * 3. `check` 与 `run` 看到**同一个**命名空间：`check` 期 unknown-op 守卫必须认得
 *    `cad_mesh.*`，不能对一份可跑脚本报 unknown。
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliCheck, cliRun } from '@faicad/faijs/node'
import { LIB_BINDINGS, createAssembledLibs, createAssembledPorts, runFaijsCli } from '../src/index'

let workDir: string

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'faijs-cli-'))
})

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

function writeScript(name: string, lines: string[]): string {
  const p = join(workDir, name)
  writeFileSync(p, lines.join('\n'), 'utf-8')
  return p
}

describe('createAssembledLibs()', () => {
  it('binds gears / sheetmetal / fasteners in that order', () => {
    expect(LIB_BINDINGS).toEqual(['gears', 'sheetmetal', 'fasteners'])
    expect(Object.keys(createAssembledLibs())).toEqual([...LIB_BINDINGS])
  })

  it('every binding is a non-empty namespace of functions', () => {
    for (const [name, ns] of Object.entries(createAssembledLibs())) {
      const fns = Object.values(ns as Record<string, unknown>).filter((v) => typeof v === 'function')
      expect(fns.length, `${name} exposes no functions`).toBeGreaterThan(0)
    }
  })

  it('does NOT bind cam (still test-stage, not shipped with the CLI)', () => {
    const libs = createAssembledLibs()
    expect(Object.keys(libs)).not.toContain('cam')
    expect(Object.keys(libs)).not.toContain('cad')
    expect(Object.keys(libs)).not.toContain('cad_mesh')
  })
})

describe('createAssembledPorts()', () => {
  it('carries the mesh namespace, csg and sdf ports', () => {
    const ports = createAssembledPorts()
    expect(ports.meshNamespace).toBeDefined()
    expect(typeof (ports.meshNamespace as Record<string, unknown>).fromBrep).toBe('function')
    expect(ports.csg).toBeDefined()
    expect(ports.sdf).toBeDefined()
  })
})

describe('check sees the assembled namespace', () => {
  it('accepts a script that calls cad_mesh ops (guard knows the mesh namespace)', () => {
    const file = writeScript('mesh-script.fai.js', [
      'let b = cad.box(20, 20, 5, { align: "min" })',
      'let m = cad_mesh.fromBrep(b)',
    ])
    const result = cliCheck(file, { libs: createAssembledLibs(), ports: createAssembledPorts() })
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('accepts a script that calls a library binding (gears) — the namespace is registered, not just its op names', () => {
    // 回归：`cliCheck` 曾经只把 libs 的键名塞进 unknown-op 的 known 集，却没用 libs
    // 装配 check 期的运行时，于是 `gears.spurGear(...)` 被判 SEC_FREE_IDENT ——
    // 「run 能跑、check 说不是合法脚本」。
    const file = writeScript('gears-script.fai.js', [
      'let wheel = gears.spurGear({ module: 2, teeth_number: 12, width: 6 })',
    ])
    const result = cliCheck(file, { libs: createAssembledLibs(), ports: createAssembledPorts() })
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('without the mesh ports a mesh script is rejected as an unknown namespace (SEC_FREE_IDENT)', () => {
    const file = writeScript('mesh-no-ports.fai.js', [
      'let b = cad.box(20, 20, 5, { align: "min" })',
      'let m = cad_mesh.fromBrep(b)',
    ])
    const result = cliCheck(file, { libs: createAssembledLibs() })
    expect(result.ok).toBe(false)
    expect(result.errors.map((e) => e.message).join('\n')).toMatch(/SEC_FREE_IDENT|cad_mesh/)
  })

  it('GOTCHA: a misspelled member op on cad_mesh passes check — only run catches it', () => {
    // 与直觉不符但**是设计**：`cad_mesh.fromBrepX(…)` 的 callee 带 packageName，
    // unknown-op 守卫的过滤条件（packageName === undefined）把它排除在外——库侧的
    // 成员调用存在性由真跑兜底。这里把真实行为钉成测试，避免后人把它当 bug 改坏，
    // 也避免有人误以为 check 能拦住拼错的网格 op。
    const file = writeScript('mesh-typo.fai.js', [
      'let b = cad.box(20, 20, 5, { align: "min" })',
      'let m = cad_mesh.fromBrepX(b)',
    ])
    const result = cliCheck(file, { libs: createAssembledLibs(), ports: createAssembledPorts() })
    expect(result.ok).toBe(true)
  })
})

describe('run through the assembled CLI', () => {
  it('names the missing mesh member and suggests the real one', async () => {
    const file = writeScript('mesh-typo-run.fai.js', [
      'let b = cad.box(20, 20, 5, { align: "min" })',
      'let m = cad_mesh.fromBrepX(b)',
    ])
    const out = join(workDir, 'mesh-typo.step')
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    let result: Awaited<ReturnType<typeof cliRun>>
    try {
      result = await cliRun(file, out, { libs: createAssembledLibs(), ports: createAssembledPorts() })
    } finally {
      stdout.mockRestore()
      stderr.mockRestore()
    }
    expect(result.ok).toBe(false)
    // 命名空间 + 缺的成员 + 候选 + 成员名单，一次性给全
    expect(result.error).toContain('E_UNKNOWN_MEMBER: cad_mesh has no "fromBrepX"')
    expect(result.error).toContain('did you mean "fromBrep"')
    expect(result.error).toMatch(/callable name\(s\) in cad_mesh:/)
    // 源码上下文：三行、出错行带 `>` 且居中
    expect(result.error).toMatch(/\n {2}> 2 \| let m = cad_mesh\.fromBrepX\(b\)/)
  })

  it('builds a gear, unions it with a box and converts to a mesh in one script', async () => {
    const file = writeScript('gear-part.fai.js', [
      'let base = cad.box(40, 20, 4, { align: "min" })',
      'let wheel = gears.spurGear({ module: 2, teeth_number: 16, width: 6 })',
      'let part = cad.union(base, wheel)',
      'let mesh = cad_mesh.fromBrep(part)',
    ])
    const out = join(workDir, 'gear-part.step')
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    let code: number
    try {
      code = await runFaijsCli(['node', 'faijs', 'run', file, '--out', out])
    } finally {
      stdout.mockRestore()
      stderr.mockRestore()
    }
    expect(code).toBe(0)
    const step = readFileSync(out, 'utf-8')
    expect(step).toContain('ADVANCED_FACE')
    expect(step).not.toContain('POLY_FACE')
  })
})