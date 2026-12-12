# 原生句柄生命周期 GC 化方案（escaped-shape 健壮性）

- 日期：2026-12-11（2026-12-12 评审修订并实施 P1/P2，修订记录见 §11）
- 状态：实施中（P1 探针已完成并落成永久测试；P2 已在 feature flag `nativeLifetime: 'gc'` 后落地，默认档仍为 `'eager'`、行为与实施前一致；P3 翻默认未开始，前置条件见 §8）
- 基线：faijs main（core 0.48.3）；探针实证见 §2（探针文件跑后已删，复现代码内嵌并已落成永久测试，见 §11）
- 关联既有决策：`2026-09-01-layered-api-architecture.md` §D5（释放编排留在 cad-runtime——**本方案不改这一点**，只改释放的**触发时机**，见 §6）

## 1. 问题陈述

`setSolidAndTess` 的顶替释放（dispose-on-overwrite）用**注册表视图**（`solidCache` + `meshSolidRegistry`）近似**真实存活集**（JS 堆上所有 Shape wrapper 的可达性）。任何逃逸进注册表看不见的数据结构的 shape，会在源变量被覆盖时被真释放，留下悬垂句柄；下游 op 读到已释放句柄，报 `INVALID_SHAPE_ID` 或产生垃圾几何。

一句话：**释放决策的依据是不完整的**，而它近似的那件事（JS 可达性）JS 引擎本身就知道。

## 2. 现状证据（探针实证，2026-12-11 首测 occt 引擎，2026-12-12 补测 smlib 引擎，core 0.48.3）

纯 `cad.*` 模型代码（无外部 namespace），两组唯一差异是一个书写形态。

### 2.1 对照组（安全——但安全是"碰巧"的）

```
let xs = []
let a = cad.box(1, 1, 1)
xs.push(a)
a = cad.box(2, 2, 2)
let c = cad.compound({ members: xs })
```

执行 ok。机制：裸成员调用语句触发 P25 §3.7 规则 2 的 receiver 写回（`writebackTarget`，direct-executor.ts:2013）→ `registerOutputIdentity` 把数组元素登记为 `xs.0`（direct-executor.ts:702-716）→ `a` 被覆盖时共享守卫（`isSolidHandleReferenced`，runtime.ts:3004）看到旧句柄仍被 `xs.0` 引用 → 跳过释放。

### 2.2 复现组（悬垂，纯 faijs 模型代码）

```
let xs = []
let a = cad.box(1, 1, 1)
let n = xs.push(a)      // ← 唯一差异：赋值消费了成员调用
a = cad.box(2, 2, 2)
let c = cad.compound({ members: xs })
```

occt 引擎执行失败：`makeCompound: Invalid shape ID: 142`（`INVALID_SHAPE_ID`，第 5 行）。机制：赋值语句的写集是 `['n']`（数字），无 receiver 写回，元素不进注册表；`a` 被覆盖 → 顶替释放旧句柄（runtime.ts:2778）→ `xs[0]` 持已释放句柄 → 下游 compound 读悬垂。

### 2.2a smlib 引擎：两条路径都悬垂（2026-12-12 补测）

1. §2.2 同款代码在 smlib 上同样失败，报 `not a live solid id`。
2. 更短形态 `let n = xs.push(cad.box(1, 1, 1))`（连 `a` 都没有，只靠"赋值消费成员调用"逃过写回）同样失败。
3. 新增第二条悬垂路径——**语句作用域释放**：逃逸进数组的 shape 在其产生语句结束时被 smlib 适配器的语句作用域 pop 当作"未逃逸中间体"释放。
4. 结论：缺陷不是 occt 特有，也不是单一释放点的问题；smlib 上有三条按注册表视图判逃逸的释放路径（§3），每一条都需要纳入方案。

### 2.3 结论

1. **正确性依赖书写形态**。`xs.push(a)` 与 `let n = xs.push(a)` 语义上都是"数组追加一个元素"，但只有一个形态碰巧触发写回钉住。正确性不应取决于代码是否碰巧命中某个回写机制。
2. **守卫是部分视图**。`isSolidHandleReferenced` 只扫 `solidCache`/`meshSolidRegistry`；`registerOutputIdentity` 的登记深度是"对象成员 + 一层数组元素"（direct-executor.ts:708-716）——三层嵌套数组 `[[[a]]]`、嵌套对象 `{s: {t: a}}` 等逃逸路径同样不钉（代码级证据；行为探针只做了 §2.2/§2.2a 的最短路径）。
3. **回写机制的首要职责是 naming/血缘**，被顺带用作句柄钉住是意外的正确性负载（§6.3）。

