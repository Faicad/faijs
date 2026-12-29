# faijs 拓扑 origin 整改方案

- 日期：2026-12-29
- 状态：待评审（已按用户最终口径修订：运行时 `origin` 直接引用脚本 Shape 变量求值得到的 Shape 对象本身，不是字符串、不是包装对象、无 `var:` 前缀、无 `KeyOrigin` / `originKey`；字符串只存在于导入/导出边界；仅方案，不改代码；待评审确认后再分阶段实施）
- 范围：`faijs` 核心拓扑实现、脚本接口、导出/导入边界、重命名工具与测试；以及下游 `app_faicad` 的脚本生成与四端圆角 e2e 对接

## 0. 用户原话

按时间顺序逐字记录：

1. 「然后，origin可以用变量名，faijs完全可以限制变量名的使用场合，比如同名变量不准赋值给无关的两个shape。」（原文见 `docs/plans/2026-12-26-topology-system-refactor-plan.md` §0）
2. 「问题2当然选B呀。只是导出到外部交换的时候可以用A，这不矛盾。让ai写的代码必须用B，防止写错。」
3. 「问题3，变量改名当然自动全部改了。就是你说的方案A.」
4. 「问题4， 也是A.」
5. 「问题5， 选择B, 不需要考虑兼容性。」
6. 「既没有左值变量、也没传 originKey 的匿名中间 shape：只保留临时几何句柄参与本次计算（标记 no-tracking），不发持久身份标签。 就应该是这个规则呀。」
7. 「origin 参数里的变量，是否就让ai写变量名，不要写字符串。字符串一律是originKey。这个方案是否可行？」
8. 「topo和role在语言运行时都应该是结构化数据，只是导出的时候序列化为字符串。」
9. 「根据faijs的拓扑设计，是否origin:'var:part0'应该写成origin:part0, 应该是直接引用变量?」
10. 「你去看原始文档，到底origin是如何设计的？」
11. 「看原始文档，找到我的原话」
12. 「那么faijs的代码是否正确实现我的需求，origin是否是个复合的类型，且默认应该是变量，而不是字符串。且是否测试了变量改名的时候，拓扑一切正常？」
13. 「那么就是没有实现啊，明明要求不准是字符串呀
export type FeatureOrigin = string
给我彻底调查目前faijs的拓扑实现代码，写一份整改方案。」
14. 「还有一点，你调研一下，是否可以彻底取消字符串。我记得用字符串是因为freecad的拓扑用字符串。然后我们最初就沿用了。但这是个错误的设计。我们要把freecad的fcstd文档里的拓扑翻译为自己的拓扑的时候，origin当然必需是自己的shape对象。」
15. 「怎么可能有一个莫名其妙的key呢？必需说明来源呀。origin的含义到底是什么？」
16. 「既然没有这个key的来源，就是我说的方案呀。origin必修是真实的shape，要引用必修是有名字，比如来自faijs代码里的变量。没有其它可能性」
17. 「{ type: 'variable', name: 'part0' }？？ 为什么要这个多余的东西？ 明明说了，origin直接就是shape的名字」
18. 「FeatureOrigin 类型仍是 string，但值域只能是裸 Shape 变量名（如 'part0'）？？ 为什么这么别扭？ 为何不能统一，禁止字符串？只有导入导出边界才需要字符串呀」

## 1. 调查结论

- 当前运行时 `FeatureOrigin = string`（`packages/core/src/topology/journal/types.ts:13`），值域实际是 `'var:<name>'` 或任意显式 `originKey` 字符串。
- `TopoKey.origin`、`TopoJournal` 的 bucket/tombstone、嵌套 `Role` 内的 `TopoKey`、`describeRef`/migration/view 桥都存字符串；这是最初沿用 FreeCAD 字符串身份的历史设计，不是用户要求的设计。
- 用户要求的是：**脚本里 `cad.topo('edge', part0, role)` 直接传 Shape 变量（求值为 Shape 对象）；运行时 `TopoKey.origin` 就是该 Shape 对象本身；运行时不出现 origin 字符串；只有导出 JSON/导入解析边界把 Shape 映射为变量名字符串。**
- `origin` 的语义是“产生该拓扑实体的那个 Shape 变量所持有的 Shape 对象”：`cad.topo(kind, part1, role)` 在 `part1` 的 journal 及其父层中按 role 找到实体时，返回的 `origin` 是该实体出生层的 Shape（可能仍是 `part0`，也可能是 `part1`），不保证等于第二个入参 `part1`；详见 §2.1。
- 上一版方案保留 `FeatureOrigin = string` 并加“值域只能是裸变量名”的约定，是把边界序列化形态错误地当成运行时表示，必须废弃。

### 1.1 必须删除的现状

