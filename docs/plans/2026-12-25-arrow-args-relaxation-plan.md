# 参数位置箭头函数渐进放开：开发计划

> 日期：2026-12-25（同日经源码复核与双后端实测探针修订）
> 状态：已实施（阶段 1、2、3 全部完成；阶段 3 三个 gate 均满足并已交付双后端 parity 矩阵）
> 范围：仅放宽 op 实参位置（及走同一 `parseValueExpr` 箭头分支的顶层 `.map` 回调）的箭头静态白名单与双后端求值；不改控制流裁决、不改元数据模型
> 依据：2026-12-25 源码核查 + `extractMetadata` / `rt.execute`（vm + interpreter）实测（见文末「源码锚点」）

## 复核修订摘要（相对初稿的实质性修正）

初稿的三阶段方向（先安全纯调用 → 再简单解构 → 受控块体先评估后裁决）**总体合理**，但初稿有 8 处照做必错或必引发测试/门禁失败的细节，已全部在本稿中修正：

1. **阶段 1 判据逻辑写反（致命）**：初稿定义 `isPureSyncCallFree` 为「不含任何 `CallExpression`」，却要把 `containsNamespaceCall(body)` 换成 `!isPureSyncCallFree(body)`——这会拒掉所有不含调用的纯数据箭头，同时放行 `Math.cos` 以外的非白名单调用（因为 `isExprWhitelist` 的通用 `CallExpression` 分支 `:495-499` 本就放行任意非 optional callee）。本稿改为明确的否定式谓词 `containsDisallowedCall`（体内不得含非白名单调用）并与 `isExprWhitelist(body)` 结构白名单**串联**。
2. **白名单集合与验收用例自相矛盾**：初稿 `PURE_SYNC_GLOBAL_FNS` 漏了 `DEGREE` / `RADIAN`，但测试表要求 `DEGREE(30)` 通过。本稿补上 `DEGREE`、`RADIAN`（已核实二者是 `units.ts:559-569` 的可调用冻结闭包对象），并明确不放 `toDegrees`（其产物为度数，`inferDim` 专门用 `DEGREE_VALUE` 哨兵防它混入角度槽）。
3. **安全全局遮蔽风险机制与真实代码不符**：实测 `interp/env.ts:83-105` 查找顺序为 `vars → parent → ctx → ns → scriptGlobals/globalThis`，顶层 `const Math = ...` 在两后端都优先落 `ctx.Math`，初稿所说的「interp 走局部绑定」不是真正的分叉点。真正的分叉是：被遮蔽的 `Math.cos` 若来自脚本箭头值，在 interp `ctx` 里是 `InterpClosure` 对象，`evalDataExpr` `CallExpression`（`closure.ts:216`）`typeof fn !== 'function'` 会抛 `TypeError`，而 vm 侧是原生 JS 函数可正常调用。本稿用 `isGlobalRootUnshadowed` 在静态面直接拒绝被形参或顶层变量遮蔽的全局 callee（含 `DEGREE`/`RADIAN` 已由 `SEC_RESERVED_ASSIGN` 保护的事实），彻底闭环。
4. **漏改既有测试与错误文案（会导致现有测试立即变红）**：`arrow-args.test.ts:89` 负例数组里已有 `'const f = rows.map(p => Math.abs(p.x))'`，阶段 1 必须删掉该行并更新 `:9-16` 头注释。`parseValueExpr` 的错误文案硬编码了 `identifier params only, no namespace calls inside`（`:1749`），且外层 `rows.map(...)` 整体 `isExprWhitelist` 失败时抛的是 `:1720` 的 `'nested calls in args...'`（`:1731` 还会误报 `optional chaining is not allowed`）。本稿要求同步改写文案、保留 `pure data arrow` 子串（`:102` 断言依赖它），并对含非法箭头的子树给出统一可自纠文案。
5. **阶段 2 `bindParams` 共享范围与 D2/验收表冲突**：初稿让 `InterpClosure.call` 与 `toSyncFunction` 共用实现浅解构的 `bindParams`，又会放行了本机函数解构形参，违背 §4.3 与 D2。本稿改为只抽取单个模式绑定原语供 `toSyncFunction` 使用，`InterpClosure.call` 保持 Identifier 形参检查不动。同时修正顶层 `function f({ x })` 的真实错误码：静态预扫描抛 **`E_STATEMENT`**（`'function params must be plain identifiers'`），不是 `E_UNSUPPORTED_SYNTAX`。
6. **阶段 2 vm `transformArg` 的隐藏兜底坑**：现状 `:2540-2542` 对非 Identifier 形参有 `return this.hoistText(..., declared)` 且**不传 `skip`** 的兜底分支；不删掉它而只改 `names`，解构名照样被提升成 `__ctx.x`。本稿明确要求删除该分支并以 `isSimplePattern` 显式兜底拒绝。
7. **共享助手模块归属**：`isSimplePattern` / `collectPatternBindings` 放进轻量叶子模块 `lang/arrow-patterns.ts`（不 import `metadata-extractor.ts`），供提取器、`direct-executor.ts`、`interp/closure.ts` 三方复用；避免 `interp` 为一个小工具拉入整个 `metadata-extractor` 依赖图。`isExprWhitelist` 公开 TS 签名保持不变（内部私有函数携带 `symbols`），不触碰 `test-d` / `api-coverage` 公开面。
8. **阶段 3 两处实现级地雷**：
   - 初稿 `ExpressionStatement` 只要求 `isExprWhitelist`，而 `isExprWhitelist` 的 `CallExpression` 分支放行任意调用——必须叠加 `!containsDisallowedCall`；`var` 改为只允许 `const`/`let`（消除函数级提升与词法栈分叉）。
   - vm `transformArg` 的 `Identifier` 分支（`:2457`）对不在 `declared`/`ctx`/安全全局中的名字**一律兜底返回 `__ctx.<name>`**，且 `transformArg` 根本没有 `skip` 参数（`skip` 只属于 `hoistText`）。初稿「块内声明名进 `skip`」会产出 `return __ctx.q` 必挂。本稿改为给表达式发射链增加显式 `locals` 词法作用域参数（`locals.has(name)` 时裸名返回），并写清块级作用域隔离与 `InterpEnv` 复用方式。

另补充两项已核实的事实：① `isExprWhitelist` 的 `switch` **不含 `TemplateLiteral` / `ChainExpression`**（`default` 返回 false），新增测试用例不要在触发箭头白名单的位置顺手用模板字符串或可选链；② `expr-validate.ts` / `source-edit.ts` 在当前 `packages/core/src` 中**已不存在**（全仓仅 `metadata-extractor.ts` 内部、`env-agnostic.ts` re-export、`metadata-collect-l1.test.ts` 使用 `isExprWhitelist`），原 `:457`、`:553` 注释过时，实施时顺手修正注释，不改公开导出。

---

## 1. 背景与裁决

当前 `isExprWhitelist` 的 `ArrowFunctionExpression` 分支（`packages/core/src/lang/metadata-extractor.ts:500-512`）要求「纯数据箭头」满足三条硬约束：

1. 箭头体只能是单个表达式，不能是 `{ ... }` 块体（`node.async` 亦拒）；
2. 形参只能是 `Identifier`，不能解构、默认值或 rest；
3. 箭头体不能含 `CallExpression`——判据是 `containsNamespaceCall`（`:518-541`），其实现第一行就是 `if (node.type === 'CallExpression') return true`（`:521`），名为「命名空间调用」实为**禁掉一切调用**，连 `Math.abs(p.x)` 都拒。

而 `isExprWhitelist` 自身的通用 `CallExpression` 分支（`:495-499`）只检查 `!node.optional`、`isExprWhitelist(callee)`、实参非 spread 且 ∈ 白名单——**它本来就放行 `Math.cos(p)`、`f(x)` 等任意调用表达式**。op 实参位置（以及被 `isOpCallCallee` 归为成员方法调用的顶层 `rows.map(...)`）之所以禁掉回调内所有调用，唯一原因是箭头分支里那句 `containsNamespaceCall(body)`。

经实测确认，同一 `.map(x => Math.abs(x))` 在不同位置结果不同，成因如下：

| 脚本写法 | 提取路径（已实测） | 当前结果 |
|---|---|---|
| `const v = [1, -2].map(x => Math.abs(x))` | receiver 是 `ArrayExpression`（非 Identifier）→ `isOpCallCallee`（`:3174-3190`）为 false → 顶层非字面量 const 走 computed 分支（`:2870-2875`），不经过 `isExprWhitelist` | 通过 |
| `const rows = ...; const v = rows.map(x => Math.abs(x))` | receiver 是已声明 Identifier → `isOpCallCallee` 为 true → `classifyOpCall`（`:2826`）→ `parsePositionalArgs`（`:1884`）→ `parseValueExpr` 箭头分支（`:1743`）→ `isExprWhitelist` false | 拒绝 `E_VALUE`（`pure data arrow` 文案） |
| `cad.profile({ contours: [{ segments: rows.map(p => Math.cos(p.x)) }] })` | `parseObjectValue`（`:1826`）→ `parseValueExpr` `CallExpression` 分支（`:1687-1723`）对整个 `rows.map(...)` 调 `isExprWhitelist`，递归命中内层箭头分支失败 → 走 `:1720` 兜底 | 拒绝 `E_VALUE`（`nested calls in args...` 文案） |
| 直接箭头实参 `cad.someOp(p => Math.cos(p.x))` | `parsePositionalArgs` → `parseValueExpr` 箭头分支 | 拒绝 `E_VALUE`（`pure data arrow` 文案） |

