/**
 * finite-guard — 闸二：内核边界的 non-finite 守门（方案 2026-12-14-common-sense-gaps §5.3）。
 *
 * 为什么要有这一道：`NaN` / `Infinity` 喂进 OCCT **不会报错**，它会在布尔/变换内部
 * 进入不可终止的状态，把整个进程挂死——用户看到的是"机器卡了"，不是"参数写错了"。
 * 实测 `cad.rotate(p, { axis, angle })` 45 秒无输出。所以收益不是"更准"，是**报错**。
 *
 * 判别策略（不靠每个 op 声明参数类型，避免遗漏）：
 * 递归扫一遍调用实参，只走**数组与 plain object**；几何（Shape / MeshData / 内核句柄）
 * 与 typed array 整块跳过——几何内部的浮点由内核自己管，扫它既慢又会误报。
 *
 * 放在 `defineOp` 的统一入口（compatOp 也经它），所以无论脚本面还是 TS 面、
 * 声明了槽位类型没声明，任何 non-finite 数值都在**进内核之前**被拒。
 *
 * 叶子模块：不 import 任何东西（define-op 的 dist/sdk.js 必须保持零重依赖）。
 *
 * @module
 */

/** 默认递归深度上限（实参 → options → vec3 → …，6 层足够覆盖任何合法形状）。 */
const MAX_DEPTH = 6

/** 默认节点预算：防止有人塞进一个巨大数组把守门本身变成性能问题。 */
const MAX_NODES = 5000

/**
 * 结构判定：这个对象是不是几何载体（Shape / 裸 MeshData / 内核句柄）。
 *
 * 用结构而不是 `isShape` 是要保持本模块为叶子（不 import shape）；这三个标记
 * 分别对应 `shape.ts` 的 `mesh`/`hasBrep` 字段、mesh 数据的 `positions`、
 * compat 句柄的 `wrapped`。
 *
 * @param v - 候选对象
 * @returns true 表示应整块跳过（不扫描其内部浮点）
 */
function isGeometryLike(v: object): boolean {
  return 'positions' in v || 'mesh' in v || 'hasBrep' in v || 'wrapped' in v
}

/** 是否为 plain object（可以安全递归的对象形态；类实例一律不深入）。 */
function isPlainRecord(v: object): boolean {
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/**
 * 在调用实参里找第一个 non-finite 数值。
 *
 * @param args - 调用实参（未归一化也可以，只读不写）
 * @param maxDepth - 递归深度上限（缺省 6）
 * @returns 命中的路径（如 `args[1].axis[2]`），全部有限时返回 `undefined`
 */
export function findNonFinite(args: readonly unknown[], maxDepth = MAX_DEPTH): string | undefined {
  let budget = MAX_NODES
  const seen = new Set<object>()

  const walk = (v: unknown, path: string, depth: number): string | undefined => {
    if (budget <= 0) return undefined
    budget -= 1
    if (typeof v === 'number') return Number.isFinite(v) ? undefined : path
    if (v === null || typeof v !== 'object') return undefined
    const obj = v as object
    if (ArrayBuffer.isView(obj)) return undefined
    if (seen.has(obj)) return undefined
    seen.add(obj)
    if (isGeometryLike(obj)) return undefined
    if (depth >= maxDepth) return undefined
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i += 1) {
        const hit = walk(obj[i], `${path}[${i}]`, depth + 1)
        if (hit !== undefined) return hit
      }
      return undefined
    }
    if (!isPlainRecord(obj)) return undefined
    for (const key of Object.keys(obj)) {
      const hit = walk((obj as Record<string, unknown>)[key], `${path}.${key}`, depth + 1)
      if (hit !== undefined) return hit
    }
    return undefined
  }

  for (let i = 0; i < args.length; i += 1) {
    const hit = walk(args[i], `args[${i}]`, 1)
    if (hit !== undefined) return hit
  }
  return undefined
}