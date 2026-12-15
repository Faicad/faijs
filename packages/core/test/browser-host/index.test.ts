/**
 * createBrowserPorts 测试
 *
 * 2026-12-15 分面（方案 api-split-brep-mesh §6.5）之后的边界：
 * 本工厂只装配 **BREP 侧** 端口（fonts / assets / events / hostEnv）。CSG / SDF /
 * `meshNamespace` 由 `@faicad/faijs-mesh/browser` 的 `createBrowserMeshPorts()` 提供，
 * 断言见网格包 `test/hosts/browser-mesh-ports.test.ts`。
 *
 * 测试内容：
 * 1. fonts / assets / events 均已装配；csg / sdf 不再由 core 构造
 * 2. 默认使用 BrowserEventSink / BrowserFontProvider / FetchAssetResolver
 * 3. 可注入自定义 assets/events/projectLoader
 * 4. 连接 fontRegistry（setFontLoader 被调用）
 * 5. 声明 hostEnv: 'browser'（导出命令宿主门，§2.5）
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createBrowserPorts } from '@faicad/faijs/browser-host/index'
import { BrowserEventSink } from '@faicad/faijs/browser-host/browser-event-sink'
import { BrowserFontProvider } from '@faicad/faijs/browser-host/browser-font-provider'
import { FetchAssetResolver } from '@faicad/faijs/browser-host/fetch-asset-resolver'
import { getFontLoader, clearFonts } from '@faicad/faijs/brep/text/fontRegistry'
import type { AssetResolver, EventSink, ProjectLoader } from '@faicad/faijs/cad-runtime/ports'

describe('createBrowserPorts', () => {
  beforeEach(() => {
    clearFonts()
  })

  it('assembles the BREP-side ports (fonts / assets / events)', async () => {
    const ports = await createBrowserPorts()
    expect(ports.fonts).toBeDefined()
    expect(ports.assets).toBeDefined()
    expect(ports.events).toBeDefined()
  })

  it('does NOT build csg / sdf backends (mesh surface is a separate package)', async () => {
    const ports = await createBrowserPorts()
    expect(ports.csg).toBeUndefined()
    expect(ports.sdf).toBeUndefined()
    expect(ports.meshNamespace).toBeUndefined()
  })

  it("declares hostEnv 'browser' (script-face export commands are rejected here)", async () => {
    // 宿主门（§2.5）：导出命令只在 node 宿主开放；浏览器宿主由工厂声明 'browser'，
    // 脚本面 cad.exportStl / cad.exportBrep 执行即报 E_HOST_UNSUPPORTED。
    const ports = await createBrowserPorts()
    expect(ports.hostEnv).toBe('browser')
  })

  it('defaults to BrowserEventSink', async () => {
    const ports = await createBrowserPorts()
    expect(ports.events).toBeInstanceOf(BrowserEventSink)
  })

  it('defaults to BrowserFontProvider', async () => {
    const ports = await createBrowserPorts({ fontUrl: 'http://localhost/font.ttf' })
    expect(ports.fonts).toBeInstanceOf(BrowserFontProvider)
  })

  it('defaults to FetchAssetResolver', async () => {
    const ports = await createBrowserPorts()
    expect(ports.assets).toBeInstanceOf(FetchAssetResolver)
  })

  it('allows injecting custom asset resolver', async () => {
    const customAssets: AssetResolver = {
      resolveByKey: vi.fn(),
      resolveFile: vi.fn(),
      resolveUrl: vi.fn(),
    }
    const ports = await createBrowserPorts({ assets: customAssets })
    expect(ports.assets).toBe(customAssets)
  })

  it('allows injecting custom event sink', async () => {
    const customEvents: EventSink = {
      emit: vi.fn(),
    }
    const ports = await createBrowserPorts({ events: customEvents })
    expect(ports.events).toBe(customEvents)
  })

  it('allows injecting a projectLoader (multi-file §4.5)', async () => {
    const fakeLoader: ProjectLoader = {
      listModules: () => ['a.fai.js'],
      readSource: async () => 'let a = 1',
    }
    const ports = await createBrowserPorts({ projectLoader: fakeLoader })
    expect(ports.projectLoader).toBe(fakeLoader)
  })

  it('projectLoader absent → not installed (single-file behavior unchanged)', async () => {
    const ports = await createBrowserPorts()
    expect(ports.projectLoader).toBeUndefined()
  })

  it('connects BrowserFontProvider to fontRegistry', async () => {
    const ports = await createBrowserPorts({ fontUrl: 'http://localhost/font.ttf' })
    // fontRegistry's active loader should be the BrowserFontProvider
    const loader = getFontLoader()
    expect(loader).toBe(ports.fonts)
  })
})