三条约束的真实成因分三层，不是 parser 洁癖：

| 层 | 约束来源 | 关键代码 |
|---|---|---|
| 静态元数据 | 箭头整体记成 `expr-ref = { text, refs, params }`（`parseValueExpr` 箭头分支），靠 `collectExprIdentifiers` 收集自由变量；`bound` 只收 Identifier 形参名 | `metadata-extractor.ts:646-656, 1743-1764` |
| vm 发射 | `transformArg` 箭头分支（`:2534-2553`）用 `hoistText` 做文本级自由标识符提升（把 `declared`/`ctx` 名换成 `__ctx.<name>`），只把形参名放进 `skip` 排除；外层 `.map` 若走 `emitCall` 会发射成 `await __ctx.rows.map(...)`（对同步返回的数组 `await` 是 no-op，但箭头体内部绝不能出现 `await`） | `direct-executor.ts:2305-2311, 2534-2553, 2569-2603` |
| interp 求值 | 原生数组 HOF 同步调用回调，`interp/eval-expr.ts:249-252` 在调用前把所有 `InterpClosure` 参数转成 `toSyncFunction`（同步函数，体内走 `evalDataExpr`）；`toSyncFunction` 当前拒非 Identifier 形参与块体；`evalDataExpr` 已有同步 `CallExpression` 分支（`closure.ts:198-219`） | `interp/closure.ts:38-119, 135-238`、`interp/eval-expr.ts:246-253` |

**裁决：**

- **阶段 1（做）**：在 `isExprWhitelist` 箭头分支把「禁一切调用」收窄为「只允许安全同步纯调用白名单」，直接解决 op 实参箭头内的 `Math.cos(a)`、`DEGREE(30)` 等；不动执行器、不动元数据模型。
- **阶段 2（做）**：放开「简单解构形参」（对象/数组模式可嵌套，禁默认值、rest、计算键、getter/setter/方法），统一绑定名收集与双后端绑定，顺带修复顶层数组字面量 `.map` 解构回调在 interp 侧的既有 `E_UNSUPPORTED_SYNTAX` 分叉（已实测：vm 通过、interp `failedAt.code === 'E_UNSUPPORTED_SYNTAX'`）。
- **阶段 3（先评估，按门槛裁决）**：受控块体箭头（仅 `const/let`、受控 `if/else`、纯表达式语句、`return`），需双后端同步改造与 parity 测试；若门槛不满足只交评估报告，不实施半成品。

**明确不做（本计划边界）：**

- 不放开回调内调用 `cad.*` / 第三方已注册命名空间（属 `E_CONTROL_FLOW` 隐式控制流，与 2026-12-11 控制流收窄裁决及 2026-12-15 §5.2 取消受控循环冲突）；
- 不放开 `await`、`for`/`while`/`switch`/`try`/`throw`、任意用户自定义函数/箭头变量调用、原生对象方法调用（`p.x.toFixed(1)`）、有副作用或非确定性调用（`Math.random` 等）；
- 阶段 1/2 不放开 op 实参箭头体内的嵌套数组方法调用（如 `rows.map(p => p.tags.map(t => Math.cos(t)))` 的内层 `.map` callee 不在白名单内，仍拒）；顶层不触发 `isExprWhitelist` 的写法不在本计划收紧范围内；
- 不改 `assertNoBannedControlFlow`（`metadata-extractor.ts:3086-3144`）与 `direct-executor.ts:2324-2338` 的 `HOF_WITH_CALLBACK` 命名空间拦截；
- 不改 `cad.pattern(input, rule, options?)` 的 API 契约（第二参必须是 `linear`/`polar`/`grid`/`sites` 规则对象，`mode`/`kind`/`type` 标签别名见 `pattern-spec.ts:13-26`）。

## 2. 全局设计原则

1. **单一事实源与最小依赖模块边界**：
   - 调用白名单判据放在 `metadata-extractor.ts`（紧邻 `isExprWhitelist` 的私有辅助函数）。
   - 形参模式判据与绑定名收集（`isSimplePattern` / `collectPatternBindings`）放在新叶子模块 `packages/core/src/lang/arrow-patterns.ts`：只用本地 `type ASTNode = any`（与 `metadata-extractor.ts:183` 一致，不 import `cad-runtime` 或 `metadata-extractor.ts`），零运行时依赖。
   - `direct-executor.ts` 与 `interp/closure.ts` 均从 `lang/arrow-patterns` 导入，**不为此 import `metadata-extractor`**（后者已 import 大量 lang/sketch/profile 模块，避免拖重 interp 包图并彻底规避循环边；用 `npx madge --circular packages/*/src` 验证）。
2. **公开 TS 签名零变更**：`isExprWhitelist(node)` 与 `collectExprIdentifiers(...)` 的导出签名保持原样。为让白名单判据感知顶层符号表，在 `metadata-extractor.ts` 内部写私有 `isExprWhitelistInner(node, symbols?)` 实现递归，公开 `isExprWhitelist(node)` 只是 `return isExprWhitelistInner(node, undefined)` 的薄包装；`parseValueExpr` 内部改调 `isExprWhitelistInner(node, ctx.symbols)`。新助手也不加进 `index.ts` / `env-agnostic.ts` 公开导出 → 不改 `test-d`、不动 `api-coverage` 基线（仍以 `ci --profile=static` 实测确认）。顺手修正 `:457`、`:553` 指向已不存在的 `expr-validate.ts` / `source-edit.ts` 的过时注释。
3. **双后端 parity 是硬约束（R13）**：任何放开必须同时满足 `vm` 与 `interpreter` 两个后端，同一脚本的几何结果一致；禁止「静态放行、某一后端跑错」。
4. **静态承诺 = 执行事实 + 错误文案可自纠**：`check` 期的接受集合等于两个执行后端的实际可执行集合；拒绝一律在 `extractMetadata` 咽喉点给出精确行号、正确错误码（`E_VALUE` / `E_CONTROL_FLOW`）与反映真实规则的文案。修改文案时保留 `pure data arrow` 子串（兼容既有 `/pure data arrow/` 断言）。
5. **每阶段独立可交付**：阶段 1、2 各自有完整测试与验收，可单独合入；阶段 3 依赖前两阶段稳定。

## 3. 阶段 1：收窄调用禁令，放开安全同步纯调用

### 3.1 目标形态

```js
// 放行：op 实参箭头内的安全同步纯调用
const rows = [{ a: 0 }, { a: DEGREE(90) }]
const face = cad.profile({ contours: [{ segments: rows.map((p, i) => ({
  kind: 'line',
  x1: Math.cos(p.a) * 10, y1: Math.sin(p.a) * 10,
  x2: rows[(i + 1) % rows.length].a, y2: 0, // 示意：实参按 profile 真实坐标语义写
})) }] })

// 更贴近用户场景的 sites 点表（sites 元素是 [x, y, z] 三维坐标）：
const angles = [0, DEGREE(120), DEGREE(240)]
const sites = angles.map(a => [Math.cos(a) * R, Math.sin(a) * R, 0])
const arr = cad.pattern(tool, { mode: 'sites', sites })

// 仍拒绝：已注册命名空间回调（E_CONTROL_FLOW，先于 E_VALUE）
const bad = rows.map(p => cad.box(1, 1, 1))
```

### 3.2 精确白名单判据（已修正逻辑方向）

新增常量与私有辅助函数（置于 `metadata-extractor.ts` 的 `isExprWhitelist` 附近）：

