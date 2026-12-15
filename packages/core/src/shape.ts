/**
 * api shape — 类型化构造器 + 身份槽
 *
 *
 * 变更要点：
 * - 身份表（created / slots / shapeToName）改读全局锚点 runtime-state，
 *   使"两份 faijs 代码"共享同一份状态（解决 Shape 身份孤岛）。
 * - 新增 fromBrep(mesh, holder)：BREP 产物一次登记句柄与面演化，
 *   库函数不再手动登记（P2 落地）。
 * - 新增 hasBrep / brepOf：引擎侧判定"某 Shape 是否在 BREP 链上"。
 */

import type { Shape, Vec3 } from './shape/types'
import { attachAppearanceMethods, type ShapeAppearanceMethods } from './api/appearance'
import { attachMetaMethods, type ShapeMetaMethods, type ShapeMeta } from './api/meta'
import { attachPmiMethods, type ShapePmiMethods } from './api/pmi/methods'
// 几何方法经注册槽间接挂载（shape → ops → define-op → shape 初始化环，
// 见 api/modeling-attach.ts 文件头）；类型面直接声明。
import { applyModelingAttach } from './api/modeling-attach'
import type { ShapeModelingMethods } from './api/modeling-methods'
import { getRuntimeState, registerFunctionBrep, nameOf, getCurrentStmt, adoptNativeHandle, type ShapeSlot } from './runtime-state'
import { asStmtId } from './identity'
import { runtimeLineage } from './topology/naming/lineage'
import { kindOfHandle, type ShapeKind } from './shape-kind'

// ── Shape 构造器 ──

/**
 * 拓扑档位（OCCT `TopAbs_ShapeEnum` 对齐的八档）。
 *
 * 定义在 `shape-kind.ts`（唯一解析入口在那里），这里只做 re-export 以保持
 * `import { ShapeKind } from '@faicad/faijs/shape'` 的旧路径有效。
 */
export type { ShapeKind }

/**
 * A solid mesh shape produced by a constructor.
 *
 * 运行时形态带外观方法（attachAppearanceMethods 在 solid()/curve() 挂载，
 * 设计文档 2026-10-05 v2 §3.2/§4.2）：`box1.setColor(...)` 等成员调用走
 * `asm1.solve()` 同款语句形态；方法不序列化，`appearance` 字段随产物传递。
 * solid 产物另带几何方法面（attachModelingMethods，链式建模默认化方案 §4）：
 * `cad.box(...).fillet({...})` 等 8 个高频建模 verb（async op 委托、返回新
 * Shape）；面 / 1D 产物不带（建模 verb 只属于实体）。
 */
export interface SolidShape extends Shape, ShapeAppearanceMethods, ShapeMetaMethods, ShapePmiMethods, ShapeModelingMethods {
  kind: 'solid'
}

/** A structural compound grouping a list of child shapes. */
export interface CompoundShape {
  kind: 'compound'
  children: Shape[]
  /** 结构壳元数据（setName 等经 attachMetaMethods 挂载；编辑器消费组显示名）。 */
  meta?: ShapeMeta
}

/**
 * 面 Shape（profile / sketch / sectionByPlane(as:'faces') 等的产物）。
 *
 * `kind: 'face'` 是拓扑事实，不是"有没有三角载荷"：面有三角载荷、能显示，但它
 * 不承载体积（{@link isVolumetric} 为 false）——所以它永不被实体 op 消费
 * （R6），只在被体积型语句读取时隐式隐藏（R7）。
 * 面**不挂**建模 verb：`face.fillet()` 这种无效组合从类型面上消失。
 */
export interface FaceShape extends Shape, ShapeAppearanceMethods, ShapeMetaMethods, ShapePmiMethods {
  kind: 'face'
}

/** 1D 线框 Shape 的公共形态（wire / edge 共用外观与元数据方法）。 */
export interface WireLikeShape extends Shape, ShapeAppearanceMethods, ShapeMetaMethods, ShapePmiMethods {
  kind: 'wire' | 'edge'
}

