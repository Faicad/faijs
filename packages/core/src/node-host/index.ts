/**
 * node-host — L3 Node host 公开 API
 *
 *
 * Node host 负责：
 * - 创建 CadRuntime 实例（注入 node Ports：InlineCsgBackend / InlineSdfBackend / ...）
 * - 连接 NodeFontProvider 到 fontRegistry
 * - CLI 入口
 */

export { NodeFontProvider } from './node-font-provider'
export type { NodeFontProviderOptions } from './node-font-provider'
export { FsAssetResolver } from './fs-asset-resolver'
export type { FsAssetResolverOptions } from './fs-asset-resolver'
export { CliEventSink } from './cli-event-sink'
export { measureTerminals, formatMeasurementRoster } from '../measurement/measure-roster'
export type { PartMeasurement, MeasurementSource } from '../measurement/measure-roster'

import type { HostPorts } from '../cad-runtime/ports'
import { NodeFontProvider } from './node-font-provider'
import { FsAssetResolver } from './fs-asset-resolver'
import { CliEventSink } from './cli-event-sink'
import { setFontLoader } from '../brep/text/fontRegistry'

/** Options for creating Node host ports. */
export interface CreateNodePortsOptions {
  /** Asset directory (used by FsAssetResolver). */
  assetsDir?: string
  /** Manifest file path. */
  manifestPath?: string
  /** Extra fonts directory. */
  fontsDir?: string
  /** Default font path (falls back to the project single source of truth when omitted). */
  defaultFontPath?: string
  /**
   * Look up font *family names* in the OS font directories (default `true`).
   *
   * This is what makes `text(font: 'Arial')` behave like CadQuery, whose
   * `Font_FontMgr` resolves names against the installed fonts. Set `false` for a
   * hermetic host: name lookups then miss and fall back to the default font.
   */
  systemFonts?: boolean
}

/**
 * Create Node-side HostPorts (for injecting into CadRuntime).
 *
 * Assembles the BREP-side ports:
 * - fonts: NodeFontProvider (fs font loading)
 * - assets: FsAssetResolver (fs asset resolution)
 * - events: CliEventSink (writes to stderr + collects)
 * - hostEnv: 'node' (script-face export commands are open on this host)
 *
 * **网格端口不在这里装配**（方案 2026-12-15-api-split-brep-mesh §6.5）：csg / sdf /
 * `meshNamespace` 由 `@faicad/faijs-mesh` 提供（`createNodeMeshPorts()`），宿主合并。
 * 不合并 → 纯 BREP 运行时，`cad_mesh` 绑定不存在。
 *
 * Also connects the NodeFontProvider to fontRegistry (setFontLoader), so that
 * brep/text's ensureDefaultFont() can load fonts via the filesystem.
 *
 * @param opts - options controlling the ports (assets/fonts directories, default font path)
 * @returns the assembled HostPorts
 */
export function createNodePorts(opts?: CreateNodePortsOptions): HostPorts {
  const fontProvider = new NodeFontProvider({
    defaultFontPath: opts?.defaultFontPath,
    fontsDir: opts?.fontsDir,
    systemFonts: opts?.systemFonts,
  })

  // 连接 NodeFontProvider 到 fontRegistry
  setFontLoader(fontProvider)

  const assets = new FsAssetResolver({
    assetsDir: opts?.assetsDir,
    manifestPath: opts?.manifestPath,
  })

  return {
    fonts: fontProvider,
    assets,
    events: new CliEventSink(),
    // 宿主环境声明：Node.js 进程 → 脚本面导出命令（cad.exportStl / cad.exportBrep）
    // 在此开放；落盘发生在用户自己的机器上。见 cad-runtime/ports.ts#HostEnv。
    hostEnv: 'node',
  }
}