```ts
/** 箭头体内可调用的裸名同步纯全局函数。DEGREE/RADIAN 是 ScriptAngleUnit 可调用对象（units.ts:559）。 */
const PURE_SYNC_GLOBAL_FNS: ReadonlySet<string> = new Set([
  'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'toRadians', // 度 → 弧度（角度基准弧度，语义安全）
  'DEGREE', 'RADIAN',
  // 有意不含 toDegrees：返回「度数值」，静态 inferDim 用哨兵防它入角度槽；箭头体内不做量纲推断，防误用
])

/** Math 上的纯同步方法；random 破坏确定性（R13）明确排除。 */
const PURE_MATH_METHODS: ReadonlySet<string> = new Set(
  Object.getOwnPropertyNames(Math).filter(
    (k) => k !== 'random' && typeof (Math as unknown as Record<string, unknown>)[k] === 'function',
  ),
)

/** callee 若是白名单纯函数形态，返回其依赖的根全局名（'Math' 或全局函数名）；否则返回 null。 */
function pureCallGlobalRoot(callee: ASTNode): string | null {
  if (callee?.type === 'MemberExpression' && !callee.optional && !callee.computed
      && callee.object?.type === 'Identifier' && callee.object.name === 'Math'
      && callee.property?.type === 'Identifier' && PURE_MATH_METHODS.has(callee.property.name)) {
    return 'Math'
  }
  if (callee?.type === 'Identifier' && PURE_SYNC_GLOBAL_FNS.has(callee.name)) {
    return callee.name
  }
  return null
}

/** 白名单根全局名不得被形参（bound）或顶层声明/参数遮蔽——否则不再是那个确定性全局函数。 */
function isPureGlobalUnshadowed(name: string, bound: ReadonlySet<string>, symbols?: SymbolTable): boolean {
  if (bound.has(name)) return false
  if (symbols && (symbols.paramNames.has(name) || symbols.declared.has(name))) return false
  return true
}

/**
 * 否定式判据：子树内是否含「非白名单调用 / 被遮蔽的全局 callee / spread 实参 / optional 调用」。
 * 返回 true = 必须拒绝。结构层面的其它约束（禁 Await/New/Assignment/optional chain 等）
 * 由紧随其后的 isExprWhitelistInner(body, symbols) 负责，两者串联。
 */
function containsDisallowedCall(
  node: ASTNode,
  bound: ReadonlySet<string>,
  symbols?: SymbolTable,
): boolean {
  if (!node || typeof node !== 'object') return false
  if (node.type === 'CallExpression') {
    if (node.optional) return true
    const root = pureCallGlobalRoot(node.callee)
    if (root === null || !isPureGlobalUnshadowed(root, bound, symbols)) return true
    for (const a of node.arguments as ASTNode[]) {
      if (!a || a.type === 'SpreadElement' || containsDisallowedCall(a, bound, symbols)) return true
    }
    return false
  }
  if (node.type === 'ArrowFunctionExpression') {
    if (node.async || !node.body || node.body.type === 'BlockStatement') return true
    const innerBound = new Set(bound)
    for (const p of node.params as ASTNode[]) {
      if (p?.type === 'Identifier') innerBound.add(p.name) // 阶段 2 改走 collectPatternBindings
    }
    return containsDisallowedCall(node.body, innerBound, symbols)
  }
  // 其余节点：通用 AST 子节点遍历（跳过非子树字段）
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end' || key === 'parent') continue
    const v = (node as Record<string, unknown>)[key]
    if (Array.isArray(v)) {
      if (v.some((c) => c && typeof c === 'object' && containsDisallowedCall(c as ASTNode, bound, symbols))) return true
    } else if (v && typeof v === 'object') {
      if (containsDisallowedCall(v as ASTNode, bound, symbols)) return true
    }
  }
  return false
}
```

`isExprWhitelistInner(node, symbols?)` 的 `ArrowFunctionExpression` 分支（公开 `isExprWhitelist` 内部转发给它）改为：

- `if (node.async) return false`；
- `if (!body || body.type === 'BlockStatement') return false`；
- 形参全部 `p?.type === 'Identifier'`（阶段 2 改为 `isSimplePattern`），并把形参名收进 `paramBound`；
- `if (containsDisallowedCall(body, paramBound, symbols)) return false`；
- `return isExprWhitelistInner(body, symbols)`（注意：此处 `isExprWhitelistInner` 对嵌套箭头会再次进入本分支，用**内层自己的**形参名重算 `innerParamBound` 做校验；外层 `containsDisallowedCall` 的并集 `bound` 与内层重算结果均通过才放行，方向安全不会误放行）。同时把 `symbols` 透传进 `isExprWhitelistInner` 的其它递归分支。

其余硬性清理：

1. **删除 `metadata-extractor.ts` 的私有 `containsNamespaceCall`（`:519-541`）**：它在本文件内的唯一调用点就是 `:510`（已 grep 确认），替换后不删会触发未使用告警/lint。注意 `direct-executor.ts:2272` 的 `private containsNamespaceCall` 是另一个类方法，**保留勿删**。
2. `parseValueExpr` 内三处 `isExprWhitelist(node)`（`:1616`、`:1708`、`:1728`）与箭头分支 `:1746` 的 `isExprWhitelist(node)` 全部改调 `isExprWhitelistInner(node, ctx.symbols)`，使顶层 `const Math = ...` 这类遮蔽在 `check` 期即可判定。外部对公开 `isExprWhitelist(node)` 的单参直呼（如 `metadata-collect-l1.test.ts`）没有 `symbols` 上下文，只保证「形参遮蔽」判据生效，保持兼容。
3. **同步更新报错文案与兜底分支**：
   - `parseValueExpr` 箭头分支 `:1748-1753` 文案改为（保留子串 `pure data arrow`）：
     `'arrow in args must be a pure data arrow: expression body, identifier params only, only pure Math / angle-unit calls (DEGREE, RADIAN, toRadians, parseInt, etc.) allowed inside; no namespace, user-function or method calls (hoist the call to its own statement first)'`
     （阶段 2 再把 `identifier params only` 改成 `identifier or simple destructuring params`）。
   - `parseValueExpr` `CallExpression`（`:1720`）与 `MemberExpression`（`:1731`）的兜底 `throw new ParseError(...)` 前增加一个轻量判断：若 `node` 子树含 `ArrowFunctionExpression`（递归找任意节点类型为 `ArrowFunctionExpression` 即可），则抛同一条 `pure data arrow` 说明文案（`E_VALUE`，行号取当前 `line` 或首个违规箭头的 `lineOf`）。这样 `segments: rows.map(p => Math.random())` 报 `pure data arrow` 原因，而 `rows.map(p => Math.random())[0]` 不会再误报 `'optional chaining is not allowed'`。

### 3.3 三层核验（已用运行探针实证执行器无需改）

2026-12-25 已把当前**不经过** `isExprWhitelist` 箭头门禁的顶层数组字面量 `.map` 当作载体，在 `vm` 与 `interpreter` 两后端实测执行下列箭头体调用：`Math.abs`、`Math.cos`、`DEGREE(30)`、`toRadians(30)`、`parseFloat("2.5")` —— **五个用例两后端 `failedAt` 全部为 `undefined`**。这从执行事实上验证了「阶段 1 只改静态判据、不改执行器」成立。

逐层核对细节（测试断言必须按此口径写）：

- **静态引用收集**：`collectExprIdentifiers` 的 `CallExpression` 分支（`:640-645`）递归 callee 与实参：
  - `Math` 命中 `isSafeGlobalIdent`（`:587-593`）不记入 `refs/params`；`parseInt` / `toRadians` 同理；
  - **`DEGREE` / `RADIAN` 在 `SCRIPT_UNIT_NAMES` 中，按既定规则（`:583-586`）会记入 `refs`**（与 `MM` 一致，属单位常量现有约定，不是 bug——测试不要写 `expect(refs).not.toContain('DEGREE')`）；
  - 箭头形参经 `opts.bound` 排除（`:575-578, 648-654`），无幻影依赖。
- **vm 发射**：`transformArg` 箭头分支（`:2534-2553`）对 `body` 文本调 `hoistText` 并传入形参 `skip`：
  - `Math.cos` / `parseInt` / `toRadians` / `DEGREE` 因 `isGlobalRootUnshadowed` 保证不在 `declared`/`symbols.paramNames` 中（`DEGREE`/`RADIAN` 本身还是 `RESERVED_UNIT_NAMES` 禁止声明），也不在 `ctx` / `namespaces` 里，故保持裸名裸调用，不插 `await`、不加 `__ctx.`；
  - 形参（如 `p`）在 `skip` 内保持裸名；外部捕获变量（如 `R`）正常提升为 `__ctx.R`；
  - 外层 `rows.map(cb)` 若走 `emitCall`（receiver `rows` 在 `declared`），发射为 `await __ctx.rows.map(((p) => (...)))`，`map` 同步返回数组，`await` 为 no-op。
- **interp 求值**：
  - `evalDataExpr` 的 `CallExpression`（`closure.ts:198-219`）对 `Math.cos` 走 `MemberExpression` 分支并绑定 `thisArg = Math` 后 `.apply`；对 `DEGREE` / `toRadians` 等 `Identifier` callee 走 `evalDataExpr(callee)` → `env.lookup`（`env.ts:96-103` 从 `scriptGlobals` 取 `SCRIPT_ANGLE_UNITS` 冻结函数对象，`this` 无关，见 `units.ts:560`）→ `fn.apply(undefined, args)`；
  - `toSyncFunction`（`closure.ts:96-119`）目前形参为 Identifier 时走 `env.vars.set` + `evalDataExpr(body, ...)`，阶段 1 零改动即可覆盖新白名单；
  - 非白名单调用（`f(p)`、`p.x.toFixed(1)`、`Math.random()`）在静态 `isExprWhitelistInner` 阶段已拒，根本进不到执行。

### 3.4 验收用例（`packages/core/test/cad-runtime/arrow-args.test.ts` 等）

**必做的既有测试修改（否则现有用例必红）：**

