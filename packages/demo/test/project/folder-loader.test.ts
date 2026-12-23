/**
 * folder-loader — folder 通道单测（Node 环境）
 *
 * 浏览器 File System Access API 在 node 不可用 → 用**内存 fake handle** 构造
 * `FsDirectoryHandleLike`（纯对象实现 entries()/getDirectoryHandle/getFileHandle，
 * 不依赖 DOM/File）。
 *
 * 覆盖（§6.1）：递归枚举 + 跳过规则 + key 形态（排序稳定）、readSource 命中/缺失、
 * 越界防御（不在清单的 key 拒绝读取）、refresh() 反映文件增删、listModules() 同步性。
 */
import { describe, it, expect } from 'vitest'
import { createFolderProjectLoader } from '../../src/project/folder-loader'
import type { FsDirectoryHandleLike, FsEntryHandleLike, FsFileHandleLike } from '../../src/project/types'

// ── 内存 fake handle 构造 ──

type FsNode =
  | { kind: 'directory'; children: Map<string, FsNode> }
  | { kind: 'file'; text: string }

function makeDir(): FsNode {
  return { kind: 'directory', children: new Map() }
}

/** 由 Record<posixPath, text> 构造内存目录树句柄（路径按 `/` 切分逐段建目录）。 */
function createFakeRoot(files: Record<string, string>): FsDirectoryHandleLike {
  const root = makeDir()
  for (const [key, text] of Object.entries(files)) {
    const segs = key.split('/')
    let node = root
    for (const seg of segs.slice(0, -1)) {
      let next = node.kind === 'directory' ? node.children.get(seg) : undefined
      if (!next) {
        next = makeDir()
        if (node.kind === 'directory') node.children.set(seg, next)
      }
      node = next
    }
    if (node.kind === 'directory') node.children.set(segs[segs.length - 1], { kind: 'file', text })
  }
  return handleFor(root)
}

function handleFor(node: FsNode): FsEntryHandleLike {
  if (node.kind === 'file') {
    return {
      kind: 'file',
      getFile: async () => ({ text: async () => node.text }),
    }
  }
  return {
    kind: 'directory',
    entries: async function* entries(): AsyncIterable<[string, FsEntryHandleLike]> {
      for (const [name, child] of node.children) {
        yield [name, handleFor(child)]
      }
    },
    getDirectoryHandle: async (name) => {
      const child = node.children.get(name)
      if (!child || child.kind !== 'directory') throw new DOMException(`not a directory: ${name}`, 'NotFoundError')
      return handleFor(child) as FsDirectoryHandleLike
    },
    getFileHandle: async (name) => {
      const child = node.children.get(name)
      if (!child || child.kind !== 'file') throw new DOMException(`not a file: ${name}`, 'NotFoundError')
      return handleFor(child) as FsFileHandleLike
    },
  }
}

/** 可变内存文件系统：持有一个活的目录树，测试可通过 write/delete 模拟外部改动。 */
interface FakeFs {
  root: FsDirectoryHandleLike
  write(posix: string, text: string): void
  delete(posix: string): void
}

function createFakeFs(files: Record<string, string>): FakeFs {
  const root = makeDir()
  const descend = (key: string, create: boolean): { node: FsNode; name: string } => {
    const segs = key.split('/')
    let node = root
    for (const seg of segs.slice(0, -1)) {
      let next = node.kind === 'directory' ? node.children.get(seg) : undefined
      if (!next && create) {
        next = makeDir()
        if (node.kind === 'directory') node.children.set(seg, next)
      }
      if (!next || next.kind !== 'directory') throw new Error(`no such directory: ${seg}`)
      node = next
    }
    return { node, name: segs[segs.length - 1] }
  }
  for (const [key, text] of Object.entries(files)) {
    const { node, name } = descend(key, true)
    if (node.kind === 'directory') node.children.set(name, { kind: 'file', text })
  }
  return {
    root: handleFor(root) as FsDirectoryHandleLike,
    write: (key, text) => {
      const { node, name } = descend(key, true)
      if (node.kind === 'directory') node.children.set(name, { kind: 'file', text })
    },
    delete: (key) => {
      const { node, name } = descend(key, false)
      if (node.kind === 'directory') node.children.delete(name)
    },
  }
}