/** A wire (an ordered chain of edges; open or closed). */
export interface WireShape extends WireLikeShape {
  kind: 'wire'
}

/** A single edge (line / arc / bspline segment). */
export interface EdgeShape extends WireLikeShape {
  kind: 'edge'
}

/**
 * 1D 曲线 Shape（wire 或 edge）。
 *
 * 兼容别名：`'curve'` 这个 kind 值已退役（它不是拓扑类型——同时覆盖 wire 与
 * edge），但类型名保留给既有 import。新代码请用 {@link WireShape} /
 * {@link EdgeShape}，判定用 {@link isWireLike}。
 */
export type CurveShape = WireShape | EdgeShape

/** A shape that the api layer exports as a finished result. */
export type StdShape = SolidShape | FaceShape | WireShape | EdgeShape | CompoundShape

/**
 * 实体 Shape 构造器：mesh 产物必须经此创建。
 *
 * @param mesh - the mesh shape to wrap as a solid.
 * @returns the created solid shape.
 */
export function solid(mesh: Shape): SolidShape {
  const s = { ...mesh, kind: 'solid' } as SolidShape
  getRuntimeState().created.add(s)
  return attachPmiMethods(attachMetaMethods(attachAppearanceMethods(applyModelingAttach(s)))) as SolidShape
}

/**
 * 非实体产物的公共构造：外观 / meta / PMI 方法照挂，**不挂**建模 verb。
 *
 * 建模 verb（`fillet` / `chamfer` / `cut` …）只属于实体：它们的第一步都是
 * "在这个实体上选边/选面"，面或线框上根本没有对应语义。类型面已按档位拆开
 * （`FaceShape` / `WireShape` / `EdgeShape` 不 extends `ShapeModelingMethods`），
 * 运行时也照同一口径挂载——这正是 `fromMeshFace` 不再走 `solid()` 的原因。
 *
 * @param mesh - the mesh payload to wrap.
 * @param kind - the topological kind snapshot (canonical value comes from `getShapeKind`).
 * @returns the created shape (appearance/meta/PMI methods attached, no modeling verbs).
 */
function baseShape<K extends ShapeKind>(mesh: Shape, kind: K): Shape & { kind: K } & ShapeAppearanceMethods & ShapeMetaMethods & ShapePmiMethods {
  const s = { ...mesh, kind } as unknown as Shape & { kind: K }
  getRuntimeState().created.add(s)
  return attachPmiMethods(attachMetaMethods(attachAppearanceMethods(s))) as unknown as Shape & { kind: K } & ShapeAppearanceMethods & ShapeMetaMethods & ShapePmiMethods
}

/**
 * 1D 曲线 Shape 构造器（wire / helix / edge-loop 等 1D 产物）。
 *
 * **兼容入口**：`'curve'` 这个 kind 已退役（它不是拓扑类型，同时覆盖 wire 与
 * edge）。没有句柄时无法区分 wire / edge，字段快照只能写 `'wire'`；有句柄的
 * 1D 产物一律走 {@link fromBrepCurve}，由内核回答真实的 `'wire'` / `'edge'`。
 *
 * @param mesh - the mesh payload (positions/indices) to wrap as a 1D wire.
 * @returns the created wire shape.
 */
export function curve(mesh: Shape): WireShape {
  return baseShape(mesh, 'wire') as WireShape
}