- 从 `arrow-args.test.ts:78-90` 的 `E_VALUE` 负例数组中**删除** `'const f = rows.map(p => Math.abs(p.x))'`（`:89`），把 `Math.abs(p.x)` 移到正向用例；该数组里保留 `p.x.toFixed(1)`、block body、`async`、可选链、spread、默认/rest 形参、解构（解构留到阶段 2 再删）。
- 更新文件头注释 `:9-16`：把「拒：……体内出现调用」「方法调用 / Math 等安全全局 → E_VALUE」改成「体内仅允许白名单同步纯调用（`Math.<pure>`、`DEGREE`/`RADIAN`/`toRadians`/`parseInt` 等），禁方法调用/任意函数调用/`Math.random`」。
- `metadata-collect-l1.test.ts`：已核实其中没有「箭头内带 `CallExpression` 应 `isExprWhitelist` 为 false」的断言（`:87` 是 `collectExprIdentifiers` 对非箭头 `Math.max` 的测试），现有断言全部保持。

**新增用例表（注意：含白名单校验的箭头体内不要用模板字符串，因为 `isExprWhitelist` 不含 `TemplateLiteral` 分支）：**

| 用例（建议同时测顶层 `rows.map` 与 op 实参内嵌 `rows.map` 两种位置） | 期望 | 后端 |
|---|---|---|
| `rows.map(p => Math.cos(p.a) * R)`（直接写在 op 实参里，如 `segments` 坐标表达式内） | `check` 通过、两后端 bbox 一致（含捕获外部 `R`） | vm + interp |
| `Math.sin` / `Math.sqrt` / `Math.abs` / `parseFloat("2.5")` / `DEGREE(30)` / `RADIAN(30)` / `toRadians(30)` / `Math.cos(Math.sin(x))`（嵌套白名单纯调用） | 通过、两后端数值一致 | vm + interp |
| `const v = [1, -2].map(x => Math.abs(x))` | 保持通过（防回归） | vm + interp |
| `p.x.toFixed(1)` | `E_VALUE` | 两后端同码（解析期 throw） |
| `rows.map(p => Math.random())`（写在 op 实参内与顶层 `rows.map` 各测一次） | `E_VALUE`（静态 `extractMetadata` 先于 `runDeterminismGate` 抛出） | 两后端同码 |
| `rows.map(p => cad.box(1, 1, 1))` / 第三方库回调 `fai.circle(...)` | `E_CONTROL_FLOW`（`assertNoBannedControlFlow` 全 AST 扫描先触发） | 两后端同码 |
| `const f = p => p.x; rows.map(p => f(p))` | `E_VALUE`（`f` 非白名单 callee） | 两后端同码 |
| `rows.map(p => p.tags.map(t => Math.cos(t)))`（op 实参箭头内嵌套数组 HOF） | 阶段 1 拒绝 `E_VALUE`（钉死边界） | 两后端同码 |
| 形参遮蔽：`rows.map(Math => Math.cos(1))`、`rows.map(parseInt => parseInt('1'))` | `E_VALUE`（白名单全局被形参遮蔽） | 两后端同码 |
| 顶层遮蔽：`const Math = { cos: (x) => x * 2 }` 后 `rows.map(p => Math.cos(p.x))`（写在会触发 `parseValueExpr` 的位置，如 `cad.box(rows.map(...)[0], 1, 1)`） | `E_VALUE`（两后端同码静态拒绝，杜绝 interp 拿到 `InterpClosure` 的差分） | 两后端同码 |
| 箭头体内 `p?.x`（可选链）、`{ ...p }`（spread） | `E_VALUE`（由 `isExprWhitelist` 结构分支拒） | 两后端同码 |

**端到端几何断言（真实 op 链路）：**

- 用极坐标点表 + `cad.pattern` sites 规则：
  ```js
  const R = 30 * MM
  const angles = [0, DEGREE(120), DEGREE(240)]
  const sites = angles.map(a => [Math.cos(a) * R, Math.sin(a) * R, 0])
  const tool = cad.box(4 * MM, 4 * MM, 4 * MM) // 按实际建模语句组织，保证 tool 在 sites 之后可用或先声明
  const part = cad.pattern(tool, { mode: 'sites', sites })
  ```
  （注意 `sites` 元素必须是三维 `[x, y, z]`，见 `pattern-object.ts:25, 167-171`；实例 k 平移到 `sites[k]` 绝对位置、不旋转。）
- 断言两后端 `failedAt` 均为空，`bboxSize(out)`（默认读 `'part'`，`cad.pattern` 终端产出名按实际变量名核对）宽/深增量等于 `2 * R * cos(60°) 跨度 + tool 尺寸`，两后端结果 `toBeCloseTo(..., 6)` 一致。

### 3.5 风险与缓解

- **风险（已闭环）**：`Math` / `parseInt` 等被形参或顶层变量遮蔽时，interp `ctx` 里可能是 `InterpClosure` 而非 JS 函数，导致执行分叉。
  **缓解**：`isGlobalRootUnshadowed` 强制拒绝（形参走 `bound`、顶层走 `symbols.paramNames`/`declared`），并用上面「形参遮蔽 / 顶层遮蔽」两条负例钉死。
- **风险**：`isExprWhitelist` 是 `env-agnostic.ts:96` 公开导出，外部单参调用无 `symbols` 时顶层遮蔽判据拿不到符号表。
  **缓解**：仅执行路径与 `check` 咽喉点 `parseValueExpr` 传 `ctx.symbols` 保证完整判据；公开 `isExprWhitelist` 保持结构+形参遮蔽判据即可，在 JSDoc 注明 `symbols` 缺省语义。外部若直接拿 `isExprWhitelist` 当唯一执行门禁用属于既有边界，本计划不扩大其公开语义承诺。

## 4. 阶段 2：放开简单解构形参

### 4.1 目标形态与边界

统一术语为「简单解构模式」：对象/数组模式允许嵌套，但**禁**默认值（`AssignmentPattern`）、rest（`RestElement`）、计算键（`[k]`）、方法/getter/setter；对象键限 `Identifier` 或 `Literal`。

```js
// 放行
const segs = pts.map(({ x, y }, i) => ({ kind: 'line', x1: x, y1: y, x2: pts[i + 1].x, y2: pts[i + 1].y }))
const pairs = items.map(([a, b]) => [b, a])
const renamed = items.map(({ x: a }) => a + 1) // 绑定的是 a，不是 x

// 仍拒绝：默认值、rest、计算属性
const bad1 = items.map(({ x = 0 }) => x)
const bad2 = items.map((...xs) => xs.length)
const bad3 = items.map(({ [k]: v }) => v)
```

### 4.2 改动清单（四层统一绑定名，已修正 `call`/`toSyncFunction` 职责边界）

1. **新建 `packages/core/src/lang/arrow-patterns.ts`**（叶子模块，`type ASTNode = any`）：
   - `export function isSimplePattern(node: ASTNode): boolean`：
     - `Identifier` → true；
     - `ObjectPattern` → `(node.properties ?? []).every(prop => prop?.type === 'Property' && !prop.computed && prop.kind === 'init' && prop.method !== true && (prop.key?.type === 'Identifier' || prop.key?.type === 'Literal') && isSimplePattern(prop.value))`；
     - `ArrayPattern` → `(node.elements ?? []).every(el => el === null || isSimplePattern(el))`（允许数组空洞 `[a, , b]`）；
     - 其余（`AssignmentPattern` / `RestElement` / null / 非模式节点）→ false。
   - `export function collectPatternBindings(node: ASTNode, out: Set<string>): void`：
     - `Identifier` → `out.add(String(node.name))`；
     - `ObjectPattern` → 对每个 `Property` 递归 `collectPatternBindings(prop.value, out)`（**严禁收 `prop.key`**：`{ x: a }` 绑定的是 `a`；`shorthand` `{ x }` 的 `prop.value` 本来就是 Identifier `x`）；非 `Property` 元素防御性跳过（静态 `isSimplePattern` 已保证全是 `Property`）；
     - `ArrayPattern` → 跳过 `null` 元素递归收集。
   - 说明：解构绑定名若为 `MM`/`DEGREE` 等保留单位名，`security-scanner.ts:417-450` 的 `collectPatternNames` 会经 S4 门禁报 `SEC_RESERVED_ASSIGN`，本模块无需重复实现。
2. **`metadata-extractor.ts`**：
   - `isExprWhitelistInner` 的 `ArrowFunctionExpression` 分支：形参检查改为 `(node.params as ASTNode[]).every(isSimplePattern)`，`paramBound` 用 `collectPatternBindings` 汇总（供 `containsDisallowedCall` 用）。`containsDisallowedCall` 里嵌套箭头的 `innerBound` 也改用 `collectPatternBindings` 收集（简单结构对非 Identifier 静默跳过即可，因为 `isExprWhitelistInner` 随后会校验其 `isSimplePattern`）。
   - `collectExprIdentifiers` 的 `ArrowFunctionExpression` 分支（`:646-656`）：`bound` 收集改为对每个参数调 `collectPatternBindings(p, bound)`。由于 `collectExprIdentifiers` 的 `Identifier` 分支最先判 `opts?.bound?.has(name)`（`:575`），解构名与顶层变量/参数同名时自动遮蔽、不进 `refs/params`。
   - `parseValueExpr` 箭头报错文案把 `identifier params only` 更新为 `identifier or simple destructuring params`（保留 `pure data arrow` 子串）。
