# faijs 拓扑 origin 锚定当前 Shape 实现方案

> 方案出处：Kimi-K3.2-Flash + WorkBuddy

- 日期：2026-12-29
- 状态：待评审（仅方案，未改代码）
- 范围：`@faicad/faijs` 的拓扑 journal 查询与重锚、同名变量派生重绑（含裸调用写回）、运行时 `TopoKey.origin` 锚定口径、`topo`/`topoKeyForOrdinal`/解析/view-bridge 链路、导入导出边界、静态与运行时错误码、相关文档与测试。

## 0. 用户原话

按时间顺序逐字记录：

1. 「不应该。拓扑绑定名字很合理啊，这种一条链路直接下来的，应该可以支持啊。你要做的是根据名字找到正确的shape。而且这也应该很简单啊，就是上一个啊。你认为我说的是否合理，是否可以实现？」
2. 「而且，真正的执行的时候，不应该有什么链条。一个名字就对应当前的shape。下一个op里的origin，自然指向刚刚生成的shape。」
3. 「好的，根据我们的这个讨论，写一份实现方案文档出来。

而且同名重绑定只允许右侧也是自己的情况。

此外，你还需要确认：
let part0 = cad.box(30, 40, 50)
cad.fillet(part0, { edges: [...], radius: 2})
是否等价于
let part0 = cad.box(30, 40, 50)
part0 = cad.fillet(part0, { edges: [...], radius: 2})

我记得之前要求过，cad.fillet(part0, ) 没有左赋值的时候，就等价于 part0 = cad.fillet(part0, )」

## 1. 结论先行

### 1.1 运行时语义

- **运行时没有变量名链**。脚本执行到任何时刻，一个脚本变量名只对应当前那一个 Shape 对象。
- 运行时 `TopoKey.origin` 是**引用锚定的当前 Shape**（顶层 `origin`），不是实体在 journal 内部记录的历史桶 origin：
  - `cad.topo(kind, shape, role)` 在 `shape` 的 journal（含 overlay 继承层）中查到唯一 live 实体后，返回的 `TopoKey.origin` 是入参 `shape`，`role` 为 journal 内匹配到的规范 `entity.role`；
  - `topoKeyForOrdinal` / naming row 产生的 `TopoKey.origin` 是传入的 owning/anchor 当前 Shape；
  - 下一个 op 接到上一步的输出 Shape，它生成的拓扑引用自然以这个刚刚生成的 Shape 为 origin。
- journal 内部的外层 `Map` key（下文称“内部桶 origin”）是实体进入该账本时的来源 Shape（重锚后为被重锚的当前 Shape），属于账本存储细节，不再作为公开查询结果的顶层 `TopoKey.origin`。
- `FeatureOrigin` 继续等于 `Shape`，运行时禁止字符串、包装对象、`originKey`、`var:` 前缀。

### 1.2 同名重绑定

- 允许同名重绑定，但**只允许右侧也是自己**：
  - 允许：`part0 = cad.fillet(part0, ...)`、`part0 = cad.fuse(part0, part1)`、`part0 = cad.translate(part0, 5, 5, 5)`（几何变换是命名空间 op，`Shape` 原型上没有 `.translate` 方法）；
  - 拒绝：`part0 = cad.sphere(5)`、`part0 = cad.fillet(part1, ...)`、以及 RHS 写回目标不是 `part0` 的调用。
- 写回后 `part0` 只绑定新 Shape；旧 Shape 释放导出名，不建立名字链、隐藏别名或世代号。
- 被继承到新 Shape 的拓扑实体，在运行时按当前 Shape 查询时顶层 `origin` 指向当前查询 Shape。写回前构造的旧 `TopoKey` 对象持有旧 Shape 引用，不会自动改写成新 Shape：同名写回语句之后继续使用旧 `TopoKey` 属于 stale ref，需在当前 Shape 上重新查询/构造；导出旧 `TopoKey`（其 `origin` Shape 已释放导出名）抛 `E_TOPO_ORIGIN_UNBOUND`，不会静默改指到新 Shape。
- 旧 `TopoKey` 与旧导出 JSON 是两条不同路径：旧导出 JSON 的 `origin` 是字符串 `'part0'`，重新 `importTopoKey` 时按名字解析到**当前** `part0` Shape；若其 `role` 在新 journal 中仍存活则能解析，不保证旧 JSON 一律报错。
- 写回语句内部把旧 `TopoKey`（如写回前查出的 `e`）作为 op 入参使用发生在重绑提交之前，仍然有效。

### 1.3 无左值裸调用等价性

当前实现中，`cad.fillet(part0, ...)` 无左赋值与 `part0 = cad.fillet(part0, ...)` 在几何结果和变量当前值上等价：

- `docs/api-contract.zh.md:251` 已规定“原地写回登记（规则 2）”：修改类裸调用在运行时双条件守卫（返回值是几何、目标当前值也是几何）下，把结果写回第一个 shape 位置实参（成员调用写回 receiver），并登记 `inplaceWrites`（见同文件 :242-249 消费规则）。
- 代码路径（已核对）：
  - `packages/core/src/cad-runtime/direct-executor.ts:2382-2409`：裸调用静态选出 `target`（`writebackTarget`），生成 `const __r = await ...; if (__isGeom(__r) && __isGeom(__ctx.<target>)) __ctx.<target> = __r`，并设置 `rootOriginBindings: target`；
  - `packages/core/src/cad-runtime/direct-executor.ts:2553-2568`：`writebackTarget` 对非命名空间的成员调用取 receiver，对其它调用取首位置 `Identifier` 实参；
  - `packages/core/src/cad-runtime/direct-executor.ts:2355-2375`：显式同名赋值同样设置 `rootOriginBindings: varName`，生成 `__ctx.<varName> = ...`；
  - interp 后端同样消费 `unit.rootOriginBindings`（`cad-runtime/interp/eval-expr.ts:254-261`）和共享 unit 表，因此 `rootOriginBindings` 两边一致。
- OCCT 实测（`cad.box(30,40,50)` + 对 `front`/`left` 邻接边 `fillet` R2，两种写法行号相同）：
  - 两者最终 `part0` 质量属性完全一致：体积 `59957.079632679495`、面积 `9355.36281798667`、质心 `(15.010417976420133, 20.013997234081067, 25.000000000000004)`；`failedAt` 均为 `undefined`；
  - 裸调用的公开 `getInplaceWrites()`（`direct-executor.ts:2885-2887`）含该 fillet 行号 → `'part0'`，显式赋值的 `inplaceWrites` 为空；
  - 注意 `executeScript` 返回的 `activeValues` 按活跃性裁剪：若 `e` 在后续语句未被引用，`activeValues` 中不含 `e`（实测仅 `['part0']`）；测试比对全量 ctx 变量集合时应读 `DirectExecutor` 的 ctx/`getCtxVar` 快照，或保证两版脚本尾部引用集一致。
- 拓扑 origin 当前尚不等价：两种写法都会执行 `resolveOpOriginShape` 的派生写回分支（`origin-context.ts:157-175`）释放旧 Shape 导出名，但 `cad.topo` 仍返回内部桶 origin（旧 Shape），继承 key 的 `origin !== 新 part0`，写回前捕获的旧 key 导出报 `E_TOPO_ORIGIN_UNBOUND`。本方案完成后，两种写法走完全相同的重绑提交与锚定路径。

> 等价性边界沿用既有 P25 规则：只对“返回几何、目标第一 shape 实参（或成员 receiver）也是几何”的修改类裸调用写回。只读查询（返回非几何，如 `cad.bboxCenter(part0)`）不写回（已实测 `part0` 不变、执行成功）。

## 2. 目标契约

### 2.1 公开运行时 TopoKey

```ts
export type FeatureOrigin = Shape

export interface TopoKey {
  readonly kind: 'face' | 'edge' | 'vertex'
  readonly origin: FeatureOrigin // 当前查询锚定 Shape
  readonly role: Role
}
```