| 位置 | 现状 | 问题 |
|:--|:--|:--|
| `types.ts:13` | `export type FeatureOrigin = string` | 运行时 origin 是字符串，不是 Shape 引用 |
| `types.ts:39` | `ExportedTopoKey.origin: FeatureOrigin` | 导入/导出边界的字符串 origin 与运行时 origin 共用同一类型 |
| `origin.ts:16-21` | `variableOrigin(name)` 返回 `` `var:${name}` `` | 用前缀字符串伪造变量 origin |
| `origin-context.ts:124-134` | `resolveOpOrigin` 返回 `` `var:${name}` `` | 算子出生账本只记录名字，不持有 Shape 引用 |
| `origin-validation.ts` | `isRuntimeOrigin` / `assertValidOriginKey` 接受 `'var:*'` 与任意 key | 运行时继续放行字符串 origin 和显式 key |
| `overlay-journal.ts` | 用 `origin.startsWith('var:')` 判断来源，bucket/tombstone/rebase 用字符串拼接 | 整个账本用字符串身份，不持有 Shape 对象 |
| `topo.ts:25-36,65` | `topo(kind, origin: Shape \| string, role)`；返回 `origin: only.origin` | 仍接受字符串 origin，返回的 origin 是带前缀字符串 |
| `resolve-edge-inputs.ts` / `fillet.ts` / `chamfer.ts` / `up-to.ts` | 以 `typeof rec.origin === 'string'` 识别 TopoKey，role 字符串隐式 `importTopoKey` | 运行时入口接受字符串形态/导出形态 |
| `define-op.ts`、`topo-tracking.ts`、`primitives.ts`、`extrude.ts`、`shell.ts`、`loft.ts`、`fai_drill.ts`、`metadata-extractor.ts` | 通用 `originKey` 参数、`origin` 为 string 传参 | 保留显式 key 机制，与“origin 只能是真实 Shape 变量”冲突 |
| `lang/rename-origin.ts` / `origin.ts:renameOriginInRefs` | 源码按名字替换；引用按 `'var:<name>'` 字符串替换 | 运行时引用如果直接持有 Shape 对象，就不需要替换运行期引用；改名只更新绑定名字 |
| `docs/plans/2026-12-26-topology-system-refactor-plan.md:193,238` | 写 `FeatureOrigin` 仍是字符串、显式 `originKey`、`fcstd:` key | 与 §0 用户原话冲突，需要增补更正 |
| `../faijs-freecad/...refactor-plan.md:299,344-347` | 生成 `originKey: "fcstd:<ObjectName>"` 与字符串 origin 字面量 | FreeCAD 字符串只是转换期证据，翻译成 faijs 时必须落到脚本 Shape 变量/Shape 对象 |

## 2. 目标契约

### 2.1 运行时与导出边界类型（两份类型，不共用）

```ts
import type { Shape } from '../../shape/types'

/** 运行时 origin：产生该拓扑实体的脚本 Shape 变量求值得到的 Shape 对象本身。禁止字符串。 */
export type FeatureOrigin = Shape

/** 运行时 TopoKey：origin 是 Shape 对象，role 是结构化对象。 */
export interface TopoKey {
  readonly kind: 'face' | 'edge' | 'vertex'
  readonly origin: FeatureOrigin
  readonly role: Role
}

/** 导入/导出边界专用：只有这里允许出现变量名/role 字符串。 */
export interface ExportedTopoKey {
  readonly kind: 'face' | 'edge' | 'vertex'
  readonly origin: string   // 导出时由 Shape 的变量绑定名生成
  readonly role: string     // encodeRole 的 JSON 字符串
}
```

- 运行时没有任何字符串 origin 字段；`TopoKey.origin` 是对 Shape 对象的引用，比较用对象身份（`===` / Map/WeakMap key），不是名字比较。
- 不引入 `{ type:'variable', name:'part0' }` 包装对象；`origin` 直接就是脚本变量求值后的 Shape 对象。运行时校验 `origin` 必须通过 Shape 校验（非字符串、非数组、非普通对象；应能取得该 Shape 的非 `no-tracking` journal；不得沿用当前只判断 `typeof value === 'object'` 的 `isShapeLike`）。
- 脚本里 `part0` 是变量标识符，求值为 Shape 对象；`cad.topo('edge', part0, role)` 的第二个参数类型只接受 Shape，传任何字符串一律报错（`sN` → `E_TOPO_ORIGIN_LEGACY`，其余字符串 → `E_TOPO_ORIGIN_INVALID`）。
- `origin` 是**出生层归属 Shape**：`cad.topo(kind, shape, role)` 在 `shape` 的 journal 及父层链中按 role 查找实体，返回该实体的 `origin`（出生层 Shape 对象）。例如 `part0 = box`、`part1 = fillet(part0, ...)`：`cad.topo('edge', part1, role)` 若命中的是 box 继承边，`origin` 仍是 `part0` 的 Shape 对象；若命中的是 fillet 新生成边，`origin` 是 `part1` 的 Shape 对象；`cad.topo('edge', part0, role)` 命中 box 边时 `origin === part0`。返回结构里不再有 `'part0'` / `'var:part0'` 字符串。
- 算子（`fillet`/`chamfer`/`shell`/`extrude`/`revolve`/`sweep`/`loft`/`up-to`/`primitives` 等）只接受运行时 `TopoKey`（`origin` 是 Shape 对象、`role` 是结构化对象）或 Shape；字符串 origin、`role` 为字符串的导出对象、手写 `originKey` 一律报错。
- `originKey` 参数/字段彻底删除：所有 op schema 白名单移除 `originKey`；参数中出现 `originKey` 键（无论值）统一抛 `E_TOPO_ORIGIN_INVALID`，提示“faijs 不支持显式 originKey，origin 只能是脚本 Shape 变量”。