/**
 * BREP 产物构造器：同时登记 mesh 与 OCCT 句柄（+ 可选面演化）。
 *
 * 库函数用它替代 `solid(mesh)` + 手动登记句柄两步行：
 * ```ts
 * return fromBrep(solidToShape(kernel, resultSolid), {
 *   solid: resultSolid,
 *   faceEvolution: identityEvolution(kernel, resultSolid),
 * })
 * ```
 *
 * **字段快照由句柄解析**：`kind` 不再写死 `'solid'`——同一个出口既要服务实体，
 * 也要服务面 / 线（`define-op` 的通用 BREP 产品包装就走的这里）。有内核时问一次
 * `shapeType`（同步、便宜），无引擎或句柄异常时回落到 `'solid'`（保守体积型）。
 * 建模 verb 只挂给承载体积的档位（面 / 线框上挂 `fillet()` 是无效组合）。
 *
 * @param mesh - the mesh shape to register.
 * @param holder - the BREP holder providing the OCCT handle and optional face evolution.
 * @returns the created shape with the BREP handle attached.
 */
export function fromBrep(mesh: Shape, holder: BrepHolder): SolidShape {
  const kind = kindOfHandle(holder.solid) ?? 'solid'
  const s = kind === 'solid' || kind === 'compsolid' || kind === 'compound'
    ? solid(mesh)
    : baseShape(mesh, kind)
  attachBrep(s, holder)
  return s as SolidShape
}

/**
 * 1D 曲线产物的 BREP 登记构造器：与 `fromBrep` 对称。
 *
 * `kind` 由句柄解析：wire 写 `'wire'`、edge 写 `'edge'`（内核是唯一权威）。
 * 解析不出来时按 `'wire'` 保守写入快照——1D 产物在脚本面上都是"线"。
 * 登记逻辑与 `fromBrep` 共用 `attachBrep`，保证两种形态走同一份身份/血缘/释放语义。
 *
 * @param mesh - the mesh payload (positions/indices) to wrap as a curve.
 * @param holder - the BREP holder providing the OCCT handle and optional face evolution.
 * @returns the created curve shape with the BREP handle attached.
 */
export function fromBrepCurve(mesh: Shape, holder: BrepHolder): CurveShape {
  const kind = kindOfHandle(holder.solid) ?? 'wire'
  const s = baseShape(mesh, kind === 'edge' ? 'edge' : 'wire')
  attachBrep(s, holder)
  return s as CurveShape
}

/**
 * BREP **面**产物的构造器（`profile(as:'face')` / `sketchOnPlane` /
 * `sketchOnFace` / `sketchOnSurface` / `sectionByPlane(as:'faces')` /
 * `faceFromWire` / `surface` 等的出口）。
 *
 * 与 `fromBrep` 的差别只有类型面：返回 {@link FaceShape}（无建模 verb），
 * 且字段快照固定写 `'face'`——句柄解析通常也是 `'face'`，两者一致；无引擎时
 * 快照仍然正确（跨 worker / 存盘后靠它兜底）。
 *
 * @param mesh - the face's display mesh (its own tessellation).
 * @param holder - the BREP holder providing the OCCT face handle.
 * @returns the created face shape with the BREP handle attached.
 */
export function fromBrepFace(mesh: Shape, holder: BrepHolder): FaceShape {
  const s = baseShape(mesh, 'face')
  attachBrep(s, holder)
  return s as FaceShape
}

/**
 * 网格实体产物的构造器：与 `fromBrep` 对称，登记网格实体句柄（近似链）而非
 * BREP 句柄（精度链）。
 *
 * ```ts
 * return fromMeshSolid(displayMesh, { meshSolid: result.solid })
 * ```
 *
 * 与 `fromBrep` 的三点差别（方案 §3.2）：
 * 1. 写 `slot.meshSolid`，**不写** `slot.solid`——网格零件永不进 BREP 链；
 * 2. 不登记函数 BREP 域（`registerFunctionBrep`）——句柄所有权在
 *    `MeshSolidRegistry`，按 BREP 内核释放是错的（可能是另一个内核）；
 * 3. 不旁挂 roleTable（近似拓扑不给语义 role——role 是 BREP 真拓扑的专有能力）。
 *
 * @param mesh - the mesh shape to wrap as a solid (display mesh).
 * @param holder - the mesh-solid holder providing the handle identity.
 * @returns the created solid shape carrying the mesh-solid slot.
 */