- 顶层 `origin` 必须是当前 Shape 对象，禁止字符串。
- **顶层 `origin` 与嵌套 `origin` 的区别**：
  - 顶层 `key.origin` 是查询锚点，在解析时不作为内部桶 key 过滤条件；
  - `Role` 内嵌套的 `TopoKey.origin` 是 role 结构本身的一部分：`roleIndexKey`（`role.ts:209-211`）用 `shapeOriginReplacer` 把每个 origin 编码为 `{"#shape": shapeIdentityId(origin)}`，因此 `normalizeRole` 后的 `roleIndexKey` 精确匹配会包含嵌套 origin 的 Shape 身份；
  - 同名写回重锚会把嵌套 `TopoKey.origin` 中等于被覆盖旧 `x` Shape 的项同步改为新 `x` Shape，并对改写后的 role 重新 `normalizeRole`（保持 `xsect.faces`/`incident.edges` 的规范排序与去重，`role.ts:144-165`）。
- 同一个拓扑实体通过不同当前 Shape 查询时，顶层 `origin` 分别锚定到各自的查询 Shape（两个锚定到不同 Shape 的 key 顶层对象身份不相等）：
  - `let part1 = cad.fillet(part0, ...)` 后：
    - 在 `part0` 上查到继承边：顶层 `origin === part0`；
    - 在 `part1` 上查到同一条继承边：顶层 `origin === part1`；
    - 在 `part1` 上查到 fillet 新生边：顶层 `origin === part1`。
- 同名写回 `part0 = cad.fillet(part0, ...)` 后：
  - 新 `part0` 的所有有效拓扑引用在按当前 `part0` 查询时顶层 `origin` 都是新 `part0`；
  - 重锚后的 journal 内层 role 中被覆盖的旧 `part0` 嵌套 origin 也已替换为新 `part0`，因此用 `{ kind, origin: 新part0, role: 旧e.role }` 构造的 `parent` 能匹配新生成的 `fillet-face`/`fillet-rim` role；
  - 旧 `part0` 不再有导出名。

### 2.2 导出 / 导入边界

- `ExportedTopoKey.origin` 仍为字符串（唯一允许字符串的位置），`ExportedTopoKey.role` 为 JSON 字符串：
  - 库函数 `exportTopoKey(key)`（`role.ts:430-440`）通过 `shapeVariableNameOf(key.origin)` 取规范导出名；`encodeRole` 对嵌套 `TopoKey.origin` 同样转换为导出名。检查导出 JSON 的嵌套 origin 字符串用 `JSON.parse(exported.role)`，检查解码后的 Shape 用 `decodeRole`。
  - 库函数 `importTopoKey(exported, resolveShape)`（`role.ts:449-465`）通过 `resolveShape(name)` 取当前 Shape，并由 `resolveExportedOriginToShape`（`role.ts:354-376`）校验是 Shape、有 tracked journal 且 `shapeVariableNameOf(shape) === canonical`。
  - 脚本接口 `cad.importTopoKey(exported)` 绑定的是 `scriptImportTopoKey`（`api/topo.ts:19-27`），**只接收 1 个参数**，内部固定从 `getRuntimeState().scriptTopLevelScope` 按名解析并校验规范导出名。测试里写两参形式时必须直接 import 库函数 `importTopoKey`，不要写 `cad.importTopoKey(exported, fn)`。
- **一个名字 -> 当前一个 Shape**。不维护 `Map<name, Shape[]>`、不维护历史导出别名、不生成 `part0#1` / `part0@1`。
- 错误边界：
  - 导出失去导出名的旧 Shape（含嵌套 origin Shape）→ `E_TOPO_ORIGIN_UNBOUND`；
  - 导入解析不到当前 Shape / 名字与规范导出名不一致 / Shape 非 tracked → `E_TOPO_ORIGIN_UNRESOLVED`；
  - 一个 Shape 记录了多个不同导出名 → `E_TOPO_ORIGIN_AMBIGUOUS`（`shapeVariableNameOf` 已有该守卫）。

### 2.3 同名重绑定规则

#### 作用域与静态规则

作用域为脚本顶层 Shape 变量（拥有导出名的绑定）。修改 `metadata-extractor.ts:4048-4073` 的重赋值分支：

1. 剥可选 `await`（`AwaitExpression` 取 `.argument`，与现码 :4058-4059 一致）。
2. RHS 必须是 `CallExpression` 且通过 `isOpCallCallee`（:3520-3536：命名空间成员调用 `<ns>.<op>(...)` 或已登记本机函数调用，成员 receiver 为已声明变量、命名空间或默认命名空间）；否则走现有 :4072 抛 `ParseError`（`E_STATEMENT`），例如 `part0 = part1`、`part0 = x + 1`。
3. 计算 RHS 调用的写回目标 `t`，与 `direct-executor.ts` `writebackTarget`（:2553-2568）保持同一判定顺序（显式赋值在 `direct-executor.ts:2360-2375` 不做静态 `target` 过滤，统一在此处拦截）：
   - 若 `callee` 是 `MemberExpression`、`callee.object` 是 `Identifier`、`vctx.symbols.declared.has(object.name)` 为真且 `object.name` 不是命名空间绑定名 → `t = object.name`（`x.method(...)` 成员方法形态；注意 `cad.fillet` 的 `object` 是命名空间 `cad`，不走这一支）；
   - 否则若 `call.arguments[0]` 是 `Identifier` → `t = arguments[0].name`（`cad.fillet(part0, ...)`、`myFn(part0)` 走这一支）；
   - 其它情况 `t = undefined`。
4. 仅当 `t === varName` 时放行并走 `classifyOpCall(..., { output: varName, hasAssignment: true })`；否则抛 `ParseError`（`code: 'E_TOPO_ORIGIN_REBIND'`）。该判据替换原来的 `astReferencesIdentifier(init, varName)`（避免仅在嵌套参数里提到 `x` 就放行）。
5. 错误码统一为 `E_TOPO_ORIGIN_REBIND`：
   - `E_TOPO_ORIGIN_REBIND` 已在运行时 `TopoErrorCode` 联合类型中（`topology/naming/types.ts:156`），无需重复添加；
   - 静态 `ParseError.code` 类型 `ParseErrorCode`（`lang/parse-error.ts:10-74`）需加入 `'E_TOPO_ORIGIN_REBIND'` 并移除 `'E_ORIGIN_STATIC_REBIND'`（`ParseErrorCode` 经 `env-agnostic.ts:99` 公开导出，改后跑 `npm run typecheck` 覆盖 type-tests）；
   - 同步更新 `metadata-extractor.ts:3330-3331` 优先级注释、`lang/parse-error.ts:73-74` 注释及引用旧码的测试与契约文档（见 §4、§5）。

#### 运行时规则

- 已有导出名查找必须兼容 reverse map 清空：
  - `bindShapeVariableName`/`shapeByExportName` 用 `exportNameToShape` reverse map 查“名字当前属于哪个 Shape”（`origin.ts:22-47, 74-76`），但 `direct-executor.ts` 在每次 `runCode`（含 `append`/`replayFrom`）都会调用 `clearShapeExportNames()` 清空该 reverse map 而保留各 Shape slot 上的 `exportName`（`origin.ts:82-84`）；
  - 因此提交时定位“旧 `x` Shape”不能只用 `shapeByExportName(name)`：先查 `shapeByExportName(name)`，若无则回退读 `getRuntimeState().scriptTopLevelScope?.[name]`（`direct-executor.ts:931` 已设为当前 `ctx`），并用 `shapeVariableNameOf(candidate) === name` 或 `isShape(candidate)` 复核。否则增量/重放场景会漏掉前缀已绑定的 `previous`。
