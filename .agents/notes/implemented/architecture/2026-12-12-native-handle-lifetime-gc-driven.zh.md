# Agent Note：`nativeLifetime` 开关后的 GC 驱动原生句柄生命周期

Status: implemented

[English](2026-12-12-native-handle-lifetime-gc-driven.md) | 中文

## Problem

CAD 运行时在持有内核（原生）shape 句柄的变量被覆盖时释放该句柄，并以名字登记表（`solidCache`、`meshSolidRegistry`）近似"是否还有 JS wrapper 可达"。这个近似是不完整的。逃逸进登记表未索引结构的 shape——赋值消费了返回值的数组元素、嵌套对象、闭包——会在仍有 wrapper 指向它时被真的释放，下一个 op 读到悬垂句柄（occt 引擎报 `INVALID_SHAPE_ID`，smlib 引擎报 `not a live solid id`）。脚本是否正确取决于一行代码碰巧怎么写：`xs.push(a)` 能活下来只是因为裸成员调用触发了 receiver 写回、把元素钉住；`let n = xs.push(a)` 则不会。在 smlib 引擎上，同一类缺陷存在于三处（语句作用域释放、drain、轮末清扫），每一处都按注册表视图判断"是否逃逸"。

## Decision

释放编排仍留在 CAD 运行时，但改变触发释放的信号：从"变量槽被覆盖"变为"最后一个 JS wrapper 不可达"。改动放在每个 runtime 的选项 `nativeLifetime: 'eager' | 'gc'` 之后，缺省为 `'eager'`。

1. **每个原生对象一个 RefBox。** shape 的身份槽在挂载句柄时认领一个小的 `NativeRef { handle, disposed, holds? }`（`attachBrep`，唯一的写入点）。同一句柄的所有 wrapper 共享它，因此 JS 垃圾回收器天然完成"最后一个引用者释放"，不需要手写计数表。`slot.solid` 仍是普通镜像，读路径不变。
2. **由按 id 比对的 `FinalizationRegistry` 触发释放。** 登记表按 runtime 实例化。每个 finalizer 先检查索引条目是否仍是自己的 id，因此已死 RefBox 的晚到回调不可能释放复用了该句柄号的活体。句柄到 RefBox 的索引是弱的（数值句柄用 `Map<number, WeakRef>`，对象句柄用 `WeakMap`）：强引用索引会让所有 RefBox 永远可达，把这个档位静默变成"永不释放"。
3. **覆盖不再释放。** `'gc'` 档下 `setSolidAndTess` 与 `releasePartCaches` 只更新名字登记表、不释放句柄；`hydratedShapes` 中不再对应当前句柄的条目会被删除，因为该缓存是强引用根。`runtime.dispose()` 仍确定性地释放全部句柄，随后关闭登记表，使已排队的回调不可能触碰更新一个 runtime 的内核。
4. **无 wrapper 的对象有明确的所有者。** 有 wrapper 的句柄由各自的 RefBox 负责。op 内部的中间体继续走既有的作用域 / drain / 清扫释放路径，这些路径在 `'gc'` 档下把所有被 wrapper 持有的句柄视为已逃逸。smlib 的 compound 与 wire 句柄是合成的（内核侧的容器不持有成员），所以 smlib 引擎实现了两个可选内核方法：`__ownedMembers(container)` 让容器的 RefBox 持有其成员，`__disposeUnwrappedMembers(container, wrapped)` 在容器被回收后释放其中没有 wrapper 的成员对象。
5. **降级。** 缺少 `FinalizationRegistry` 或 `WeakRef` 时，`'gc'` 档在显式 teardown 之前不释放任何句柄。

## Alternatives considered

- **扩展共享句柄守卫（escape-aware dispose）。** 否决：JS 无法枚举堆引用。每条语句扫描执行器上下文是 O(上下文) 的，而且仍然漏掉闭包、宿主持有的值和更深的嵌套；它只是移动了问题的边界，没有消除问题。
- **覆盖时不释放；在语句末或执行末统一释放。** 否决：循环的每个中间体都会活到统一释放点；"执行末"在增量会话（append、前缀重放）中没有明确定义；失败回滚需要新的编排状态。
- **把 `slot.solid` 改成读取 RefBox 的 getter。** 暂缓：它要改约一百处读取点，却换不来行为上的收益；镜像加单一写入点可以得到相同的不变量。
- **增加 `runtime.trim()` 提示路径来压低高水位。** 实测后否决：在垃圾回收器真正回收之前，`WeakRef.deref()` 始终返回该对象，任何提示路径都无法强制释放。可用的手段只有宿主触发垃圾回收和显式 teardown。
- **在本次改动中把默认档翻到 `'gc'`。** 否决：释放时机不由 faijs 控制（见 Consequences），而且目前还没有端侧真机的内存基准。

## Consequences

- 默认行为不变。脚本通过 `nativeLifetime: 'gc'` 选用；在该档位下，两个引擎上的悬垂复现（赋值消费 `push` 返回值，以及 smlib 的语句作用域释放）均执行成功，逃逸元素保持活体。
- **释放时机取决于宿主的分配行为。** 在 node/V8 上用 smlib 引擎实测：一个每轮产出 5 个 shape 的脚本，在没有其它分配压力的情况下重复执行 30 轮，一次都没有释放——150 个已不可达的句柄一直占用原生内存，直到施加约三秒分配压力使垃圾回收器运行，之后 150 个全部释放。在有分配压力时，单个不可达的 wrapper 约在 90–220 ms 内被释放。原生内存对 JS 堆核算不可见，因此 `'gc'` 档的高水位就是"两次 JS 回收之间死掉的原生对象"。
- 在宿主能够自行触发垃圾回收（iOS JavaScriptCore 引擎没有标准入口）并且端侧真机内存基准在预算内之前，不得翻转默认档。以 `solidCache.size` 作为内存近似读数的宿主监控，必须改为存活句柄数加宿主侧内存。
- "陈旧的旧句柄 × 分配器地址复用"这一类故障只是对覆盖路径被消除。显式 teardown 和中间体管理路径仍然是即时删除。
- 已用跨 occt 与 smlib 两个引擎的 14 项新测试（悬垂复现、容器所有权、dispose、finalizer 时机）、既有的句柄回收与引擎切换套件、类型检查、lint 以及 CI 脚本验证。同样的探针在端侧（iOS）上的运行尚未进行。
