/**
 * zip-loader — zip 通道单测（Node 环境，零 DOM）
 *
 * 用 writeZipEntries（@faicad/faijs/io/zip）在内存里构造 zip（不落盘、不依赖
 * DOM），覆盖（§6.2）：基本枚举、顶层包裹目录（不剥离）、跳过规则 + 目录条目
 * 忽略、反斜杠归一、readSource 命中/越界（文案与 folder 通道一致）、refresh()
 * no-op、损坏输入（cause 保留）、pickEntryKey 五条分支。
 */
import { describe, it, expect } from 'vitest'
import { writeZipEntries } from '@faicad/faijs/io/zip'
import { createZipProjectLoader } from '../../src/project/zip-loader'
import { pickEntryKey } from '../../src/project/shared'

/** 把 { key: text } 打成 zip 字节（不落盘；直接给出 Uint8Array 给 loader）。 */
function zipBytes(files: Record<string, string>): Uint8Array {
  const entries: Record<string, Uint8Array> = {}
  for (const [key, text] of Object.entries(files)) {
    entries[key] = new TextEncoder().encode(text)
  }
  return writeZipEntries(entries)
}

describe('createZipProjectLoader: 基础枚举', () => {
  it('清单恰为 .faijs 条目，排序稳定，listModules 同步', async () => {
    const loader = await createZipProjectLoader(
      zipBytes({
        'src/assembly.faijs': 'let a = 1',
        'src/parts/a.faijs': 'let b = 2',
        'README.md': '# hi',
      }),
    )
    const modules = loader.listModules()
    expect(modules).not.toBeInstanceOf(Promise)
    expect(modules).toEqual(['src/assembly.faijs', 'src/parts/a.faijs'])
  })

  it('顶层包裹目录 → key 保留前缀不剥离（B3），pickEntryKey 后台规则命中', async () => {
    const loader = await createZipProjectLoader(
      zipBytes({
        'proj/src/assembly.faijs': 'let a = 1',
        'proj/src/parts/a.faijs': 'let b = 2',
      }),
    )
    expect(loader.listModules()).toEqual(['proj/src/assembly.faijs', 'proj/src/parts/a.faijs'])
    // §5.5-C 第 2 条（后缀 '/src/assembly.faijs'）命中，不剥离也选中正确入口
    expect(pickEntryKey(loader.listModules())).toBe('proj/src/assembly.faijs')
  })

  it('跳过 node_modules/dist/.git/点目录 与非 .faijs；目录条目（/ 结尾）不进入清单', async () => {
    const loader = await createZipProjectLoader(
      zipBytes({
        'keep.faijs': 'let a = 1',
        'node_modules/dep/x.faijs': 'x',
        'dist/y.faijs': 'y',
        'out/z.faijs': 'z',
        '.git/config.faijs': 'c',
        '.workbuddy/w.faijs': 'w',
        '.hidden/h.faijs': 'h',
        'notes.txt': 'n',
        'plain.js': 'p',
        // 目录条目（key 以 `/` 结尾）是防御性跳过；zipSync 会把它写成名为
        // `dir/` 的文件条目，unzipSync 读到 rawKey 以 `/` 结尾 → 跳过
        'empty-dir/': '',
      }),
    )
    expect(loader.listModules()).toEqual(['keep.faijs'])
  })

  it('反斜杠路径归一为 POSIX key', async () => {
    const loader = await createZipProjectLoader(
      zipBytes({
        'src\\parts\\a.faijs': 'let a = 1',
      }),
    )
    expect(loader.listModules()).toEqual(['src/parts/a.faijs'])
  })
})

describe('createZipProjectLoader: readSource / refresh', () => {
  it('readSource 命中返回解码文本（含中文）；越界文案与 folder 逐字一致', async () => {
    const loader = await createZipProjectLoader(
      zipBytes({
        'src/config.faijs': '// 中文注释\nconst OUTX = 100',
        'src/parts/a.faijs': 'let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })',
      }),
    )
    expect(await loader.readSource('src/config.faijs')).toBe('// 中文注释\nconst OUTX = 100')
    expect(await loader.readSource('src/parts/a.faijs')).toBe('let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })')
    // B2：越界文案与 folder 通道逐字相同（escapeError 是两通道公共出厂）
    await expect(loader.readSource('nope.faijs')).rejects.toThrow(
      `module "nope.faijs" escapes the project (not in enumeration)`,
    )
    await expect(loader.readSource('nope.faijs')).rejects.toThrow('escapes the project')
  })

  it('refresh() 是 no-op 且返回 Promise；调用后清单不变', async () => {
    const files = { 'a.faijs': 'let a = 1' }
    const loader = await createZipProjectLoader(zipBytes(files))
    expect(loader.listModules()).toEqual(['a.faijs'])
    const ret = loader.refresh()
    expect(ret).toBeInstanceOf(Promise)
    await ret
    expect(loader.listModules()).toEqual(['a.faijs'])
  })
})

describe('createZipProjectLoader: 损坏输入', () => {
  it('非 zip 字节 → 抛错且 cause 保留', async () => {
    const notAZip = new TextEncoder().encode('definitely not a zip')
    await expect(createZipProjectLoader(notAZip)).rejects.toThrow(/^zip 解析失败: /)
    await expect(createZipProjectLoader(notAZip)).rejects.toMatchObject({ cause: expect.any(Error) })
  })
})

describe('pickEntryKey（§5.5-C，folder 与 zip 共用）', () => {
  const sorted = (arr: string[]) => [...arr].sort()

  it('第 1 条：精确 === src/assembly.faijs', () => {
    const keys = sorted(['src/parts/a.faijs', 'src/assembly.faijs', 'b.faijs'])
    expect(pickEntryKey(keys)).toBe('src/assembly.faijs')
  })

  it('第 2 条：后缀 /src/assembly.faijs（zip 顶层包裹目录）', () => {
    const keys = sorted(['proj/src/parts/a.faijs', 'proj/src/assembly.faijs'])
    expect(pickEntryKey(keys)).toBe('proj/src/assembly.faijs')
  })

  it('第 3 条：精确或后缀 assembly.faijs 兜底', () => {
    // 精确
    expect(pickEntryKey(sorted(['parts/b.faijs', 'assembly.faijs']))).toBe('assembly.faijs')
    // 后缀
    const wrapped = sorted(['wrapped/parts/a.faijs', 'wrapped/assembly.faijs'])
    expect(pickEntryKey(wrapped)).toBe('wrapped/assembly.faijs')
  })

  it('第 4 条：keys[0] 兜底（字典序第一个）', () => {
    const keys = sorted(['b.faijs', 'a.faijs', 'aa.faijs'])
    expect(pickEntryKey(keys)).toBe('a.faijs')
  })

  it('第 5 条：空清单 → null', () => {
    expect(pickEntryKey([])).toBeNull()
  })
})