- 提交校验（在输出 journal 就绪后、释放/绑定之前做，纯校验不产生副作用）：
  - 若无已有绑定（`previous === undefined || previous === newShape`）：`newShape` 未注册导出名时按常规首次绑定处理（`bindShapeVariableName`）。
  - 若已有不同 Shape 绑定到名字 `x`（`previous !== undefined && previous !== newShape`）：要求同时满足
    1. `journalOfShape(previous)` 存在且 `newJournal` 存在；
    2. `isDerivedJournal(previousJournal, newJournal) === true`（按 birthId ancestry 判定，不区分 tracked / noTracking；noTracking 输出在 `define-op` finalize 继承输入 journal 的 ancestry，保证裸库件等无拓扑前驱以及非等比缩放等 noTracking 输出都能判定为派生）；
    不满足则抛 `E_TOPO_ORIGIN_REBIND`（是否 tracked 只影响后续拓扑查询能力，不作为同名派生写回的拒绝条件）。
  - `origin-guard.ts` 的 `assertSameNameRebindIsDerived` 只校验 `next` 存在且 `isDerivedJournal(previous, next)`，并接入上述提交校验。
- 原子提交顺序：
  1. 先纯计算重锚后的 flat journal（不落盘到 Shape）；
  2. 完成全部校验（校验失败直接抛错，旧导出名、旧 journal 均不变；由于脚本编译形态是 `__ctx.x = (await op(...))` 或 `if (...) __ctx.x = __r`，op 内部抛错时 `__ctx.x` 也根本尚未被赋值，天然保持旧 `part0`）；
  3. 同步执行 `setJournalOfShape(newShape, reanchoredJournal)`（`shape-journal.ts:23-29`）→ `releaseShapeExportName(previous)`（仅 `previous !== undefined && previous !== newShape` 时）→ `bindShapeVariableName(newShape, x)`（`origin.ts:92-106, 22-47`）。这三步均为同步内存写且无校验分支，不留半更新窗口。
- `bindShapeVariableName` 保持“`reverse.get(name)` 已被其它 Shape 占用即抛 `E_TOPO_ORIGIN_REBIND`”的硬保护不变（`origin-claims.test.ts:34-37` 依赖该行为）；合法重绑之所以能通过，是因为前一步已经 `releaseShapeExportName(previous)`。更新 `origin.ts` 顶部与 `bindShapeVariableName` 注释中“一个变量名在脚本执行内只能绑一个 Shape”的旧表述为“导出边界同一时刻一名只对一个 Shape，合法派生重绑先释放再绑定”。
- 裸调用 `cad.fillet(x, ...)`：
  - 写回发生且走 `defineOp` 输出提交时，与 `x = cad.fillet(x, ...)` 共用同一 `rootOriginBindings: x` 和同一 finalize 提交路径；
  - 只读裸调用返回非几何时不经过 `defineOp` 的几何导出绑定提交，不改绑定、不改 `origin`。

## 3. 运行时与 journal 处理

### 3.1 查询与解析：顶层按 anchor，role 按结构精确匹配

现状代码事实（已核对）：

- `topo.ts:45-62` 已经用 `findByRole(journal, kind, canonicalRole)` 按 `roleIndexKey` 跨所有内部桶匹配 effective live entries（`overlay-journal.ts:197-208`），**唯一按出生层取值的是第 62 行** `return { kind, origin: only.origin, role: only.entity.role }`；
- `naming-events.ts:15-26` 的 `topoKeyForOrdinal` 第 25 行返回 `origin: hit.origin`（内部桶 origin）；
- 按 `key.origin` 当外层桶 key 调 `lookupJournal` 的位置共有 5 处：`resolve-topo-key.ts:40`、`topology/naming/resolver.ts:61`、`view-bridge.ts:147`、`view-bridge.ts:202`、`overlay-journal.ts:825`（`journalHasKey`）。`lookupJournal` 本身（`overlay-journal.ts:114-132`）是按 `(origin, roleKey)` 精确查桶的底层函数，可继续保留给明确按内部桶查询的调用方。

改为：

1. `topo(kind, shape, role)`（`topo.ts`）查到唯一 live 后返回 `{ kind, origin: shape, role: only.entity.role }`。`only` 仅用于取 `entity.role`；多命中仍抛 `E_TOPO_AMBIGUOUS`、零命中仍抛 `E_TOPO_NOT_FOUND`（错误提示里的候选标签继续用 `originLabel(m.origin)` 或当前变量名，仅作诊断文本）。
2. `topoKeyForOrdinal(journal, kind, ordinal, anchorShape: Shape): TopoKey | null`（`naming-events.ts`）增加**必传**第 4 参 `anchorShape`：保留 `state === 'split'`、`ordinals.length > 1`、唯一命中判断不变，返回 `{ kind, origin: anchorShape, role: hit.entity.role }`。必传参数让 TypeScript 在编译期揪出全部调用点：
   - 直接调用点：`cad-runtime/runtime.ts:4132`、`api/face-by-selector.ts:117`、`api/selectors-to-refs.ts:95,135` 均传当前 owning Shape；
   - `topology/naming/build-naming.ts` 的 `PartNamingInput`（:37-51）增加 `readonly shape?: Shape`（当前 owning Shape），三处调用（:64,68,78）传 `input.shape`（`input.shape` 缺省时返回 `null`）；`runtime.ts` 的 `buildNamingInput`（:3043-3063）在取 `journal` 时一并取 `getCtxVar(partName)` 的 Shape 放进 `shape`（注意重绑后 `getCtxVar(partName)` 已是新 Shape，与重锚后的 journal 一致）。
3. 在 `overlay-journal.ts` 新增内部辅助 `lookupJournalForAnchor(journal, kind, role)`：
   - live 部分直接复用 `findByRole(journal, kind, normalizeRole(role, kind))`（内部已用 `collectLiveBucketEntries` 保证 overlay 新层覆盖旧层、墓碑遮蔽旧实体的语义）；
   - 若 live 命中数 `=== 1` → 返回 `{ status: 'found', entity, bucketOrigin }`（`bucketOrigin` 仅作内部诊断用）；若 `> 1` → 返回 `{ status: 'ambiguous', candidates }` 或等价多候选结果，由调用方按自己的错误类型抛 `E_TOPO_AMBIGUOUS`；
   - 若 live 命中数为 `0`：判断是否存在 effective tombstone。effective tombstone 与 live 的覆盖关系可直接用 `compactJournal(journal).removed`（`compactJournal` :316-351 已按 parent→child 顺序先删 live 加 tomb、再写 live 删 tomb，结果中不再含被 live 覆盖的墓碑）按内层字符串 `` `${kind}\0${roleIndexKey(role)}` `` 匹配任一外层 origin 集合：命中则返回 `{ status: 'deleted' }`，否则 `{ status: 'missing' }`；
   - **错误类型约定**：`lookupJournalForAnchor` 不内部统一 `failTopo`，因为契约要求 `resolveTopoKey` / `resolveTopoRef` 抛 `TopoRefError`（`docs/api-contract.zh.md:844`），而 `topo()` 抛 `TopoKeyError`。让 helper 返回状态联合类型（`found`/`deleted`/`missing`/`ambiguous`），由各调用方抛各自原生错误类。
4. 改用 `lookupJournalForAnchor` 的位置：
   - `resolve-topo-key.ts:40`：用目标 journal 按 `(kind, role)` anchor 查询替代 `lookupJournal(journal, kind, key.origin, key.role)`；`key.origin` 仍先过 `assertRuntimeOriginShape`（:30）和 `normalizeTopoKey`；`found`/`deleted`/`missing`/`ambiguous` 分支继续抛原有 `TopoRefError`，split/多 ordinal 判断（:48-56）、ordinal 越界与 BREP 归属断言（:57-78）全部保留；
   - `topology/naming/resolver.ts:61`（`resolveTopoRef`）：同样改 anchor 查询并保留抛 `TopoRefError` 与 split/ordinal 检查（:69-76）；`ctx.journal ?? journalOfShape(ctx.shape)`（:57）逻辑不变；当 `ctx.kernel && ctx.shape` 时调 `resolveTopoKey`（:79）会走同一 anchor 查询，结果一致；
   - `journalHasKey`（`overlay-journal.ts:823-826`）：改为 anchor 查询（只判 `found`）；`topoKeyLookupKey`/`topoKeyIndexKey` 是单个 key 自身的编码函数（含其顶层 `origin`），保持不变。