### 2.2 导出/导入边界（唯一允许字符串的地方）

- **导出唯一入口** `exportTopoKey(runtime: TopoKey): ExportedTopoKey`：
  - 从 `runtime.origin` 这个 Shape 对象查运行时绑定名（见 §2.3），写进 `ExportedTopoKey.origin`；`Role` 内嵌套 `TopoKey` 的 origin 同样转换成各自绑定名。
  - 错误码确定如下：该 Shape 没有注册导出变量名（含匿名/no-tracking/local-only）→ 抛 `E_TOPO_ORIGIN_UNBOUND`；同一 Shape 注册了多个不同的导出名（不变量被破坏）→ 抛 `E_TOPO_ORIGIN_AMBIGUOUS`。不伪造 key、不静默丢失。
  - 导出校验只做结构检查与绑定名转换，不产生任何新的 origin 类别或 key 命名空间。
- **导入唯一入口** `importTopoKey(exported: ExportedTopoKey, resolveShape: (name: string) => Shape | undefined): TopoKey`：
  - 严格只接受导出边界形态（`origin` 为字符串、`role` 为字符串）；传入运行时 `TopoKey`（origin 为 Shape、role 为对象）不直接返回，抛 `E_TOPO_ORIGIN_INVALID` 并提示“运行时 TopoKey 不需要 importTopoKey”；role 非字符串抛 `E_TOPO_ROLE_INVALID`。
  - 校验 `exported.origin` 是合法 JS 变量名（非法/`var:`/`stmt:`/`fcstd:`/任意 key/空串/非标识符等抛 `E_TOPO_ORIGIN_INVALID`；`sN` 抛 `E_TOPO_ORIGIN_LEGACY`）。
  - 通过调用方提供的 `resolveShape` 把变量名解析成运行时的真实 Shape 对象；解析不到、或返回的不是 Shape、或该 Shape 已注册的导出名与 `name` 不相等、或该 Shape 是 no-tracking，统一抛 `E_TOPO_ORIGIN_UNRESOLVED`（错误信息列出变量名），绝不把字符串塞回运行时。
  - `Role` JSON 内的嵌套 TopoKey origin 字符串也必须在解码时经同一个 `resolveShape` 转成 Shape 对象，再走结构化 Role 归一；解码过程中不得产生字符串 origin 的中间运行时 TopoKey。
- **脚本/宿主 API 表面**：
  - core 导出 `exportTopoKey(runtime)` 与 `importTopoKey(exported, resolveShape)`。
  - 脚本命名空间提供 `cad.exportTopoKey(ref)` 与 `cad.importTopoKey(exported)`；`cad.importTopoKey` 的 resolver 只查当前脚本顶层变量的 Shape 绑定（`Map<name, Shape>`），且要求该 Shape 的注册导出名等于 `name`，否则抛 `E_TOPO_ORIGIN_UNRESOLVED`；`cad.exportTopoKey` 用同一份绑定注册表。
  - 直接 API/worker/宿主导入必须显式传 `resolveShape`（来自当前执行上下文顶层变量表或句柄表的 name→Shape 映射）；不提供全局隐式 resolver，不提供默认按名字伪造 Shape 的兜底。
- **外部 JSON / worker IPC / UI 持久化**：一律用 `ExportedTopoKey`（`origin: string`、`role: string`）；进入 faijs 执行体必须经 `importTopoKey` 解析成 Shape 对象，离开执行体必须经 `exportTopoKey` 生成变量名。禁止把字符串 origin 对象直接传给算子。
- `Role` 仍是运行时结构化对象；`encodeRole`/`decodeRole` 只在导出/导入边界使用。
- 新增错误码必须登记进 `packages/core/src/topology/naming/types.ts` 的 `TopoErrorCode` 与 `packages/core/src/cad-runtime/runtime.ts` 的 `ERROR_HINTS`：`E_TOPO_ORIGIN_UNBOUND`、`E_TOPO_ORIGIN_AMBIGUOUS`、`E_TOPO_ORIGIN_UNRESOLVED`；`E_TOPO_ORIGIN_REBIND` 沿用现有错误码表示“同名变量绑定到不同 Shape”。

### 2.3 变量绑定名注册与导出

- 运行时新增/改造 per-Shape 绑定名注册表（`runtime-state` 的 shape slot/WeakMap）：`Shape -> 唯一导出变量名`，另在当前执行上下文维护反向 `Map<name, Shape>` 供 import resolver 使用。
- 根绑定（`RootOriginBindings`/`root-origin-call` 机制）在脚本顶层 `let`/`const`/赋值语句的右值是 op 直接返回值时登记绑定关系；仅当该 Shape 尚无导出名时登记变量名为其导出名，这是**导出名称**的唯一来源，不参与拓扑身份比较。
- 绑定冲突规则固定：
  - 同一个变量名在其生命周期内被绑定到不同的 Shape 对象 → 抛 `E_TOPO_ORIGIN_REBIND`（同名变量不得绑定到无关 Shape）；
  - `let b = part0` 这类别名绑定（右值不是 op 直接返回值，只是已有 Shape 变量）允许执行，但不登记新导出名；`b` 与 `part0` 是同一个 Shape 对象，拓扑查找用对象身份正常工作，`exportTopoKey` 得到的仍是 `'part0'`；`importTopoKey` 解析 `name='b'` 时因 `shapeVariableNameOf(b) === 'part0' !== 'b'` 抛 `E_TOPO_ORIGIN_UNRESOLVED`；
  - 只有一处登记逻辑写入 Shape→name，正常运行时不会出现一个 Shape 两个导出名；若检测到多条不同名字，导出抛 `E_TOPO_ORIGIN_AMBIGUOUS`（作为不变量破坏保护）。
