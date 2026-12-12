# 原生句柄生命周期 GC 化方案（escaped-shape 健壮性）

- 日期：2026-12-11
- 状态：提案（等裁决后实施；本方案自包含，不依赖任何外部文档）
- 基线：faijs main（core 0.48.3）；探针实证见 §2（探针文件跑后已删，复现代码内嵌）
- 关联既有决策：`2026-09-01-layered-api-architecture.md` §D5（释放编排留在 cad-runtime——**本方案不改这一点**，只改释放的**触发时机**，见 §6）

## 1. 问题陈述

`setSolidAndTess` 的顶替释放（dispose-on-overwrite）用**注册表视图**（`solidCache` + `meshSolidRegistry`）近似**真实存活集**（JS 堆上所有 Shape wrapper 的可达性）。任何逃逸进注册表看不见的数据结构的 shape，会在源变量被覆盖时被真释放，留下悬垂句柄；下游 op 读到已释放句柄，报 `INVALID_SHAPE_ID` 或产生垃圾几何。

一句话：**释放决策的依据是不完整的**，而它近似的那件事（JS 可达性）JS 引擎本身就知道。

## 2. 现状证据（探针实证，2026-12-11，core 0.48.3，occt 引擎）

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

执行失败：`makeCompound: Invalid shape ID: 142`（`INVALID_SHAPE_ID`，第 5 行）。机制：赋值语句的写集是 `['n']`（数字），无 receiver 写回，元素不进注册表；`a` 被覆盖 → 顶替释放旧句柄（runtime.ts:2778）→ `xs[0]` 持已释放句柄 → 下游 compound 读悬垂。

### 2.3 结论

1. **正确性依赖书写形态**。`xs.push(a)` 与 `let n = xs.push(a)` 语义上都是"数组追加一个元素"，但只有一个形态碰巧触发写回钉住。正确性不应取决于代码是否碰巧命中某个回写机制。
2. **守卫是部分视图**。`isSolidHandleReferenced` 只扫 `solidCache`/`meshSolidRegistry`；`registerOutputIdentity` 的登记深度是"对象成员 + 一层数组元素"（direct-executor.ts:708-716）——三层嵌套数组 `[[[a]]]`、嵌套对象 `{s: {t: a}}` 等逃逸路径同样不钉（代码级证据；行为探针只做了 2.2 这一条最短路径）。
3. **回写机制的首要职责是 naming/血缘**，被顺带用作句柄钉住是意外的正确性负载（§6.3）。

## 3. 现状机制梳理（锚点）

| 机制 | 位置 | 现状语义 |
|---|---|---|
| 顶替释放 | runtime.ts:2769 `setSolidAndTess` | 覆盖 solidCache 槽位 → 旧句柄 `disposeSolidHandle`（先覆盖后释放，2026-10-29 顺序） |
| 共享守卫 | runtime.ts:2994/3004 | 释放前扫 solidCache + meshSolidRegistry，仍被引用则跳过（"最后一个引用者释放"） |
| 释放执行 | runtime.ts:2999-3000 | `kernel.disposeHandle`（GC-less 引擎如 smlib 真删内核对象）否则 `kernel.release`（GC 型引擎引用语义） |
| 元素钉住 | direct-executor.ts:702 | 语句产出身份登记：整值 + 对象成员 + 一层数组元素 |
| receiver 写回 | direct-executor.ts:2013 | 裸成员调用的写回候选（P25 §3.7 规则 2）；写回后按写集 `registerOutputIdentity` |
| 显式释放路径 | runtime.ts:3014 `releasePartCaches` 等 | 删键后释放，守卫同上；`runtime.dispose()` 确定性收尾 |

## 4. 方案选项

### 选项 A：扩展守卫（escape-aware dispose）——否决

释放前扫描更多持有者。JS 无法枚举堆引用；扫 executor ctx 是每语句 O(ctx) 且仍不完整（闭包、宿主持有、任意嵌套深度）。守卫的根本缺陷是"用部分视图近似完整可达性"，修补只能移动边界，不能消除。

### 选项 B：覆盖不释放 + 执行末/语句末统一释放——否决

正确但：循环中间体全部存活到统一释放点（峰值内存上涨显著）；增量宿主会话（append / 前缀重放式 update）中"执行末"定义模糊；与失败回滚的交互需要新的编排状态。

### 选项 C：JS-GC 驱动的原生生命周期——**推荐**

核心不变量改写：**原生对象的存活 ⇔ 至少一个 JS wrapper 可达（或尚未被显式 teardown）**。释放时机交给 JS GC（`FinalizationRegistry`），不再由"变量槽覆盖"这个启发式触发。正确性从"视图近似"变成"引擎事实"。

## 5. 设计细节（选项 C）

### 5.1 RefBox 间接层（共享句柄的正确性根基）

