/**
 * arrow-pure-calls — 纯数据箭头体内允许的白名单同步纯调用（零依赖叶子模块）。
 *
 * 静态白名单（metadata-extractor）与 vm 文本发射（direct-executor）共用同一份名单，
 * 避免静态放行 `DEGREE(30)` 之类调用而 vm 错误发射成 `await DEGREE(30)`
 * （非 async 箭头内即 SyntaxError）。
 */

type ASTNode = any

/** 箭头体内可调用的裸名同步纯全局函数。DEGREE/RADIAN/长度构造器是 units.ts 可调用单位对象。 */
export const PURE_SYNC_GLOBAL_FNS: ReadonlySet<string> = new Set([
  'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'toRadians', // 度 → 弧度（角度基准弧度，语义安全）
  'DEGREE', 'RADIAN',
  // 2026-12-30: 长度单位调用语法 MM(x)/CM(x)/METER(x)/MICRON(x)/INCH(x)/FOOT(x)/YARD(x)。
  'MM', 'CM', 'METER', 'MICRON', 'INCH', 'FOOT', 'YARD',
  // 有意不含 toDegrees：返回「度数值」，静态 inferDim 用哨兵防它入角度槽。
])

/** Math 上的纯同步方法；random 破坏确定性（R13）明确排除。 */
export const PURE_MATH_METHODS: ReadonlySet<string> = new Set(
  Object.getOwnPropertyNames(Math).filter(
    (k) => k !== 'random' && typeof Reflect.get(Math, k) === 'function',
  ),
)

/**
 * callee 若是白名单纯函数形态，返回其依赖的根全局名（'Math' 或全局函数名）；否则返回 null。
 * @param callee 调用表达式的 callee AST 节点。
 * @returns 依赖的根全局名；不属于白名单纯调用时返回 null。
 */
export function pureCallGlobalRoot(callee: ASTNode): string | null {
  if (
    callee?.type === 'MemberExpression' && !callee.optional && !callee.computed &&
    callee.object?.type === 'Identifier' && callee.object.name === 'Math' &&
    callee.property?.type === 'Identifier' && PURE_MATH_METHODS.has(callee.property.name)
  ) {
    return 'Math'
  }
  if (callee?.type === 'Identifier' && PURE_SYNC_GLOBAL_FNS.has(callee.name)) {
    return callee.name
  }
  return null
}
