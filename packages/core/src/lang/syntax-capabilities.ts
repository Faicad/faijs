/**
 * 统一语法能力矩阵（Syntax Contract Matrix，P1-3 单一事实源）。
 *
 * `check()` 预扫描器、`direct-executor` 执行面与差分矩阵测试都以此文件为准：
 * - `staticCheck` / `exec` 声明该构造在静态检查与执行期的支持状态；
 * - `errorCode` 声明拒绝时的稳定错误码（静态与执行必须一致）；
 * - `cases` 给出可执行语料：合法正例、非法负例（含精确行号）与边界误用例。
 *
 * 不变式（由 `test/lang/check-run-differential.test.ts` 钉死）：
 * 1. `positive`：check.ok === true 且 execute 无 failedAt；
 * 2. `negative`：check.errors[0].code === errorCode 且 line === errorLine，
 *    同时 execute 也以同码失败（静态承诺 = 执行事实）；
 * 3. `boundary` 无 errorCode 时：check.ok 与 execute 成功与否一致（不静默分叉）。
 *
 * 零依赖叶模块：禁止从此文件 import 任何运行时模块，以免引入 value-import 环。
 */

/** 某个构造在静态 / 执行面的支持状态。 */
export type CapabilityStatus = 'supported' | 'rejected'

/** 矩阵用例类别。 */
export type SyntaxCaseKind = 'positive' | 'negative' | 'boundary'

/** 一条可执行语料及其期望。 */
export interface SyntaxCase {
  /** 用例名（测试报告标识）。 */
  readonly name: string
  /** .faijs 脚本文本。 */
  readonly code: string
  /** 用例类别。 */
  readonly kind: SyntaxCaseKind
  /** 期望拒绝码；`negative` 必填，带静态拒绝的 `boundary` 可选。 */
  readonly errorCode?: string
  /** 第一条静态错误的期望行号（1-based）。 */
  readonly errorLine?: number
  /** 行为说明（不作为断言）。 */
  readonly note?: string
}

/** 一种 JS 子集构造的静态/执行能力声明。 */
export interface SyntaxCapability {
  /** 稳定标识。 */
  readonly id: string
  /** 构造名（面向人阅读）。 */
  readonly construct: string
  /** 静态检查支持状态。 */
  readonly staticCheck: CapabilityStatus
  /** 执行期支持状态。 */
  readonly exec: CapabilityStatus
  /** 拒绝时的稳定错误码。 */
  readonly errorCode?: string
  /** 可执行语料。 */
  readonly cases: readonly SyntaxCase[]
}

/**
 * 带回调的数组高阶方法白名单。
 *
 * 与 `direct-executor.ts` 的 vm 变换判据共用此常量：这些方法的回调若调用
 * 已装配命名空间（`cad.*` / 第三方库），会因 `await __ns.*` 无法进入非 async
 * 原生回调而构成隐式控制流，静态与执行两面统一以 `E_CONTROL_FLOW` 拒绝。
 */
export const HOF_WITH_CALLBACK: readonly string[] = [
  'forEach',
  'map',
  'filter',
  'reduce',
  'flatMap',
  'some',
  'every',
  'find',
  'findIndex',
]