export function fromMeshSolid(mesh: Shape, holder: MeshSolidHolder): SolidShape {
  const s = solid(mesh)
  attachMeshSolid(s, holder.meshSolid)
  return s
}

/** 网格实体句柄容器（与 `BrepHolder` 对称；类型为 unknown 以保持零依赖）。 */
export interface MeshSolidHolder {
  /** 网格实体句柄的**身份**（句柄本体在 `MeshSolidRegistry`）。 */
  meshSolid: unknown
}

/**
 * 网格链**面**产物的构造器（方案 2026-10-01 §4 Phase 3）。与
 * {@link fromBrepFace} 对称：BREP 侧面产物走 `fromBrepFace`，这里返回
 * `fromMeshFace(meshShape(face), { meshFace: face })`。
 *
 * 字段快照写 `'face'`，运行期 kind 由 ② 槽推断（`meshFace` ⇒ `face`）——两条链
 * 对同一张面给出同一个答案，不再需要"面伪装成 solid 好让预检通过"的 hack。
 *
 * @param mesh - the face's display mesh (its own tessellation).
 * @param holder - the mesh-face holder providing the handle identity.
 * @returns the created face shape carrying the mesh-face slot.
 */
export function fromMeshFace(mesh: Shape, holder: MeshFaceHolder): FaceShape {
  const s = baseShape(mesh, 'face')
  attachMeshFace(s, holder.meshFace)
  return s
}

/** 网格链面句柄容器（与 `MeshSolidHolder` 对称；类型为 unknown 以保持零依赖）。 */
export interface MeshFaceHolder {
  /** 网格链面句柄的**身份**。 */
  meshFace: unknown
}

/**
 * 把网格实体句柄登记到已构造的 Shape。
 *
 * 互斥红线：该 Shape 已有 BREP 句柄或网格链面句柄时**直接抛错**——一个 Shape
 * 同时声称两种链身份是设计缺陷，不能静默覆盖任何一侧。
 *
 * @param s - the already-constructed shape.
 * @param meshSolid - the mesh solid handle.
 * @throws {Error} `E_SHAPE_SLOT_EXCLUSIVE` when the shape already carries another chain identity.
 */
export function attachMeshSolid(s: Shape, meshSolid: unknown): void {
  const state = getRuntimeState()
  const slot = state.slots.get(s) ?? {}
  if (slot.solid !== undefined) {
    throw new Error(
      'E_SHAPE_SLOT_EXCLUSIVE: shape already carries a BREP handle — a shape is either on the precision chain or the mesh chain, never both',
    )
  }
  if (slot.meshFace !== undefined) {
    throw new Error(
      'E_SHAPE_SLOT_EXCLUSIVE: shape already carries a mesh-chain face handle — a shape is either a mesh solid or a mesh-chain face, never both',
    )
  }
  slot.meshSolid = meshSolid
  state.slots.set(s, slot)
}

/**
 * 把网格链**面**句柄登记到已构造的 Shape。
 *
 * 与 `attachMeshSolid` 同一条互斥红线：已有任意另一种链身份即抛错。
 *
 * @param s - the already-constructed shape.
 * @param meshFace - the mesh-chain face handle.
 * @throws {Error} `E_SHAPE_SLOT_EXCLUSIVE` when the shape already carries another chain identity.
 */
export function attachMeshFace(s: Shape, meshFace: unknown): void {
  const state = getRuntimeState()
  const slot = state.slots.get(s) ?? {}
  if (slot.solid !== undefined || slot.meshSolid !== undefined) {
    throw new Error(
      'E_SHAPE_SLOT_EXCLUSIVE: shape already carries a BREP or mesh-solid handle — a mesh-chain face is its own identity',
    )
  }
  slot.meshFace = meshFace
  state.slots.set(s, slot)
}