## 3. 现状机制梳理（锚点；行号为实施前基线）

| 机制 | 位置 | 现状语义 |
|---|---|---|
| 顶替释放 | runtime.ts:2769 `setSolidAndTess` | 覆盖 solidCache 槽位 → 旧句柄 `disposeSolidHandle`（先覆盖后释放，2026-10-29 顺序） |
| 共享守卫 | runtime.ts:2994/3004 | 释放前扫 solidCache + meshSolidRegistry，仍被引用则跳过（"最后一个引用者释放"） |
| 释放执行 | runtime.ts:2999-3000 | `kernel.disposeHandle`（GC-less 引擎如 smlib 真删内核对象）否则 `kernel.release`（GC 型引擎引用语义） |
| 元素钉住 | direct-executor.ts:702 | 语句产出身份登记：整值 + 对象成员 + 一层数组元素 |
| receiver 写回 | direct-executor.ts:2013 | 裸成员调用的写回候选（P25 §3.7 规则 2）；写回后按写集 `registerOutputIdentity` |
| 显式释放路径 | runtime.ts:3014 `releasePartCaches` 等 | 删键后释放，守卫同上；`runtime.dispose()` 确定性收尾 |
| smlib 语句作用域 pop | smlibKernel.ts `wireScopeHooks` 的作用域钩子 | 语句结束时释放"不在逃逸集合里"的中间体 |
| smlib drain | smlibKernel.ts 适配器 | 排空期间释放"不在逃逸集合里"的句柄 |
| smlib 轮末清扫 | smlibKernel.ts `releaseAllExcept` | 每轮执行末释放"不在逃逸集合里"的全部句柄 |

两条引擎事实（决定了 §5 的设计）：occt 的句柄是 number，`release` 是引用语义（适配器不实现 `disposeHandle`）；smlib 的句柄是 arena 内单调递增的 id（不复用），`disposeHandle` 真删、对重复/未知 id 幂等不抛错，而 `release` 是 no-op。smlib 的 compound / wire 是 JS 侧合成句柄（引擎里容器本身不持有成员的内核对象；单成员 compound 直接返回成员句柄）。

## 4. 方案选项

### 选项 A：扩展守卫（escape-aware dispose）——否决

释放前扫描更多持有者。JS 无法枚举堆引用；扫 executor ctx 是每语句 O(ctx) 且仍不完整（闭包、宿主持有、任意嵌套深度）。守卫的根本缺陷是"用部分视图近似完整可达性"，修补只能移动边界，不能消除。

### 选项 B：覆盖不释放 + 执行末/语句末统一释放——否决

正确但：循环中间体全部存活到统一释放点（峰值内存上涨显著）；增量宿主会话（append / 前缀重放式 update）中"执行末"定义模糊；与失败回滚的交互需要新的编排状态。

### 选项 C：JS-GC 驱动的原生生命周期——**采纳**

核心不变量改写：**原生对象的存活 ⇔ 至少一个 JS wrapper 可达（或尚未被显式 teardown）**。释放时机交给 JS GC（`FinalizationRegistry`），不再由"变量槽覆盖"这个启发式触发。正确性从"视图近似"变成"引擎事实"。

## 5. 设计细节（选项 C；已按评审意见补全，与 P2 实现一致）

### 5.1 RefBox 间接层（共享句柄的正确性根基）

- 每个**原生对象**（句柄）一个 `NativeRef { handle, disposed, holds? }`（下称 RefBox，实现为 `src/brep/native-lifetime.ts` 的 `NativeRef`）；同一句柄的所有 wrapper 共享同一 RefBox（原地变换 op 返回同一句柄：eye=eyeMoved；装配成员共享）。RefBox 只被身份槽持有：wrapper 可达 ⇒ 身份槽可达 ⇒ RefBox 可达。JS GC 天然完成"最后一个引用者释放"——**不需要手写计数表**。
- 落点是身份槽：`ShapeSlot.nativeRef`，唯一写入点是 `shape.ts` 的 `attachBrep`（`fromBrep` / `fromBrepCurve` 共用它），因此 op 产出、import、hydrate 全部句柄进入路径都被覆盖。
- `slot.solid` 保留为镜像、读路径不变：P2 不改 98 处读点，改动面收敛在写入点。

