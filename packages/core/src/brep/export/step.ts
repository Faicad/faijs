/**
 * exportStepFromSolids — L1 STEP 导出（从 OCCT solid 句柄，多实体、零 fuse）
 *
 * @platform occt — 本文件 import occt-kernel（createXCAFDocument/XCAF label 写入是
 * occt-only 平台面，D3）。文件级标注满足守卫①（平台 import 自证身份）。
 *
 * 每个 entry 作为 STEP 中一个独立实体（独立 XCAF label / PRODUCT）导出，
 * 保留名称与颜色。多实体之间绝不 fuse —— 这是硬性约定：
 * fuse 只允许作为用户脚本里的几何布尔运算，禁止作为导出时的实体合并手段。
 *
 * 导出 → 再导入身份闭环：导入侧 importAssemblyFromStep（XCAF）会把
 * 多实体 STEP 还原为多个 part；多 solid compound 拆分出的子节点命名为
 * `name [n]`，与本节点的展平命名规则一致。
 */

import type { BrepHandle, BrepSubShapeType } from '../engine/types'
import type { BrepEngineApi } from '../engine/primitives'
import type { XCAFDocument } from 'occt-wasm'
import { reconstructSolidFromMesh } from '../../occt-kernel/meshReconstruct'
import { getOcctKernel, type ShapeHandle } from '../../occt-kernel/occtKernel'
import type { FileMeta } from '../../api/meta'
import type { PmiSet } from '../../api/pmi/types'
import { writePmiToXCAF, upgradeStepSchemaForPmi, supportsXcafPmi } from './step-pmi'
import { rewriteStepHeader, fileMetaHasHeaderFields } from './step-meta-header'
import { fixStepSphericalSeam } from '../../step/fix-spherical-seam'
import { transformToMatrix12, type NodeTransform } from './transform12'
import { composeMatrix12 } from './stl'
import { FaijsError } from '../../api/faijs-error'

/** STEP 导出条目：一个 part（精确 BREP 形状或三角网格，二选一）或一个装配容器。 */
export interface StepExportEntry {
  /**
   * 精确 BREP 形状（solid/shell/face/compound，来自宿主导出缓存）。与 mesh 二选一，solid 优先。
   * 当 `exportStepFromSolids` 的 `opts.allowNonSolid === true` 时也可承载纯 wire/edge 非实体句柄
   * （XCAF 写出为 GEOMETRIC_CURVE_SET，重导入为独立 edge 集合）。
   */
  solid?: BrepHandle
  /** 三角网格（世界坐标、已按单位缩放），经 reconstructSolidFromMesh 重建为实体。 */
  mesh?: { positions: Float32Array; indices: Uint32Array }
  /** 实体名称（写入 label name，导出为 PRODUCT 名称）。 */
  name?: string
  /** RGB 0..1 颜色（sRGB 编码，如宿主材质 base color）。5.24.1 起直接写入 XCAF，不做 sRGB→linear 转换。 */
  color?: [number, number, number]
  /**
   * 不透明度 0（全透明）–1（不透明）。<1 时在 STEP DATA 段注入
   * SURFACE_STYLE_TRANSPARENCY 实体并挂到对应 SURFACE_SIDE_STYLE。
   * OCCT XCAF 原生不写透明度，本字段是导出后文本层后处理注入。
   */
  opacity?: number
  /**
   * 粗糙度 0（镜面）–1（完全漫反射）。STEP AP214 无标准实体直接表达，
   * 当前版本仅记录在 entry 元数据，不写入文件（预留）。
   */
  roughness?: number
  /**
   * 金属度 0（非金属）–1（金属）。STEP AP214 无标准实体直接表达，
   * 当前版本仅记录在 entry 元数据，不写入文件（预留）。
   */
  metalness?: number
  /**
   * 装配子节点（方案 2026-10-08 步骤 7 / P3）：非空时本条目按**真装配容器**写出
   * （XCAF assembly + component），不再展平为平级 PRODUCT。容器自身不贡献几何
   * （compound 几何 == 成员并集，写出会重复）。
   *
   * 写出语义：直接子叶的完整位姿（平移 + 旋转）走 XCAF component location；
   * 首叶位姿烘进晋升几何；嵌套容器的叶递归收集后作为顶层容器的直接组件
   * （子装配分组待 wasm 提供空装配 label 原语后升级）。
   */
  children?: StepExportEntry[]
  /**
   * PMI 标注集合（方案 2026-10-31-faijs-pmi-design.md §5）：有 PMI 时导出自动升级为
   * AP242（semantic PMI）。需要 BREP 链 + occt-wasm XCAFDoc_DimTolTool 支持；
   * 不支持时 PMI 数据随 entry 传递但不写进 STEP 实体（静默降级，不报错）。
   */
  pmi?: PmiSet
  /**
   * 本节点相对父的位姿（与 `Shape.transform` 同形态，坐标已按单位刻度换算）。
   * 直接子节点写 XCAF component location；更深层的叶子烘进几何。
   */
  transform?: NodeTransform
}

