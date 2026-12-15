/**
 * faijs demo — main logic
 *
 * Layout: left editor + Run button, right two stacked 3D viewers
 * (top: brep mode, bottom: mesh mode). Run executes the script in
 * both modes in parallel and renders each result in its own viewer.
 *
 * Flow:
 * 1. User edits faijs source code in the textarea
 * 2. Click "Run" → createRuntime ×2 (brep + mesh) → runtime.execute(code) for each
 * 3. Extract terminal shapes from each result, render into the matching viewer
 */

import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createRuntime, createBrowserPorts, setOcctWasmInitFn, ensureOcctKernel, exportStepFromSolid, exportStep, buildStlBufferFromMesh, deriveNormals, setManifoldWasmUrl, isMeshShape } from '@faicad/faijs/browser'
import type { ExecutionMode, HostPorts, ShapeHandle, OcctKernel, ExecutionResult, LibLoader, LibNamespace } from '@faicad/faijs/browser'
// 2026-10-13 merge：编辑器扩展库（fai_* / group / assembly / copy / load / text /
// svgExtrude）与 sketch 已并入 core，由 `createRuntime` 在**单点**装配进内置的
// `cad` 命名空间。宿主不再有 `createEditorCadNamespace` / `registerEditorSymbols`
// / `installEditorMeshProviders` 这类装配入口（core 的 assembly-single-point
// 守卫禁止它们重新出现），`cad` 也是保留绑定名，宿主不得覆盖注册。
// 项目加载器（folder 通道）：自 core 迁入 demo 应用层（§1，P1 搬家）
import { createFolderProjectLoader } from './src/project/folder-loader'
import { createZipProjectLoader } from './src/project/zip-loader'
import { pickEntryKey } from './src/project/shared'
import { pickProjectDirectory, type PickedDirectory } from './src/project/pick'
import type { DemoProjectLoader } from './src/project/types'
import { OcctKernel as OcctKernelValue } from 'occt-wasm'
import fontUrl from './assets/fonts/OpenSans-Regular.ttf?url'
// ── 浏览器 libLoader（D3-Browser 方案 B：CDN 动态装载） ──
// 库包不经 host 静态打包，运行时从 jsDelivr CDN 拉 +esm ESM 构建（CDN_BASE 已在
// 发布计划 §9.4/Q8 拍板）。`.fai.js` 可 import 任何 `@faicad/*` 包名——包括 host
// 从未见过的未知新包；CDN 上不存在的包在装载阶段显式报错（不静默、不回退）。
const CDN_BASE = 'https://cdn.jsdelivr.net/npm/'
/** 允许 CDN 装载的 scope：非 `@faicad/*` 的 specifier 一律拒绝（防任意包加载）。 */
const DEMO_SCOPED_PREFIX = '@faicad/'

// CDN 库包（如 sheetmetal）的 peer 依赖由 jsDelivr 打包时解析为 CDN 上另一份
// @faicad/faijs——与 demo 本地（源码/dist）那份 faijs 是两个模块实例。occt 内核
// init 只绑在本地份上，CDN 份第一次跑 BREP op 会报 "faijs kernel not initialized"。
// 因此首次 CDN 装载成功后，把 init/wasm 挂点同步绑到 CDN 份（其 +esm 导出同名函数）。
type CdnFaijsBindings = {
  setOcctWasmInitFn: (fn: () => Promise<never>) => void
  setManifoldWasmUrl: (url: string) => void
}
let cdnFaijsBound = false

// ── 最新版本探测（主源 npm registry → 降级 jsDelivr data API） ──
// 版本探测必须拿**精确版本**（jsDelivr 对 latest 的 +esm/package.json 都有 CDN 缓存，
// 见下方 GOTCHA）。主源 npm registry 权威无缓存；但 registry.npmjs.org 在部分
// 网络（如大陆）不可达/超时，此时降级到 jsDelivr 的 data API（同一 CDN 基础设施、
// 大陆网络可达、返回 JSON 无打包缓存），保证 CDN 装载不因 registry 单点不可达而全挂。
// 包不存在（两源都 404）→ 抛 "not found on npm registry"；两源都不可达 → 返回
// undefined（调用方回退无版本 URL，保持旧行为可自愈）。
type LatestProbe = { version: string; autoLift?: boolean }
async function probeLatestVersion(name: string): Promise<LatestProbe | undefined> {
  // fetch 带超时：registry/数据源不可达时立即降级（浏览器默认无超时，挂起会
  // 吃掉测试/用户等待窗口；大陆网络对 registry.npmjs.org 常为 TCP 层超时）。
  const withTimeout = (url: string, ms: number) =>
    fetch(url, { signal: AbortSignal.timeout(ms) })
  try {
    const regRes = await withTimeout(`https://registry.npmjs.org/${name}/latest`, 8000)
    if (regRes.ok) {
      const pj = (await regRes.json()) as FaijsPkg & { version?: string }
      if (pj.version) return { version: pj.version, autoLift: pj.faijs?.autoLift }
    } else if (regRes.status === 404) {
      throw new Error(`package "${name}" not found on npm registry`)
    }
    // 其他 HTTP 错误（5xx 等）→ 降级
  } catch (err) {
    if (err instanceof Error && err.message.includes('not found on npm registry')) throw err
    // 网络不可达/超时（TypeError: Failed to fetch）→ 降级
  }
  try {
    const dataRes = await withTimeout(
      `https://data.jsdelivr.com/v1/packages/npm/${name}/resolved?specifier=latest`,
      8000,
    )
    if (dataRes.ok) {
      const { version } = (await dataRes.json()) as { version?: string }
      if (version) return { version, autoLift: undefined }
    } else if (dataRes.status === 404) {
      throw new Error(`package "${name}" not found on npm registry`)
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('not found on npm registry')) throw err
    // 两源都不可达 → undefined（调用方回退无版本 URL）
  }
  return undefined
}

