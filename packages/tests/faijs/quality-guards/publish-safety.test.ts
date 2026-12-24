/**
 * publish-safety.test.ts — P3-4 / D8 发布晋级安全与类型测试同步守卫的离线测试。
 *
 * 铁律：所有测试**绝不触达真实 npm registry**，全部走本地 mock fetch / 注入 runNpm / 临时目录。
 */

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..')

async function loadMod<T = any>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ pathToFileURL(path.join(REPO_ROOT, 'scripts', fileName)).href)) as T
}

interface MockEnv {
  state: Record<string, { latest: string; next: string }>
  npmCalls: string[][]
  installSmokeCalls: number
}

function makeMockDeps(version: string, hooks?: { failSmoke?: boolean; failPromoteFor?: string; installFail?: boolean }) {
  const state: Record<string, { latest: string; next: string }> = {
    '@faicad/faijs': { latest: '0.1.0-old', next: version },
    '@faicad/faijs-all': { latest: '0.1.0-old', next: version },
  }
  const env: MockEnv = { state, npmCalls: [], installSmokeCalls: 0 }
  const deps = {
    fetchJson: async (url: string): Promise<Record<string, unknown>> => {
      for (const pkg of Object.keys(state)) {
        const enc = encodeURIComponent(pkg)
        if (url.endsWith(`/${enc}/${version}`)) return { name: pkg, version }
        if (url.endsWith(`/${enc}`)) return { name: pkg, 'dist-tags': { next: state[pkg].next, latest: state[pkg].latest } }
      }
      throw new Error('unexpected mock fetch url: ' + url)
    },
    installSmoke: async () => {
      env.installSmokeCalls++
      if (hooks?.failSmoke) throw new Error('registry consumer smoke failed (exit=1) — simulated')
    },
    runNpm: (args: string[]) => {
      env.npmCalls.push(args)
      if (args[0] === 'dist-tag' && args[1] === 'add') {
        const spec = args[2]
        for (const pkg of Object.keys(state)) {
          if (spec === `${pkg}@${version}`) {
            if (hooks?.failPromoteFor === pkg) throw new Error(`ETIMEDOUT registry 503 for ${pkg}`)
            state[pkg].latest = version
            return
          }
        }
        throw new Error('unexpected dist-tag spec: ' + spec)
      }
      throw new Error('unexpected npm invocation in test: ' + args.join(' '))
    },
  }
  return { env, deps }
}

describe('publish-registry-verify 晋级安全（离线注入）', () => {
  it('非 dry-run 禁 SkipCI；smoke/staging 失败与 promotion 决策矩阵严格阻断', async () => {
    const m = await loadMod('publish-registry-verify.mjs')
    expect(() => m.assertPublishSafetyArgs({ skipCI: true, dryRun: false })).toThrow(/E_PUBLISH_SKIP_CI_FORBIDDEN/)
    expect(m.assertPublishSafetyArgs({ skipCI: true, dryRun: true })).toBe(true)
    expect(m.assertPublishSafetyArgs({ skipCI: false, dryRun: false })).toBe(true)
    expect(m.decidePromotion({ stagingOk: true, smokeOk: false }).promote).toBe(false)
    expect(m.decidePromotion({ stagingOk: false, smokeOk: true }).promote).toBe(false)
    expect(m.decidePromotion({ stagingOk: true, smokeOk: true, promoteError: 'boom' }).promote).toBe(false)
    expect(m.decidePromotion({ stagingOk: true, smokeOk: true }).promote).toBe(true)
    expect(m.PUBLISH_PACKAGES).toEqual(['@faicad/faijs', '@faicad/faijs-all'])
  })

  it('registry 消费冒烟失败 → verifyAndPromote 非零抛错且 0 次 dist-tag 调用（latest 不动）', async () => {
    const m = await loadMod('publish-registry-verify.mjs')
    const version = '0.99.0-test1'
    const { env, deps } = makeMockDeps(version, { failSmoke: true })
    await expect(
      m.verifyAndPromote({ version, registry: 'http://mock.local/', attempts: 2, delayMs: 1 }, deps),
    ).rejects.toThrow(/smoke failed/)
    expect(env.npmCalls).toHaveLength(0)
    expect(env.state['@faicad/faijs'].latest).toBe('0.1.0-old')
    expect(env.state['@faicad/faijs-all'].latest).toBe('0.1.0-old')
  })

  it('staging dist-tag next 不指向目标版本 → 拒绝安装/晋级（防未发布到 next 即晋级）', async () => {
    const m = await loadMod('publish-registry-verify.mjs')
    const version = '0.99.0-test2'
    const { env, deps } = makeMockDeps(version)
    deps.fetchJson = async (url: string): Promise<Record<string, unknown>> => {
      if (url.endsWith(`/${encodeURIComponent('@faicad/faijs')}`)) {
        return { 'dist-tags': { next: '0.0.1-other', latest: '0.1.0-old' } }
      }
      for (const pkg of m.PUBLISH_PACKAGES) {
        if (url.endsWith(`/${encodeURIComponent(pkg)}/${version}`)) return { name: pkg, version }
        if (url.endsWith(`/${encodeURIComponent(pkg)}`)) return { name: pkg, 'dist-tags': { next: version } }
      }
      throw new Error('bad url ' + url)
    }
    await expect(
      m.verifyAndPromote({ version, registry: 'http://mock.local/', attempts: 2, delayMs: 1 }, deps),
    ).rejects.toThrow(/staging tag next does not point to/)
    expect(env.installSmokeCalls).toBe(0)
    expect(env.npmCalls).toHaveLength(0)
  })

  it('--no-promote 仅验证不晋级：冒烟通过后 0 次 dist-tag', async () => {
    const m = await loadMod('publish-registry-verify.mjs')
    const version = '0.99.0-test3'
    const { env, deps } = makeMockDeps(version)
    const res = await m.verifyAndPromote(
      { version, registry: 'http://mock.local/', noPromote: true, attempts: 2, delayMs: 1 },
      deps,
    )
    expect(res).toEqual({ promoted: false, version })
    expect(env.installSmokeCalls).toBe(1)
    expect(env.npmCalls).toHaveLength(0)
  })

  it('正常晋级：两包均通过 registry 冒烟后才 dist-tag add 两包并轮询确认 latest', async () => {
    const m = await loadMod('publish-registry-verify.mjs')
    const version = '0.99.0-test4'
    const { env, deps } = makeMockDeps(version)
    const res = await m.verifyAndPromote({ version, registry: 'http://mock.local/', attempts: 2, delayMs: 1 }, deps)
    expect(res).toEqual({ promoted: true, version })
    expect(env.npmCalls.filter((c) => c[0] === 'dist-tag')).toHaveLength(2)
    expect(env.state['@faicad/faijs'].latest).toBe(version)
    expect(env.state['@faicad/faijs-all'].latest).toBe(version)
  })

  it('部分晋级失败（第二包 dist-tag 持续失败）→ 重试 3 次后抛带 RECOVERY RUNBOOK 的非静默错误', async () => {
    const m = await loadMod('publish-registry-verify.mjs')
    const version = '0.99.0-test5'
    const { env, deps } = makeMockDeps(version, { failPromoteFor: '@faicad/faijs-all' })
    await expect(
      m.verifyAndPromote({ version, registry: 'http://mock.local/', attempts: 2, delayMs: 1 }, deps),
    ).rejects.toThrow(/RECOVERY RUNBOOK[\s\S]*--version=0\.99\.0-test5/)
    // 第一包成功 1 次 + 第二包重试 3 次 = 4 次 dist-tag 尝试；第二包 latest 仍保持旧值
    expect(env.npmCalls.filter((c) => c[0] === 'dist-tag')).toHaveLength(4)
    expect(env.state['@faicad/faijs'].latest).toBe(version)
    expect(env.state['@faicad/faijs-all'].latest).toBe('0.1.0-old')
  })

  it('守卫清单防呆：STATIC_GUARDS 中引用 publish-registry-verify.mjs 时参数必须含 --self-test', async () => {
    const m = await loadMod('quality-manifest.mjs')
    const hit = m.STATIC_GUARDS.filter((g: { args: string[] }) =>
      g.args.some((a) => a.includes('publish-registry-verify.mjs')),
    )
    expect(hit.length).toBeGreaterThan(0)
    for (const g of hit) {
      expect(g.args).toContain('--self-test')
      expect(g.selfTest).toBeUndefined()
    }
  })
})