/** 全部构造的能力矩阵。 */
export const SYNTAX_CAPABILITIES: readonly SyntaxCapability[] = [
  {
    id: 'const-declaration',
    construct: 'const 声明',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [{ name: 'const 字面量', code: 'const a = 1', kind: 'positive' }],
  },
  {
    id: 'let-reassignment',
    construct: 'let 重赋值',
    staticCheck: 'rejected',
    exec: 'rejected',
    errorCode: 'E_STATEMENT',
    cases: [
      {
        name: 'let 变量重赋值',
        code: 'const a = 1\nlet b = 2\nb = 3',
        kind: 'negative',
        errorCode: 'E_STATEMENT',
        errorLine: 3,
        note: '重赋值只允许 cad.op() 调用形式',
      },
    ],
  },
  {
    id: 'alias-assignment',
    construct: '别名赋值（const 引用既有标识符）',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [{ name: 'const b = a', code: 'const a = 2\nconst b = a', kind: 'positive' }],
  },
  {
    id: 'destructure',
    construct: '解构（仅 <ns>.<op>(...) 调用；标识符解构拒绝）',
    staticCheck: 'supported',
    exec: 'supported',
    errorCode: 'E_STATEMENT',
    cases: [
      { name: 'cad 调用解构', code: 'const { solid } = cad.box(10, 10, 10)', kind: 'positive' },
      {
        name: '标识符解构',
        code: 'const o = { x: 1, y: 2 }\nconst { x, y } = o',
        kind: 'negative',
        errorCode: 'E_STATEMENT',
        errorLine: 2,
      },
      {
        name: '解构对象缺字段',
        code: 'const o = { a: 1 }\nconst { a, b } = o',
        kind: 'boundary',
        errorCode: 'E_STATEMENT',
        errorLine: 2,
        note: '静态期按标识符解构统一拒绝，不会静默产出 undefined',
      },
    ],
  },
  {
    id: 'object-spread',
    construct: '对象展开',
    staticCheck: 'rejected',
    exec: 'rejected',
    errorCode: 'E_VALUE',
    cases: [
      {
        name: '对象字面量展开',
        code: 'const base = { x: 1 }\nconst c = { ...base, y: 2 }',
        kind: 'negative',
        errorCode: 'E_VALUE',
        errorLine: 2,
      },
    ],
  },
  {
    id: 'array-spread',
    construct: '数组展开',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [
      { name: '数组字面量展开', code: 'const base = [1, 2]\nconst c = [...base, 3]', kind: 'positive' },
      { name: '空数组展开', code: 'const a = []\nconst b = [...a, 1]', kind: 'boundary' },
    ],
  },
  {
    id: 'ternary',
    construct: '三元表达式',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [{ name: '条件取值', code: 'const v = 1 > 0 ? 10 : 20', kind: 'positive' }],
  },
  {
    id: 'if-else',
    construct: 'if / else 块',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [
      {
        name: '顶层 if / else',
        code: 'let r = 0\nif (1 > 0) { r = 1 } else { r = 2 }',
        kind: 'positive',
      },
    ],
  },
  {
    id: 'function-declaration',
    construct: '函数声明',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [
      {
        name: '声明并调用本机函数',
        code: 'function f(x) { return x + 1 }\nconst v = f(1)',
        kind: 'positive',
      },
    ],
  },
  {
    id: 'arrow-value',
    construct: '纯数据箭头作值（表达式体 / 受控块体、简单解构形参、白名单同步纯调用）',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [
      {
        name: '纯数据箭头',
        code: 'const f = (x) => x + 1\nconst v = f(2)',
        kind: 'positive',
      },
      {
        name: '白名单同步纯调用',
        code: 'const a = [0, DEGREE(60)].map(x => Math.cos(x) * 10)',
        kind: 'positive',
      },
      {
        name: '简单解构形参',
        code: 'const a = [{ x: 1, y: 2 }].map(({ x, y }) => x + y)',
        kind: 'positive',
      },
      {
        name: '受控块体箭头',
        code: 'const a = [1, 2, 3].map(i => { const q = i * 2; if (q > 3) { return q } return q + 1 })',
        kind: 'positive',
      },
    ],
  },
  {
    id: 'array-literal',
    construct: '数组字面量',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [{ name: '字面量数组', code: 'const v = [1, 2, 3]', kind: 'positive' }],
  },
  {
    id: 'map',
    construct: 'map 箭头（comprehension 安全子集）',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [
      { name: '纯映射', code: 'const v = [1, 2, 3].map((x) => x + 1)', kind: 'positive' },
      { name: '空数组映射', code: 'const v = [].map((x) => x + 1)', kind: 'boundary' },
      { name: '同步纯函数回调', code: 'const v = [1, -2].map((x) => Math.abs(x))', kind: 'positive' },
      { name: '解构形参回调', code: 'const v = [{ x: 1 }, { x: 3 }].map(({ x }) => x * 2)', kind: 'positive' },
    ],
  },
  {
    id: 'filter',
    construct: 'filter 箭头',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [{ name: '纯过滤', code: 'const v = [1, 2, 3].filter((x) => x > 1)', kind: 'positive' }],
  },
  {
    id: 'flatMap',
    construct: 'flatMap 箭头',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [{ name: '纯展平', code: 'const v = [[1, 2], [3]].flatMap((xs) => xs)', kind: 'positive' }],
  },
  {
    id: 'hof-namespace-callback',
    construct: '数组高阶方法回调内调用命名空间 op（隐式控制流）',
    staticCheck: 'rejected',
    exec: 'rejected',
    errorCode: 'E_CONTROL_FLOW',
    cases: [
      {
        name: 'map 回调调用 cad.box',
        code: 'const v = [1, 2].map((i) => cad.box(i, i, i))',
        kind: 'negative',
        errorCode: 'E_CONTROL_FLOW',
        errorLine: 1,
      },
      {
        name: 'filter 回调调用 cad.*',
        code: 'const v = [1, 2].filter((i) => cad.isValid(i))',
        kind: 'negative',
        errorCode: 'E_CONTROL_FLOW',
        errorLine: 1,
      },
      {
        name: 'flatMap 嵌套回调调用 cad.*',
        code: 'const v = [[1, 2]].flatMap((xs) => xs.map((i) => cad.box(i, i, i)))',
        kind: 'negative',
        errorCode: 'E_CONTROL_FLOW',
        errorLine: 1,
      },
    ],
  },
  {
    id: 'optional-chain',
    construct: '可选链',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [
      { name: '成员可选链', code: 'const o = { x: 1 }\nconst v = o?.x', kind: 'positive' },
      { name: '缺失成员可选链', code: 'const o = { x: 1 }\nconst v = o?.missing?.a', kind: 'boundary' },
    ],
  },
  {
    id: 'template-literal',
    construct: '模板字符串',
    staticCheck: 'supported',
    exec: 'supported',
    cases: [{ name: '插值模板', code: 'const a = 1\nconst s = `v=${a}`', kind: 'positive' }],
  },
  {
    id: 'module-import',
    construct: '模块 import（顶层 namespace import；动态 import 拒绝）',
    staticCheck: 'supported',
    exec: 'supported',
    errorCode: 'E_IMPORT',
    cases: [
      {
        name: '顶层 namespace import',
        code: "import * as cad from 'cad'\nconst b = cad.box(1, 1, 1)",
        kind: 'positive',
      },
      {
        name: '动态 import()',
        code: "const p = import('cad')",
        kind: 'negative',
        errorCode: 'E_IMPORT',
        errorLine: 1,
      },
    ],
  },
  {
    id: 'for-loop',
    construct: '循环族（for / while / do-while / for-in / for-of）',
    staticCheck: 'rejected',
    exec: 'rejected',
    errorCode: 'E_CONTROL_FLOW',
    cases: [
      {
        name: 'for 循环',
        code: 'for (let i = 0; i < 3; i++) { const x = i }',
        kind: 'negative',
        errorCode: 'E_CONTROL_FLOW',
        errorLine: 1,
      },
    ],
  },
]