5. 多输入与跨上下文消费：
   - 在 `part0` 上查询生成的 key 顶层 `origin` 为 `part0`，在 `part1` 上查询则为 `part1`；role 内来自不同输入源的嵌套 `TopoKey.origin` 保持生成时记录的源 origin（仍绑在当前变量上时可导出）；
   - `resolve-edge-inputs.ts:201-209` 和 `up-to.ts:380,406` 已经向 `resolveTopoKey` 传入目标实体（`input` / `ctx.base`）与 `journalOfShape(target)`，底层改为 anchor 查询后即支持 `key.origin !== 目标 Shape`，不需要在这两处加 `key.origin` 过滤；
   - 若调用方走 `topology/naming/ref-params.ts` 的 `resolveTopoValue`/`resolveTopoArgs`（当前 src 生产代码无调用点，仅测试与外部引用），其 `ContextLookup` 按 `ref.origin` 找输入 Shape（:47-58）——本方案不改动该纯工具，避免扩大范围。
6. 嵌套 origin 的内部一致性（防止 rim/fillet 角色内部比对失配）：
   - `native-journal.ts:377-380` 的 `filletFaceRolesFromHistory` 从 `listLiveEntries(inputJournal)` 取 `{ origin, entity }` 构造 `parent`（嵌套 `origin = entry.origin` 内部桶 origin）；`topo-tracking.ts` 的 `computeFilletRimRoles`（:776-826, :850-854）也用 `listLiveEntries` 的 `origin` 构造 `inputEdgeKeyByOrdinal`，并用 `` `${parent.origin}\0${roleIndexKey(parent.role)}` `` 与 `key.origin === parent.origin`（:806, :810）查找父边；
   - 因此这些内部 journal 构建函数里，嵌套 `parent`/`faces`/`edges` 的 origin 继续统一用**对应 `listLiveEntries` 的 `entry.origin`（桶 origin）**，不要在内部生成角色时改塞查询锚点 Shape（否则 `computeFilletRimRoles` :810 的 `key.origin === parent.origin` 失配会静默丢掉 rim 角色）；
   - 同名写回重锚会同时改写输出 journal 的外层桶 key 和嵌套 role 内的 origin（§3.2），所以重锚后桶 origin 与嵌套 origin 同步变成当前 `part0`，二者再次一致；跨多层非同名派生时嵌套 `parent.origin` 等于输入 journal 的桶 origin，测试构造嵌套 role 时按该口径断言。

### 3.2 同名写回时的 origin 重锚

#### 消除 impl 内提前改名的路径（必须改，否则 finalize 两阶段无效）

`define-op.ts` 现状顺序：

- `proceed`（:905-915）先执行 `autoPropagateInheritedJournal`（:907，仅 `AUTO_INHERIT_TOPOLOGY_OPS` 且 journal 尚未存在时挂传播 journal），随后进入 `finalize`；
- `finalize`（:841-873）目前**先**在第 856 行调 `resolveOpOriginShape(shape, outputKey, inputs)`（副作用是释放旧名+bind 新名），**后**才在 :859-872 补 construct birth journal 或 `setUntrackedJournal`；
- 更关键的是，多个 op 的 impl 内部在 journal 建好之前就直接调用了有副作用的 `resolveOpOriginShape(out)` 并立即把它返回的 Shape 当 `outOrigin` 用于构建 journal：
  - `api/primitives.ts:349,364`
  - `api/fillet.ts:215`（后续 :216-218 / :235-237 还有 `evolution === undefined` 或 `history === undefined` 时降级 `attachNoTracking` 再返回的路径——若 :215 已释放旧名并绑定，noTracking 就会抢占导出名）
  - `api/chamfer.ts:724`
  - `api/extrude.ts:617`
  - `api/shell.ts:274`
  - `api/pattern.ts:81`
  - `api/replicate.ts:194,278,344,401`
  - `api/revolve.ts:213`
  - `extra/ops/fai_drill.ts:604`

处理（不改变各 impl 传给 journal 构建器的 `origin` 值，只去掉中途导出名副作用）：

- 上述全部 impl 内部调用点改用已有的纯读函数 `resolveOpBirthOrigin(...)`（`origin-context.ts:144-147`：当存在 root 绑定时返回 `shape` 本身、不注册导出名也不释放旧名；无 root 绑定时返回 `undefined`，保留匿名/noTracking 行为——`origin-repeat-binding.test.ts:95-105` 依赖匿名嵌套产物 noTracking）。对不需要该返回值的调用可忽略返回值。
- 导出注册/重绑职责收敛到 `define-op.finalize` 单一入口：调整 `finalize` 的循环（:848-873），对每个 `shape` **先完成 journal 挂载/补齐**（已有 journal 直接保留；无 journal 且 `meta.naming?.kind === 'construct'` 且 solid 可用时用 `buildConstructBirthJournal(..., resolveOpBirthOrigin(shape, outputKey), ...)` 尝试挂 birth journal；否则 `setUntrackedJournal(shape)`），**然后**再调用改造后的导出绑定提交函数（`origin-context.ts` 中改造 `resolveOpOriginShape` 或新增 `commitOpExportBinding`，`define-op.ts` 只调一个）。

#### 重锚算法（`overlay-journal.ts` 内部纯函数）

新增内部函数 `reanchorJournalOrigins(journal: TopoJournal, originMap: ReadonlyMap<FeatureOrigin, FeatureOrigin>): TopoJournal`（放在 `overlay-journal.ts` 内部，因为只有本模块能直接访问私有的 `metaOf`/`setMeta`/`KINDS`/`deltaMapOf`/`removedMapOf`；不要从 `overlay-journal.ts` 反向 import `shape-journal.ts` 的 `setJournalOfShape`——`shape-journal.ts:5` 已 import `overlay-journal.ts`，反向依赖会成环）。挂回 Shape 的动作放在 `origin-context.ts`（它已经 import `shape-journal.ts`，用 `setJournalOfShape`）。

算法步骤：

1. 与 `compactJournal`（:316-351）相同，收集从根 parent 到当前 `journal` 的 `chain`（正序：旧层在前、新层在后），准备新的 `live`（三种 kind）与 `removed` 表。**在逐层 fold 时同步做 origin/role 映射**，而不是先 compact 成 flat 再重映射外层桶——因为 compact 之后来自不同外层桶的相同 `roleKey` 冲突已丢失层新旧信息，无法再按 overlay 优先级合并。
2. 对每个 `layer`（按 `chain` 顺序）：
   - 先处理该层 `removed`：遍历 `[origin, tombKeys]`，把外层 `origin` 映射为 `nextOrigin = originMap.get(origin) ?? origin`；每个 tombstone 内层字符串 `` `${kind}\0${roleIndexKey(role)}` `` 的 key 处理见第 3 点；随后对映射后的 `(nextOrigin, 新tombKey)` 执行 `deleteDelta(live[kind], nextOrigin, roleKey)` 和 `addRemoved(removed, nextOrigin, newTombKey)`；
   - 再处理该层三种 kind 的 `deltaMapOf`：遍历 `[origin, roles]`，计算 `nextOrigin = originMap.get(origin) ?? origin`；对每条 `entity`：
     - 计算新 role：`const newRole = normalizeRole(mapRoleOrigin(entity.role, (o) => originMap.get(o) ?? o), kind)`（`mapRoleOrigin` 已在 `role.ts:326` 导出；包一层 `normalizeRole` 是为了在嵌套 origin 改变后重新规范化 `xsect.faces`/`incident.edges` 的排序与去重）；
     - 计算新内层 key `roleKey = roleIndexKey(newRole)`；
     - 以 `{ ...entity, role: newRole }` 调 `setDelta(live[kind], nextOrigin, roleKey, nextEntity)`，并调 `deleteRemoved(removed, nextOrigin, `${kind}\0${roleKey}`)` 清除对应墓碑（与同层 `compactJournal` :331-337 顺序一致：先 tomb 后 delta，保证同层新 live 覆盖 tomb）。