/**
 * 导出后文本层注入透明度（SURFACE_STYLE_TRANSPARENCY）。
 *
 * OCCT XCAF 原生只写颜色（COLOUR_RGB），不写透明度。本函数在 DATA 段后处理：
 *   1. 找到所有 SURFACE_SIDE_STYLE 实体（每个 STYLED_ITEM 一个，按 entries 顺序出现）
 *   2. 对 opacity < 1 的 entry，创建 SURFACE_STYLE_TRANSPARENCY 实体
 *   3. 把透明度实体引用挂到对应 SURFACE_SIDE_STYLE 的样式列表里
 *
 * 坐标映射：faijs opacity（0=全透明，1=不透明）→ STEP transparency（0=不透明，1=全透明）
 *   STEP transparency = 1 - opacity
 *
 * 匹配策略：SURFACE_SIDE_STYLE 在 DATA 段按出现顺序排列，与 entries 数组顺序一一对应
 * （每个 entry 写一个 XCAF label → 导出一个 STYLED_ITEM → 一个 SURFACE_SIDE_STYLE）。
 * 装配容器（children）不产生独立 STYLED_ITEM，跳过。
 */
function injectStepTransparency(text: string, entries: StepExportEntry[]): string {
  // 收集所有 SURFACE_SIDE_STYLE 实体
  const sideStyleRe = /#(\d+)\s*=\s*SURFACE_SIDE_STYLE\('[^']*',\(([^)]+)\)\)/g
  const sideStyles: Array<{ id: number; inner: string }> = []
  let m: RegExpExecArray | null
  while ((m = sideStyleRe.exec(text)) !== null) {
    sideStyles.push({ id: Number(m[1]), inner: m[2]! })
  }
  if (sideStyles.length === 0) return text

  // 收集需要注入透明度的 entries（跳过装配容器）
  const leafEntries = entries.filter((e) => !(e.children && e.children.length > 0))
  if (leafEntries.length === 0) return text

  // 找 DATA 段内最大实体编号
  let maxId = 0
  for (const s of sideStyles) maxId = Math.max(maxId, s.id)
  const allIds = text.match(/#(\d+)/g)
  if (allIds) for (const id of allIds) maxId = Math.max(maxId, Number(id.slice(1)))

  let nextId = maxId + 1
  let newEntities = ''
  let modified = text

  // 按顺序配对：leafEntries[i] ↔ sideStyles[i]
  const count = Math.min(leafEntries.length, sideStyles.length)
  for (let i = 0; i < count; i++) {
    const entry = leafEntries[i]!
    if (entry.opacity === undefined || entry.opacity >= 1) continue

    const transpValue = 1 - entry.opacity  // faijs 透明度 → STEP 透明度
    const transpId = nextId++
    newEntities += `#${transpId} = SURFACE_STYLE_TRANSPARENCY(${transpValue.toFixed(6)});\n`

    // 把透明度引用挂到对应 SURFACE_SIDE_STYLE
    const ss = sideStyles[i]!
    const oldLine = `#${ss.id} = SURFACE_SIDE_STYLE('',(${ss.inner}))`
    const newLine = `#${ss.id} = SURFACE_SIDE_STYLE('',(${ss.inner},#${transpId}))`
    modified = modified.replace(oldLine, newLine)
  }

  if (newEntities) {
    modified = modified.replace('ENDSEC;', newEntities + 'ENDSEC;')
  }
  return modified
}

/**
 * 3×3 行主序旋转矩阵 → Euler 角（弧度）。
 *
 * 约定 **R = Rz(rz)·Ry(ry)·Rx(rx)**（X 先转，Z 最后）——这是 occt-wasm
 * `xcafAddComponent` 的合成约定（`trsf = rotZ * rotY * rotX`），由
 * `xcaf-step-assembly-fidelity.test.ts`（occt-wasm 仓）的 Rz/Rx 往返测试与
 * 本仓 step-export 装配测试共同钉住：若 wasm 侧改约定，两边测试先红。
 */
function rotationToEuler(m: number[]): { rx: number; ry: number; rz: number } {
  const ry = -Math.asin(Math.max(-1, Math.min(1, m[8]!)))
  if (Math.abs(m[8]!) < 0.999999) {
    return { rx: Math.atan2(m[9]!, m[10]!), ry, rz: Math.atan2(m[4]!, m[0]!) }
  }
  // 万向锁：m[8] = ±1 时 rx/rz 耦合，取 rz = 0 的退化解。
  return { rx: Math.atan2(-m[6]!, m[5]!), ry, rz: 0 }
}

/**
 * 节点位姿 → wasm `addChild({location})` 的分量形态：平移 + Euler 角（弧度）。
 *
 * 完整位姿走 location（旋转分量经 occt-wasm `xcaf-step-assembly-fidelity`
 * 往返测试证实保真，不再烘进几何）。坐标刻度由调用方保证（export-model
 * 映射时已按单位换算平移分量）。
 */
function transformToLocation(t: NodeTransform | undefined): { tx: number; ty: number; tz: number; rx: number; ry: number; rz: number } | undefined {
  if (!t) return undefined
  const m = transformToMatrix12(t)
  const { rx, ry, rz } = rotationToEuler(m)
  return { tx: m[3]!, ty: m[7]!, tz: m[11]!, rx, ry, rz }
}

/**
 * 装配容器的叶子收集：嵌套容器递归展开，位姿沿树复合（行主序 3×4）。
 * `nested` = 该叶经过了嵌套容器（非顶层容器的直接子节点）。
 */
function collectAssemblyLeaves(
  list: StepExportEntry[],
  parentM: number[] | null,
  out: Array<{ entry: StepExportEntry; world: number[] | null; nested: boolean }>,
): void {
  for (const c of list) {
    const m = c.transform ? transformToMatrix12(c.transform) : null
    const world = m && parentM ? composeMatrix12(parentM, m) : m ?? parentM
    if (c.children && c.children.length > 0) {
      collectAssemblyLeaves(c.children, world, out)
    } else {
      out.push({ entry: c, world, nested: parentM !== null })
    }
  }
}

function isIdentity12(m: number[]): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 0
    && m[4] === 0 && m[5] === 1 && m[6] === 0 && m[7] === 0
    && m[8] === 0 && m[9] === 0 && m[10] === 1 && m[11] === 0
}