/** 扁平化的全部矩阵用例（附上所属能力 id，供差分测试逐条生成）。 */
export const SYNTAX_CASES: ReadonlyArray<SyntaxCase & { readonly capabilityId: string }> =
  SYNTAX_CAPABILITIES.flatMap((cap) => cap.cases.map((c) => ({ capabilityId: cap.id, ...c })))

/**
 * 矩阵自身的一致性自检（供测试与 `--self-test` 使用）。
 * @throws 当矩阵存在重复 id、拒绝构造缺错误码或负例缺期望码/行号时抛出。
 */
export function assertSyntaxCapabilityMatrix(): void {
  const ids = new Set<string>()
  for (const cap of SYNTAX_CAPABILITIES) {
    if (ids.has(cap.id)) throw new Error(`E_SYNTAX_MATRIX: duplicate capability id ${cap.id}`)
    ids.add(cap.id)
    if (cap.staticCheck === 'rejected' && !cap.errorCode) {
      throw new Error(`E_SYNTAX_MATRIX: rejected capability ${cap.id} missing errorCode`)
    }
    if (cap.cases.length === 0) throw new Error(`E_SYNTAX_MATRIX: capability ${cap.id} has no cases`)
    for (const c of cap.cases) {
      if (c.kind === 'negative' && (!c.errorCode || c.errorLine === undefined)) {
        throw new Error(`E_SYNTAX_MATRIX: negative case ${cap.id}/${c.name} missing errorCode or errorLine`)
      }
    }
  }
}