3. 映射 `removed` 内层 tombstone 字符串中的嵌套 origin：
   - 对不含嵌套 TopoKey 的 role（`named`/`indexed`/`instance`/`adjacent`），`roleIndexKey` 字符串里没有 `#shape`，只需改外层 origin key、内层字符串原样保留即可；
   - 对含嵌套 TopoKey 的 role（`xsect`/`incident`/`fillet-face`/`fillet-rim`），`roleIndexKey` 中每个嵌套 origin 的编码固定为精确子串 `"origin":{"#shape":${shapeIdentityId(nestedOrigin)}}`（`role.ts:194-211` 的 replacer 输出）。对该旧 origin 的 tombstone 字符串做精确子串替换：把 `"origin":{"#shape":<shapeIdentityId(oldOrigin)>}` 换成 `"origin":{"#shape":<shapeIdentityId(nextOrigin)>}`（仅处理本层实际映射到的 origin），写表前调用 `deleteRemoved`/`addRemoved` 以替换后的 key 清理旧字符串键并落新键。这样无需从数字 shape id 反查 Shape 对象（`shapeIdentityIds` 是单向 WeakMap，`runtime-state.ts:623-630`）。
4. 构造结果 flat `TopoJournal`：
   - 字段与 `compactJournal` 对齐：`faceDeltas`/`edgeDeltas`/`vertexDeltas`/`removed`；`journal.lastOp !== undefined` 时保留 `lastOp`；`journal.noTracking === true` 或三种 kind 的 live 内层 map 总数为 0 时设 `noTracking: true`；
   - 元数据用 `metaOf(journal)` 取原 root layer 的 `birthId` 与 `ancestry`，`setMeta(flat, { birthId: rootMeta.birthId, ancestry: rootMeta.ancestry })`。这与 `compactJournal` :348-349 一致，保证下一轮 `x = fillet(x)` 时新输出 journal 的 `ancestry` 仍包含本 flat journal 的 `birthId`（`isDerivedJournal` 继续为 `true`）。
5. 由 `origin-context.ts` 在 finalize 提交阶段通过 `setJournalOfShape(newShape, reanchoredFlat)` 覆盖新输出 Shape 的 journal（`setJournalOfShape` 直接写 slot，可覆盖）。旧 Shape 的 journal 不被原地修改（不可变），只是释放导出名。

结果：

- 同名写回后，新 Shape 的 flat journal 中旧 `x` Shape 只作为“其它仍绑定输入源”时才不会出现——被覆盖的旧 `x` 外层 origin 桶已全部并入 `newShape`；嵌套 role origin 中等于旧 `x` 的项也已变为 `newShape`；旧 `x` Shape 无导出名；
- 连续写回 `x = fillet(x)` → `x = chamfer(x)`（或第二次 `fillet`）每一步的 `originMap` 只放 `当前覆盖前旧 x Shape -> 新输出 Shape` 一项映射：第一步映射 `B0(box) -> S1`，第二步映射 `S1 -> S2`（不能固定拿 `B0` 映射第二步）。每一步只重锚当前一层来源，无历史链；
- 非同名派生 `part1 = fillet(part0, ...)` 不触发重锚：内部 journal 桶 origin 与嵌套 origin 保持传播原样，公开查询的顶层 `origin` 由 §3.1 按查询 Shape 锚定。

### 3.3 变量改名

- `renameOriginInSource`（`origin.ts:7` re-export 自 `lang/rename-origin.ts`）只改脚本文本中的变量名；重新执行后当前 Shape 获得新名字，`exportTopoKey` 导出新名字。
- `renameOriginInExportedRefs`（`origin.ts:116-131`）只在外部 `ExportedTopoKey[]` 的 `origin` 字段与 `role` JSON 字符串里的 `"origin":"oldName"` 上替换名字，不参与运行时。
- 运行时拓扑身份与嵌套 origin 都是 Shape 对象引用，变量改名通过重跑脚本自然生效，不存在运行时按字符串改 `TopoKey` 的接口。

## 4. 代码改动清单