/**
 * 写一个装配容器为真装配（XCAF assembly + component，方案步骤 7 / P3）。
 *
 * XCAF 原语约束：`addChild` 只收 shape 句柄、且「part 在首个 child 加入时转为
 * assembly，原几何移入 identity 首组件」。因此：
 * - 首叶几何升起为容器 label 的初始 part，其位姿烘进几何（晋升强制 identity
 *   location，首叶位姿只能烘焙）；
 * - 其余**直接**子叶经 `addChild({location})` 写**完整位姿**（平移 + 旋转）；
 * - 嵌套容器的叶（`nested`）位姿复合后烘进几何、以 identity 位置加入——几何与
 *   名色保真，子装配分组待 wasm 提供空装配 label 原语后升级。
 *
 * 名字保真：容器名优先升起为容器/原型名；容器名与首叶名不同时，在晋升完成后
 * 把首叶名补写回首组件及其原型（setName 必须在 addChild 之后调用——晋升发生
 * 在首个 addChild，此前 getChildren 为空）。组件名与原型名均过 STEP 往返
 * （occt-wasm `xcaf-step-assembly-fidelity.test.ts` 钉住）。
 */
function writeAssemblyContainer(
  kernel: BrepEngineApi,
  doc: XCAFDocument,
  entry: StepExportEntry,
  ownedHandles: BrepHandle[],
): void {
  const resolveSolid = (e: StepExportEntry): BrepHandle => {
    if (e.solid !== undefined) return e.solid
    if (!e.mesh) throw new FaijsError('E_STEP_EXPORT_ENTRY_EMPTY', 'StepExportEntry must provide either solid or mesh', { hint: 'STEP 导出条目必须至少提供 solid 或 mesh 之一。' })
    const s = reconstructSolidFromMesh(kernel as unknown as import('../engine/primitives').OcctBrepEngineApi, e.mesh.positions, e.mesh.indices)
    ownedHandles.push(s)
    return s
  }
  const bake = (e: StepExportEntry, m: number[] | null): BrepHandle => {
    const base = resolveSolid(e)
    if (!m || isIdentity12(m)) return base
    const placed = kernel.transform(base, m)
    ownedHandles.push(placed)
    return placed
  }
  // 5.24.1 起 XCAF 不再做 linear↔sRGB 转换：直接传 sRGB 原值。
  const linear = (c: [number, number, number] | undefined): [number, number, number] | undefined =>
    c ? [c[0], c[1], c[2]] : undefined

  const leaves: Array<{ entry: StepExportEntry; world: number[] | null; nested: boolean }> = []
  collectAssemblyLeaves(entry.children ?? [], null, leaves)
  if (leaves.length === 0) throw new FaijsError('E_STEP_EXPORT_EMPTY_ASSEMBLY', 'Assembly container has no leaf geometry', { hint: '装配容器没有叶子几何可导出：确认装配成员已包含有效实体。' })

  const [first, ...rest] = leaves
  const label = doc.addShape(bake(first!.entry, first!.world) as unknown as ShapeHandle, {
    name: entry.name ?? first!.entry.name,
    color: linear(entry.color ?? first!.entry.color),
  })
  // 名字保真：容器名优先升起为容器/原型名；容器名与首叶名不同时，晋升完成后
  // 把首叶名补写回首组件及其原型（必须在 addChild 之后——晋升发生在首个
  // addChild，此前 getChildren 为空，过早调用是空操作）。
  for (const leaf of rest) {
    let solid: BrepHandle
    let location: { tx: number; ty: number; tz: number; rx: number; ry: number; rz: number } | undefined
    if (leaf.nested) {
      // 嵌套容器的叶：位姿全量复合后烘进几何，identity 位置加入。
      solid = bake(leaf.entry, leaf.world)
    } else {
      // 直接子叶：完整位姿走 location（旋转经 Euler 分解，wasm 按 Rz·Ry·Rx 合成）。
      solid = resolveSolid(leaf.entry)
      location = transformToLocation(leaf.entry.transform)
    }
    doc.addChild(label, solid as unknown as ShapeHandle, {
      ...(leaf.entry.name === undefined ? {} : { name: leaf.entry.name }),
      ...(leaf.entry.color === undefined ? {} : { color: linear(leaf.entry.color) }),
      ...(location === undefined ? {} : { location }),
    })
  }
  if (entry.name && first!.entry.name && entry.name !== first!.entry.name) {
    const own = doc.getChildren(label)[0]
    if (own) {
      doc.setName(own, first!.entry.name)
      const proto = doc.getReferredLabel(own)
      if (proto) doc.setName(proto, first!.entry.name)
    }
  }
}