3. **`direct-executor.ts` `transformArg` 的 `ArrowFunctionExpression` 分支（`:2534-2553`）**：
   - **先删除 `:2540-2542` 的 `if (names.some(n => n === '')) return this.hoistText(...)` 无 `skip` 兜底**；
   - 开头显式防御：`if (node.async || !(node.params as ASTNode[]).every(isSimplePattern)) throw new ParseError('unsupported arrow parameters in args', lineNo, 'E_VALUE')`（防 append/宽松路径绕过静态 `isExprWhitelist`）；
   - `paramsText = (node.params as ASTNode[]).map(p => code.slice(p.start, p.end)).join(', ')`（保留源解构形态 `{ x, y }` / `({ x: a })` 原样）；
   - `const boundNames = new Set<string>(); for (const p of node.params as ASTNode[]) collectPatternBindings(p, boundNames)`；
   - `bodyText = this.hoistText(code.slice(body.start, body.end), declared, boundNames)`；返回 `` `((${paramsText}) => (${bodyText}))` ``（块体分支保留原逻辑作为防御，静态面仍拒块体）。
4. **`interp/closure.ts`（只改 `toSyncFunction`，不动 `InterpClosure.call` 的形参约束）**：
   - 在 `closure.ts` 内新增私有助手 `bindSimpleArrowParam(env: InterpEnv, pattern: ASTNode, value: unknown): void`（不放 `arrow-patterns.ts`，因为它直接操作 `InterpEnv`，保持 `arrow-patterns.ts` 零依赖）：
     - 非 `isSimplePattern(pattern)` → `throw new Error('E_UNSUPPORTED_SYNTAX: unsupported arrow parameter pattern in data arrow')`；
     - `Identifier` → `env.vars.set(String(pattern.name), value)`；
     - `ObjectPattern` → **若 `value === null || value === undefined`，抛 `TypeError`**（与 JS 原生解构一致，不静默兜底 `{}`）；否则逐 `Property` 取 `key = prop.key.type === 'Identifier' ? String(prop.key.name) : String(prop.key.value)`，以 `(value as Record<string, unknown>)[key]` 递归调用自身（**缺键得到 `undefined` 不抛错**；若嵌套子模式拿到 `undefined` 会在下一层抛 `TypeError`，完全对齐 JS）；
     - `ArrayPattern` → **若 `value === null || value === undefined`，抛 `TypeError`**；否则按下标 `i` 以 `(value as unknown[])[i]` 对非 `null` 元素递归调用自身（短数组/空洞给 `undefined`，对齐 JS）。
   - `toSyncFunction`（`:96-119`）：
     - 把 `:102-107` 的形参检查改为 `(node.params ?? []).every(isSimplePattern)`（不满足抛 `E_UNSUPPORTED_SYNTAX: unsupported arrow parameter in data arrow`），文案注释同步更新；
     - 返回的同步函数内：保留现有 `new InterpEnv('function', state.host.ctx, state.host.namespaces, this.defEnv.kind === 'root' ? undefined : this.defEnv)`，把原 `params.forEach(...)` 替换为按索引调用 `bindSimpleArrowParam(env, patternNodes[i], args[i])`，保留 `node.id?.name` 自绑定（`:116`）与 `evalDataExpr(body, env, state)`。
   - **`InterpClosure.call`（`:52-60`）保持原样**：只收 `Identifier` 形参，非 Identifier 仍抛 `'E_UNSUPPORTED_SYNTAX: non-identifier function parameters are not supported'`。本机 `function` 形参面不扩大。
   - 同步更新 `closure.ts:89-90, 127-128` 注释里「体内不含任何调用」「纯标识符形参」的过时描述。
5. **测试**：`arrow-args.test.ts` 与 `metadata-collect-l1.test.ts`（`collectExprIdentifiers` 解构 `bound` 收集：`({x: a, y}) => a + y + R` 在 `x`/`a`/`y` 为形参时不进 `refs`，`R` 进 `refs`）。

### 4.3 验收用例

| 用例 | 期望 |
|---|---|
| `({ x, y }) => x + y`、`({ x: a, y: b }) => a + b`、`([a, b]) => b - a`、`({ p: { x } }) => x`（嵌套简单模式）、字符串字面量键 `({ 'x': a }) => a` | 在 op 实参里两后端通过、几何一致 |
| 解构名与脚本顶层变量同名（顶层 `const x = 999`，用 `({ x }) => x` 算坐标宽度） | 形参遮蔽生效，`bboxSize` 按解构值计算（防误提升 `__ctx.x`），且顶层 `x` 仍为 999 |
| 解构名与外部捕获变量并存（`({ x }) => x + R`） | 两后端结果一致；`collectExprIdentifiers` 的 `refs` 含 `R` 不含 `x`，无 `E_REFERENCE` |
| `{ x = 0 }`、`(...xs)`、`({ [k]: v })`、`({ x, ...rest })` | 静态拒绝 `E_VALUE`（`err.code === 'E_VALUE'`、message 含 `pure data arrow`） |
| 顶层 `function f({ x }) { return x }` | 静态提取拒绝：**`E_STATEMENT`**，message 含 `function params must be plain identifiers`（不是 `E_UNSUPPORTED_SYNTAX`） |
| **顺带修复的既有双后端分叉**：顶层 `const v = [{x:1,y:2},{x:3,y:4}].map(({x,y}, i) => x + y + i)[0]` | 此前实测 vm 通过、interp `failedAt.code === 'E_UNSUPPORTED_SYNTAX'`；改后两后端都通过且数值一致（`bbox` 断言值） |
| JS 解构边界 parity：缺键（`{}` 解构 `{x}` → `undefined`）、短数组（`[1]` 解构 `[a, b]` → `b === undefined`） | 两后端同值（如用 `b === undefined ? 1 : 0` 折成数值断言 bbox） |
| JS 解构异常路径：源元素为 `undefined`/`null` 时解构（如 `[undefined]` 上 `([a]) => ...`） | vm 与 interp 均在运行期失败（`out.failedAt` 非空，不对 message 文本做严格跨后端相等断言）；静态层不提前放行成「合法值」 |

### 4.4 风险与缓解

- **风险**：vm 发射真 JS 解构形参时遇 `undefined`/`null` 源按 JS 抛 TypeError；interp `bindSimpleArrowParam` 若静默兜底成 `{}`/`[]` 会与 vm 分叉（或短数组行为不同）。
- **缓解**：严格按 4.2 的「每层 `ObjectPattern`/`ArrayPattern` 先判 `null`/`undefined` 抛 `TypeError`、再按键/索引取值」实现，用 4.3 的缺键/短数组/`null`/`undefined` parity 用例钉死。
- **风险**：`collectExprIdentifiers` 的 `ObjectExpression` 分支（`:618-621`）只递归 `prop.value` 对表达式字面量是对的，但若误把同一套逻辑套到 `ObjectPattern` 上漏掉 `Property` 非标准结构——本方案单独实现 `collectPatternBindings` 并直测 `metadata-collect-l1.test.ts`，不与表达式属性遍历混用。

## 5. 阶段 3：受控块体箭头（评估 + 条件性实施）

### 5.1 评估结论与决策门槛

**结论：技术上可部分放开，但工作量与风险显著高于前两阶段，属于语法面扩展而非白名单修正。** 设计文档 `2026-12-15-script-facility-extension-plan.md §5.1` 写明「body 为首期为 expression（block body 第二阶段再说）」，属预留待做而非永久禁令。

关于初稿 Gate 3 担心的 `unitWraps` 机制，已核实源码（`runtime.ts` + `unit-wrap.ts` + `metadata-extractor.ts`），事实比初稿假设的更明确：

1. 流程是 `extractMetadata(code)` 先跑（拿到基于原 `code` 坐标的 `meta.unitWraps`），随后 `runtime.ts` 执行 `applyUnitWraps(code, meta.unitWraps)` 生成 `execCode` 交给 `de.execute(execCode)`——**执行器对改写后的 `execCode` 重新 parse**，所以执行器 AST 的 `start/end` 与 `execCode` 一致，不存在偏移错位；
2. `pushUnitWrap` 只从 `checkDim` / `parseValueExpr` 的参数槽路径触发，**不进入 `ArrowFunctionExpression` 体内部**；因此箭头体内（含块体语句里的数字字面量）天然不会被包 `* INCH` 或 `DEGREE(...)`；
3. 因此 Gate 3 的重点不是「发明新改写规则」，而是**用测试把这个既有事实钉死**（含 `cad.setUnits({ length: 'inch' })` 场景下块体内 `const q = 5` 不被二次换算），并确认 `expr-ref.text` 记录原文、`argSources` 区间与 UI 编辑展示可接受块体源码。

**实施前必须同时满足三个 gate；任一不满足则只交付评估报告：**