| 文件 | 改动 |
|:--|:--|
| `packages/core/src/topology/journal/types.ts` | 更新 `FeatureOrigin`、`TopoKey.origin` 注释为“当前查询锚定 Shape”；更新 `TopoJournal`（:62）外层 key 注释为“来源/重锚后锚定 Shape 对象身份”（内部桶 key，非公开查询顶层 origin） |
| `packages/core/src/topology/journal/topo.ts` | :62 改为 `{ kind, origin: shape, role: only.entity.role }`，函数与返回注释同步更新；错误码与 `findByRole` 匹配不变 |
| `packages/core/src/topology/journal/naming-events.ts` | `topoKeyForOrdinal` 增加必传第 4 参 `anchorShape: Shape`，返回 `origin: anchorShape`；更新 JSDoc |
| `packages/core/src/topology/journal/overlay-journal.ts` | 新增内部 `lookupJournalForAnchor`（live 走 `findByRole`，tombstone 用 compact 后的 effective `removed` 判定，返回含 `ambiguous` 的状态联合类型，不自行决定异常类）；新增内部纯函数 `reanchorJournalOrigins`（按 §3.2 逐层 fold + role/origin 映射 + `normalizeRole` + tombstone 字符串 key 处理 + 保留 `lastOp`/`birthId`/`ancestry`）；`journalHasKey` 改用 anchor 查询；新增内部 `inheritJournalAncestry` 给 `noTracking` 输出补输入 journal 的 birth/ancestry；`lookupJournal` 与 `topoKeyLookupKey` 保持原签名与语义 |
| `packages/core/src/topology/journal/resolve-topo-key.ts` | :40 改用 `lookupJournalForAnchor(journal, kind, key.role)`；保留 `assertRuntimeOriginShape`、抛 `TopoRefError` 的各状态分支、split/`expandSplit`、ordinal 越界与 handle 归属断言 |
| `packages/core/src/topology/naming/resolver.ts` | `resolveTopoRef` :61 改用 anchor 查询并继续抛 `TopoRefError`；保留 :57 journal 回退、split/ordinal 检查与 :79 `resolveTopoKey` 调用 |
| `packages/core/src/topology/journal/role.ts` | 不改结构；确认 `mapRoleOrigin`（已导出）供重锚复用，`exportTopoKey`/`importTopoKey` 已按当前注册名与 resolver 处理嵌套 origin，无需历史名逻辑 |
| `packages/core/src/topology/journal/origin-guard.ts` | 修改 `assertSameNameRebindIsDerived`：只要求 `next` 存在且 `isDerivedJournal(previous, next)`，不区分 tracked / noTracking（裸库件与派生 noTracking 输出均可同名写回）；非派生或缺失 journal 抛 `E_TOPO_ORIGIN_REBIND`；接入同名重绑提交校验 |
| `packages/core/src/topology/journal/origin-context.ts` | 保持 `resolveOpBirthOrigin` 纯读无副作用；改造导出绑定提交为 finalize 专用入口（先计算重锚结果与校验 → `setJournalOfShape` + `releaseShapeExportName` + `bindShapeVariableName` 同步提交）；`previous` 查找兼容 `scriptTopLevelScope` 回退（应对 `clearShapeExportNames` 清空 reverse map 后的增量重放）；非顶层绑定（`currentRootBindingSite().topLevel === false`）与无 root 绑定行为不变 |
| `packages/core/src/topology/journal/origin.ts` | `bindShapeVariableName` 的占用即抛 `E_TOPO_ORIGIN_REBIND` 保护保留不变；`releaseShapeExportName` 仅在合法同名派生重绑提交中调用；更新文件头与函数注释为“当前一名字对一个 Shape，合法派生重绑先释放再绑定” |
| `packages/core/src/define-op.ts` | `finalize`（:848-873）调整循环顺序：先确保每个输出 Shape 的 journal 已挂载（birth journal 构建改用无副作用的 `resolveOpBirthOrigin` 或直接 `shape` 作构建 origin，fallback `setUntrackedJournal`），再调导出绑定提交函数；`autoPropagateInheritedJournal` 保持在 `proceed` 中先于 `finalize` 执行；对 `noTracking` 输出调用 `inheritJournalAncestry` 继承输入 journal 的 ancestry |
| `packages/core/src/api/primitives.ts`（:349,364）、`api/fillet.ts`（:215）、`api/chamfer.ts`（:724）、`api/extrude.ts`（:617）、`api/shell.ts`（:274）、`api/pattern.ts`（:81）、`api/replicate.ts`（:194,278,344,401）、`api/revolve.ts`（:213）、`packages/core/src/extra/ops/fai_drill.ts`（:604） | 把 impl 内部用于构建 journal 的 `resolveOpOriginShape(...)` 全部替换为无副作用的 `resolveOpBirthOrigin(...)`，使 op 执行阶段不再提前释放/注册导出名（尤其消除 `fillet.ts` :216-218、:235-237 降级 noTracking 前已抢绑导出名的问题） |
| `packages/core/src/api/internal/native-journal.ts`（:377-380）/ `packages/core/src/api/internal/topo-tracking.ts`（:609-612, :685-688, :776-826, :850-854） | 内部生成角色时的嵌套 origin 统一沿用 `listLiveEntries` 的 `entry.origin`（桶 origin），保持 `computeFilletRimRoles` 的 `${parent.origin}\0...` 与 `key.origin === parent.origin` 一致；不改塞查询锚点 Shape；顶层 `topo` 查询锚点由 `topo.ts` 负责 |
| `packages/core/src/lang/parse-error.ts` | `ParseErrorCode` 移除 `'E_ORIGIN_STATIC_REBIND'`，加入 `'E_TOPO_ORIGIN_REBIND'` 并更新注释 |
| `packages/core/src/lang/metadata-extractor.ts` | :4048-4073 重赋值分支：保留非 `isOpCallCallee` 的 `E_STATEMENT`；把 `astReferencesIdentifier` 换成 §2.3 的写回目标判据（区分命名空间成员调用与变量 receiver 成员调用、剥 `await`），不满足抛 `ParseError(..., 'E_TOPO_ORIGIN_REBIND')`；同步 :3330-3331 优先级注释 |
| `packages/core/src/cad-runtime/direct-executor.ts` | 显式赋值（:2373）与裸调用（:2406）的 `rootOriginBindings` 已一致，保持不变；`inplaceWrites`、双条件守卫、live-shapes 逻辑均不改 |
| `packages/core/src/topology/naming/build-naming.ts` | `PartNamingInput` 增加 `readonly shape?: Shape`；三处 `topoKeyForOrdinal` 传入 `input.shape`（无 `shape` 返回 `null`） |
| `packages/core/src/cad-runtime/runtime.ts` | `buildNamingInput`（:3043-3063）向 `PartNamingInput` 传当前 `getCtxVar(partName)` 的 `shape`；`resolvePickedFaceHit`（:4132）给 `topoKeyForOrdinal` 传 `prepared.shape as Shape`；`FALLBACK_HINTS`（:770）中 `E_TOPO_ORIGIN_REBIND`（:805）文案更新为“同名变量重绑仅允许以自身为写回目标（首位置实参）的派生几何操作，禁止绑定无关 Shape” |
| `packages/core/src/api/face-by-selector.ts`（:117）/ `packages/core/src/api/selectors-to-refs.ts`（:95,135） | `topoKeyForOrdinal` 调用补传当前 owning Shape |
| `packages/core/src/api/internal/resolve-edge-inputs.ts` / `packages/core/src/api/up-to.ts` | 已把目标 shape/journal 传给 `resolveTopoKey`，底层 anchor 查询生效即可；核对无需新增 `key.origin` 过滤并补测试 |
| `packages/core/src/topology/journal/view-bridge.ts` | `topoKeyToReferenceId`（:147）用 anchor 查询 `normalizedRole`，存入 `rec.key`（:160）改为 `{ kind: key.kind, origin: shape, role: normalizedRole }`（顶层 origin 锚定入参 `shape`，使反向解析与当前快照一致）；`referenceIdToTopoKey`（:202）改用 anchor 查询校验并继续返回 `match.rec.key`；`seedDisplayReferences`（:223）传 `{ kind, origin: shape as Shape, role: entity.role }` |
| `packages/core/src/topology/journal/index.ts` | 不把上述内部辅助（`lookupJournalForAnchor`/`reanchorJournalOrigins`）加入公开导出，避免扩大公开 API 面与触发额外 `test-d` 变更；既有导出保持不变 |
| 测试文件（随源码同步改） | `packages/core/test/topology-journal/topo-runtime-smoke.test.ts:32`（`top.origin` 改断言为 `moved`）、`origin-structure.test.ts:134` 与 `packages/core/test/lang/origin-rules.test.ts:90-95`（静态拒绝码改为 `E_TOPO_ORIGIN_REBIND`）；`r2-origin-guard.test.ts` 补 noTracking 派生链允许/无关拒绝用例；`faijs-gears-flow.test.ts` 补裸库件同名写回与裸调用等价用例 |
| `docs/api-contract.zh.md` | **修改既有冲突条款**（不只是追加）：:840、:848、:1241 的“出生层归属 Shape / 产生该实体的出生层 Shape”改为“顶层 origin 为查询锚定的当前 Shape；内部桶与嵌套 origin 按 §2.1/§3.1 规则”；:1258 同名重绑说明补充合法派生写回例外与 `E_TOPO_ORIGIN_REBIND` 统一码；:1259 把静态诊断 `E_ORIGIN_STATIC_REBIND` 改为静态同名重绑抛 `ParseError`（`code: 'E_TOPO_ORIGIN_REBIND'`）及新判据描述 |
| `docs/api-contract.md` | 同步英文版对应条款（:839、:847、:1238、:1255、:1256），与中文版语义一致 |

## 5. 测试计划

### 5.0 通用测试约定（避免踩断言通道与引擎坑）

- **引擎只用 OCCT**：`hasRoleSupport` 与 `hasRoleSupportForKind` 在非 `occt` 引擎下一律返回 `false`（`support-table.ts:193,216`），smlib 下输出为 noTracking、`cad.topo` 直接抛 `E_TOPO_NO_ROLE_TABLE`，拓扑 role 测试不能用 smlib 复跑。
- **三种失败/返回值通道严格区分**：
  1. 静态 `ParseError`（含 `E_STATEMENT`、新静态 `E_TOPO_ORIGIN_REBIND`）：`executeScript` **直接 throw**，测试用 `await expect(executeScript(...)).rejects.toMatchObject({ code: '...' })`（或 try/catch 读 `err.code`，参考 `origin-structure.test.ts:123-136`）；
  2. 脚本内运行时拓扑错误（`TopoKeyError` / `TopoRefError`）：`executeScript` 不抛异常，返回 `r.failedAt`，断言 `r.failedAt?.code === '...'`（`failedAt` 含 `code` 字段，实测 `E_TOPO_ORIGIN_UNBOUND` 在 `.code`）或 `r.failedAt?.message` 含错误码；
  3. 测试进程内直接调库函数（`exportTopoKey`/`importTopoKey`/`resolveTopoKey`/`topo`）：同步 throw，用 `expect(() => ...).toThrowError(expect.objectContaining({ code: '...' }))`。
