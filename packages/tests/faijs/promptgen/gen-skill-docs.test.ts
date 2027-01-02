/**
 * gen-skill-docs.test.ts
 *
 * 锁定 `scripts/gen-skill-docs.ts` 生成的纯 API 参考输出不变式（提示词原始材料）。
 * 这些不变式替代了已删除的 `skills/*.md` 文件与 `gen-skill-docs --check`：
 * 手册不再落盘进开源仓库，但「生成出来的内容满足消费方（ai-gateway）的守卫
 * 与章节完整性」必须由测试持续保证。
 *
 * 注意：总体性介绍（What is faijs / Script Structure / Key Concepts / Unit System /
 * Available Libraries）已移至 ai-gateway 的 `prompts/partials/faijs-overview.md`，
 * 不再由本生成器产出，故不再在此断言。
 *
 * 覆盖：
 *   1. 两份参考（smlib / occt）均含必需章节：cad.createSketch、Editor 扩展 ops、
 *      Shape 实例方法（含 setColor）、@faicad/sheetmetal 库。
 *   2. bucket 过滤：smlib 参考不含 `[OCCT only]` op，occt 参考不含 `[smlib only]` op。
 *   3. 内容守卫：无 `{{`；无 `cad.edgeRef(` / `cad.faceRef(` 调用形态。
 *   4. BANNER 标记：含 `the runtime BREP engine is **smlib**` / `**occt**`
 *      （ai-gateway sync 的 KERNEL_BANNER_MARKER 守卫依赖，防拷反）。
 *   5. 确定性：同一次调用输出逐字节稳定。
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { collectSkillDocData, generateApiReference, stripInternalRefs } from '../../../../scripts/gen-skill-docs'
import { createApiNamespace } from '../../../../packages/core/src/api/api-namespace'

describe('generateApiReference', () => {
  it('smlib 参考含必需章节（sketch、editor ops、外观 API、sheetmetal 库）', () => {
    const doc = generateApiReference('smlib')
    expect(doc).toContain('## Sketch')
    expect(doc).toContain('## Editor Extension Ops')
    expect(doc).toContain('## Shape Instance Methods')
    expect(doc).toContain('setColor')
    expect(doc).toContain('@faicad/sheetmetal — Sheet-Metal CAD Domain')
  })

  it('occt 参考含必需章节（sketch、editor ops、外观 API、sheetmetal 库）', () => {
    const doc = generateApiReference('occt')
    expect(doc).toContain('## Sketch')
    expect(doc).toContain('## Editor Extension Ops')
    expect(doc).toContain('## Shape Instance Methods')
    expect(doc).toContain('setColor')
    expect(doc).toContain('@faicad/sheetmetal — Sheet-Metal CAD Domain')
  })

  it('bucket 过滤：smlib 参考不含 [OCCT only] op，occt 参考不含 [smlib only] op', () => {
    const smlib = generateApiReference('smlib')
    const occt = generateApiReference('occt')
    expect(smlib).not.toContain('`[OCCT only]`')
    expect(occt).not.toContain('`[smlib only]`')
  })

  it('内容守卫：无 {{ 占位符，无 cad.edgeRef( / cad.faceRef( 调用形态', () => {
    const smlib = generateApiReference('smlib')
    const occt = generateApiReference('occt')
    for (const doc of [smlib, occt]) {
      expect(doc).not.toContain('{{')
      expect(doc).not.toContain('cad.edgeRef(')
      expect(doc).not.toContain('cad.faceRef(')
    }
  })

  it('BANNER 标记：含 the runtime BREP engine is **smlib** / **occt**（sync 守卫依赖）', () => {
    const smlib = generateApiReference('smlib')
    const occt = generateApiReference('occt')
    expect(smlib).toContain('the runtime BREP engine is **smlib**')
    expect(occt).toContain('the runtime BREP engine is **occt**')
  })

  it('确定性：同一次调用输出逐字节稳定', () => {
    const a = generateApiReference('smlib')
    const b = generateApiReference('smlib')
    expect(a).toBe(b)
  })

  it('完备性：cad 命名空间内所有应渲染的 op 都必须以 "### `name(...)`" 条目出现在参考中（防整段被守卫静默丢弃）', () => {
    // 2026-10-22 回归：script-face 段守卫找 '####' 而 renderOpEntry 输出 '###'，
    // 导致 "Generated Script-Face Ops" 整段（含 linearPattern 等全部阵列 op）
    // 被静默丢弃。此测试不针对特定 op 名，而是锁住不变式本身：
    // 运行时命名空间 ∩ engine buckets 中凡 bucket 允许渲染的 op，
    // 手册里必须存在它的条目标题；新加 op 忘写文档也会在此报错。
    const data = collectSkillDocData()
    const ns: Record<string, unknown> = createApiNamespace()
    const namespaceKeys = new Set(
      Object.keys(ns).filter(k => k !== 'contractVersion' && typeof ns[k] === 'function'),
    )
    const keep = (bucket: string, target: 'occt' | 'smlib'): boolean =>
      bucket === 'common' ||
      (target === 'occt' && bucket === 'occt-only') ||
      (target === 'smlib' && bucket === 'smlib-only')

    for (const target of ['occt', 'smlib'] as const) {
      const doc = generateApiReference(target)
      const missing: string[] = []
      for (const [name, bucket] of data.buckets) {
        if (!namespaceKeys.has(name)) continue
        if (!data.opDocs.has(name)) continue // 无 JSDoc 的 op 由 --print 的 WARNING 口径另行跟踪
        if (!keep(bucket, target)) continue
        if (!doc.includes(`### \`${name}(`)) missing.push(name)
      }
      expect(missing, `${target} 参考缺失文档条目的 op`).toEqual([])
    }
  })

  it('script-face ops（阵列等生成 op）必须在两份参考中都有文档条目', () => {
    // 阵列 op 全部走 SCRIPT_FACE_OPS 通道，历史上正是这一通道被整段丢弃；
    // 保留具名断言作为最小可读锚点。
    for (const name of ['linearPattern', 'circularPattern', 'gridPattern', 'rectangularPattern', 'mirrorJoin']) {
      expect(generateApiReference('occt')).toContain(`### \`${name}(`)
      expect(generateApiReference('smlib')).toContain(`### \`${name}(`)
    }
  })

  it('无内部文档引用（§/设计条目号/裁决/Phase/方案日期），且不误伤合法内容', () => {
    // 2026-10-22：手册的读者是上游模型，拿不到 faijs 内部规格文档，
    // "§4.1"、"D8 R2"、"裁决 3"、"Phase 3 L3"、"P0 §5.0"、"方案 2026-10-01" 一律是噪音。
    const internalRefPatterns: Array<[RegExp, string]> = [
      [/§\d/, '§ 章节引用'],
      [/裁决\s*\d/, '裁决编号'],
      [/\b[ABC]\s*决策\b/, '决策标签'],
      [/Phase\s*\d/, 'Phase 编号'],
      [/(?<![A-Za-z0-9_])D\d{1,3}(?:\.\d+)?(?:\s+R\d{1,3})?(?!\d)/, '设计条目号（D8 R2 / D11）'],
      [/(?<![A-Za-z0-9_])L\d+(?!\d)/, '层号（L1/L3）'],
      [/\d{4}-\d{2}-\d{2}/, '方案日期'],
      [/P\d\s*§/, 'P0 § 组合引用'],
    ]
    for (const target of ['occt', 'smlib'] as const) {
      const doc = generateApiReference(target)
      for (const [re, label] of internalRefPatterns) {
        expect(re.test(doc), `${target} 参考含内部引用（${label}）`).toBe(false)
      }
      // 负向保护：清洗器不得误伤合法内容
      expect(doc).toContain('ASTM D2911')
      expect(doc).toContain('R2000')
    }
    const probe = stripInternalRefs('DXF R12 / R13 / R2000, ASTM D2911, D8 R2, §4.1, Phase 3, 2026-10-01')
    expect(probe).toContain('R12')
    expect(probe).toContain('R13')
    expect(probe).toContain('R2000')
    expect(probe).toContain('ASTM D2911')
    expect(probe).not.toContain('D8 R2')
    expect(probe).not.toContain('§4.1')
    expect(probe).not.toContain('Phase 3')
    expect(probe).not.toContain('2026-10-01')
  })

  it('U14/D9：AI 参考只展示描述性螺纹键（thread/spec），隐藏旧三键与旧规格对', () => {
    // 2026-11-07 描述性螺纹建模：旧选择器仍在运行时面（存量脚本零修改），
    // 但 AI 参考不得再教——只广告 thread（fai_drill）/ spec（screw）。
    for (const target of ['occt', 'smlib'] as const) {
      const doc = generateApiReference(target)
      // fai_drill 是 common op：两份参考都必须只广告 thread
      expect(doc).toMatch(/- `params\.thread`: /)
      expect(doc).not.toMatch(/- `params\.screwSystem`: /)
      expect(doc).not.toMatch(/- `params\.screwSpecIdx`: /)
      expect(doc).not.toMatch(/- `params\.screwThread`: /)
      // 旧键教学示例整块不出现（示例块级过滤）
      expect(doc).not.toContain("screwSystem: 'metric'")
      // 描述性示例保留
      expect(doc).toContain("thread: 'M16-6H↧18'")
    }
    // screw 是 occt-only op：spec 断言只针对 occt 参考（smlib 无 screw 条目）
    const occt = generateApiReference('occt')
    expect(occt).toMatch(/- `params\.spec`: /)
    expect(occt).not.toMatch(/- `params\.system`: /)
    expect(occt).not.toMatch(/- `params\.specIdx`: /)
    expect(occt).not.toContain("specIdx: 6, thread: 'coarse'")
    expect(occt).toContain("spec: 'M16'")
  })

  it('#3/#9：fai_drill 参数面在 AI 参考可发现（screwPitchCustom / handedness）', () => {
    const doc = generateApiReference('occt')
    expect(doc).toMatch(/- `params\.screwPitchCustom`: /)
    expect(doc).toMatch(/- `params\.handedness`: /)
  })

  it('CLI stdout 管道输出完整：大篇幅参考不得被 process.exit 截断（守卫读管道）', () => {
    const root = resolve(import.meta.dirname, '../../../..')
    const run = spawnSync(
      process.execPath,
      [resolve(root, 'node_modules/tsx/dist/cli.mjs'), resolve(root, 'scripts/gen-skill-docs.ts'), '--emit', 'occt'],
      { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    )
    expect(run.status, run.stderr).toBe(0)
    const out = run.stdout ?? ''
    expect(out).toContain('### `createSketch(')
    expect(out.trimEnd()).toBe(generateApiReference('occt').trimEnd())
  })
})