- 匿名中间 shape（没有左值变量绑定）：不注册名字，journal 标记 `no-tracking`，不产生持久拓扑身份；`cad.topo` 工作在该 Shape 上抛 `E_TOPO_NO_ROLE_TABLE`；`exportTopoKey` 的 origin 没有导出名时抛 `E_TOPO_ORIGIN_UNBOUND`，不传 `originKey` 补救。
- `TopoJournal` 可继续挂 Shape slot；`origin` 为 Shape 对象身份，不代表名字。具体账本结构固定为：
  - `faceDeltas` / `edgeDeltas` / `vertexDeltas` 各为 `ReadonlyMap<FeatureOrigin, ReadonlyMap<string, TrackedEntity>>`，外层 key 是出生层 Shape 对象身份，内层 key 是 `roleIndexKey(role)`；
  - `removed` 为 `ReadonlyMap<FeatureOrigin, ReadonlySet<string>>`，内层 key 沿用带 kind 限定的 role key（不再含 origin 字符串）；
  - `findByRole` / `listLiveEntries` 必须从外层 key 回填返回的 `origin: FeatureOrigin`（Shape 引用）；跨父层 journal 查找时 origin 保持该实体出生层 Shape 对象身份，不随当前查询 Shape 改写。

### 2.4 变量改名

- 运行时拓扑引用与账本存 Shape 对象身份，变量改名不需要改写任何运行时 `TopoKey.origin`（对象身份不变，拓扑自然保持）。
- 源码改名 `renameOriginInSource(source, oldName, newName)` 只改顶层脚本绑定的标识符与引用；重新执行脚本会产生新 Shape 对象并按新变量名注册绑定名。
- 已导出的 JSON 边界重命名 `renameOriginInExportedRefs` 只在 `ExportedTopoKey` 字符串上改 `origin`（含嵌套 Role 内导出的 refs），不涉及运行时对象。
- 删除运行时 `renameOriginInRefs`（`origin.ts` 里的旧 API）；不再提供任何按字符串改写运行时 TopoKey/refs 的 API；导出边界保留 `renameOriginInExportedRefs`，只改 `ExportedTopoKey.origin` 字符串（含嵌套 Role 内导出的 refs），不涉及运行时对象。

## 3. 修改清单

### 3.1 类型与核心校验

- `packages/core/src/topology/journal/types.ts`
  - `FeatureOrigin` 从 `string` 改为 `Shape`（从 `shape/types` 做 `import type`，避免运行时循环依赖）；`TopoKey.origin: FeatureOrigin`。
  - `ExportedTopoKey.origin` 单独声明为 `string`；不再复用 `FeatureOrigin`。
  - 按 §2.3 更新 `TopoJournal` 的 `faceDeltas` / `edgeDeltas` / `vertexDeltas` / `removed` 字段类型为以 `FeatureOrigin` 为外层 key 的嵌套 Map/Set。
- `packages/core/src/topology/journal/origin-validation.ts`
  - 删除 `isRuntimeOrigin` 对字符串 origin 的接受与 `assertValidOriginKey`；保留/新增仅用于边界的变量名语法校验 `normalizeExportedOriginName`（合法 JS 标识符，拒绝控制字符、`var:`、`stmt:`、`fcstd:`、任意 key、空串；`sN` → `E_TOPO_ORIGIN_LEGACY`，其余非法 → `E_TOPO_ORIGIN_INVALID`）。
- `packages/core/src/topology/journal/origin.ts`
  - 删除 `variableOrigin`、`renameOriginInRefs`、`claimedOrigins`/`claimOriginKey`/`rebaseJournalOrigin` 等字符串 key 机制；新增/保留边界用 `renameOriginInExportedRefs`。
  - 绑定名注册/查询辅助函数放 runtime-state/shape slot（`bindShapeVariableName` / `shapeVariableNameOf`），只有 export 使用。
- `packages/core/src/topology/journal/origin-context.ts`
  - `RootOriginBindings` 只用于判断当前 op 输出是否绑定到顶层变量以及校验同名变量不重绑到不同 Shape；不再返回名字字符串作为运行时 origin；暴露 `resolveRootBinding(outputKey?) -> { name?: string }` 给根绑定登记使用；
  - 删除 `resolveOpOrigin` 的字符串返回义务；具体出生层 Shape 由 `define-op.ts` 在输出 Shape 构造完成后传入（见 §3.3）。
- `packages/core/src/topology/journal/overlay-journal.ts`
  - 按 §2.3 的嵌套 Map 结构重写 bucket/tombstone/lookup，移除 `startsWith('var:')`、字符串前缀 key、`claimOriginKey`、`rebaseJournalOrigin`；保持不可变 overlay；父层查找保留各实体出生层 Shape origin。