### 5.1a 句柄 → RefBox 弱索引（评审补充）

- `adopt(handle)` 需要为同一句柄找到既有 RefBox，因此需要"句柄 → RefBox"索引；而强引用索引会让 RefBox 永远可达、finalizer 永不触发，整个方案静默退化成"永不释放"。
- 所以索引必须是弱的：数值句柄用 `Map<number, { id, ref: WeakRef<NativeRef> }>`，对象形态句柄（occt 的 `__occtWasm` 标记对象）用 `WeakMap`。

### 5.1b 无 wrapper 的内核对象与容器持有边（评审补充）

- op 内部的中间体（如 union 的操作数快照、 tessellation 临时体）没有 wrapper，因而不在 RefBox 体系里：它们继续由既有的语句作用域 / drain / 轮末清扫按"未被逃逸引用"释放。gc 档下这三条路径的逃逸集合并入"被 wrapper 持有的句柄"（`NativeLifetime.wrappedHandles()`），即有 wrapper 的一律视为已逃逸——这是 §5.7"适配器零改动"不成立的原因。
- smlib 合成容器（compound / wire）在引擎里不持有成员：容器存活期间成员必须存活。`adopt` 时若内核声明 `__ownedMembers(container)`，容器 RefBox 对已有 RefBox 的成员建立持有边（`holds`）；没有 RefBox 的成员由容器一并负责，容器被回收时经 `__disposeUnwrappedMembers(container, wrapped)` 释放（已被别的 wrapper 持有的成员除外）。
- 所有权规则一句话：**有 wrapper 的对象由各自的 RefBox 负责；没有 wrapper 的对象由产出它的 op 的中间体管理负责，被合成容器收纳后随容器负责。**

### 5.2 顶替释放摘除

- gc 档下 `setSolidAndTess` 不再对旧句柄调用 `disposeSolidHandle`。覆盖注册表槽位只是**身份索引**的更新，不再触发释放。
- "避免累积"的原始诉求由 GC 兜底：wrapper 不可达 → finalizer → 释放。
- `hydratedShapes` 是强引用根：它按句柄缓存重建后的 wrapper，会让本该不可达的旧句柄 wrapper 一直可达。gc 档下顶替与缓存驱逐时同步删掉不再对应当前句柄的 `hydratedShapes` 条目。
- eager 档的顶替释放与 2026-10-29 的"先覆盖后释放"顺序纪律（runtime.ts:2770-2775）原样保留；它们随 P3 翻默认时一并退役。

### 5.3 显式 teardown / 缓存驱逐

- `runtime.dispose()`：gc 档下枚举全部仍存活的句柄（含只被逃逸引用持有的）逐个释放，然后关闭登记表（注销全部 finalizer）；宿主的**确定性收尾**完全不变（这是 D5 关心的宿主契约，见 §6.1）。
- `releasePartCaches`（含 R-C 消费释放与增量重放触发的释放）：gc 档下只删名字登记表里的键，**不释放句柄**——名字登记表只是索引，按名字即时释放与按变量覆盖即时释放是同一个缺陷；句柄随后由 GC 或 dispose 释放。
- 撤销登记：句柄被 GC 回收后，通知 cad-runtime 撤销名字登记表里以该句柄登记的名字条目（`onNativeCollected`），避免登记表指向已释放句柄。

### 5.4 FinalizationRegistry 纪律

- 登记时机：句柄首次被某个 wrapper 持有（`adopt`）；每句柄注册一次，held 值只带 `{ id, handle, kernel }`，不引用 target（标准要求）。
- finalizer：先比对索引条目的 `id`——条目已被新 RefBox 覆盖（句柄号复用）或已被显式释放撤销时，本回调是晚到的陈旧信号，直接丢弃；否则释放内核对象并释放容器收纳的无 wrapper 成员。
- 显式释放：`ref.disposed = true` + `unregister` + 释放内核对象；`disposed` 保证幂等，unregister 是卫生动作。
- 登记表属于 runtime 实例（每 runtime 一个，不跨实例共享）；`dispose()` 时 `close()` 注销全部回调并清空索引。
- **dispose 后的晚到回调**：`close()` 之后回调不再触碰内核（双保险：实例级 + `closed` 标志）。这样宿主"dispose 旧工程 runtime → 新建 runtime"时，旧 runtime 的晚到回调不可能对复用了同一句柄号的新工程活体调用释放。
- finalizer 内部异常不外抛（会成为进程级未捕获异常），打印到 stderr——CI 对 stderr 零容忍，问题不会被静默。