/**
 * 该 Shape 是否携带网格链面（`sketchOnFace` 在近似拓扑面上的产物）。
 *
 * @param shape - the shape to test.
 * @returns true if the shape carries a mesh-chain face handle.
 */
export function hasMeshFace(shape: Shape): boolean {
  return getRuntimeState().slots.get(shape)?.meshFace !== undefined
}

/**
 * 读取该 Shape 的网格链面句柄（无则 undefined）。
 *
 * @param shape - the shape whose mesh-chain face handle to read.
 * @returns the mesh-chain face handle, or undefined if none.
 */
export function meshFaceOf(shape: Shape): unknown | undefined {
  return getRuntimeState().slots.get(shape)?.meshFace
}

/**
 * 该 Shape 是否携带网格实体（网格零件）。引擎分派与 UI 查询用。
 *
 * 与 `hasBrep` 互斥：正常路径下二者不可能同时为真（`attachMeshSolid` 已经把
 * 互斥钉在写入侧，`assertShapeSlotExclusive` 在分派前再兜一层）。
 *
 * @param shape - the shape to test.
 * @returns true if the shape carries a mesh solid handle.
 */
export function hasMeshSolid(shape: Shape): boolean {
  return getRuntimeState().slots.get(shape)?.meshSolid !== undefined
}

/**
 * 读取该 Shape 的网格实体句柄（无则 undefined）。
 *
 * @param shape - the shape whose mesh solid handle to read.
 * @returns the mesh solid handle, or undefined if none.
 */
export function meshSolidOf(shape: Shape): unknown | undefined {
  return getRuntimeState().slots.get(shape)?.meshSolid
}

/**
 * 把 BREP 句柄登记到已构造的 Shape（由 `solid` / `curve` 产出）。
 *
 * 集中 brep 登记的四步（identity 槽登记已由构造器完成；此处只补：① 身份槽挂载
 * 句柄 / ② 血缘图语句键旁挂 roleTable / ③ 函数 BREP 域登记）。供 `fromBrep` /
 * `fromBrepCurve` 共用——禁止绕开本函数手写登记（否则等于复制一整套身份、血缘与
 * 释放语义）。
 *
 * @param s - the already-constructed shape (solid or curve).
 * @param holder - the BREP holder to attach.
 */
function attachBrep(s: Shape, holder: BrepHolder): void {
  const state = getRuntimeState()
  const slot = state.slots.get(s) ?? {}
  if (slot.meshSolid !== undefined || slot.meshFace !== undefined) {
    // 互斥红线的另一侧：网格链产物不得再被登记成 BREP 实体（一个 Shape 只能
    // 在精度链或网格链之一上）。
    throw new Error(
      'E_SHAPE_SLOT_EXCLUSIVE: shape already carries a mesh-chain handle — a shape is either on the precision chain or the mesh chain, never both',
    )
  }
  slot.solid = holder.solid
  // GC-driven handle lifetime (`nativeLifetime: 'gc'`): the handle's liveness token lives on
  // the identity slot — wrapper reachable => slot reachable => RefBox reachable => the kernel
  // must not release this handle. Returns undefined in the 'eager' mode.
  const nativeRef = adoptNativeHandle(holder.solid)
  if (nativeRef) slot.nativeRef = nativeRef
  if (holder.faceEvolution) slot.faceEvolution = holder.faceEvolution
  // 【缺省方向改造】平面法向提示（extrude 缺省方向的来源）：随 BREP 产物登记，
  // 变换链（translate/rotate/scale/mirror）负责共变传播。仅在存在时写入。
  if (holder.planeNormal) slot.planeNormal = holder.planeNormal
  // 1.10 前置③：roleTable **不再写 slot**（字段已删）——权威落点是下方血缘图
  // 旁挂（语句键 + part 键），解析缓存 miss 由回走重算恢复。
  state.slots.set(s, slot)
  // 1.10 前置③：roleTable 权威旁挂（**语句键**）在血缘图。part 键的记录在
  // define-op.wrapped（impl 返回后 anchor.outputs 名字已定）——此处 shape 还未
  // 被 executor 命名，nameOf(s) 为 undefined，不能在这里记 part 键。
  const stmt = getCurrentStmt()
  if (stmt && (holder.roleTable || holder.solid !== undefined)) {
    runtimeLineage.recordOutput(
      asStmtId(stmt.id),
      holder.roleTable as ReadonlyMap<string, ReadonlyMap<string, readonly number[]>> | undefined,
      holder.solid,
    )
  }
  // 选择器读**内联输入**的兜底口：这份 Shape 出生时带的表按**对象**再记一份。
  // 语句键会被同语句的后续内联产物覆盖，part 键要等 executor 命名——选择器作用在
  // 无名中间产物上时只有对象键是精确的（`cad.chamfer(cad.box(...), …)`）。
  if (holder.roleTable) {
    runtimeLineage.attachShapeTable(s, holder.roleTable as ReadonlyMap<string, ReadonlyMap<string, readonly number[]>>)
  }
  // 函数 BREP 域（§5.6）：函数体内 op 产生的新句柄登记到当前域，函数返回后统一释放
  registerFunctionBrep(holder.solid)
}