- **取值通道**：几何 Shape（包括 `const old = part0` 这种别名）从 `r.outputs` 取（不受活跃性裁剪）；非几何值（`TopoKey`、导出 JSON）从 `r.activeValues` 取，并确保它在脚本后续被引用过，避免被 liveness 裁剪掉。
- **比较导出 role 里的嵌套 origin 字符串**：用 `JSON.parse(exported.role)` 读嵌套 `parent.origin`（`role` 本身是字符串，不能直接 `exported.role.parent`）。

### 5.1 同名写回（本方案核心 e2e，OCCT）

新增测试文件或扩展 `packages/core/test/topology-journal/` 下同名写回测试（如新建 `origin-same-name-writeback.test.ts`）：

脚本：

```js
let part0 = cad.box(30, 40, 50)
const old = part0
const e = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
part0 = cad.fillet(part0, { edges: [e], radius: 2 })
const top = cad.topo('face', part0, { type: 'named', name: 'top' })
const parent = { kind: 'edge', origin: part0, role: e.role }
const rimA = cad.topo('edge', part0, { type: 'fillet-rim', parent, side: 'a' })
const rimB = cad.topo('edge', part0, { type: 'fillet-rim', parent, side: 'b' })
const exportedTop = cad.exportTopoKey(top)
const exportedRimA = cad.exportTopoKey(rimA)
const reTop = cad.importTopoKey(exportedTop)
const reRimA = cad.importTopoKey(exportedRimA)
const keepAll = [top, rimA, rimB, reTop, reRimA]
```

（`front`/`left` 这条竖边的两侧 rim 角色 `side` 是 `'a'` 和 `'b'`，实测 `listLiveEntries` 中 rim sides 为 `['b','a']`；`computeFilletRimRoles`（`topo-tracking.ts:860-878`）只在邻面局部 role key 相同或边数非 2 时才产 `'rim'`，本例查 `'rim'` 必报 `E_TOPO_NOT_FOUND`。`keepAll` 在脚本尾部引用所有非几何结果，避免它们被 `activeValues` 的活跃性裁剪掉。）

测试断言（除特别注明外都在测试侧断言）：

- `r.failedAt` 为 `undefined`；
- `old`（`r.outputs.get('old')`）与 `newPart0`（`r.outputs.get('part0')`）不是同一对象；
- 从 `r.activeValues` 取出的 `top`、`rimA`、`rimB`、`reTop`、`reRimA` 的顶层 `.origin` 全部 `=== newPart0`（脚本内 `cad.importTopoKey` 1 参往返已把嵌套 origin 解码回新 `part0`）；
- `exportedTop`（`activeValues`）`.origin === 'part0'`；库函数 `exportTopoKey(rimB)` 也成功，且 `JSON.parse(exportedRimA.role)` 与 `JSON.parse(exportTopoKey(rimB).role)` 里嵌套 `parent.origin === 'part0'`；
- 库函数 `importTopoKey(exportedTop, (name) => (name === 'part0' ? newPart0 : undefined))` 返回 `origin === newPart0`，并用 `resolveTopoKey(importedTop, { shape: newPart0, journal: journalOfShape(newPart0), kernel: getBrepApi()! })` 解析出有效 handle；`rimA` 用 `resolveTopoKey(rimA, { shape: newPart0, journal: journalOfShape(newPart0), kernel: getBrepApi()! })` 也能拿到有效 handle；
- 旧 `TopoKey` 导出失败：在测试侧直接 `const oldKey = topo('edge', old, eRole)`（从 `src/topology/journal/topo` import `topo`），断言 `exportTopoKey(oldKey)` 抛 `E_TOPO_ORIGIN_UNBOUND`；再跑一个独立脚本末尾写 `const bad = cad.exportTopoKey(e)`，断言该次 `r.failedAt?.code === 'E_TOPO_ORIGIN_UNBOUND'`。不要在断言 `r.failedAt === undefined` 的同一脚本里放必抛语句；
- 连续写回：先 `part0 = cad.fillet(part0, { edges: [e], radius: 2 })`，再对当前 `part0` 上仍存活的邻接边（例如在新 Shape 上重新 `cad.topo` 选一条未删除边，或用 `edges: 'all'` 前先确认可倒角；稳妥做法选一条不同的 named 邻接边如 `top`+`front`）做第二次 `part0 = cad.fillet(part0, { edges: [e2], radius: 1 })`：
  - 最终新 `part0` 查得的 live 引用顶层 `origin` 都是最终 `part0` Shape；
  - 捕获每一代旧 Shape（如 `const gen0 = box`、`const gen1 = fillet1输出`），验证只有最后一代有导出名（`shapeVariableNameOf` 对前两代返回 `undefined`），旧 key 导出均报 `E_TOPO_ORIGIN_UNBOUND`；
  - 当前代导出/导入往返成功，且新 journal 的 effective live 实体中不再以任何已覆盖旧 `part0` 代际 Shape 作为外层桶 origin。

### 5.2 裸调用与显式赋值等价（OCCT）

两个脚本除第 3 行分别为：

```js
cad.fillet(part0, { edges: [e], radius: 2 })
```

与

```js
part0 = cad.fillet(part0, { edges: [e], radius: 2 })
```

其余完全一致（`box` 第 1 行、`e` 第 2 行，行号对齐），断言：

- 两者 `failedAt` 均为 `undefined`；
- 最终 `part0`（`r.outputs.get('part0')`）的 `inspectMassProps`（`api/generated/measurement.ts:101`，返回 `{ volume, area, centerOfMass }`）数值相等，`subShapeCount` 面/边/点数相等；
- `journalOfShape` 的 effective live entries 列表（按 kind + `roleIndexKey` 排序后比较 `kind`/`roleIndexKey`/`ordinals`/`state`）完全一致，且按当前 `part0` 查询得到的 `exportTopoKey` 集合一致（origin 均为 `'part0'`）；
- 若用 `computeContentKey` 比较网格指纹：注意它的签名是 `computeContentKey(positions: Float32Array, indices: Uint32Array)`（`cad-runtime/content-key.ts:27`），**不能直接传 Shape**——先取两者的 tessellation mesh 再分别传 `positions`/`indices`，否则只用 `inspectMassProps` + 子形状计数对比即可；
- `inplaceWrites`：用 `DirectExecutor`（构造需传 `{ namespaces: { cad } }` 等 `DirectExecutorOptions`，参考 `direct-executor.test.ts` 的构造方式）或公开结果字段断言：裸调用版 `getInplaceWrites()` 等于 `Map { 3 => 'part0' }`，显式版为空 Map；两边最终 `getCtxVar('part0')` 几何一致；全量 ctx 键集合一致（不要用被 liveness 裁剪的 `activeValues` 当全集）；
- live-shapes / 显示集合：两版最终 `r.outputs` 键集合一致（都含当前 `part0`，不出现一边多隐藏或多重复显示），公开 `changed` 结果一致；
- 只读裸调用 `cad.bboxCenter(part0)`：执行成功、`part0` 引用不变（`r.outputs.get('part0')` 与初始 box 是同一对象，可在前一行 `const before = part0` 对比）、`shapeVariableNameOf(part0)` 不变、journal 不变。

### 5.3 同名重绑限制（静态与运行时分别测）

允许（OCCT，均已实测形态可行）：

- `part0 = cad.fillet(part0, ...)`；
- `part0 = cad.fuse(part0, part1)`（`cad.fuse` 在 `api-namespace.ts:330` 已注册）；
- `part0 = cad.translate(part0, 5, 5, 5)`（变换走命名空间 op）；
- 带 `await` 形态：`part0 = await cad.fillet(part0, ...)` 静态剥 `await` 后同样放行。

拒绝（静态，断言 `executeScript` reject/throw 且 `err.code`）：