### 5.5 内存高水位与释放时机（P1 实测后修订）

- 释放时机非确定只影响"**何时**释放"，不影响正确性——**正确性 = 可达性，不是时机**。
- **P1 实测（node / V8，smlib 引擎）**：每轮产出 5 个 shape、变量逐轮被顶替的脚本，不加分配压力连跑 30 轮，**释放次数为 0**——150 个已不可达的句柄一直占着原生内存；随后制造约 3 秒分配压力，150 个全部释放。有分配压力时单个 wrapper 从不可达到释放约 90–220 ms。
- 原因：原生内存不计入 JS 堆。JS 堆自身增长很慢时，V8 没有理由做能回收这些 wrapper 的那次 GC。"年轻代 wrapper 回收快"的假设**不成立**——它成立的前提是 JS 堆持续有分配压力。
- 含义：gc 档的高水位等于"两次 JS GC 之间死掉的原生对象总量"，这个量由宿主的分配行为决定，faijs 无法用 `WeakRef.deref()` 或任何提示路径把它压下去（`deref` 在 GC 真正回收之前一律返回对象）。因此原稿的 `runtime.trim()` **取消**：它没有可用的实现手段，写了也是空操作。
- 缓解只剩两条：(a) 宿主在合适的时机主动触发 GC（node `--expose-gc` / worker 可用；端侧 JSC 无标准口，需宿主经引擎 C API 触发，§7.1-3）；(b) 需要确定性上界的场景继续用显式 teardown（dispose / 换工程）。

### 5.6 平台支持与降级

- Node ≥ 14.6 / 现代浏览器 / worker 均支持 FRegistry 与 `WeakRef`。
- 不支持的环境（`FinalizationRegistry` 或 `WeakRef` 缺一）：`'gc'` 档退化为"不释放直到显式 teardown"——正确性与 C 相同，内存模式退化为选项 B；仍优于现状（现状会悬垂）。

### 5.7 kernel API：两个可选方法（评审修订：原稿"适配器零改动"不成立）

- `disposeHandle` / `release` 每句柄恰好调用一次的纪律不变；变化的只是调用时机。
- occt 适配器零改动（句柄 number / 对象、`release` 引用语义，登记表两种形态都支持）。
- smlib 适配器需要改动，两处：(a) 三条按注册表视图判逃逸的释放路径在 gc 档下把"被 wrapper 持有的句柄"并入逃逸集合；(b) 新增两个**可选**内核方法，由 smlib 实现合成容器的所有权：`__ownedMembers(container)` 与 `__disposeUnwrappedMembers(container, wrapped)`。两者都在 `BrepEngineApi` 上声明为可选，其它内核不实现即不参与。
- smlib compound 的父子释放：父/子都是 arena 内的独立对象，释放顺序任意都安全（不存在"父释放后子悬垂"）；arena id 单调不复用，`disposeHandle` 对重复/未知 id 幂等。GC 序的非确定性在这里不构成风险。

## 6. 与既有决策/机制的关系

### 6.1 D5（2026-09-01）：释放编排留在 cad-runtime——**不变**

D5 裁决的是"不采纳 brepjs 的 `Symbol.dispose`/arena 全套模型，编排权在 cad-runtime"。本方案：FRegistry/RefBox 的登记与释放编排仍在 cad-runtime（句柄桥层只提供 RefBox 数据结构与弱索引，§5.1），编排权不变，改的只是**触发信号**（槽位覆盖 → GC/teardown）。D5 引用的"增量执行失败回滚的前提"（旧值在 fn 成功后才释放）在 C 下**更强**：覆盖根本不释放，失败回滚零补偿动作。

### 6.2 2026-10-29 释放序与重放失败类（评审收窄）

`disposeSolidHandle` 注释（runtime.ts:2985-2992）记录的"陈旧 prev × 分配器地址复用真删活体 → 重放失败/`SM_ERR=1001`/wasm OOB"整类故障，在 gc 档下**对顶替释放这一条路径**不再可能发生（覆盖不删除）。但 eager 删除在 gc 档下并没有消失：显式 teardown 与"无 wrapper 中间体"的语句作用域 / 轮末清扫仍在即时删除，所以不能说"该类故障不可能再发生"——只能说它从"每条覆盖语句都可能触发"降为"只在中间体管理路径上可能触发"。中间体路径的"陈旧句柄 × 地址复用"风险由 smlib arena id 不复用来兜底；换成会复用地址的内核时需重新审计。