/** BREP 句柄 + 面演化 + 拓扑命名 RoleTable（对应 OCCT 的 ShapeHandle）。类型为 unknown 以保持零依赖。 */
export interface BrepHolder {
  solid: unknown
  faceEvolution?: Map<number, number[]>
  /**
   * 1.10 前置③：产形 op 交付 role 表的唯一入口。fromBrep 把它**旁挂到血缘图**
   * （语句键 + part 键）；slot 侧的缓存存储已删（ShapeSlot 不再有该字段）。
   */
  roleTable?: unknown
  /**
   * 【缺省方向改造】产出平面法向提示（世界坐标单位向量）：profile / sketchOnPlane
   * 这类「按已知平面构面」的 op 随形状登记，供 `cad.extrude` 缺省方向使用，
   * 以消除轮廓绕向导致的符号翻转；变换 op 会随之共变。缺省（无提示）时 extrude
   * 回落到内核 surfaceNormal。
   */
  planeNormal?: Vec3
}

/**
 * compound Shape 构造器：结构（层级）而非新几何。
 *
 * 与 solid()/curve() 同款挂载 meta 方法（attachMetaMethods）：`g.setName('...')`
 * 对结构壳可用（2026-10-22：编辑器消费组显示名时与普通零件同口径）。方法不
 * 序列化，`meta` 字段随产物传递（跨线程经 protocol 的 WireGeometry/WireCompound）。
 *
 * @param children - the child shapes to group.
 * @returns the created compound shape.
 */
export function compound(children: Shape[]): CompoundShape {
  const c: CompoundShape = { kind: 'compound', children }
  getRuntimeState().created.add(c)
  return attachMetaMethods(c as unknown as Shape) as unknown as CompoundShape
}

/**
 * 是否为构造器产物（终端判定与 compound 检测的依据）。
 *
 * @param v - the value to test.
 * @returns true if the value was created by a shape constructor.
 */
export function isShape(v: unknown): v is Shape {
  return !!v && typeof v === 'object' && getRuntimeState().created.has(v)
}

/**
 * Returns true if the value is a strict compound shape created by a constructor.
 *
 * @param v - the value to test.
 * @returns true if the value is a strict compound shape.
 */
export function isCompound(v: unknown): v is CompoundShape {
  return isShape(v) && (v as { kind?: string }).kind === 'compound'
}

/**
 * 结构判定：是否为 compound 形态（keep-syntax §5.3 D5，对任意库函数零要求）。
 * 引擎内部的终端/消费判定用结构判定；SDK 公开的 isShape/isCompound 保持 WeakSet 严格。
 *
 * @param v - the value to test.
 * @returns true if the value has compound shape structure.
 */