- 全仓清理旧错误提示与错误码引用：`topology/journal/origin-validation.ts`、`origin-context.ts`、`overlay-journal.ts`、`topo.ts`、`api/internal/topo-tracking.ts`、`define-op.ts`、`cad-runtime/runtime.ts` 中所有提到 `var:`、`originKey`、`fcstd:`、`显式 key` 的错误文案与 hint 都改为新口径；`TopoErrorCode` 与 `ERROR_HINTS` 新增 §2.2 规定的 3 个错误码，`E_TOPO_ORIGIN_REBIND` 保留用于变量重绑。

### 3.2 role / topo / journal

- `packages/core/src/topology/journal/role.ts`
  - `normalizeTopoKey` / `normalizeRole` 校验 `origin` 必须通过 Shape 校验并拥有非 no-tracking journal（拒绝字符串、数组、普通对象，抛 `E_TOPO_ORIGIN_INVALID`）；
  - `exportTopoKey` 通过绑定名注册把 Shape origin 转成变量名字符串（含嵌套 Role），按 §2.2 抛 `E_TOPO_ORIGIN_UNBOUND` / `E_TOPO_ORIGIN_AMBIGUOUS`；
  - `importTopoKey(exported, resolveShape)` 严格按 §2.2 签名与错误码实现；role JSON 解码时递归把嵌套 TopoKey 的 origin 字符串经 `resolveShape` 转成 Shape，再归一 Role；
  - `encodeRole(role, originToName)` 必须由 `exportTopoKey` 传入 `originToName`（Shape→导出名）递归转换嵌套 TopoKey origin 后编码，不提供无转换器的字符串直通路径；`decodeRole(roleJson, resolveShape)` 对称地必须传 resolver，不产生字符串 origin 的运行时角色。
- `packages/core/src/topology/journal/topo.ts`
  - `topo(kind, origin: Shape, role)` 只接受 Shape，删除 `Shape | string`；字符串抛对应 origin 错误；返回值 `origin: only.origin`（Shape 对象引用）。
  - 日志/error 展示 origin 时通过绑定名查询格式化（匿名显示 `<anonymous>`），不把名字当身份。
- `packages/core/src/topology/journal/resolve-topo-key.ts`
  - 按 Shape 对象身份与 Role 查账本；拒绝字符串 origin；错误码沿用 `E_TOPO_ORIGIN_INVALID`/`E_TOPO_ROLE_INVALID`。
- `packages/core/src/topology/journal/view-bridge.ts`、`naming/*`、`migration/*`
  - view/描述层输出给前端的 JSON 在边界转成 `ExportedTopoKey`（字符串变量名）；内部返回运行时结构保持 Shape origin。
  - `migrate-legacy-refs` 等旧 `'var:<name>'` 旧数据迁移只能作为离线导出 JSON 迁移：解析成变量名后在导入时经 `resolveShape` 绑定；无法解析或旧 `sN`/key 直接进 `unmigrated`，不生成运行时字符串 origin。

### 3.3 API / 算子 / 参数

- `packages/core/src/define-op.ts`
  - 移除 universal `originKey` 注入/校验/`rebaseIfExplicitOriginKey`；
  - 参数对象显式检查含 `originKey` 键则抛 `E_TOPO_ORIGIN_INVALID`；
  - 出生 journal 的 origin 固定为 op 返回的 Shape 对象本身：op 先构造输出 `solid: Shape`，再基于输出 Shape 建 birth journal（`origin: solid`），并在存在顶层绑定名字时调用绑定名注册 `registerShapeExportName(solid, name)`；未绑定顶层变量时标记 no-tracking。多输出/带 `outputKey` 的算子只对实际绑定到顶层变量的输出 Shape 注册导出名并作为该输出新层实体的 origin，未具名输出走 no-tracking；不得再用输入 Shape 或字符串顶替输出出生层 origin。
- `packages/core/src/api/internal/topo-tracking.ts`、`native-journal.ts`
  - 函数签名中的 `origin: string` 全部改为 Shape 对象引用；`native-journal` 内核历史迁移需提供 Shape resolver 把历史变量名解析成当前 Shape（不能解析时报迁移错误，不塞字符串）。
- `packages/core/src/api/internal/resolve-edge-inputs.ts`
  - `isTopoKeyEdgeEntry` / `toRuntimeEdgeTopoKey` 只接受运行时 `TopoKey`（Shape origin + 结构化 role）；字符串 origin、role 字符串导出对象、`originKey` 全部报错（`role` 字符串抛 `E_TOPO_ROLE_INVALID` 并提示先 `importTopoKey`）。
- `packages/core/src/api/fillet.ts`、`chamfer.ts`、`shell.ts`、`extrude.ts`、`revolve.ts`、`sweep.ts`、`loft.ts`、`up-to.ts`、`primitives.ts`、`extra/ops/fai_drill.ts`、`lang/metadata-extractor.ts`
  - 删除所有 `originKey` 参数/选项/schema/文档字符串；`resolveOpOrigin` 调用改为 Shape origin 来源；所有 `TopoRef.origin` 类型改 Shape；类型收窄按 origin 是对象而非 `typeof === 'string'`。