- **Gate 1**：阶段 1、2 已合入，`arrow-args.test.ts` 与受影响测试全绿，无新增未登记 `.skip`；
- **Gate 2**：已建立「块体箭头双后端 parity 测试矩阵」（见 5.4），并确认 vm 侧局部变量发射方案（`locals` 集合透传，见 5.3）不破坏现有 `expr-ref` 参数槽记录与普通表达式箭头；
- **Gate 3**：用测试钉死上述 `unitWraps` / `inferDim` 事实与量纲口径（块体内 `* MM`、`DEGREE(30)` 表达式按 JS 算术求值，角度槽外层 `checkDim` 对箭头返回值不深入），几何尺寸断言无静默差异。

### 5.2 受控块体语法定义（已修正 `var` 与表达式语句调用漏洞）

```text
arrow-body := Expression | ControlledBlock
ControlledBlock := '{' ControlledStmt* '}'
ControlledStmt := const|let Declaration   // 仅 const/let（禁 var），id 首期仅限 Identifier，init 必填且 ∈ isControlledExpr
               | 'return' Expression? ';' // 允许 return; / return expr
               | 'if' '(' Expression ')' ControlledBlock ('else' (ControlledBlock | ControlledIf))? // Expression 为条件表达式
               | ExpressionStatement      // 表达式 ∈ isControlledExpr
ControlledIf   := 'if' '(' Expression ')' ControlledBlock ('else' (ControlledBlock | ControlledIf))? // 支持 else if
isControlledExpr(e) := isExprWhitelist(e) 且 !containsDisallowedCall(e, 当前bound, symbols) 且 !containsArrow(e)
```

> 若希望块体内允许嵌套纯数据箭头值，可放宽 `!containsArrow(e)` 为「嵌套箭头也过 `isExprWhitelist`」；为收敛首期范围，建议 `VariableDeclaration` 的 `init` 与条件表达式允许 `isExprWhitelist`（它本身支持纯数据嵌套箭头），但禁止把 `function` 声明放进块体。`isExprWhitelist` 本就不含 `AssignmentExpression` / `UpdateExpression` / `AwaitExpression` / `NewExpression` / `SequenceExpression` / `SpreadElement`（均走 `default: return false`），叠加 `!containsDisallowedCall` 后同时堵住 `f()`、`arr.map()`、`Math.random()` 等一切非白名单调用。

禁止项：`var`、`for`/`while`/`switch`/`try`/`throw`/`break`/`continue`/`label`（已由 `BANNED_CONTROL_FLOW` 全 AST 拒绝）、`function`/`class` 声明、写外部变量（无赋值节点）、`await`、非白名单调用。块尾无 `return` 或执行到裸 `return;` 时返回 `undefined`。

### 5.3 改动清单（若三 gate 通过；含 vm `locals` 关键设计）

| 层 | 文件 | 改动 |
|---|---|---|
| 静态结构 | `metadata-extractor.ts` `isExprWhitelistInner` | 新增 `isControlledBlock(node, bound, symbols)` 语句白名单；`ArrowFunctionExpression` 分支在 `body.type === 'BlockStatement'` 时改判 `isControlledBlock`；保持 `async` 拒绝；非白名单语句/表达式抛错走 `E_VALUE`（`BANNED_CONTROL_FLOW` 命中的节点在 `assertNoBannedControlFlow` 阶段已先抛 `E_CONTROL_FLOW`） |
| 静态引用 | `metadata-extractor.ts` `collectExprIdentifiers` | 新增 `BlockStatement` / `VariableDeclaration` / `IfStatement` / `ReturnStatement` / `ExpressionStatement` 分支：进入 `BlockStatement` 拷贝当前 `bound` 为块局部集合；`VariableDeclaration` **先用当前 `bound` 收集 `init` 引用，再把声明名加入后续语句的 `bound`**（与 JS 词法声明顺序一致；`const q = q` 自引用在运行期 JS TDZ 抛 ReferenceError，测试不要求成功）；`IfStatement` 的 consequent/alternate 各自传 `bound` 拷贝；`ReturnStatement` 判 `node.argument` 非空再收集。形参 `bound` 在最外层并入。`refs` 只收自由变量 |
| 参数槽 | `metadata-extractor.ts` `parseValueExpr` / `recordArgSource` | `expr-ref` `text` 仍按 `sourceText.slice(node.start, node.end)` 原文记录（覆盖块体箭头）；`collectExprIdentifiers` 已给出正确 `refs`；`recordArgSource` 本身只记 `text` 与 `refs` 不抛错，无需改结构；错误文案更新为包含「expression or controlled block body」（保留 `pure data arrow` 子串） |
| vm 发射 | `direct-executor.ts` `transformArg` + 新增 `emitControlledBlock` / `emitControlledStmt` | **严禁直接复用现有 `transformArg` 而不传局部集合**：`transformArg` `Identifier` 分支（`:2457`）对不在 `declared`/`ctx`/安全全局的名字兜底返回 `` `__ctx.${node.name}` ``，且它**没有 `skip` 参数**。做法：给 `transformArg`（及内部 `emitCall` / `emitCallArgs` 等递归点）增加末尾可选参数 `locals?: ReadonlySet<string>`，`Identifier` 分支在 `declared` 判断**之前**先判 `if (locals?.has(node.name)) return node.name`；所有内部递归调用把 `locals` 透传下去（缺省 `undefined` 时行为与现状逐字节一致）。新增 `emitControlledBlock(blockNode, ...)` 维护词法 `locals`：进入块时 `new Set(locals)`，`const/let` 发射 `const q = <expr>;` 并在该语句之后把 `q` 加入当前块 `locals`（`init` 用加 `q` **之前**的 `locals` 发射）；`if/else` 各分支传 `new Set(blockLocals)`；`return` 判 `argument` 空则输出 `return;`；表达式语句输出 `<expr>;`。块体箭头整体返回 `((paramText) => {\n<stmts>\n})`（不再外包 `(...)`）。嵌套箭头把形参名并入 `locals` 后递归发射 |
| interp 同步求值 | `interp/closure.ts` `toSyncFunction` + 新增私有 `evalDataStmt` | `toSyncFunction` 去掉 `BlockStatement` 直接拒绝，改为按 `isControlledBlock` 校验兜底；块体返回的同步函数内捕获 `ReturnSignal`（`interp/signals.ts` 已有，`closure.ts:17` 已 import）返回 `e.value`，普通落尾返回 `undefined`。新增同步 `evalDataStmt(stmts, blockEnv, state)`：块级环境用子 `InterpEnv`（`new InterpEnv('function', ...)` 不便访问私有 `ctx/ns` 时，可在 `InterpEnv` 增加 `child()` 方法或用现有公开构造方式创建局部容器并挂到 `parent` 链——注意 `lookup` 顺序为 `this.vars → parent.vars → ctx → ns → globals`（`env.ts:83-105`），直接写子环境 `vars.set` 即可保证只写块局部、不污染顶层 `ctx`，同时对齐 vm `const/let` 块作用域）。`VariableDeclaration` 先 `evalDataExpr(init)` 再 `vars.set`（`let`/`const` 初期绑定同名不重复检测或显式拒重名，与静态层口径一致）；`if/else` 求值条件分支执行；`ReturnSignal` 向上抛由箭头同步闭包边界捕获；`evalDataExpr` 维持 `default` 拒绝 `AssignmentExpression`/`UpdateExpression`/`AwaitExpression`/`NewExpression` |
| 能力矩阵 | `syntax-capabilities.ts` | 增补受控块体正/负例，`arrow-value` 条目的 `construct`/`cases` 更新；同步跑消费它的 `packages/core/test/lang/check-run-differential.test.ts` |

### 5.4 双后端 parity 测试矩阵（Gate 2 交付物）

1. `const a = 10; rows.map(i => { const a = i * 2; return a + 1 })` —— 局部遮蔽顶层 `a`，两后端结果一致且顶层 `a` 未被污染（后续再用一次 `a` 断言 bbox）；
2. `rows.map(i => { if (i > 2) { return i * 2 } else if (i === 2) { return i + 10 } return i })` —— 分支、提前 `return` 与 `else if`；
3. `rows.map(i => { const q = Math.cos(i * DEGREE(30)) * R; return { x: q, y: 0 } })` —— 阶段 1 + 阶段 3 组合；
4. 块体箭头捕获外部 `R`，断言 `summary.refs` / `collectExprIdentifiers` 结果含 `R`、不含块内局部名 `q`；
5. 块体内写 `for` / `try` / `cad.box`（HOF 回调内）/ `Math.random` / `await` / `var q = 1` / `q = 2`（赋值） —— 静态 `check` 与两后端 `execute` 均拒绝，错误码与行号一致（`for`/`try` 为 `E_CONTROL_FLOW`；`Math.random`/`var`/赋值为 `E_VALUE`；注意 `cad.box` 在 HOF 回调内为 `E_CONTROL_FLOW`，非 HOF 的直接块体语句里出现 `cad.box` 若不是 HOF 回调参数则可能是 `E_VALUE` 或表达式语句被拒——测试按实际语法上下文钉死并核对 `assertNoBannedControlFlow` 与 `isControlledExpr` 的先后顺序）；
6. 块体箭头直接写在 `cad.profile({ contours: [{ segments: pts.map(...) }] })` 实参里，验证 bbox 两后端一致；
7. 块内局部声明不泄漏：`if (i > 0) { const t = 5 } return typeof t === 'undefined' ? 1 : 0` 或更直观的外层同名变量遮蔽测试（`let`/`const` 块作用域，内层 `const` 不影响外层同名值）；
8. `return;` 提前返回 `undefined` 与块尾自然结束返回 `undefined`：用条件判断折成数值（避免直接产生 NaN 坐标）断言两后端一致；
9. `setUnits({ length: 'inch' })` 场景下块体内裸数字不被 `unitWraps` 改写（Gate 3 用例）。

