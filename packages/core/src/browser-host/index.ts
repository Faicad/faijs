/**
 * browser-host — L3 Browser host 公开 API
 *
 * 与 node-host 对称，实现 HostPorts 接口的浏览器版本。
 *
 * Browser host 负责：
 * - 创建 CadRuntime 实例（注入 browser Ports）
 * - BrowserEventSink（window.dispatchEvent）
 * - BrowserFontProvider（fetch 字体 URL）
 * - FetchAssetResolver（fetch URL 资产）
 *
 * CSG/SDF 后端默认使用 Worker 后端（WorkerCsgBackend/WorkerSdfBackend，manifold
 * 计算在独立线程，不阻塞 UI）；无 Web Worker 的环境（如 Node 测试）自动回退到
 * Inline 后端。消费者可注入自定义后端（如第三方实现）。
 *
 * 注意：InlineCsgBackend/InlineSdfBackend 现在位于 browser-host 目录内，
 * 因为它们不依赖任何 Node.js API（仅使用 manifold-3d，浏览器可用）。
 * 之前放在 node-host 目录下导致 vite external: [/node-host/] 规则错误地将它们
 * 标记为 external，生产构建 404。
 *
 * 设计原则：browser host 的能力和接口与 node host 基本一致。
 * 两者都实现 HostPorts 接口，区别仅在于环境 API（fetch vs fs、window.dispatchEvent vs stderr）。
 */

export { BrowserEventSink } from './browser-event-sink'
export { BrowserFontProvider } from './browser-font-provider'
export type { BrowserFontProviderOptions } from './browser-font-provider'
export { FetchAssetResolver } from './fetch-asset-resolver'
export type { FetchAssetResolverOptions } from './fetch-asset-resolver'

import type { HostPorts } from '../cad-runtime/ports'
import { BrowserEventSink } from './browser-event-sink'
import { BrowserFontProvider } from './browser-font-provider'
import type { BrowserFontProviderOptions } from './browser-font-provider'
import { FetchAssetResolver } from './fetch-asset-resolver'
import { setFontLoader } from '../brep/text/fontRegistry'

/**
 * Options for creating browser HostPorts.
 */
export interface CreateBrowserPortsOptions {
  /** Default font URL injected by the consumer (via Vite ?url). */
  fontUrl?: string
  /** Additional font registry entries. */
  fontUrls?: BrowserFontProviderOptions['fontUrls']
  /**
   * Retained for source compatibility only — core no longer builds CSG/SDF
   * backends. Mesh hosts inject them (plus `meshNamespace`) from
   * `@faicad/faijs-mesh`; without them the runtime is pure BREP.
   * @deprecated inject the mesh ports instead of relying on this flag.
   */
  useWorker?: boolean
  /** Consumer-injectable custom CSG backend. */
  csg?: HostPorts['csg']
  /** Consumer-injectable custom SDF backend. */
  sdf?: HostPorts['sdf']
  /** Consumer-injectable mesh namespace (registers the reserved `cad_mesh` binding). */
  meshNamespace?: HostPorts['meshNamespace']
  /** Consumer-injectable custom asset resolver. */
  assets?: HostPorts['assets']
  /** Consumer-injectable custom event sink. */
  events?: HostPorts['events']
  /** Consumer-injectable library loader (auto-load unregistered libs at execute). */
  libLoader?: HostPorts['libLoader']
  /** Consumer-injectable project loader (multi-file §4.5 relative imports; absent = single-file behavior unchanged). */
  projectLoader?: HostPorts['projectLoader']
}

/**
 * Create browser HostPorts to inject into a CadRuntime.
 *
 * Wires up a BrowserFontProvider (fetch font URLs), a FetchAssetResolver (fetch
 * URLs) and a BrowserEventSink (window.dispatchEvent), and connects the font
 * provider to the fontRegistry via setFontLoader so brep/text can load fonts
 * through fetch. Consumers may inject a projectLoader (multi-file §4.5) through
 * opts; absent → projectLoader is not installed and single-file behavior unchanged.
 *
 * **网格端口不在这里装配**（方案 2026-12-15-api-split-brep-mesh §6.5）：csg / sdf /
 * `meshNamespace` 由 `@faicad/faijs-mesh` 提供，宿主把它们合并进来。不合并 → 纯
 * BREP 运行时（`cad_mesh` 绑定不存在），这正是 core 不依赖网格引擎的判据。
 * 返回的端口声明 `hostEnv: 'browser'`，故脚本面导出命令（cad.exportStl /
 * cad.exportBrep）在此被拒——导出必须走宿主入口（见 cad-runtime/ports.ts#HostEnv）。
 * @param opts - options controlling font, asset resolver, event sink and passthrough ports.
 * @returns promise resolving to the assembled HostPorts.
 */
export async function createBrowserPorts(opts?: CreateBrowserPortsOptions): Promise<HostPorts> {
  const fontProvider = new BrowserFontProvider({
    defaultFontUrl: opts?.fontUrl,
    fontUrls: opts?.fontUrls,
  })

  // 连接 BrowserFontProvider 到 fontRegistry
  setFontLoader(fontProvider)

  // CSG / SDF 后端**不由 core 构造**（方案 2026-12-15-api-split-brep-mesh §6.5）：网格
  // 引擎住在 `@faicad/faijs-mesh`，宿主把它的端口合并进来
  // （`{ ...await createBrowserPorts(), ...createBrowserMeshPorts() }`）。未注入 →
  // 纯 BREP 运行时，`cad_mesh` 绑定不存在。
  return {
    csg: opts?.csg,
    sdf: opts?.sdf,
    meshNamespace: opts?.meshNamespace,
    fonts: fontProvider,
    assets: opts?.assets ?? new FetchAssetResolver(),
    events: opts?.events ?? new BrowserEventSink(),
    // 宿主环境声明：web 页面 / web worker → 脚本面导出命令被拒（E_HOST_UNSUPPORTED）；
    // 浏览器里导出必须走宿主入口（按钮或库面字节通道）。见 cad-runtime/ports.ts#HostEnv。
    hostEnv: 'browser',
    libLoader: opts?.libLoader,
    projectLoader: opts?.projectLoader,
  }
}