### 6.3 P25 §3.7 规则 2 回写：卸下正确性负载

receiver 写回 + `registerOutputIdentity` 的**首要职责是 naming/血缘**（成员 PartName、`E_TOPO_UNTRACKED_INPUT` 防线），全部保留。gc 档下它不再被顺带用作句柄钉住——§2.1 的"碰巧安全"变成"结构上安全"，书写形态（`xs.push(a)` vs `let n = xs.push(a)`）从正确性问题降级为纯 naming 可见性问题。

## 7. 端侧现状与影响面

### 7.1 端侧宿主形态（真 OCCT native，移动端）

faijs 的端侧消费形态（移动端 shell）：真 OCCT 静态库（非 wasm）经 C ABI 包装成与 occt-wasm 相同的 kernel 面（arena u32 句柄；`release`/`releaseAll`/`checkpoint`/`releaseSince`），faijs 经 `setOcctWasmInitFn` 照常消费。该形态下的内存管理现状（2026-12-11 调研）：

1. **runtime 是工程级单例，工程边界是唯一全清点**。宿主在打开/新建工程时调 `runtime.dispose()`（faijs 公开口径）释放上一工程全部句柄、runtime 置空、下次执行重建；动机已在宿主侧文档化——solidCache 按零件名键，跨工程不释放则同名件串旧句柄、异名件攒内存。**工程内零显式回收**：句柄活到被覆盖（顶替释放）或换工程。与 §5.3 完全兼容；§2.2 的悬垂在端侧同样成立（同一 core、同一执行器）。
2. **唯一的 checkpoint/releaseSince 消费者在 faijs 侧**：`getLength` 枚举子形状临时句柄的批量回收（occt-primitives.ts:657-667），属于无 wrapper 的中间体路径，语义不受本方案影响。
3. **宿主无 OS 内存压力接线**（无 low-memory 钩子触发回收）：工程内峰值目前完全依赖顶替释放压制。结合 §5.5 的实测，翻默认后工程内高水位将取决于"JS GC 多久运行一次"，而宿主目前没有任何触发 GC 的手段。因此**端侧必须先具备主动触发 GC 的接线（iOS JSC 需经引擎 C API），并拿到真机内存基准，P3 才能翻默认**；这是本方案风险最高的目标。
4. **平台与版本事实**：iOS 宿主引擎为 JSC（现代版支持 FinalizationRegistry；老版本走 §5.6 降级）；端侧以 tgz 快照消费 0.48.x——P2 的 feature flag 与 P3 翻默认需与端侧升级节奏对齐；宿主以 `solidCache.size` 作释放读数探针——gc 档下该读数只反映名字登记表的条目数，不再反映原生内存占用，监控口径需改为"存活句柄数 + 宿主侧内存"。

### 7.2 迁移面

| 项 | 影响 |
|---|---|
| `update-after-retessellate.probe.test.ts` | 共享句柄（eyeMoved/eye）与重放不死句柄——eager 档语义不变；gc 档由新测试覆盖"覆盖不释放、名字条目不被误删" |
| 依赖"覆盖即释放"的观测测试 | 仅在翻默认时需要迁移；当前默认档不受影响 |
| §2.2 复现与 §2.2a 两条 smlib 路径 | 已转正为永久测试：eager 档特征测试（断言失败）+ gc 档断言执行成功且逃逸元素仍是活体 |
| smlib compound 父子释放 | 已审计并在 gc 档实现容器持有边（§5.1b），有测试 |
| `hydratedShapes` | gc 档下随顶替/驱逐同步清理（§5.2） |
| 内存基准（face.fai.js 等既有基准） | node 侧数据见 §5.5；端侧真机数据未取得，是 P3 的阻塞项 |

## 8. 实施分期与进度

- **P1 探针审计——已完成**（2026-12-12）：occt 与 smlib 的悬垂复现、smlib compound 释放语义、FRegistry 在 node 的行为与释放时延，全部落成永久测试（§11）。未完成的部分只有一项：**端侧真机（iOS JSC）的 finalizer 及时性与内存基准**，本机无法执行，需端侧配合。
- **P2 落地——已完成**（2026-12-12，默认关）：RefBox + FRegistry + 弱索引（`src/brep/native-lifetime.ts`）、身份槽认领、顶替释放摘除、显式路径调整、smlib 三条释放路径与容器所有权，全部在 `CadRuntimeOptions.nativeLifetime: 'eager' | 'gc'` 之后；缺省 `'eager'`，旧路径行为不变。
- **P3 转正——未开始，且当前不应执行**。前置条件：(1) 宿主（尤其端侧）具备主动触发 GC 的接线；(2) 端侧真机内存基准在预算内；(3) 依赖"覆盖即释放"的观测测试迁移；(4) 宿主监控口径从 `solidCache.size` 改为存活句柄数 + 宿主内存。四项齐备后翻默认，并删除 eager 档的顶替释放分支。