export function isCompoundLike(v: unknown): v is CompoundShape {
  return !!v && typeof v === 'object'
    && (v as { kind?: string }).kind === 'compound'
    && Array.isArray((v as { children?: unknown }).children)
}

/**
 * P2（2026-10-06-step-3mf-multipart-import-plan.md）：多零件 load 的输出是
 * compound（children 匿名，无独立变量名）——单零件消费 op（fai_extrude /
 * fai_drill 等）以 `params.partIndex` 指定目标成员。入参是普通 Shape 时原样
 * 返回（partIndex 被忽略，保持既有行为）；越界或空 children 抛清晰错误。
 *
 * @param input - 消费 op 的输入（多零件为 CompoundShape；普通 Shape 原样返回）
 * @param partIndex - 目标成员下标（0 起，对应 load 返回 compound.children 序；
 *   非 number 视为 0，与单零件行为一致）
 * @param callee - op 名（错误消息定位用）
 * @returns 目标成员 Shape（compound 的 children 是匿名几何，可直接接特征链）
 */
export function resolveCompoundMember(input: Shape | CompoundShape, partIndex: unknown, callee: string): Shape {
  if (!isCompoundLike(input)) return input
  const idx = typeof partIndex === 'number' ? partIndex : 0
  const child = input.children[idx]
  if (!child) {
    throw new Error(
      `[${callee}] compound has no member at partIndex=${idx} (children=${input.children.length})`,
    )
  }
  return child
}

/**
 * P2：消费 op（extrude/drill）作用于 compound 的目标成员后，把结果替换回
 * 原 compound（其余 children 原样保留）——多零件结构不因单成员修改而坍缩成
 * 单一 Shape。入参非 compound 时原样返回 replacement（单零件行为不变）。
 *
 * @param input - 消费 op 的输入（多零件为 CompoundShape；普通 Shape 时直接返回 replacement）
 * @param partIndex - 被替换成员下标（0 起；非 number 视为 0，与单零件行为一致）
 * @param replacement - 目标成员的新 Shape（op 结果）
 * @returns 替换后的 compound（其余 children 原样）或 replacement（入参非 compound 时）
 */
export function replaceCompoundMember(input: Shape | CompoundShape, partIndex: unknown, replacement: Shape): Shape | CompoundShape {
  if (!isCompoundLike(input)) return replacement
  const idx = typeof partIndex === 'number' ? partIndex : 0
  const children = input.children.slice()
  children[idx] = replacement
  return compound(children)
}

/**
 * 1D 线框判定（1D 判别位）：`kind === 'wire' || kind === 'edge'`。
 *
 * 面消费 op（extrude / revolve / sweep 等）用它做**执行前**输入维度预检——
 * 1D 产物（wire / edge / helix / sketch as:'wire'）喂给面 op 时必须是明确的
 * 预检失败，不得落进内核深层才报「操作失败」。与 SDK 的 WeakSet 严格
 * `isShape` 不同，本判定是结构判定（与 `isCompoundLike` 同族），对跨库产物零要求。
 *
 * 只读字段快照：预检发生在 op 执行前，此时产物可能还没挂句柄；`'curve'` 旧值
 * 仍在（同一个 `'curve'` 覆盖 wire 与 edge，本来就是 1D 聚合）。
 *
 * @param v - the value to test.
 * @returns true when the value is a 1D wire/edge shape.
 */
export function isWireLike(v: unknown): v is CurveShape {
  if (!v || typeof v !== 'object') return false
  const kind = (v as { kind?: string }).kind
  return kind === 'wire' || kind === 'edge' || kind === 'curve'
}

/**
 * 1D 曲线判定（兼容别名，等同 {@link isWireLike}）。
 *
 * `'curve'` 这个 kind 值已退役，但函数名留在公开面上：老代码 `isCurveShape(x)`
 * 的语义（"这是不是 1D 几何"）没有变，只是判据扩到了 wire / edge 两档。
 *
 * @param v - the value to test.
 * @returns true when the value is a 1D wire/edge shape.
 */