/**
 * Export multiple BREP solids (and/or triangle meshes) to STEP, one
 * independent entity per entry — no fuse, no string splicing.
 *
 * @param kernel  OCCT kernel (must match the one that created the solids)
 * @param entries parts to export; each becomes its own XCAF label
 * @param fileMeta optional file-level metadata; mapped to the P21 header
 *                 (`FILE_NAME`/`FILE_DESCRIPTION`) via text rewrite
 *                 (`rewriteStepHeader`). No effect on geometry/DATA entities.
 * @param opts optional export unit declaration (`mm`/`cm`/`m`/`micron`/`inch`/`foot`),
 *             written natively by XCAF; entries must already be scaled to it.
 *             `stepFastPath` opts into the direct-kernel writer for one anonymous,
 *             uncolored, untransformed exact solid in millimetres (see below).
 *             `allowNonSolid` permits wire/edge-only BREP handles and keeps the `wire`
 *             flattening level; `stepFastPath` only applies while `allowNonSolid` is
 *             false/omitted.
 * @returns STEP file content as ArrayBuffer
 * @throws if entries is empty, or a mesh entry fails to reconstruct
 */
export function exportStepFromSolids(
  kernel: BrepEngineApi,
  entries: StepExportEntry[],
  fileMeta?: FileMeta,
  opts?: { unit?: import('../../units').UnitName; stepFastPath?: boolean; allowNonSolid?: boolean },
): ArrayBuffer {
  if (entries.length === 0) {
    throw new FaijsError('E_STEP_EXPORT_NO_GEOMETRY', 'No exportable geometry', { hint: '没有可导出的几何：确认输入非空且包含实体/网格/装配叶子。' })
  }

  // Opt-in fast path: one anonymous, uncolored, untransformed exact solid in
  // millimetres without PMI/children/file-header metadata can go straight to
  // the OCCT kernel STEP writer, skipping XCAF document/label construction.
  // Output is geometrically equivalent but not byte-identical to the XCAF
  // path (OCCT's default PRODUCT name carries a per-call counter), so callers
  // must explicitly request it and must not rely on name/color/assembly data.
  const onlyEntry = entries.length === 1 ? entries[0]! : undefined
  const directUnitOk = opts?.unit === undefined || opts.unit === 'mm'
  if (
    opts?.stepFastPath === true &&
    opts?.allowNonSolid !== true &&
    onlyEntry !== undefined &&
    onlyEntry.name === undefined &&
    onlyEntry.solid !== undefined &&
    !onlyEntry.color &&
    onlyEntry.opacity === undefined &&
    onlyEntry.transform === undefined &&
    !onlyEntry.pmi &&
    !(onlyEntry.children && onlyEntry.children.length > 0) &&
    directUnitOk &&
    !(fileMeta && fileMetaHasHeaderFields(fileMeta))
  ) {
    const text = kernel.exportStep(onlyEntry.solid)
    if (typeof text === 'string' && text.length > 0) {
      return new TextEncoder().encode(fixStepSphericalSeam(text)).buffer
    }
  }

  const doc = getOcctKernel().createXCAFDocument()
  // Native OCCT unit declaration: entries are already expressed in the target
  // unit (exportModel scales them in lockstep), so tell the document which unit
  // its coordinates are in and let OCCT write the matching SI/CONVERSION_BASED
  // unit entities. Hand-rewriting STEP unit text produced files OCCT could not
  // re-import for inch/foot, so this is the single source of truth.
  const occtUnit = opts?.unit === undefined ? 'mm'
    : opts.unit === 'micron' ? 'um'
    : opts.unit === 'foot' ? 'ft'
    : opts.unit
  if (occtUnit === 'yard' || !['mm', 'cm', 'm', 'um', 'inch', 'ft'].includes(occtUnit)) {
    doc.close()
    throw new FaijsError('E_EXPORT_STEP_UNSUPPORTED_UNIT', `[export/step] unsupported STEP unit: ${String(opts?.unit)}`, { hint: 'STEP 导出不支持该长度单位：可选 mm/cm/m/micron/inch/foot。' })
  }
  if (opts?.unit !== undefined) doc.setLengthUnit(occtUnit as import('occt-wasm').LengthUnit)
  // 本函数创建的句柄（展平出的子 solid + mesh 重建的 solid），导出后释放。
  // 缓存里的原 solid（entry.solid）绝不释放，归调用方/缓存所有。
  const ownedHandles: BrepHandle[] = []

  try {
    for (const entry of entries) {
      // 0. 装配容器 → 真装配写入（XCAF assembly + component，步骤 7 / P3）。
      if (entry.children && entry.children.length > 0) {
        writeAssemblyContainer(kernel, doc, entry, ownedHandles)
        continue
      }
      // 1. 解析 solid：优先用精确 solid；无则从三角网格重建
      let solid = entry.solid
      if (solid === undefined) {
        if (!entry.mesh) {
          throw new FaijsError('E_STEP_EXPORT_ENTRY_EMPTY', 'StepExportEntry must provide either solid or mesh', { hint: 'STEP 导出条目必须至少提供 solid 或 mesh 之一。' })
        }
        solid = reconstructSolidFromMesh(kernel as unknown as import('../engine/primitives').OcctBrepEngineApi, entry.mesh.positions, entry.mesh.indices)
        ownedHandles.push(solid)
      }

      // 2. 展平 Compound（多 solid 导入的 part 其 solid 是 Compound）；
      //    纯 solid 时 getSubShapes('solid') 返回 [自身]。
      //    形状类型分派：solid → shell → face → edge，取首个非空层级。
      //    ref 侧（cadquery Shape.exportStep）可导出任意类型的形状，面/壳/边
      //    compound（如 Shape.faces('>Z') / shape.edges('>Z') 的结果）同样要能
      //    写进 STEP（U22，2026-09-09）。
      //
      //    ⚠️ 级联只选一个层级会丢掉平级的更低层级形状：sew 产物常是
      //    「一个 shell + 一张游离 face」的混合 compound，命中 shell 后那张
      //    游离 face 拿不到 XCAF label、导出丢面（cq-compat test_sewing__res3）。
      //    故选中某层级后，再补齐**未被任何已选形状覆盖**的更低层级形状。
      const levels: BrepSubShapeType[] = opts?.allowNonSolid === true
        ? ['solid', 'shell', 'face', 'wire', 'edge']
        : ['solid', 'shell', 'face', 'edge']
      let subs: BrepHandle[] = []
      let chosenLevel = -1
      for (let li = 0; li < levels.length; li++) {
        const found = kernel.getSubShapes(solid, levels[li])
        if (found.length > 0) {
          subs = found
          chosenLevel = li
          break
        }
      }
      if (chosenLevel < 0) {
        // 各层全空：wasm getSubShapes 未展开该 compound（如个别纯面/边
        // compound）。整体作为单个 XCAF label 写入（STEP writer 支持 compound
        // 形状，与 ref 侧 cadquery Shape.exportStep 对 faces/edges compound
        // 的行为一致）。
        subs = [solid]
      } else {
        // 补齐游离的更低层级形状：候选与「已选形状（含此前补入者）的同类
        // 子形状」做 isSame 覆盖判定，不被覆盖者才追加。
        for (let li = chosenLevel + 1; li < levels.length; li++) {
          const lower = kernel.getSubShapes(solid, levels[li])
          if (lower.length === 0) continue
          const covered: BrepHandle[] = []
          for (const s of subs) covered.push(...kernel.getSubShapes(s, levels[li]))
          for (const cand of lower) {
            if (!covered.some((c) => kernel.isSame(c, cand))) subs.push(cand)
          }
        }
      }
      for (let si = 0; si < subs.length; si++) {
        const sub = subs[si]
        // 展平出的子句柄若不属于调用方缓存，记入 ownedHandles
        if (solid !== sub) ownedHandles.push(sub)
        const name = subs.length > 1
          ? `${entry.name ?? 'part'} [${si + 1}]`
          : entry.name
        // 5.24.1 起 XCAF 不再做 linear↔sRGB 转换：COLOUR_RGB 直接写 sRGB 原值。
        const color: [number, number, number] | undefined = entry.color
          ? [entry.color[0], entry.color[1], entry.color[2]]
          : undefined
        // 平台面（D3）：XCAF label 写入是 occt-only。BrepHandle ↔ ShapeHandle
        // 运行时同构，品牌转换只发生在平台边界。
        doc.addShape(sub as unknown as ShapeHandle, { name, color })
      }
    }

    // 2.5 PMI 写入（方案 2026-10-31-faijs-pmi-design.md §5）：occt-wasm 支持
    //    XCAFDoc_DimTolTool 时写入 semantic PMI；不支持时静默降级（PMI 数据
    //    随 entry 传递但不写进 STEP 实体）。AP 版本自动升级（有 PMI → AP242）。
    if (supportsXcafPmi(doc)) {
      for (const entry of entries) {
        if (entry.pmi && entry.pmi.items.length > 0) {
          // PMI → XCAF：需要 EntityRef → XCAF Label 映射（当前能力检测，暂用空映射）。
          //    映射建立需要 RoleTable + 子形状遍历，在 occt-wasm 提供 DimTolTool 后连接。
          const faceLabelMap = new Map<string, number>()
          writePmiToXCAF(doc, entry.pmi, faceLabelMap)
        }
      }
    }

    // 3. 导出（每个 label 一个独立 PRODUCT，保留名称/颜色；单位由 XCAF 原生写出）
    let stepText = doc.exportSTEP(opts?.unit !== undefined ? { unit: occtUnit as import('occt-wasm').LengthUnit } : undefined)
    // 文本层后处理：注入透明度（SURFACE_STYLE_TRANSPARENCY）
    stepText = injectStepTransparency(stepText, entries)
    // PMI → AP242 schema 升级（有 semantic PMI 时升级 FILE_SCHEMA 为 AP242）
    const mergedPmi: PmiSet | undefined = entries.some((e) => e.pmi && e.pmi.items.length > 0)
      ? { items: entries.flatMap((e) => e.pmi?.items ?? []) }
      : undefined
    stepText = upgradeStepSchemaForPmi(stepText, mergedPmi)
    // 文件级 meta → P21 header 重写（title/creationDate/createor/author/org/
    // application/description）。无 header 字段时不重写。文本层只改声明不碰几何。
    // FAI-1：球面跨周期缝裁剪域修复（拆缝边 + 异常球面重定心；未命中时原样返回）。
    stepText = fixStepSphericalSeam(stepText)
    if (opts?.allowNonSolid === true) {
      // OCCT's NEXT_ASSEMBLY_USAGE_OCCURRENCE id counter advances globally per
      // export, which makes otherwise-identical wireframe STEP exports differ
      // across calls. Normalize the occurrence ids in write order so
      // exportStep and exportStepInfo (and repeated exports) stay byte-identical.
      let occurrence = 0
      stepText = stepText.replace(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\('[^']*'/g, () => `NEXT_ASSEMBLY_USAGE_OCCURRENCE('${++occurrence}'`)
    }
    const out = fileMeta && fileMetaHasHeaderFields(fileMeta)
      ? rewriteStepHeader(stepText, fileMeta)
      : stepText
    return new TextEncoder().encode(out).buffer
  } finally {
    // 4. 释放顺序：先关文档，再释放本函数创建的句柄
    doc.close()
    for (const h of ownedHandles) {
      try {
        kernel.release(h)
      } catch {
        // already released
      }
    }
  }
}

/**
 * Export a BREP solid (OCCT native) to STEP format.
 *
 * 单实体导出 = exportStepFromSolids 的单条目特例（同一实现，无第二真源）。
 *
 * @param solid   OCCT solid handle
 * @param kernel  OCCT kernel (must match the one that created the solid)
 * @returns STEP file content as ArrayBuffer
 */
export function exportStepFromSolid(
  solid: BrepHandle,
  kernel: BrepEngineApi,
): ArrayBuffer {
  return exportStepFromSolids(kernel, [{ solid }])
}