- `packages/core/src/topology/journal/root-origin-call.ts`、`packages/core/src/cad-runtime/direct-executor.ts`
  - 根绑定执行时把输出 Shape 与变量名注册到绑定名槽（供导出）；匿名结果不注册名字并标记 no-tracking。

### 3.4 改名与脚本接口

- `packages/core/src/lang/rename-origin.ts`
  - 保持 AST 顶层 `let`/`const`/赋值绑定改名，跳过遮蔽、属性名、字符串字面量；范围只覆盖顶层脚本形状变量，局部/块变量改名另定作用域 API。
- 脚本运行时与 core API：
  - 暴露 `cad.exportTopoKey(ref)` 与 `cad.importTopoKey(exported)`（实现委托 core 的 `exportTopoKey` / `importTopoKey`，脚本 resolver 只查当前执行上下文顶层 `name -> Shape` 表并校验 canonical export name）；
  - 宿主/worker 直接调用 core `exportTopoKey` / `importTopoKey(exported, resolveShape)`，由调用方显式传入 resolver；所有旧的无 resolver `importTopoKey(exported)` 调用点必须迁移，不保留默认 resolver。
- 删除 `origin.ts` 的运行时 `renameOriginInRefs` 导出及相应测试；只保留导出边界 `renameOriginInExportedRefs`。
- `cad.topo` 脚本示例与类型声明固定为 `cad.topo('edge', part0, role)`；`part0` 是 Shape 变量标识符而非字符串。

### 3.5 下游 app_faicad

- `packages/weapp/src/core/tool-code.ts`、`packages/native-core/src/tool-code/index.ts` 生成器：
  - 不再输出 `{kind:'edge', origin:'var:part0', role:{...}}` 或 `origin:'part0'` 对象字面量；
  - 按 `baseVar` 输出 `let topoRefN = cad.topo('edge', <baseVar>, <role>)`，再输出 `let partM = cad.fillet(<baseVar>, { edges:[topoRefN, ...], radius:<r> })`；
  - `nextTopoRefVar(code)` 扫描 `\btopoRef(\d+)\b` 取 max+1，无命中返回 `topoRef0`；按 `input.edges` 顺序逐条生成，不做去重；
  - 生成器只接受选边所属目标 Shape 变量名（来自当前场景代码）作为 `baseVar`；非法变量名/缺失直接抛错，不猜测、不转换，不生成 `originKey`。
  - 固定形态示例：
    ```js
    let part0 = cad.box(30 * MM, 40 * MM, 50 * MM)
    let topoRef0 = cad.topo('edge', part0, { type: 'adjacent', faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }] })
    let part1 = cad.fillet(part0, { edges: [topoRef0], radius: 2 })
    ```
    实际空格/换行沿用现有 `formatCodeLine`/`formatPrimitiveLine` 风格，语义与标识符必须严格一致；不得出现 `origin:'var:part0'`、`origin:'part0'` 对象字面量、对象包装或 `originKey`。
- `packages/native-core/src/host/script-host/index.js`、`faijs-kernel/index.js`、`packages/scene-kernel` 与四端桥：
  - `TopoRef` 运行时对象若跨 script host/worker 传递，边界转换固定如下：执行上下文内部/句柄表保存运行时 `TopoKey`（origin 为 Shape 对象）；任何传出执行上下文的 `referenceId`/`reference` 查询结果/worker message 一律经 `exportTopoKey` 转为 `ExportedTopoKey` DTO；接收端经 `importTopoKey(dto, resolveShapeFromHandleOrScope)` 解析回运行时 `TopoKey`。不保存字符串 origin 的“运行时对象”，也不以 Shape 引用作为跨边界载荷。
  - 不再按 `origin === 'var:...'` 比较或拼接 `var:` 前缀；需要比较运行时引用用 Shape 对象身份，需要显示/持久化用导出名字。
- `packages/weapp` / `packages/native-core` / `packages/app` / `packages/scene-kernel` 测试夹具：
  - 运行时 `TopoRef` 夹具使用对应 Shape 对象引用（不再用 `origin:'var:part0'` 或 `origin:'part0'` 字符串对象充当运行时引用）；
  - 导出/导入边界 JSON 夹具使用 `ExportedTopoKey`，其中 `origin:'part0'`，并显式经过 `exportTopoKey`/`importTopoKey` 转换。

## 4. 测试

### 4.1 单元与结构测试

1. 类型/校验：
   - `TopoKey.origin` 只能接受 Shape 对象；`normalizeTopoKey` 传入字符串 `'part0'`、`'var:part0'`、`'hole:left'`、`'fcstd:Pad001'`、`'s12'`、`{type:'variable',name:'part0'}`、`{}`、数组、`null` 全部抛错（`s12` 为 `E_TOPO_ORIGIN_LEGACY`，其余 `E_TOPO_ORIGIN_INVALID`）。
   - `cad.topo('edge', part0, role)` 命中 box 边时返回 `TopoKey.origin === part0`（对象身份相等），`typeof origin === 'object'`；传任何字符串报错。
   - 派生形状测试：`part1 = fillet(part0, ...)` 后，命中 `part0` 继承边的 `cad.topo('edge', part1, role).origin === part0`，命中 fillet 新生成边的 `origin === part1`；两种都不能是字符串。