- `part0 = cad.sphere(5)` → `err.code === 'E_TOPO_ORIGIN_REBIND'`；
- `part0 = cad.fillet(part1, { edges: 'all', radius: 1 })` → `err.code === 'E_TOPO_ORIGIN_REBIND'`；
- 仅嵌套参数引用 `part0` 但写回目标非 `part0` 的 RHS（例如首位置实参是 `part1` 的 op，options 里引用 `part0`）→ `E_TOPO_ORIGIN_REBIND`（专门钉住旧 `astReferencesIdentifier` 会漏检的场景）；
- `part0 = part1`、算术表达式等非 op 调用 RHS → `E_STATEMENT`（`metadata-extractor.ts:4072`）；
- 优先级：当重赋值同时涉及 S2 场景时 S3 码优先于 `E_ORIGIN_MULTI_BIND`（`metadata-extractor.ts:3330-3336`），同步改 `origin-rules.test.ts` 对应断言。

允许（运行时，派生结果即使是 noTracking 也通过）：

- `noTracking` 派生链：裸库件工厂结果（如 `gears.spurGear(...)`）后续 `part = cad.rotate(part, ...)` / `cad.translate(part, ...)` / `part = cad.fillet(part, ...)`，以及裸调用 `cad.rotate(part, ...)` 与显式同名赋值等价；
- tracked 前驱派生到 `noTracking`：`part0 = cad.scale(part0, [2, 1, 0.5])`、`part0 = cad.union(part0, part1, { unify: true })` 正常提交，旧 `part0` 释放导出名、新 Shape 绑定 `part0`（新 journal 可为 noTracking，后续拓扑查询如实报 no-tracking）；
- 裸调用与显式同名赋值等价：`cad.box(30, 40, 50)` + `cad.fillet(part0, { edges: [...], radius: 2 })` 与 `part0 = cad.fillet(part0, ...)` 几何、journal、导出名、ctx 一致（`origin-same-name-writeback.test.ts` §5.2；裸库件版本见 `faijs-gears-flow.test.ts`）。

拒绝（运行时，非派生路径，断言 `r.failedAt?.code === 'E_TOPO_ORIGIN_REBIND'`）：

- 非派生 `next` journal、无 journal `next` 对已有名字覆盖抛 `E_TOPO_ORIGIN_REBIND`（`r2-origin-guard.test.ts` 与提交函数原子性用例）；
- 失败后原子性断言：失败前已绑定的 `before` 仍保有导出名 `part0`，旧 journal 与旧 Shape 绑定不变；
- 增量/重放覆盖：`append` 或 `replayFrom` 场景中名字 `x` 来自前缀 ctx（`exportNameToShape` 已被 `clearShapeExportNames()` 清空），对 `x` 做合法派生重绑仍走同一校验与释放流程，不出现新旧两个 Shape 同时持有 `exportName === 'x'`。

### 5.4 非同名派生与变量改名

- `let part1 = cad.fillet(part0, ...)`（非同名，OCCT）：
  - 在 `part0` 查继承边顶层 `origin === part0`；
  - 在 `part1` 查同一继承边顶层 `origin === part1`；
  - 在 `part1` 查新生 fillet-face 顶层 `origin === part1`（首层输入时 `parent.origin` 桶 origin 为 `part0`）；
  - `exportTopoKey` 后上述三个 key 的 `origin` 字符串分别为 `'part0'` / `'part1'` / `'part1'`；首层继承 `fillet-face`/`fillet-rim` role 的 `JSON.parse(role)` 嵌套 `parent.origin` 导出为 `'part0'`（因为该内部桶 origin 仍是 `part0` 且有导出名）；
  - 把在 `part0` 上得到的继承边 key（顶层 `origin === part0`）作为 `edges` 传给 `resolveEdgeInputsToHandles(part1, [key], kernel)` 能解析出 `part1` 上的有效 BREP 边 handle（验证 `key.origin !== input` 的 anchor 解析）。
- 变量改名 `part0 -> base`：用 `renameOriginInSource` 改源码后重跑，全部导出 origin 为 `'base'`，import resolve 使用 `'base'`，几何 `inspectMassProps` 与拓扑实体不变；`renameOriginInExportedRefs` 对外部导出 refs 顶层与嵌套字符串 origin 同步替换并正常 `importTopoKey`。
- 多输入 `part2 = cad.fuse(part0, part1)`：在 `part2` 上按 `adjacent` 等角色查询 key 顶层 `origin === part2`（§3.1 统一按查询 Shape 锚定），在 `part0`/`part1` 上查各自 key 顶层 origin 分别为 `part0`/`part1` 且可导出对应变量名；同名写回 `part0 = cad.fuse(part0, part1)` 时仅旧 `part0` origin 重锚为新 `part0`，`part1` 的导出名与源引用不受影响（重锚后仍能导出 `part1` 相关 origin）。

## 6. 实施顺序与验收

1. 先补/改测试并确认当前行为与目标差异（记录当前值与目标值）：
   - §5.1 脚本修正 `side: 'a'/'b'` 后，当前 `r.failedAt` 虽为空，但 `top.origin` 不等于新 `part0`、旧 key 导出已报 `E_TOPO_ORIGIN_UNBOUND`；
   - §5.2 当前几何等价已成立，拓扑查询锚定/`topoKeyForOrdinal` anchor/跨上下文解析测试当前失败；
   - §5.3 静态错误码当前抛 `E_ORIGIN_STATIC_REBIND` 且判据为 `astReferencesIdentifier`；运行时同名写回需区分“派生链（含裸库件 / noTracking 输出）”与“无关 Shape 重绑”，后者最终抛 `E_TOPO_ORIGIN_REBIND`。
2. 实现 journal anchor 查询辅助 + `topo`/`topoKeyForOrdinal` 返回 anchor + 各解析与 view-bridge 调用点切换；先跑 `test/topology-journal` 相关测试（含同步改 `topo-runtime-smoke.test.ts`）。
3. 把 9 个文件中的 13 处 impl 内部 `resolveOpOriginShape` 改为 `resolveOpBirthOrigin`；实现 `reanchorJournalOrigins` 与 finalize“先 journal 就绪、后校验并提交绑定”流程；跑 §5.1/§5.2/§5.3。
4. 收紧 `metadata-extractor` 写回目标判据，统一 `ParseErrorCode` 与 `FALLBACK_HINTS` 的 `E_TOPO_ORIGIN_REBIND`；跑 lang/static 相关测试。
5. 更新 `docs/api-contract.zh.md`、`docs/api-contract.md` 与相关代码注释，按顺序执行验证：
   - `npm run test -w @faicad/faijs -- test/topology-journal`（cwd 为 `packages/core`，走 core 自身 `vitest.config.ts`）
   - `npm run test -w @faicad/faijs -- test/lang`
   - `npm run test -w @faicad/faijs -- test/cad-runtime/direct-executor.test.ts`
   - `npm run typecheck`
   - `npm run lint`
   - 自有测试与受影响测试全部通过后，执行 `node scripts/ci.mjs --profile=static`；若有失败项，只针对失败项复跑。

退出条件：§5 全部通过且 stderr 无新增告警；同一脚本裸调用与显式同名赋值在几何、live journal、导出 TopoKey、导入解析上完全等价；运行时 `TopoKey.origin` 顶层锚定当前查询 Shape，同名写回无名字链、无历史别名、无旧 Shape 残留导出名。

## 7. 非目标

- 不恢复 `var:` / `fcstd:` / `originKey` 等字符串 origin。
- 不做变量名历史链、不做边界世代编码、不把旧 Shape 导出名保留为别名。
- 不改 FreeCAD 转换器的外部字符串边界协议；转换器只需把外部 origin 映射到当前 faijs 脚本变量。
- 不改 `ref-params.ts` 的 `ContextLookup` 解析模型与 `lookupJournal` 底层按桶精确查询函数签名。