## 6. 测试与验证步骤（按仓库铁律执行）

1. **先跑自写测试**（cwd = `packages/core`）：
   - `npx vitest run test/cad-runtime/arrow-args.test.ts`
   - `npx vitest run test/lang/metadata-collect-l1.test.ts`
   - 改动 `syntax-capabilities.ts` 时加跑：`npx vitest run test/lang/check-run-differential.test.ts`
2. **再跑可能受影响的测试**：
   - 相关后端差分测试：`packages/core/test/cad-runtime/` 下 `exec-backend-diff*.test.ts` 与涉及 `pattern` / `profile` / `segments` 的测试（确认无快照依赖旧报错文案）；
   - `packages/tests` 中含 `arrow` / `map` / `pattern` / `conformance` 的用例。若新增或修改 conformance 用例（建议补一条 op 实参内 `Math.cos` 箭头正向 case 与一条解构箭头正向 case，目录 `packages/tests/conformance/cases/syntax/`），需运行 `node packages/tests/conformance/run-core.mjs` 重新生成机器可读报告 `packages/tests/conformance/reports/core.json` 并跑对应 conformance 测试确认一致。
3. **静态与分层门禁（全部通过后才准跑 CI）**：
   - `npm run lint`（含 `check-lib-layering.mjs` 与 eslint；不要引入未声明依赖）；
   - `npm run typecheck`、`node scripts/gen-type-tests.mjs --check`、`node scripts/check-ghost-deps.mjs`、`npx madge --circular packages/*/src`、`node scripts/check-lockstep.mjs`；
   - `npm run doc-sync`（见 §7）；
   - 本计划公开 TS 签名零变更（按 §2 第 2 条的薄包装做法），`test-d` 与 `api-coverage-baseline.json` 应无需修改；若实施时确需改公开签名，先同步 `packages/core/test-d/*.test-d.ts` 正反例再继续。
4. **全部通过后才跑一次 CI**：`node scripts/ci.mjs --profile=pr-fast`（或先 `--profile=static` 集中收集静态问题）。**严禁用 CI 找 bug**；记下失败项后只重跑失败项，不重复跑整轮 CI。
5. **测试卫生**：全部 vitest 配置 `allowOnly: false`；不得新增未登记 `scripts/skipped-tests-baseline.json` 的 `.skip`；关键验证必须落成 `*.test.ts`，禁止一次性脚本替代。本计划不涉及版本号，严禁手改 `version` / `@faicad/*` range。

## 7. 文档同步清单（随各阶段一并提交）

- `docs/language-design.md` / `docs/language-design.zh.md`：
  - §2.1（约 `:64` 附近，callback 限制描述「limited to expression-bodied pure data or synchronous pure functions」）按实际放开后的判据改写（纯数据箭头可含白名单同步纯调用与简单解构形参）；
  - §2.4（约 `:116`「Explicit red lines remain: ... arrow functions ... are rejected at parse time」表述早已过时）改为准确契约：箭头可作为 `expr-ref` 出现在参数值中，但受纯数据箭头规则约束（表达式体/受控块体按阶段 3 结果、`!async`、简单形参、白名单调用），违约报 `E_VALUE`，HOF 回调调已注册命名空间报 `E_CONTROL_FLOW`。
- `docs/api-contract.md` / `docs/api-contract.zh.md` §5（`:169-171` 附近）：写明 op 实参箭头契约与错误码分工（`E_VALUE` vs `E_CONTROL_FLOW` 的优先级；块体箭头按阶段 3 裁决结果）。§5 里其它历史表述（如 VM dynamic import 描述）不在本计划范围，不强行扩改。
- `docs/ops-api-inventory.md` / `docs/ops-api-inventory.zh.md`：同步 `profile` / `pattern` 段数组生成能力说明，澄清 `cad.pattern` 不接收逐项回调、`sites` 点表（`[x,y,z]`）可由 `.map` 生成，回调内可写 `Math.cos` 等纯调用、但禁止 `cad.*` 与块体箭头（按阶段 3 结果更新）。注意 `doc-sync` 首步会跑 `npm run check-ops-api-inventory`，改完立即跑该命令核对。
- `docs/plans/2026-12-24-faijs-api-usability-improvement-plan.md` §5.4（`:353-390` M5 现状条目与 `:390` 第 5 条「禁止块体箭头」表述）：按阶段 1/2/3 落地后的真实规则与报错文案更新（本次报错文案已改准，原投诉的「统一文案误导」理由也要同步说明）。
- `packages/core/src/lang/syntax-capabilities.ts`（`arrow-value`、`map` 条目及注释）与源码内 JSDoc/行内注释（`metadata-extractor.ts:501-505` 箭头注释、`:457,553` 过时 `expr-validate/source-edit` 引用、`interp/closure.ts:89-90,127-128` 注释）同步改写。
- **翻译配对 `.i18n.yaml` 门禁**：`language-design` / `api-contract` / `ops-api-inventory` 三对中英档都有同名 `.i18n.yaml` sidecar，`verify-translation-pairing` 会校验 git blob hash。中英内容同步改完并 `git add` 后，按 `docs/i18n/README.md` 契约对本次改动对执行：
  `npx tsx scripts/verify-translation-pairing.ts --write docs/language-design.md docs/language-design.zh.md docs/api-contract.md docs/api-contract.zh.md docs/ops-api-inventory.md docs/ops-api-inventory.zh.md`
  随后运行 `npm run doc-sync`（含 `check-ops-api-inventory`、`verify-md-links`、`verify-md-wrap`、`verify-translation-pairing` 等）确认全绿。`docs/plans/` 下的计划文档豁免换行检查，但本文件保持纯反引号路径锚点（不写易失效的相对 Markdown 链接）。

## 8. 风险总表与裁决点

| 风险 | 阶段 | 等级 | 缓解 |
|---|---|---|---|
| 谓词逻辑写反导致纯数据箭头被误拒/非白名单调用被误放（初稿 `!isPureSyncCallFree` 问题） | 1 | 已消除 | 改为否定式 `containsDisallowedCall` + `isExprWhitelistInner` 串联，配无调用纯箭头与 `f(p)` 双向回归用例 |
| `Math`/`parseInt` 被局部遮蔽导致 interp 拿到 `InterpClosure` 调不动（`closure.ts:216` TypeError） | 1 | 已消除 | `isGlobalRootUnshadowed` 静态拒绝被形参/顶层声明遮蔽的全局 callee + 两条遮蔽负例 |
| `DEGREE`/`RADIAN` 漏进白名单导致用例失败、或 `toDegrees` 误放导致度数当弧度用 | 1 | 已消除 | 白名单明确含 `DEGREE`/`RADIAN`/`toRadians`、不含 `toDegrees`；角度换算结果进角度槽的几何断言 |
| `arrow-args.test.ts:89` 旧负例未删、报错文案未更新导致既有测试红或用户误导 | 1/2 | 高（易漏） | §3.2 / §3.4 已列强制修改点；保留 `pure data arrow` 子串；外层 `CallExpression`/`MemberExpression` 含箭头时统一走箭头说明文案 |
| 解构绑定名漏进 `bound`/`skip`，或误收 `Property.key`（别名 `{x:a}`）/ 漏删 `:2540` 无 skip 兜底 | 2 | 高 | `collectPatternBindings` 放叶子模块单一实现，三处复用；强制删除 `transformArg` 旧 fallback；同名遮蔽 `bbox` 断言 + `metadata-collect-l1` 直呼断言 |
| `InterpClosure.call` 与 `toSyncFunction` 误共用解构绑定导致本机函数形参约束被放宽 | 2 | 已消除 | 绑定原语只在 `toSyncFunction` 使用；`call` 保留 Identifier 检查；顶层 `function f({x})` 钉死静态 `E_STATEMENT` |
| interp 解构与 JS 原生语义在 `null`/`undefined`/缺键/短数组上分叉 | 2 | 中 | `bindSimpleArrowParam` 每层判 `null`/`undefined` 抛 `TypeError`、缺键/短数组给 `undefined`；补 parity 与异常路径用例 |
| vm 块体 `transformArg` 把局部名兜底成 `__ctx.q`、或 `ExpressionStatement` 放进非白名单 `f()` 调用 | 3 | 高 | `transformArg` 显式 `locals` 词法参数优先裸名返回 + 块级 `locals` 拷贝；`isControlledExpr` 叠加 `!containsDisallowedCall`；Gate 2 parity 矩阵 |
| interp 块体同步语句解释器作用域/`return` 信号与 vm 不一致 | 3 | 中 | 块级子环境只写 `vars`、`ReturnSignal` 仅在箭头同步闭包边界捕获（不外泄到原生 `.map`）；Gate 2 矩阵钉死遮蔽/不泄漏/提前 return |
| 块体内量纲与 `setUnits` 的 `unitWraps` 预期偏差 | 3 | 中 | 已查明箭头体不被 `checkDim`/`pushUnitWrap` 深入；Gate 3 用测试钉死事实 + 几何尺寸断言 |