async function bindKernelToCdnFaijs(): Promise<void> {
  if (cdnFaijsBound) return
  cdnFaijsBound = true // 单飞：并发装载只绑一次；失败允许重试
  // GOTCHA（2026-09-24，实测）：未加版本号的 `@faicad/faijs/+esm` 不能用于绑定——
  // jsDelivr 对 `latest` 的 +esm 打包**有 CDN 缓存**：0.16.0 发布 6 分钟后该 URL 仍返回
  // 0.14.1 的构建。而 CDN 上的库包（faijs-gears / cq-compat）在其 +esm 里把 peer
  // `@faicad/faijs` 内联成**精确版本**（实测 0.16.0），于是 demo 会绑到一份、库包用另一份
  // → 两份 faijs 实例 → 后端内核注册表不共享（正是本函数存在的理由）。
  // 因此与库装载同口径：先探测精确版本，再用**精确版本** URL 装载；探测失败时回退到
  // 无版本 URL（保持旧行为可自愈）。
  let faijsUrl = `${CDN_BASE}@faicad/faijs/+esm`
  try {
    const probe = await probeLatestVersion('@faicad/faijs')
    if (probe) faijsUrl = `${CDN_BASE}@faicad/faijs@${probe.version}/+esm`
    const cdnFaijs = (await import(/* @vite-ignore */ faijsUrl)) as unknown as CdnFaijsBindings
    cdnFaijs.setOcctWasmInitFn(initOcct)
    cdnFaijs.setManifoldWasmUrl(
      import.meta.env.DEV
        ? '/wasm/manifold.wasm'
        : 'https://cdn.jsdelivr.net/npm/manifold-3d@3.5.1/manifold.wasm',
    )
  } catch (err) {
    cdnFaijsBound = false
    throw new Error(
      `failed to bind OCCT kernel to CDN @faicad/faijs (${faijsUrl}): ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

type FaijsPkg = { faijs?: { autoLift?: boolean } }
/** 装载结果缓存（含 in-flight promise；CDN 每包只取一次，失败不留毒缓存可重试）。 */
const libNsCache = new Map<string, Promise<LibNamespace>>()
/** 逐库 autoLift 约定缓存（loadLib 时从 CDN package.json 抓取，autoLiftFor 同步读）。 */
const libAutoLiftCache = new Map<string, boolean | undefined>()

// ── 本地库优先装载表（monorepo 自洽，CI 测当前仓库版本） ──
// demo 是 monorepo workspace 包，以下库在本地 node_modules 就有当前仓库版本
// （hoisted dist）。静态 import 由 vite 解析，且与 demo 主 bundle 的 @faicad/faijs
// 是**同一实例**（peer 依赖解析到同一份）——内核注册表天然共享，不需要 CDN bind，
// 也不依赖外部 npm 发布。未列出的 @faicad/* 仍走 CDN 兜底（如故意不存在的包）。
const LOCAL_LIBS: Record<string, () => Promise<unknown>> = {
  '@faicad/faijs-gears': () => import('@faicad/faijs-gears'),
  '@faicad/faijs-cadquery': () => import('@faicad/faijs-cadquery'),
  '@faicad/sheetmetal': () => import('@faicad/sheetmetal'),
}

const demoLibLoader: LibLoader = {
  loadLib: (name) => {
    if (!name.startsWith(DEMO_SCOPED_PREFIX)) {
      return Promise.reject(
        new Error(`[faijs] demo: library "${name}" is not a scoped ${DEMO_SCOPED_PREFIX} package`),
      )
    }
    let p = libNsCache.get(name)
    if (!p) {
      p = (async () => {
        // 本地优先：demo 是 monorepo workspace 包，以下库在本地 node_modules 就有
        // 当前仓库版本（dist），静态 import 由 vite 解析到与主 bundle 同一份 faijs
        // 实例——内核注册表天然共享，无需 CDN bind。CI 因此测的是仓库当前版本，
        // 不依赖外部 npm 发布（发布滞后/缺失不影响 demo e2e）。
        const local = LOCAL_LIBS[name]
        if (local) {
          const mod = await local()
          return mod as unknown as LibNamespace
        }
        // CDN 兜底：未在本地 workspace 的 @faicad/* 库（含故意不存在的包——
        // 先探测版本，404 即报 "not found on npm registry"，不触碰 CDN 内核绑定）。
        // 版本探测不能用 jsDelivr 的无版本 package.json：该 URL 有 CDN 缓存，
        // 新版发布后仍返回旧版本（实测发布 0.13.1 后仍回 0.13.0），导致 loader
        // "精确" pin 到旧版 bundle（其内联 peer faijs@0.13.0，无内核注册表共享
        // 修复）。probeLatestVersion 主源查 npm registry 的 /latest 文档（无 CDN
        // 缓存，带 CORS 头），registry 不可达时降级 jsDelivr data API（同一 CDN
        // 基础设施、大陆网络可达），两源都 404 才报 not found。
        const probe = await probeLatestVersion(name)
        if (!probe) {
          throw new Error(
            `npm registry probe for "${name}" failed: both npm registry and jsDelivr data API unreachable`,
          )
        }
        libAutoLiftCache.set(name, probe.autoLift)
        // 包存在：CDN 库包的 peer 依赖解析到 CDN 上另一份 faijs 实例，必须先把
        // 内核挂点绑过去（否则 CDN 份跑 BREP op 报 kernel not initialized）。
        await bindKernelToCdnFaijs()
        // 用精确版本 URL 动态 import（@vite-ignore：真 CDN 运行时加载）。
        // 不能用不带版本的 latest URL：jsDelivr 对 latest 的 +esm 打包有缓存，
        // 会把库包 peer 依赖（@faicad/faijs）内联成旧版实例（无 globalThis 内核
        // 注册表共享修复 → "kernel not initialized"）。精确版本首次打包即取最新。
        const mod = await import(/* @vite-ignore */ `${CDN_BASE}${name}@${probe.version}/+esm`)
        return mod as unknown as LibNamespace
      })()
      libNsCache.set(name, p)
      p.catch(() => libNsCache.delete(name))
    }
    return p
  },
  listLibs: () => [...libNsCache.keys()],
  options: {
    autoLift: true,
    // 逐库 autoLift 取自 CDN package.json 的 "faijs.autoLift" 字段（loadLib 时已缓存）；
    // 未缓存/未声明 → undefined，回落到 demo 全局 autoLift=true 与 runtime 推断式。
    autoLiftFor: (name) => libAutoLiftCache.get(name),
  },
}

// ── Example .fai.js files ──

const EXAMPLES: Record<string, string> = {
  'box-boolean': `let part0 = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [-10 * MM, -10 * MM, -10 * MM] })
let part1 = cad.sphere({ radius: 8 * MM, pnt: [5 * MM, 0, 0] })
let part2 = cad.subtract(part0, part1)`,
  'drill-test': `let part0 = cad.box(30 * MM, 20 * MM, 15 * MM, { pnt: [-15 * MM, -10 * MM, -7.5 * MM] })
let part1 = cad.cylinder(5 * MM, 20 * MM, { pnt: [0, 0, -10 * MM] })
let part2 = cad.subtract(part0, part1)
part2 = cad.translate(part2, { offset: [10 * MM, 0 * MM, 0 * MM] })`,
  'text-engrave': `let part0 = cad.box(30 * MM, 30 * MM, 30 * MM, { pnt: [-15 * MM, -15 * MM, -15 * MM] })
part0 = cad.translate(part0, { offset: [0 * MM, 0 * MM, 14 * MM] })
let part1 = cad.text(part0, { text: 'HELLO', size: 8, depth: 2 })`,
  'transform-chain': `let part0 = cad.box(20 * MM, 10 * MM, 5 * MM, { pnt: [-10 * MM, -5 * MM, -2.5 * MM] })
part0 = cad.rotate_euler(part0, { angles: [0 * DEGREE, 0 * DEGREE, 30 * DEGREE] })
part0 = cad.translate(part0, { offset: [5 * MM, 0 * MM, 0 * MM] })
part0 = cad.scale3d(part0, { factor: [1, 1, 2] })`,
  // 真齿轮库 `@faicad/faijs-gears`（15 类，CadQuery 逐字移植）：参数名沿用
  // Python（module / teeth_number / width）。中心距 = module·(z1+z2)/2 = 36。
  'gear-demo': `import * as gears from '@faicad/faijs-gears'

let g1 = gears.spurGear({ module: 2, teeth_number: 24, width: 8 })
let g2 = gears.spurGear({ module: 2, teeth_number: 12, width: 8 })
let m1 = cad.translate(g2, { offset: [36 * MM, 0 * MM, 0 * MM] })
let u1 = cad.union(g1, m1)`,
  'sheetmetal-demo': `import * as sm from '@faicad/sheetmetal'

let part = sm.author({
  thickness: 1,
  base: { length: 40, width: 30 },
  flanges: [
    { id: 'fx', length: 15, angleDeg: 90, rule: { innerRadius: 2, kFactor: 0.44 }, side: 'xmax' },
    { id: 'fy', length: 15, angleDeg: 90, rule: { innerRadius: 2, kFactor: 0.44 }, side: 'ymax' },
  ],
})
let s1 = sm.solidOf(part)`,
}

// ── DOM elements ──

const codeEditor = document.getElementById('code-editor') as HTMLTextAreaElement
const runBtn = document.getElementById('run-btn') as HTMLButtonElement
const openBtn = document.getElementById('open-btn') as HTMLButtonElement
const openDirBtn = document.getElementById('open-dir-btn') as HTMLButtonElement
const openZipBtn = document.getElementById('open-zip-btn') as HTMLButtonElement
const fileInput = document.getElementById('file-input') as HTMLInputElement
const zipInput = document.getElementById('zip-input') as HTMLInputElement
const exampleSelect = document.getElementById('example-select') as HTMLSelectElement
const statusBar = document.getElementById('status-bar') as HTMLDivElement
const btnStep = document.getElementById('btn-step') as HTMLButtonElement
const btnStl = document.getElementById('btn-stl') as HTMLButtonElement
const splitter = document.getElementById('splitter') as HTMLDivElement
const editorPanel = document.querySelector('.editor-panel') as HTMLElement

// ── 3D viewer factory ──

interface Viewer3D {
  mode: ExecutionMode
  canvas: HTMLCanvasElement
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  renderer: THREE.WebGLRenderer
  controls: OrbitControls
  meshGroup: THREE.Group
  // 最近一次成功运行的结果（供导出按钮使用）
  lastShapes?: Array<{ id: string; positions: Float32Array; indices: Uint32Array }>
  lastBrepSolid?: { solid: ShapeHandle; kernel: OcctKernel }
}

function createViewer(canvas: HTMLCanvasElement, mode: ExecutionMode): Viewer3D {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x0d0d1a)

  // faijs 产出的 CAD 数据是 Z-up（与 3d_editor 一致），
  // three.js 场景同步为 Z-up：不转数据，只设 up 轴
  scene.up.set(0, 0, 1)

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
  // Y-up 视角 (30, 25, 35) → Z-up：绕 X +90°（(x,y,z) → (x,-z,y)）
  camera.position.set(30, -35, 25)
  camera.up.set(0, 0, 1)
  camera.lookAt(0, 0, 0)

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setPixelRatio(window.devicePixelRatio)

  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.dampingFactor = 0.08

  // Lighting
  const ambientLight = new THREE.AmbientLight(0x404060, 1.5)
  scene.add(ambientLight)

  const dirLight = new THREE.DirectionalLight(0xffffff, 1.2)
  dirLight.position.set(20, 30, 20)
  scene.add(dirLight)

  const dirLight2 = new THREE.DirectionalLight(0x8899ff, 0.5)
  dirLight2.position.set(-15, 10, -15)
  scene.add(dirLight2)

  // Grid helper（Z-up 地面为 XY 平面，GridHelper 默认在 XZ 平面需旋转）
  const grid = new THREE.GridHelper(100, 20, 0x333355, 0x222244)
  grid.rotation.x = Math.PI / 2
  scene.add(grid)

  // Axes helper
  const axes = new THREE.AxesHelper(15)
  scene.add(axes)

  // Mesh group (cleared and refilled on each run)
  const meshGroup = new THREE.Group()
  scene.add(meshGroup)

  return { mode, canvas, scene, camera, renderer, controls, meshGroup }
}

const brepView = createViewer(document.getElementById('canvas-brep') as HTMLCanvasElement, 'brep')
const meshView = createViewer(document.getElementById('canvas-mesh') as HTMLCanvasElement, 'mesh')
const viewers: Viewer3D[] = [brepView, meshView]

// ── Resize handling ──

function resize() {
  for (const view of viewers) {
    const container = view.canvas.parentElement!
    const w = container.clientWidth
    const h = container.clientHeight
    view.renderer.setSize(w, h, false)
    view.camera.aspect = w / h
    view.camera.updateProjectionMatrix()
  }
}

window.addEventListener('resize', resize)
resize()

// ── Splitter: drag to resize the editor/viewer split ──

let splitDragging = false

splitter.addEventListener('pointerdown', (e) => {
  splitDragging = true
  splitter.classList.add('dragging')
  // Capture the pointer on the splitter so dragging continues
  // even when the cursor leaves the 6px strip
  splitter.setPointerCapture(e.pointerId)
  e.preventDefault()
})

splitter.addEventListener('pointermove', (e) => {
  if (!splitDragging) return
  // min-width: 240px (CSS) is not readable per-pixel; clamp here too
  const min = 240
  const max = document.body.clientWidth - 240
  const width = Math.min(Math.max(e.clientX, min), max)
  editorPanel.style.width = `${width}px`
  // Canvas sizes derive from container width — refresh immediately
  resize()
})

splitter.addEventListener('pointerup', (e) => {
  if (!splitDragging) return
  splitDragging = false
  splitter.classList.remove('dragging')
  splitter.releasePointerCapture(e.pointerId)
})

splitter.addEventListener('pointercancel', () => {
  splitDragging = false
  splitter.classList.remove('dragging')
})

// ── Animation loop ──

function animate() {
  requestAnimationFrame(animate)
  for (const view of viewers) {
    view.controls.update()
    view.renderer.render(view.scene, view.camera)
  }
}
animate()

// ── Status bar helpers ──

function setStatus(text: string, kind: 'info' | 'success' | 'error' = 'info') {
  statusBar.textContent = text
  statusBar.className = 'status-bar ' + kind
}

// ── Render shapes ──

function clearMeshes(view: Viewer3D) {
  for (const child of view.meshGroup.children) {
    view.meshGroup.remove(child)
    if (child instanceof THREE.Mesh) {
      child.geometry?.dispose()
      const mat = child.material
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
      else mat?.dispose()
    }
  }
}

function renderShapes(view: Viewer3D, shapes: Array<{ id: string; positions: Float32Array; indices: Uint32Array }>) {
  clearMeshes(view)

  for (const shape of shapes) {
    // Derive creased normals so sharp edges stay sharp. The old
    // computeVertexNormals() averaged normals on the welded shared-vertex
    // topology of manifold (mesh chain) results and rounded edges off — the
    // same root cause fixed in 3d_editor (ba5e6441). deriveNormals uses
    // toCreasedNormals: only faces meeting at more than the crease angle get
    // per-face normals, so curved surfaces stay smooth.
    //
    // deriveNormals expects a faijs Shape ({ positions, indices }), NOT a
    // THREE.BufferGeometry — pass the raw shape data directly.
    const result = deriveNormals(shape)

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(result.positions, 3))
    geo.setAttribute('normal', new THREE.BufferAttribute(result.normals ?? new Float32Array(0), 3))
    geo.setIndex(new THREE.BufferAttribute(result.indices, 1))

    const material = new THREE.MeshStandardMaterial({
      color: 0x4a90d9,
      metalness: 0.15,
      roughness: 0.65,
      flatShading: false,
    })

    const mesh = new THREE.Mesh(geo, material)
    mesh.castShadow = true
    mesh.receiveShadow = true
    view.meshGroup.add(mesh)
  }

  // Auto-frame camera to fit the meshes
  if (view.meshGroup.children.length > 0) {
    const box = new THREE.Box3().setFromObject(view.meshGroup)
    const size = box.getSize(new THREE.Vector3())
    const center = box.getCenter(new THREE.Vector3())
    const maxDim = Math.max(size.x, size.y, size.z)
    const dist = maxDim * 2.2 + 5
    // Z-up：高度分量放在 Z 轴，俯视 45°
    view.camera.position.set(dist, -dist, dist * 0.7)
    view.controls.target.copy(center)
    view.controls.update()
  }
}

// ── Run faijs code ──

// OCCT kernel 首次初始化需从 CDN 下载 ~22MB wasm，耗时较长。
// 页面加载即后台预热，runCode 等待同一个 promise，避免状态卡在 "Executing..."
let occtReady: Promise<void> | null = null

function preloadOcct() {
  if (occtReady) return
  setStatus('Loading OCCT kernel (~22MB, first run only)...', 'info')
  occtReady = ensureOcctKernel().then(() => {}).catch((err) => {
    occtReady = null // 失败后允许下次重试
    const msg = err instanceof Error ? err.message : String(err)
    setStatus(`OCCT kernel failed: ${msg}`, 'error')
    throw err
  })
}

type ShapeSummary = { id: string; positions: Float32Array; indices: Uint32Array }

function extractShapes(result: ExecutionResult): ShapeSummary[] {
  const shapes: ShapeSummary[] = []

  if (result.terminals.length > 0) {
    for (const terminal of result.terminals) {
      // keep-syntax：布尔源（box/sphere）等以 hidden 终端保留在场景里但不渲染
      // （Demo 与 3d_editor 的 setNodeVisible(!terminal.hidden) 语义一致，契约 §9）。
      // 渲染/统计只数可见终端——box-boolean 仅 subtract 显示 → 1 shape(s)。
      if (terminal.hidden) continue
      const shape = result.outputs.get(terminal.id)
      if (shape && isMeshShape(shape) && shape.positions.length > 0) {
        shapes.push({ id: terminal.id, positions: shape.positions, indices: shape.indices })
      }
    }
  } else {
    // No explicit terminals — use last statement output
    const outputs = Array.from(result.outputs.entries())
    if (outputs.length > 0) {
      const last = outputs[outputs.length - 1]
      if (isMeshShape(last[1]) && last[1].positions.length > 0) {
        shapes.push({ id: last[0], positions: last[1].positions, indices: last[1].indices })
      }
    }
  }

  return shapes
}

async function runMode(
  view: Viewer3D,
  code: string,
  ports: HostPorts,
  entryKey?: string,
): Promise<string> {
  // createRuntime 是唯一的 cad 装配点：平台面 ∪ 编辑器扩展面（fai_* / group /
  // assembly / copy / load / text / svgExtrude）∪ sketch 全部内置，宿主不再二次注册。
  const runtime = createRuntime(ports, view.mode)
  const result = await runtime.execute(code, entryKey ? { entryKey } : undefined)

  if (result.failedAt) {
    clearMeshes(view)
    view.lastShapes = undefined
    view.lastBrepSolid = undefined
    return `Failed at op "${result.failedAt.op}": ${result.failedAt.message}`
  }

  let shapes = extractShapes(result)

  // BREP-only path: when the output has no mesh data (e.g. sheetmetal's
  // solidOf is a compatOp / brep-only op), triangulate the BREP solid to
  // get renderable mesh data. This is not a "fallback" — the BREP chain
  // successfully produced a solid, we just need its tessellation for display.
  if (shapes.length === 0 && result.brepSolids && result.brepSolids.size > 0) {
    for (const [partName, entry] of result.brepSolids) {
      try {
        const mesh = entry.kernel.meshShape(entry.solid)
        if (mesh.positions.length > 0 && mesh.indices.length > 0) {
          shapes.push({
            id: String(partName),
            positions: mesh.positions,
            indices: mesh.indices,
          })
        }
      } catch {
        // tessellation failure for this terminal — skip
      }
    }
  }

  if (shapes.length === 0) {
    clearMeshes(view)
    view.lastShapes = undefined
    view.lastBrepSolid = undefined
    return 'No geometry produced.'
  }

  renderShapes(view, shapes)
  view.lastShapes = shapes
  // brepSolids 是逐终端的 Map（E13 起由 ExecutionResult 携带）；
  // demo 的 STEP 导出只需任一终端 solid，取第一个即可
  view.lastBrepSolid = result.brepSolids?.values().next().value

  const totalVerts = shapes.reduce((s, sh) => s + sh.positions.length / 3, 0)
  const totalTris = shapes.reduce((s, sh) => s + sh.indices.length / 3, 0)
  return `${shapes.length} shape(s), ${totalVerts} verts, ${totalTris} triangles`
}

async function runCode() {
  const code = codeEditor.value
  const entryKey = project?.entryKey ?? undefined

  runBtn.disabled = true
  // 新一次运行开始前禁用导出按钮，成功产出后再启用
  btnStep.disabled = true
  btnStl.disabled = true
  setStatus('Parsing...', 'info')

  try {
    // 项目模式：每次运行前重新枚举模块清单——子目录文件被外部编辑器新增/删除后
    // refresh 才能看到；模块源码读取本身是实时的，无需刷新。
    if (entryKey && project) await project.loader.refresh()
    // 每个模式各自 execute(code)（公共文本 API；引擎内部 parse）。libLoader 注入
// HostPorts——gear-demo 的 import specifier 由 execute 阶段自动装载，无需手动 registerLib。
    // 项目模式：注入同一个 DirectoryProjectLoader（无状态可并发，brep/mesh 共享）；
    // 单文件模式缺省不注入 projectLoader → 多文件行为不变。
    const [portsBrep, portsMesh] = await Promise.all([
      createBrowserPorts({ fontUrl, libLoader: demoLibLoader, projectLoader: entryKey ? project?.loader : undefined }),
      createBrowserPorts({ fontUrl, libLoader: demoLibLoader, projectLoader: entryKey ? project?.loader : undefined }),
    ])

    // 公共校验 API（宿主规范用法）：parse + 符号/引用预检，零几何副作用。
    // 无效代码在此直接以 Error 呈现，不进执行流程（避免误报 "OK"）。
    const checkResult = createRuntime(portsMesh, 'auto').check(code)
    if (!checkResult.ok) {
      const first = checkResult.errors[0]
      setStatus(
        `Error: ${first?.message ?? 'invalid faijs source'}${first?.line != null ? ` (line ${first.line})` : ''}`,
        'error',
      )
      return
    }

    setStatus('Executing (brep + mesh)...', 'info')

    // 两条链路**串行**执行（不再并发）：
    // 引擎契约（2026-08-29-engine-library-contract.md §O7）把后端环境装配为
    // **模块级单例**（api 层经 getBackends() 读取，runtime-state.ts），同一执行
    // 环境里同时存在两个 CadRuntime（brep/mesh 不同 mode）时，后构造的 runtime
    // 会 overwrite 全局 backends → 先跑的 mesh 链读到 brep 配置而它的 BREP 链
    // 尚未初始化 → `[api/box] no OCCT kernel`。多实例并发在契约范围外。
    // 顺序：先 mesh（只依赖 manifold，快），再等 OCCT 后 brep——视觉上仍保持
    // "mesh 视图先出模型、brep 视图随后补齐"，只是不再两条同时跑。
    const meshReport = await (async () => {
      try {
        return await runMode(meshView, code, portsMesh, entryKey)
      } catch (err) {
        // mesh 后端失败不影响 brep 结果
        const msg = err instanceof Error ? err.message : String(err)
        return `Mesh unavailable: ${msg}`
      }
    })()

    const brepReport = await (async () => {
      try {
        if (occtReady) {
          setStatus('Waiting for OCCT kernel (~22MB)...', 'info')
          await occtReady
        }
        return await runMode(brepView, code, portsBrep, entryKey)
      } catch (err) {
        // OCCT 失败只影响 brep 链路，不拖累 mesh 结果
        const msg = err instanceof Error ? err.message : String(err)
        return `BREP unavailable: ${msg}`
      }
    })()

    const projectPrefix = entryKey && project ? `Project: ${project.rootName} (${entryKey}) — ` : ''
    setStatus(`${projectPrefix}OK — brep: ${brepReport} | mesh: ${meshReport}`, 'success')

    // 成功且产出几何时才开放导出（导出格式由用户主动选择）：
    // - STEP：有 BREP solid → 精确 STEP；无 solid → 三角化 STEP
    // - STL：mesh 三角化数据
    btnStep.disabled = !(brepView.lastShapes && brepView.lastShapes.length > 0)
    btnStl.disabled = !(meshView.lastShapes && meshView.lastShapes.length > 0)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setStatus(`Error: ${msg}`, 'error')
    console.error(err)
  } finally {
    // 记录本次运行内容；Run 按钮置灰状态由 syncRunBtnState 按内容是否变化决定
    lastRunCode = code
    syncRunBtnState()
  }
}

// ── Export downloads ──

/** Object URLs still potentially being read by an in-flight download. */
const pendingExportUrls: string[] = []

function releaseExportUrl(url: string): void {
  const i = pendingExportUrls.indexOf(url)
  if (i >= 0) pendingExportUrls.splice(i, 1)
  URL.revokeObjectURL(url)
}

// A download may still be in flight when the page goes away; release then.
window.addEventListener('pagehide', () => {
  for (const url of pendingExportUrls.splice(0)) URL.revokeObjectURL(url)
})

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // 延迟 revoke：a.click() 触发的是异步下载，立即 revokeObjectURL 会让 Chromium
  // 在下载完成前就取消（e2e 实测 download.path 抛 "canceled"，headless 下必现）。
  // 10s 仍不够：headless SwiftShader 下默认示例的 BREP STEP 从 click 到
  // download.path() 落地实测约 100s（2026-12-13 计时：event→path 100s），10s
  // 定时器正好把下载截断。改为「页面存活期间保留 + 10min 兜底回收 + pagehide
  // 统一释放」：下载必然已经结束，而 object URL 也不会跨页面泄漏。
  pendingExportUrls.push(url)
  setTimeout(() => releaseExportUrl(url), 600_000)
}

// 合并多个终端 shape 的三角化数据为单一 mesh（顶点去重不做，直接拼接）
function mergeShapes(shapes: Array<{ positions: Float32Array; indices: Uint32Array }>): { positions: Float32Array; indices: Uint32Array } {
  const vertCount = shapes.reduce((n, s) => n + s.positions.length / 3, 0)
  const triCount = shapes.reduce((n, s) => n + s.indices.length / 3, 0)
  const positions = new Float32Array(vertCount * 3)
  const indices = new Uint32Array(triCount * 3)

  let vo = 0
  let io = 0
  for (const shape of shapes) {
    positions.set(shape.positions, vo * 3)
    for (let i = 0; i < shape.indices.length; i++) {
      indices[io + i] = shape.indices[i] + vo
    }
    vo += shape.positions.length / 3
    io += shape.indices.length
  }

  return { positions, indices }
}

// STEP：导出格式由用户主动选择（不因 BREP 链状态禁用）。
// 有 BREP solid → 精确 STEP（ADVANCED_FACE）；无 solid → 三角化 STEP。
btnStep.addEventListener('click', () => {
  const shapes = brepView.lastShapes
  if (!shapes || shapes.length === 0) return

  const solid = brepView.lastBrepSolid
  if (solid) {
    const buffer = exportStepFromSolid(solid.solid, solid.kernel)
    downloadBlob(new Blob([buffer], { type: 'model/step' }), 'faijs-model.step')
  } else {
    const merged = mergeShapes(shapes)
    const stepText = exportStep(merged)
    downloadBlob(new Blob([stepText], { type: 'model/step' }), 'faijs-model.step')
  }
})

// STL：合并所有终端 shape 的三角化数据导出 binary STL
btnStl.addEventListener('click', () => {
  const shapes = meshView.lastShapes
  if (!shapes || shapes.length === 0) return

  const merged = mergeShapes(shapes)
  const buffer = buildStlBufferFromMesh(merged.positions, merged.indices)
  downloadBlob(new Blob([buffer], { type: 'model/stl' }), 'faijs-model.stl')
})

// ── 项目文件夹（Open Folder，browser ProjectLoader 多文件 §4.5）──

type ProjectState = {
  /** 文件夹名（状态栏显示，如 my-project） */
  rootName: string
  /** 项目加载器（folder/zip 通道共用 DemoProjectLoader；挂载即枚举模块清单） */
  loader: DemoProjectLoader
  /** 模块清单快照（loader.listModules()） */
  keys: string[]
  /** 当前选中的入口 key；null = 非项目模式（single-file 行为不变） */
  entryKey: string | null
}

let project: ProjectState | null = null

/** 目录选择：FSA 能力缺失/取消/拒绝授权在 pick.ts 内一致处理；此处只呈现文案。 */
function pickProjectFolder(): Promise<PickedDirectory | null> {
  return pickProjectDirectory().then((picked) => {
    // 用户取消 / 拒绝授权：pick 返回 null（不抛）。给出可读文案，页面不崩、不进入项目。
    if (!picked) {
      setStatus('未授权访问文件夹: 用户取消或拒绝授权', 'error')
      return null
    }
    return picked
  }).catch((err: unknown) => {
    // 能力缺失：pick 抛出的文案即「File System Access API 不可用（…）」，原样呈现
    const msg = err instanceof Error ? err.message : String(err)
    setStatus(msg, 'error')
    return null
  })
}

/** 填 example-select 的项目入口 option（📁 key），并切到默认入口。 */
function populateProjectOptions(keys: string[], selectedKey: string) {
  exampleSelect
    .querySelectorAll<HTMLOptionElement>('option[value^="__proj:"]')
    .forEach((opt) => opt.remove())
  for (const key of keys) {
    const opt = document.createElement('option')
    opt.value = `__proj:${key}`
    opt.textContent = `📁 ${key}`
    exampleSelect.appendChild(opt)
  }
  exampleSelect.value = `__proj:${selectedKey}`
}

/** 载入项目入口源码进编辑器并运行（entryKey 置为项目模式基准）。 */
async function selectProjectEntry(moduleKey: string) {
  if (!project) return
  project.entryKey = moduleKey
  try {
    const source = await project.loader.readSource(moduleKey)
    codeEditor.value = source
    await runCode()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setStatus(`Error reading project entry "${moduleKey}": ${msg}`, 'error')
  }
}

async function openProjectFolder() {
  const handle = await pickProjectFolder()
  if (!handle) return // 取消/API 缺失已 handled（含提示）
  const rootName = typeof handle.name === 'string' && handle.name ? handle.name : 'project'
  try {
    const loader = await createFolderProjectLoader(handle)
    const keys = loader.listModules()
    if (keys.length === 0) {
      project = null
      setStatus(`目录 "${rootName}" 下没有 .fai.js 文件`, 'error')
      return
    }
    // 默认入口：pickEntryKey 优先 src/assembly.fai.js（装配项目约定），否则路径兜底
    const entryKey = pickEntryKey(keys) ?? ''
    project = { rootName, loader, keys, entryKey }
    populateProjectOptions(keys, entryKey)
    await selectProjectEntry(entryKey)
  } catch (err) {
    project = null
    const msg = err instanceof Error ? err.message : String(err)
    setStatus(`打开文件夹失败: ${msg}`, 'error')
  }
}

openDirBtn.addEventListener('click', () => void openProjectFolder())

// ── 项目压缩包（Open Zip，browser ProjectLoader 多文件 §4.5 / P2 通道）──

/** 打开 zip 项目：读字节 → createZipProjectLoader → 同一套 entryKey 流程执行。 */
async function openProjectZip(file: File) {
  // rootName 规则：文件名去掉尾部 `.zip`（不区分大小写），空则回落 'project'
  const zipName = file.name.replace(/\.zip$/i, '') || 'project'
  try {
    const data = await file.arrayBuffer()
    const loader = await createZipProjectLoader(data)
    const keys = loader.listModules()
    if (keys.length === 0) {
      project = null
      setStatus(`压缩包 "${zipName}" 内没有 .fai.js 文件`, 'error')
      return
    }
    // 入口启发式与 folder 通道共用（pickEntryKey）
    const entryKey = pickEntryKey(keys) ?? ''
    project = { rootName: zipName, loader, keys, entryKey }
    populateProjectOptions(keys, entryKey)
    await selectProjectEntry(entryKey)
  } catch (err) {
    project = null
    const msg = err instanceof Error ? err.message : String(err)
    setStatus(`打开压缩包失败: ${msg}`, 'error')
  }
}

openZipBtn.addEventListener('click', () => zipInput.click())

zipInput.addEventListener('change', () => {
  const file = zipInput.files?.[0]
  // 允许重复选择同一文件（清空 input 值使其 change 可再次触发）
  zipInput.value = ''
  if (!file) return
  void openProjectZip(file)
})

// ── Event handlers ──

// 最近一次打开的本地文件（内容+文件名），下拉框切回 __file__ 时恢复
let loadedFile: { name: string; content: string } | null = null

// 最近一次运行（或加载后自动运行）的代码内容；
// Run 按钮仅在编辑器内容与它不同（即用户手动修改过）时可用
let lastRunCode: string | null = null

// Run 按钮状态：代码加载后无变化 → 置灰；用户手动修改 → 恢复可用
function syncRunBtnState() {
  runBtn.disabled = lastRunCode === codeEditor.value
}

runBtn.addEventListener('click', runCode)

exampleSelect.addEventListener('change', () => {
  const key = exampleSelect.value
  if (key === '__file__') {
    // 单文件模式：不带 loader（与 Open File 行为一致）
    if (project) project.entryKey = null
    if (loadedFile) {
      codeEditor.value = loadedFile.content
      runCode()
    }
    return
  }
  if (key.startsWith('__proj:')) {
    // 切回某项目入口 → 恢复项目模式（entryKey 重新置基准）
    const moduleKey = key.slice('__proj:'.length)
    if (project && project.keys.includes(moduleKey)) {
      void selectProjectEntry(moduleKey)
    }
    return
  }
  if (EXAMPLES[key]) {
    // 切回内置示例：单文件模式（无 loader），行为不变
    if (project) project.entryKey = null
    codeEditor.value = EXAMPLES[key]
    runCode()
  }
})

// Open a local .fai.js file → load its source and run immediately
openBtn.addEventListener('click', () => fileInput.click())

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0]
  fileInput.value = '' // allow re-selecting the same file later
  if (!file) return

  if (!file.name.toLowerCase().endsWith('.fai.js')) {
    setStatus(`Error: "${file.name}" is not a .fai.js file`, 'error')
    return
  }

  try {
    const text = await file.text()
    loadedFile = { name: file.name, content: text }
    if (project) project.entryKey = null // 单文件模式：不带 loader
    codeEditor.value = text
    const fileOption = exampleSelect.querySelector<HTMLOptionElement>('option[value="__file__"]')
    if (fileOption) fileOption.textContent = file.name
    exampleSelect.value = '__file__'
    await runCode()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setStatus(`Error reading file: ${msg}`, 'error')
  }
})

// 用户手动修改代码 → 与最近一次运行内容不同 → Run 按钮恢复可用
codeEditor.addEventListener('input', syncRunBtnState)

// Ctrl+Enter to run（仅当 Run 按钮可用，即代码被手动修改过）
codeEditor.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    if (!runBtn.disabled) runCode()
  }
})

// ── Initialize ──

// OCCT kernel is required by BREP ops — let faijs use occt-wasm's browser init.
// dev：wasm 走本地 node_modules 文件（vite dev server 直接 serve）；
// build：走 jsdelivr CDN（与 importmap 版本一致）。
// 注意：demo 与 faijs 各有一份 occt-wasm（#private 成员导致名义类型不兼容），
// 运行时两副本同版本同 API，此处以 faijs 期望的签名断言
const initOcct = (() =>
  OcctKernelValue.init({
    wasm: import.meta.env.DEV
      ? '/wasm/occt-wasm.wasm'
      : 'https://cdn.jsdelivr.net/npm/occt-wasm@5.6.0/dist/occt-wasm.wasm',
  })) as unknown as () => Promise<never>
setOcctWasmInitFn(initOcct)

// Manifold WASM：经 faijs 的 manifold-loader 单一挂点指定（Worker/Inline 后端共用）。
// 注意：manifold.wasm 位于包根（lib/ 下没有该文件），dev 与 CDN 路径均指向包根。
// 必须在 faijs 首次加载 manifold 模块前调用（本模块顶层即早于运行时动态 import）。
setManifoldWasmUrl(
  import.meta.env.DEV
    ? '/wasm/manifold.wasm'
    : 'https://cdn.jsdelivr.net/npm/manifold-3d@3.5.1/manifold.wasm',
)

codeEditor.value = EXAMPLES['box-boolean']

// 预热 OCCT kernel（首次 ~22MB 下载），然后自动执行
preloadOcct()
void runCode()