## 9. 验收标准

1. §2.2 复现组在 gc 档执行成功，且与对照组产物几何等价（occt 用包围盒边长——occt 对 compound 的 `getVolume` 在重放后不可比；smlib 用体积）。**已满足**（有测试）。
2. 共享句柄（原地变换 eye=eyeMoved）不双释放、不悬垂；eager 档守卫测试全绿。**已满足**（eager 档既有测试 + gc 档新测试）。
3. `runtime.dispose()` 的确定性可测：dispose 后名字登记表里的句柄在内核中已不可用（查询抛错），之后再施加分配压力不产生任何 stderr 输出。**已满足**（有测试；原稿"FRegistry 无残留注册"无法从外部观测，已改写为本条）。
4. 默认档行为不变：不传 `nativeLifetime` 时既有全量测试全绿。**待本轮 CI 确认**（见 §11）。
5. gc 档的内存高水位在预算内，含端侧真机。**未满足**：node 侧已量化（§5.5，无分配压力时不释放），端侧数据缺失，是 P3 的阻塞项。

## 10. 开放问题（裁决点）

1. **顶替释放是否保留为内存提示**：不保留。FRegistry 无法查询"是否仍被引用"，没有可靠的"保守 eager 释放"；`runtime.trim()` 已取消（§5.5）。**已裁决并实现**。
2. **降级面**：无 FRegistry 环境接受"teardown 前不释放"。**已按此实现**；是否接受由用户在翻默认前确认。
3. **`meshSolidRegistry` / `hydratedShapes` 是否对齐同模式**：`hydratedShapes` 已对齐（§5.2）；`meshSolidRegistry` 不参与顶替释放，保持不变。
4. **端侧如何触发 GC**（P3 的关键）：iOS JSC 无标准 `gc()` 口，需要宿主经引擎 C API 触发。触发时机（每次 execute 后 / 空闲时 / 累计执行 N 次后）需端侧给出方案。
5. **何时翻默认**：建议等端侧完成第 4 项并拿到真机基准后，由用户裁决。

## 11. 实施记录（2026-12-12）

- 代码：新增 `packages/core/src/brep/native-lifetime.ts`（`NativeLifetime` 登记表、`NativeRef`、弱索引、finalizer）；`packages/core/src/runtime-state.ts` 增加 `ShapeSlot.nativeRef` 与档位读写、`adoptNativeHandle`；`packages/core/src/shape.ts` 的 `attachBrep` 认领 RefBox；`packages/core/src/brep/engine/primitives.ts` 增加两个可选内核方法；`packages/core/src/smlib-kernel/smlibKernel.ts` 实现这两个方法；`packages/core/src/cad-runtime/runtime.ts` 增加 `nativeLifetime` 选项与 gc 档分支。
- 测试：`packages/core/test/cad-runtime/native-handle-lifetime-gc.test.ts`（occt 引擎，8 项）；`packages/core/test/smlib-kernel/smlib-native-lifetime-gc.test.ts`（smlib 引擎，6 项）；`packages/core/test/support/force-gc.ts`（分配压力工具 `untilAfterGc` / `churnFor`，不依赖 `--expose-gc`）。
- 测试脚本的语言约束（写用例时踩到）：语句此前出现过 `c.keep(...)` 时，后面 append 数组会报 `c.keep(...) is not supported`；`xs = []` 这类重新赋值会报 `re-assignment must be a cad.op() call`。所以涉及数组追加的用例不带 `keep()`，也不靠给数组重新赋值来丢引用。
- smlib 侧无法直接测量原生内存占用：wasm memory 固定 128 MB，`byteLength` 不随用量变化，内核也没有堆用量查询接口。因此 smlib 的内存断言改用"内核 `disposeHandle` 的调用次数"作读数。
- 未做：端侧真机基准、P3 翻默认、依赖"覆盖即释放"的观测测试迁移。