2. 导出/导入边界：
   - `exportTopoKey(runtime)` 得到 `{kind, origin:'part0', role:'...'}`；`importTopoKey(exported, name => name === 'part0' ? part0 : undefined)` 得到 `origin === part0`；导出的 JSON 深度相等，导入后运行时 `TopoKey` 的 origin 与 `part0` 对象同一（`===`）。
   - 导出未注册导出名的 Shape 抛 `E_TOPO_ORIGIN_UNBOUND`；import 的 resolver 返回 undefined/非 Shape/no-tracking Shape/导出名不匹配时抛 `E_TOPO_ORIGIN_UNRESOLVED`；向 `importTopoKey` 传运行时 `TopoKey` 抛 `E_TOPO_ORIGIN_INVALID`，传合法导出结构用别名 `'b'`（Shape 规范名为 `'part0'`）抛 `E_TOPO_ORIGIN_UNRESOLVED`。
   - 嵌套 Role（`fillet-rim.parent`、`xsect.faces`、`incident.edges`）导出字符串/导入 Shape 同步转换，往返相等。
3. 算子入口：
   - `fillet`、`chamfer` 等拒绝 `origin:'var:part0'`、`origin:'hole:left'`、`origin:'fcstd:Pad001'`、`origin:{...}`、字符串 origin、role 为字符串的 `ExportedTopoKey`（`E_TOPO_ROLE_INVALID`）、`originKey` 参数（`E_TOPO_ORIGIN_INVALID`）；不通过修改测试夹具兜底。
   - 运行时不做“手写 `{origin: part0, role:{...}}`”拒绝（与 `cad.topo` 返回结构本质相同，因为 origin 是真实 Shape 对象，手写对象若 origin 确实是 `part0` 对象就不再是伪造字符串来源）；规范与生成器必须用 `cad.topo`，不写假的来源品牌拒绝测试。
4. 绑定规则：
   - `let part0 = cad.box(...); let base = part0` 允许；`cad.topo('edge', base, role)` 返回 origin `part0`，`exportTopoKey` 为 `'part0'`，`importTopoKey` 用 `'base'` 失败（canonical name 不匹配）。
   - `part0 = cad.sphere(...)`（同名变量绑定到不同 Shape）抛 `E_TOPO_ORIGIN_REBIND`。
5. 旧数据迁移：
   - `migrate-legacy-refs` 对旧 `'var:<name>'`/`'sN'`/任意 key 导出 JSON 的迁移：能解析到当前 Shape 的仅通过 `importTopoKey` + resolver；解析不到/旧 sN/key 进 `unmigrated`，运行时绝不产生字符串 origin。

### 4.2 变量改名端到端测试（必须）

新增 `packages/core/test/topology-journal/rename-origin-e2e.test.ts`：

1. 用真实 faijs runtime 执行脚本，并通过执行结果暴露的顶层变量表读取 `part0`/`e`/`part1` 的运行时值（若执行结果不暴露变量表，则在脚本末尾追加返回表达式 `({ part0, e, part1 })` 取值；不得从名字字符串重建 Shape）：
   ```js
   let part0 = cad.box(30, 40, 50)
   let e = cad.topo('edge', part0, { type:'adjacent', faces:[{type:'named', name:'front'},{type:'named', name:'left'}] })
   let part1 = cad.fillet(part0, { edges:[e], radius:2 })
   ```
   断言圆角成功；`e.origin === part0`（Shape 对象身份）；`part1` journal 中 fillet 相关拓扑引用的 origin 仍是 Shape 对象引用；`exportTopoKey(e).origin === 'part0'`。
2. 对顶层脚本变量执行 `renameOriginInSource(source, 'part0', 'base')`：
   - 断言脚本声明、`cad.topo('edge', part0, ...)` 参数、`cad.fillet(part0, ...)` 参数都变为 `base`；
   - 重新执行改名后脚本并从执行结果取 `baseShape`，断言圆角成功；新 `e.origin === baseShape`（新 Shape 对象身份，不再是旧 part0 对象）；`e` 在 `baseShape` journal 中解析到目标边；`exportTopoKey(e).origin === 'base'`；新 journal 所有导出 `origin` 字段均为 `'base'`（检查字段值，不做整份 JSON 的 `'part0'` 子串否定断言）。
3. 对导出边界改名 `renameOriginInExportedRefs`：
   - 含嵌套 `fillet-rim` parent 的 `ExportedTopoKey` 改名为 `base` 后，顶层与嵌套 `origin` 字段都是 `'base'`；再用 `baseShape` resolver 导入，运行时 origin 为 `baseShape`；相似名字 `'padding'` 不被误改。
4. 负向：导出/导入入口对非法名字（`var:part0`、`hole:left`、`s12`、`fcstd:Pad001`、空串、非标识符）抛对应错误。

### 4.3 下游四端 e2e（app_faicad）