// ── 用例（§6.1 五组） ──

describe('createFolderProjectLoader: 枚举', () => {
  it('listModules 同步递归枚举全部 .faijs（POSIX key，排序稳定，不返回 Promise）', async () => {
    const loader = await createFolderProjectLoader(
      createFakeRoot({
        'b.faijs': '',
        'sub/a.faijs': '',
        'sub/deep/c.faijs': '',
        'src/z.faijs': '',
      }),
    )
    // listModules() 是同步调用（引擎同步调用它）：返回值不是 Promise
    const modules = loader.listModules()
    expect(modules).not.toBeInstanceOf(Promise)
    expect(modules).toEqual(['b.faijs', 'src/z.faijs', 'sub/a.faijs', 'sub/deep/c.faijs'])
  })

  it('跳过 node_modules/dist/.git/点目录 与非 .faijs 文件', async () => {
    const root = createFakeRoot({
      'keep.faijs': '',
      'node_modules/dep/x.faijs': '',
      'dist/y.faijs': '',
      'out/z.faijs': '',
      '.git/config.faijs': '',
      '.workbuddy/w.faijs': '',
      '.hidden/h.faijs': '',
      'notes.txt': '',
      'plain.js': '',
    })
    const loader = await createFolderProjectLoader(root)
    expect(loader.listModules()).toEqual(['keep.faijs'])
  })

  it('空目录 → 空清单', async () => {
    const loader = await createFolderProjectLoader(createFakeRoot({}))
    expect(loader.listModules()).toEqual([])
  })
})

describe('createFolderProjectLoader: readSource', () => {
  const FILES = {
    'config.faijs': 'const OUTX = 100',
    'parts/a.faijs': 'let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })',
  }

  it('命中 key 返回文本', async () => {
    const loader = await createFolderProjectLoader(createFakeRoot(FILES))
    expect(await loader.readSource('parts/a.faijs')).toBe('let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })')
    expect(await loader.readSource('config.faijs')).toBe('const OUTX = 100')
  })

  it('不存在的 key（含目录 key）→ 抛错且信息带 key（越界防御，不触底读取）', async () => {
    const loader = await createFolderProjectLoader(createFakeRoot(FILES))
    await expect(loader.readSource('nope.faijs')).rejects.toThrow('escapes the project')
    await expect(loader.readSource('nope.faijs')).rejects.toThrow(/nope\.faijs/)
    // 目录 key 不在清单中 → 同样拒绝
    await expect(loader.readSource('parts')).rejects.toThrow(/escapes the project/)
  })

  it('越界防御：../ 与深逃逸归一产物不在清单 → 拒绝读取', async () => {
    const loader = await createFolderProjectLoader(createFakeRoot(FILES))
    await expect(loader.readSource('../x.faijs')).rejects.toThrow(/escapes the project/)
    await expect(loader.readSource('a/../../x.faijs')).rejects.toThrow(/escapes the project/)
  })
})

describe('createFolderProjectLoader: refresh', () => {
  it('refresh 后新增文件出现、删除文件消失', async () => {
    const fs = createFakeFs({ 'a.faijs': 'let t = 1' })
    const loader = await createFolderProjectLoader(fs.root)
    expect(loader.listModules()).toEqual(['a.faijs'])

    // 外部写入新模块（模拟外部编辑器新增文件）→ 待 refresh 后方见
    fs.write('b/part.faijs', 'let b = 2')
    expect(loader.listModules()).toEqual(['a.faijs'])
    await loader.refresh()
    expect(loader.listModules()).toEqual(['a.faijs', 'b/part.faijs'])
    expect(await loader.readSource('b/part.faijs')).toBe('let b = 2')

    // 删除模块（模拟外部删除文件）→ refresh 后消失
    fs.delete('a.faijs')
    await loader.refresh()
    expect(loader.listModules()).toEqual(['b/part.faijs'])
  })
})