**裁决点：**

- **D1（阶段 1 完成后）**：安全同步调用白名单是否扩展到 `p.x.toFixed(1)` 这类原生方法调用，或是否重新考虑 `toDegrees` / 嵌套数组 HOF？扩展需单独复核确定性、`this` 绑定、interp 原生方法与 vm `hoistText` 文本发射的 parity，不在阶段 1 顺手做。
- **D2（阶段 2 完成后）**：是否把简单解构形参同步放开到顶层 `function` 声明？本计划**不放开**（保持静态 `E_STATEMENT` 与 `InterpClosure.call` 的 Identifier 约束一致）。未来若要放开，需同时改静态预扫描、`direct-executor` `fnParams` ABI 与 `InterpClosure.call` 三处并做参数位置/按名解包差分，不属本计划。
- **D3（阶段 3 开工前）**：按三个 gate 的核验结果裁决「实施受控块体」或「仅保留评估报告」；若实施，需同步复审 2026-12-11 控制流收窄裁决是否被实质弱化（受控 `if/else` 属已允许集合内的语法位置扩展，但块体语句形态放宽需在 PR 中显式说明）。

## 9. 源码锚点

> 行号为 2026-12-25 修订时工作区实测行号，实施时以符号名 + 附近上下文为准。

- `packages/core/src/lang/metadata-extractor.ts`：
  - `type ASTNode = any`（`:183`）；
  - `isExprWhitelist`（`:465-516`，箭头分支 `:500-512`；通用 `CallExpression` 分支 `:495-499` 放行非 optional 调用；无 `TemplateLiteral`/`ChainExpression` case）；
  - 私有 `containsNamespaceCall`（`:518-541`，唯一调用点 `:510`，替换后删除）；
  - `collectExprIdentifiers`（`:563-660`：`bound` 优先 `:575`、单位常量进 `refs` `:583-586`、`isSafeGlobalIdent` 不进 `refs` `:587-593`、`CallExpression` `:640-645`、`ArrowFunctionExpression` `:646-656`）；
  - `parseValueExpr`（`:1590` 起：折叠+`isExprWhitelist` `:1616`、`CallExpression` 分支 `:1687-1723` 含 `<ns>.<fn>` `call-ref` 参数递归 `:1697-1701`、非 ns 白名单判断 `:1708` 与兜底 `:1720`、`MemberExpression` `:1725-1738` 与兜底 `:1731`、`ArrowFunctionExpression` 分支 `:1743-1764` 及报错 `:1748-1753`）；
  - `recordArgSource`（只记录 `text/refs` 与调 `collectExprIdentifiers({lenient:true})`，本身不抛白名单错误）；`parsePositionalArgs` 调 `parseValueExpr`（`:1884`）；`parseObjectValue` 调 `parseValueExpr`（`:1826`）；
  - `export default async (cad) => {...}` 容器校验与 FunctionDeclaration 形参预扫描（`:2614-2654`：非 Identifier 抛 `'function params must be plain identifiers'`，`E_STATEMENT`）；
  - 顶层 const 分类（`:2824-2875`：`:2826` `isOpCallCallee` → `classifyOpCall`；`:2839` `recordArgSource`；`:2870-2875` computed 参数兜底不抛错）；`classifyOpCall`（`:3193` 起，调 `checkOpCallDims` 与 `parsePositionalArgs`）；
  - `BANNED_CONTROL_FLOW`（`:3030-3051`）与 `assertNoBannedControlFlow`（`:3086-3144`：`HOF_WITH_CALLBACK` + 箭头/函数实参 + `callsRegisteredNamespace` → `E_CONTROL_FLOW`，全 AST 遍历先于 `parseValueExpr`）；
  - `isOpCallCallee`（`:3174-3190`：MemberExpression 的 object 为 Identifier 且在 `nsBindings`/`defaultNs`/`declared` 中，或 `looseVars`）。
- `packages/core/src/cad-runtime/runtime.ts` 与 `packages/core/src/lang/unit-wrap.ts`：先 `extractMetadata(code)`、后 `runDeterminismGate`；随后 `const execCode = applyUnitWraps(code, meta.unitWraps)` 再 `de.execute(execCode)`（两后端吃改写后文本并重新解析）；`applyUnitWraps` 把区间包成 `(src) * UNIT` 或 `DEGREE(src)`/`RADIAN(src)`。
- `packages/core/src/units.ts` 与 `security-scanner.ts`：
  - `units.ts`：`makeAngleUnit`（`:559-563`，`fn` 为纯闭包函数 + `valueOf`，`Object.freeze`）与 `SCRIPT_ANGLE_UNITS`/`SCRIPT_UNIT_GLOBALS`（`:566-578`）、`SCRIPT_UNIT_NAMES`（`:369`）；
  - `security-scanner.ts`：`S4_SAFE_GLOBALS`（`:159-176`，含 `Math`、`parseInt`、`toDegrees`、`toRadians`、`DEGREE` 等）与 `isSafeGlobalIdent`（`:197-199`）；`RESERVED_UNIT_NAMES`（`:208-212`，含 `DEGREE`/`RADIAN`，不含 `Math`）；`collectPatternNames`（`:417-450`，参数/解构模式也查 `SEC_RESERVED_ASSIGN`）。
- `packages/core/src/cad-runtime/direct-executor.ts`：
  - 自有 `this.containsNamespaceCall`（`:2271-2291`，判注册命名空间，保留）；
  - `emitCall`（`:2294-2355`：`:2299-2311` Identifier receiver 成员调用分派，`declared` 成员对象发射 `await __ctx.<obj>.<m>(...)`；`:2324-2338` 非 Identifier receiver 或回调 HOF 检查；`:2349` 非裸名 receiver 返回 `await (${recv}).${method}(${args})`）；`emitCallArgs`（`:2392-2399`）；
  - `transformArg`（`:2439-2557`：`Identifier` `:2444-2457` 先查 `declared` 再 `ctx`/ns/`isSafeGlobalIdent`、**最后兜底 `:2457` `return __ctx.${node.name}`**；`ArrowFunctionExpression` `:2534-2553` 含 `:2540-2542` 无 `skip` 的 `hoistText` 兜底分支）；
  - `hoistText`（`:2569-2603`：`declared` + `Object.keys(ctx)` 词边界替换、`skip` 排除、`namespaces` 绑定提升为 `await __ns.<ns>.<fn>(` 或 `__ns.<ns>.`）。
- `packages/core/src/cad-runtime/interp/`：
  - `closure.ts`：`InterpClosure.call`（`:38-81`，`:52-60` 非 Identifier 形参抛 message 前缀 `E_UNSUPPORTED_SYNTAX` 的 `Error`）、`toSyncFunction`（`:96-119`）、`evalDataExpr`（`:135-238`：`CallExpression` `:198-219` 支持 `MemberExpression` 绑定 `thisArg`、`:216` 对非 function（如 `InterpClosure`）抛 TypeError、`CallExpression` 实参按数组 map 不支持 spread）；
  - `env.ts`：`InterpEnv` 构造 `(kind, ctx, ns, parent)`（`:59-65`）、`lookup` 顺序 `vars → parent.vars → ctx → ns → S4_SAFE_GLOBALS/scriptGlobals/globalThis`（`:83-105`）；
  - `eval-expr.ts`（`:226-253`：`InterpClosure` 直接调用走 `fn.call` async；原生函数参数里的 `InterpClosure` 在 `:249-252` 统一转 `toSyncFunction` 后 `.apply`）。
- 能力矩阵与测试：
  - `packages/core/src/lang/syntax-capabilities.ts`（`HOF_WITH_CALLBACK`、`:193-265` `arrow-value`/`map`/`hof-namespace-callback`）与 `packages/core/test/lang/check-run-differential.test.ts`（以 `SYNTAX_CASES` 为单一事实源跑 check/run 差分）；
  - `packages/core/test/cad-runtime/arrow-args.test.ts`（`:9-16` 头注释、`:78-105` `E_VALUE` 数组含 `:89` `Math.abs` 与 `:102` `/pure data arrow/`、`:107-126` `E_CONTROL_FLOW`、`:169-184` op 内嵌 `.map` 正例）；
  - `packages/core/test/lang/metadata-collect-l1.test.ts`（`isExprWhitelist` 直呼与 `collectExprIdentifiers` `Math.max` `:87`）；
  - `packages/tests/conformance/cases/syntax/pos-data-arrow-in-args.{json,faijs}` 与报告生成脚本 `packages/tests/conformance/run-core.mjs`（输出 `packages/tests/conformance/reports/core.json`）。