- 升级 faijs 版本到 `0.55.0` 并重建 `native-core` 四端资源；执行 `npm run lint`、`npx tsc --noEmit`、`npx vitest run`、`npm run test:components`、`npm run build:native-core` 与改动端单测/编译门禁，再上四端。
- `topology-fillet-e2e` 新场景/断言：
  1. 创建长方体 30×40×50 → 修改参数 → 保存；
  2. 选圆角工具 → 点击边 → 设置 R2 → 预览 → 确认；
  3. `shell.sceneCode` 必须是 §3.5 规定的变量引用形态（`let topoRef0 = cad.topo('edge', part0, {...})` + `edges:[topoRef0]`），不包含 `origin:'var:part0'`、`origin:'part0'` 对象字面量、对象包装、`originKey`；
  4. 重新执行场景生成的完整 faijs 代码，圆角成功，特征行含 `圆角 边1 R2`；
  5. 四端（iOS 真机 `00008110-001C6C5A02D2401E`、Android 模拟器 `emulator-5554`、鸿蒙真机 `2MH0224528008435`、Windows 桌面进程）分别跑通并保留快照（`packages/platform/ui-tree/{android,harmony,ios}/topology-fillet-e2e.json` 等）。
- `app_faicad` 当前没有变量改名 UI/命令，本次不增加该功能；变量改名端到端验收固定在 faijs core 的 §4.2。

### 4.4 文档与闸门

- 修正 `docs/plans/2026-12-26-topology-system-refactor-plan.md` 与 `docs/api-contract.zh.md` 中把 origin 描述为字符串/显式 originKey/fcstd key 的表述：运行时 `FeatureOrigin` 是 Shape 对象引用；只有 `ExportedTopoKey.origin` 是导出变量名字符串；以增补更正说明的方式保留原文档，不篡改 §0 用户原话。
- 补充公开 API 文档中的 `cad.topo` / `exportTopoKey` / `importTopoKey` 示例：脚本写 `cad.topo('edge', part0, role)`，导出 JSON `origin` 为 `"part0"`。
- 防回退测试固定为 `origin-structure.test.ts` 与 `origin-boundary.test.ts`：运行时 entrypoints 拒绝字符串 origin / `originKey` / 字符串 role；导出/导入边界只允许合法变量名字符串并必须解析成 Shape；不新增只扫文本的 lint 脚本。

## 5. 实施顺序与提交切分

1. **阶段 A（核心类型与校验）**：改 `types.ts`、`origin-validation.ts`、`origin.ts`、`origin-context.ts`、runtime-state 绑定名槽；删除 `FeatureOrigin=string`、`KeyOrigin`/`originKey`/`var:` 前缀相关代码；先写会失败的单元测试。退出条件：`origin-structure.test.ts` 全绿。
2. **阶段 B（journal + role + topo）**：改 `overlay-journal.ts`、`role.ts`、`topo.ts`、`resolve-topo-key.ts`、`view-bridge.ts`、`naming/*`；账本改 Shape 身份键，导出/导入边界改签名并带 resolver；迁 `topology-journal` 单测。退出条件：`topology-journal` 目录测试全绿（含导出/导入往返与任意 key 拒绝）。
3. **阶段 C（API/算子/根绑定/导出边界）**：改 `define-op.ts`、`topo-tracking.ts`、`native-journal.ts`、`resolve-edge-inputs.ts`、`fillet/chamfer/shell/extrude/revolve/sweep/loft/up-to/primitives/fai_drill`、`metadata-extractor.ts`，移除所有 `originKey` 参数与 schema；完善导出/导入边界测试。退出条件：`npx tsc --noEmit` 与 `npx vitest run` 全绿。
4. **阶段 D（改名端到端 + 文档）**：补 §4.2 端到端用例、更新契约文档、防回退断言。退出条件：§4.2 用例全绿，`npm run lint` 全绿；A–D 全部完成前不发布 faijs 0.55.0（阶段间允许类型暂时未收敛，可按仓库习惯拆提交但不得单独发版）。
5. **阶段 E（app_faicad 下游）**：升级 `@faicad/faijs-all` 到 `0.55.0`、改 `tool-code` 生成 `cad.topo` 变量引用、更新 native-core 四端资源、更新四端 `topology-fillet-e2e` 断言并四端实跑；退出条件：§4.3 全部通过且四端快照更新。

## 6. 风险与注意事项

- 这是运行时 breaking change：`FeatureOrigin` 从字符串改为 Shape 对象引用，journal/账本/嵌套 Role/导出导入全部受影响；必须升级 faijs 版本并同步四端打包产物，不能只改 `types.ts` 而保留字符串路径。
- 运行时字符串 origin、`var:` 前缀、显式 `originKey`、`KeyOrigin`、`{type:'variable',name}` 包装一律不再接受；传入必须报错而非退化。
- 导出/导入边界是唯一字符串 origin 出现的地方：`ExportedTopoKey.origin` 只能是当前作用域解析得到的变量名；导入必须 resolve 到真实 Shape；解析不到/匿名/多名字绑定直接报错，不伪造 key。
- 运行时账本使用 Shape 对象身份键时要注意 WeakMap/Map 生命周期与 overlay 不可变复制；不能把对象身份泄漏成持久化 JSON 字段。
- 根绑定变量名注册只服务导出显示与 `exportTopoKey`；拓扑查找、Role 归一、journal 比较一律用 Shape 对象身份，避免又退回按名字匹配。