- 每个**原生对象**（句柄）一个 `RefBox { handle, disposed }`；同一句柄的所有 wrapper 共享同一 RefBox（原地变换 op 返回同一句柄：eye=eyeMoved；装配成员共享）。JS GC 天然完成"引用计数"：RefBox 只在最后一个 wrapper 不可达后才可能被回收——**不需要手写计数表**。
- `FinalizationRegistry` 以 RefBox 为 target、每句柄注册一次（token 不引用 target，标准要求）。
- 落点在身份槽 / BREP 句柄桥层（与 `ensureSlot`/`brepOf` 同族），覆盖全部句柄进入路径（op 产出、import、hydrate），不是 direct-executor。
- slot 的 solid 读取统一走 RefBox（单一事实源）：实现期二选一——slot.solid 改 getter 读 `ref.handle`，或保留镜像 + 读路径不变；倾向前者（消灭"镜像与 ref 不同步"这一整类问题）。

### 5.2 顶替释放摘除

- `setSolidAndTess` 删除 `if (prev !== undefined && prev !== solid) this.disposeSolidHandle(prev)`（runtime.ts:2778）。覆盖注册表槽位只是**身份索引**的更新，不再触发释放。
- "避免累积"的原始诉求由 GC 兜底：wrapper 不可达 → finalizer → 释放。
- 2026-10-29 的"先覆盖后释放"顺序纪律（runtime.ts:2770-2775）随顶替释放一并退役——它的存在理由就是顶替释放本身。

### 5.3 显式 teardown / 缓存驱逐不变

- `releasePartCaches`、`runtime.dispose()` 等显式路径保留且语义不变：`refbox.disposed = true` + `FinalizationRegistry.unregister` + kernel 释放；共享守卫在这条路径上保留。
- 宿主的**确定性收尾**完全不变（这是 D5 关心的宿主契约，见 §6.1）。

### 5.4 FinalizationRegistry 纪律

- register 时机：句柄首次进入 runtime。
- finalizer：`if (!box.disposed) { box.disposed = true; kernel.disposeHandle?.(box.handle) ?? kernel.release(box.handle) }`——`disposed` 标志保证幂等。
- unregister 纪律：显式释放必须 unregister（防 GC 后再触发回调；`disposed` 已幂等，unregister 是卫生动作）。
- FRegistry 属于 runtime 实例（每 realm/worker 一个），`runtime.dispose()` 清空全部注册。

### 5.5 内存高水位与释放时机

- 释放时机非确定只影响"**何时**释放"，不影响正确性——这是本方案的核心主张：**正确性 = 可达性，不是时机**。
- 高水位：循环密集模型每轮 wrapper 变不可达，finalizer 需等 GC。缓解：(a) V8 分代 GC 下年轻代 wrapper 回收快；(b) 宿主可按需触发 `globalThis.gc?.()`（node `--expose-gc` / worker；端侧 JSC 无标准口，见 §7.1-3）；(c) P1 基准先给数字（必含端侧真机，§7.1-3），超预算再议补偿（如显式 `runtime.trim()` 提示路径——**不回退到顶替释放**）。

### 5.6 平台支持与降级

- Node ≥ 14.6 / 现代浏览器 / worker 均支持 FRegistry。
- 不支持的环境（`typeof FinalizationRegistry === 'undefined'`）：降级为"不释放直到显式 teardown"——正确性与 C 相同，内存模式退化为选项 B；**任何降级都优于现状**（现状会悬垂）。

### 5.7 kernel API 不变

- `disposeHandle`/`release` 每句柄恰好调用一次的纪律不变；变化的只是调用时机（覆盖时 → GC/teardown 时）。
- smlib（GC-less，真删）与 occt-wasm（release 引用语义）适配器**零改动**。P1 需审计 smlib compound 的父子句柄释放语义（GC 序下释放顺序非确定的父/子安全性——现状 eager 路径同样存在，非新增风险，但 GC 化后更不可控）。

## 6. 与既有决策/机制的关系

### 6.1 D5（2026-09-01）：释放编排留在 cad-runtime——**不变**

D5 裁决的是"不采纳 brepjs 的 `Symbol.dispose`/arena 全套模型，编排权在 cad-runtime"。本方案：FRegistry/RefBox 就在 cad-runtime（§5.1），编排权不变，改的只是**触发信号**（槽位覆盖 → GC/teardown）。D5 引用的"增量执行失败回滚的前提"（旧值在 fn 成功后才释放）在 C 下**反而更强**：覆盖根本不释放，失败回滚零补偿动作。

### 6.2 2026-10-29 释放序与重放失败类

`disposeSolidHandle` 注释（runtime.ts:2985-2992）记录的"陈旧 prev × 分配器地址复用真删活体 → 重放失败/`SM_ERR=1001`/wasm OOB"整类故障，根源都是**存在 eager 删除**。顶替释放摘除后该类故障不可能再发生（无 eager 删除即无地址复用误删）。

### 6.3 P25 §3.7 规则 2 回写：卸下正确性负载