export function isCurveShape(v: unknown): v is CurveShape {
  return isWireLike(v)
}

// ── 身份槽 ──

export type { ShapeSlot }

/**
 * 读取 Shape 的身份槽（无则 undefined）。
 *
 * @param shape - the shape whose slot to read.
 * @returns the identity slot, or undefined if none is registered.
 */
export function getSlot(shape: object): ShapeSlot | undefined {
  return getRuntimeState().slots.get(shape)
}

/**
 * 读取或创建 Shape 的身份槽。
 *
 * @param shape - the shape whose slot to read or create.
 * @returns the shape's identity slot.
 */
export function ensureSlot(shape: object): ShapeSlot {
  const state = getRuntimeState()
  let slot = state.slots.get(shape)
  if (!slot) {
    slot = {}
    state.slots.set(shape, slot)
  }
  return slot
}

/**
 * 读输入 Shape 的 roleTable（op 实现读**输入**表的唯一读口，1.10 前置③）。
 *
 * 语义 = 旧 `getSlot(shape)?.roleTable`：权威落点在血缘图的 part 键旁挂
 * （上一条语句 fromBrep 时记录），slot 缓存字段已删除。未记录 → undefined
 * （mesh 产物 / 无命名）。
 *
 * @param shape - the input shape whose role table to read.
 * @returns the role table (unknown — callers assert their table type), or undefined.
 */
export function inputRoleTable(shape: object): unknown | undefined {
  const name = nameOf(shape)
  // 先读「按对象」的出生表，miss 再回 part 键（与 topo-resolve 的读口同序）。
  // 无名内联产物只有对象键可读；有名字时对象键也更精确——part 键会被同语句里
  // 后续内联产物覆盖成别人的表（`cad.fillet(cad.chamfer(...))` 实测）。
  return runtimeLineage.tableOfShape(shape) ?? (name ? runtimeLineage.tableOfPart(name) : undefined)
}
/**
 * 该 Shape 是否在 BREP 链上（有 OCCT 句柄）。引擎分派与 UI 查询用。
 *
 * @param shape - the shape to test.
 * @returns true if the shape has an attached OCCT handle.
 */
export function hasBrep(shape: Shape): boolean {
  return getRuntimeState().slots.get(shape)?.solid !== undefined
}

/**
 * 读取该 Shape 的 OCCT 句柄（无则 undefined）。库函数用前必须判空。
 *
 * @param shape - the shape whose handle to read.
 * @returns the OCCT handle, or undefined if none.
 */
export function brepOf(shape: Shape): unknown | undefined {
  return getRuntimeState().slots.get(shape)?.solid
}

/**
 * 读取该 Shape 的平面法向提示（【缺省方向改造】extrude 缺省方向的优先来源）。
 *
 * 仅「按已知平面构面」的 op（profile / sketchOnPlane）随形状登记，变换 op
 * （translate/rotate/scale/mirror）负责共变传播；其余形状无提示，extrude 回落到
 * 内核 surfaceNormal。读口与 `brepOf` 同构（slot 缺失 → undefined）。
 *
 * @param shape - the shape whose plane-normal hint to read.
 * @returns the world-space unit normal hint, or undefined if none is registered.
 */
export function planeNormalOf(shape: Shape): Vec3 | undefined {
  const n = getRuntimeState().slots.get(shape)?.planeNormal
  return Array.isArray(n) ? n : undefined
}

/**
 * nameOf 批量版：Shape[] → 成员名（装配 memberNames，P6 替代读 IR）。
 *
 * @param shapes - the shapes to name.
 * @returns the member names, one per shape (empty string when unnamed).
 */
export function nameOfShapes(shapes: Shape[]): string[] {
  return shapes.map((s) => String(nameOf(s) ?? ''))
}