describe('npm pack --json 解析与 type-tests 生成守卫', () => {
  it('extractPackEntry 同时兼容 npm≤11 数组、npm12 名称映射对象、单对象；畸形输入报错', async () => {
    const { extractPackEntry } = await loadMod('pack-smoke.mjs')
    const entry = { filename: 'x.tgz', files: [{ path: 'package.json' }] }
    expect(extractPackEntry([entry])).toBe(entry)
    expect(extractPackEntry({ '@faicad/faijs': entry })).toBe(entry)
    expect(extractPackEntry(entry)).toBe(entry)
    expect(() => extractPackEntry({})).toThrow(/missing files array/)
    expect(() => extractPackEntry([])).toThrow(/missing files array/)
    expect(() => extractPackEntry(null)).toThrow(/missing files array/)
  })

  it('gen-type-tests：真实仓库 --check 无漂移；临时目录篡改与缺文件均被 checkFiles 检出', async () => {
    const m = await loadMod('gen-type-tests.mjs')
    const rendered = m.renderTypeTestFiles(REPO_ROOT)
    // 与 package.json exports 实时计数交叉校验，避免新增公开子路径时硬编码基线假红
    const corePkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'packages/core/package.json'), 'utf8'))
    expect(rendered.expectedCount).toBe(Object.keys(corePkg.exports || {}).filter((k: string) => !k.includes('*')).length)
    expect(rendered.concreteCount).toBeGreaterThan(rendered.expectedCount)
    expect(m.checkFiles(rendered.files, REPO_ROOT)).toEqual([])

    // 验证 tsconfig 中全部具体子路径都在 paths 中有精确映射
    const tsCfg = JSON.parse(rendered.files['tsconfig.type-tests.json'])
    const subPathKeys = Object.keys(tsCfg.compilerOptions.paths).filter((k: string) =>
      k === '@faicad/faijs' || (k.startsWith('@faicad/faijs/') && !k.endsWith('/*')),
    )
    expect(subPathKeys).toHaveLength(rendered.concreteCount)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-type-tests-test-'))
    try {
      // 1) 缺文件 → 两者均 stale
      expect(m.checkFiles(rendered.files, tmp).sort()).toEqual(Object.keys(rendered.files).sort())
      for (const [rel, text] of Object.entries<string>(rendered.files)) {
        const p = path.join(tmp, rel)
        fs.mkdirSync(path.dirname(p), { recursive: true })
        fs.writeFileSync(p, text)
      }
      expect(m.checkFiles(rendered.files, tmp)).toEqual([])
      // 2) 篡改其一 → 只报被篡改文件
      fs.appendFileSync(path.join(tmp, 'tsconfig.type-tests.json'), ' ')
      expect(m.checkFiles(rendered.files, tmp)).toEqual(['tsconfig.type-tests.json'])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