receiver 写回 + `registerOutputIdentity` 的**首要职责是 naming/血缘**（成员 PartName、`E_TOPO_UNTRACKED_INPUT` 防线），全部保留。变化是它不再被顺带用作句柄钉住——§2.1 的"碰巧安全"变成"结构上安全"，书写形态（`xs.push(a)` vs `let n = xs.push(a)`）从正确性问题降级为纯 naming 可见性问题。

## 7. 端侧现状与影响面

### 7.1 端侧宿主形态（真 OCCT native，移动端）

faijs 的端侧消费形态（移动端 shell）：真 OCCT 静态库（非 wasm）经 C ABI 包装成与 occt-wasm 相同的 kernel 面（arena u32 句柄；`release`/`releaseAll`/`checkpoint`/`releaseSince`），faijs 经 `setOcctWasmInitFn` 照常消费。该形态下的内存管理现状（2026-12-11 调研）：

1. **runtime 是工程级单例，工程边界是唯一全清点**。宿主在打开/新建工程时调 `runtime.dispose()`（faijs 公开口径）释放上一工程全部句柄、runtime 置空、下次执行重建；动机已在宿主侧文档化——solidCache 按零件名键，跨工程不释放则同名件串旧句柄、异名件攒内存。**工程内零显式回收**：句柄活到被覆盖（顶替释放）或换工程。与 §5.3（显式 teardown 不变）完全兼容；§2.2 的悬垂在端侧同样成立（同一 core、同一执行器）。
2. **唯一的 checkpoint/releaseSince 消费者在 faijs 侧**：`getLength` 枚举子形状临时句柄的批量回收（occt-primitives.ts:657-667），语义不受本方案影响（§5.7 kernel API 不变同样覆盖 native 形态）。
3. **宿主无 OS 内存压力接线**（无 low-memory 钩子触发回收）：工程内峰值完全依赖顶替释放压制。摘除顶替释放后峰值管理只剩 GC——§5.5(c) 的内存基准从"超预算再议"**升级为 P1 必做且必须含端侧真机**（移动端内存最紧，是本方案风险最高的目标）；§5.5(b) 的"宿主按需触发 GC"在 iOS JSC 无标准 `gc()` 口（需宿主经引擎 C API 触发），`runtime.trim()` 若引入则宿主需新增接线（§10-1 配套）。
4. **平台与版本事实**：iOS 宿主引擎为 JSC（现代版支持 FinalizationRegistry；老版本走 §5.6 降级）；端侧以 tgz 快照消费 0.48.x（0.48.4）——P2 的 feature flag 与 P3 翻默认需与端侧升级节奏对齐；宿主以 `solidCache.size` 作释放读数探针，不依赖"覆盖即释放"做监控。

### 7.2 迁移面

| 项 | 影响 |
|---|---|
| `update-after-retessellate.probe.test.ts` | 共享守卫行为（eyeMoved/eye 共享、重放不死句柄）——**保留**，显式路径语义不变 |
| 依赖"覆盖即释放"的观测测试（如有） | 迁移为 teardown/GC 触发断言 |
| §2.2 复现 | 转正为钉测试：两种书写形态执行成功且产物几何等价（bbox/体积一致） |
| smlib compound 父子释放 | P1 探针审计 |
| 内存基准（face.fai.js 等既有基准） | 前后峰值/耗时对比，预算内才翻默认 |

## 8. 实施分期

- **P1 探针审计**：smlib compound dispose 语义、occt release 引用计数边界、FRegistry finalizer 在 node/浏览器/worker/端侧 JSC 的及时性；内存基准基线（含端侧真机，§7.1-3）。
- **P2 落地**：RefBox + FRegistry（cad-runtime + 句柄桥层），顶替释放摘除，feature flag（默认旧路径）。
- **P3 转正**：钉测试（§2.2 复现 + 形态等价）、全量测试迁移、基准验收、翻转默认。

## 9. 验收标准

1. §2.2 复现组执行成功，且与对照组产物几何等价（bbox/体积一致）。
2. 共享句柄（原地变换 eye=eyeMoved）不双释放、不悬垂（守卫测试全绿）。
3. `runtime.dispose()` 后 FRegistry 无残留注册；显式 teardown 确定性不变。
4. 内存基准峰值/耗时在 P1 基线预算内（含端侧真机；数字 P1 定）。
5. 全量测试绿。

## 10. 开放问题（裁决点）

1. **顶替释放是否保留为内存提示**：FRegistry 无法查询"是否仍被引用"，所以没有可靠的"保守 eager 释放"——建议直接摘除（§5.2），靠 GC + 可选 `runtime.trim()`。
2. **降级面**：无 FRegistry 环境接受"teardown 前不释放"（内存模式 = 选项 B）？
3. **meshSolidRegistry / hydratedShapes 是否对齐同模式**：建议 P3 视基准结果再议（它们不参与顶替释放，风险低）。
4. **faijs-viewer / 宿主侧观测**：端侧宿主以 `solidCache.size` 读数、不依赖"覆盖即释放"（§7.1-4）；faijs-viewer 及其余宿主 P1 复核。
