/**
 * Non-enumerable (WeakMap) construction-argument key attached to Shapes by
 * defineOp. Used only for sound duplicate-operand elimination in conversion
 * fast paths: equal keys imply equal primitive op arguments, hence equal
 * geometry, so cutting/fusing the same operand twice is idempotent.
 */
const keys = new WeakMap<object, string>()

/**
 * 读取 Shape 的构造参数键。
 * @param value - 待查询的对象。
 * @returns 已附加的键；不存在或非对象时返回 undefined。
 */
export function shapeOpKeyOf(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined
  return keys.get(value)
}

/**
 * 为 Shape 附加构造参数键。
 * @param shape - 目标对象。
 * @param key - 构造参数键。
 */
export function setShapeOpKey(shape: unknown, key: string): void {
  if (shape !== null && typeof shape === 'object') keys.set(shape as object, key)
}

/**
 * 计算一次 op 调用的规范化参数键，用于识别几何等价的重复操作数。
 * @param op - op 名称。
 * @param args - 调用参数。
 * @returns 规范化键；无法稳定序列化时返回 undefined。
 */
export function computeOpArgsKey(op: string, args: readonly unknown[]): string | undefined {
  const seen = new Set<object>()
  const ser = (v: unknown, depth: number): string | undefined => {
    if (depth > 12) return undefined
    if (v === null) return 'null'
    if (v === undefined) return 'u'
    switch (typeof v) {
      case 'number':
        return Number.isFinite(v) ? `n${v}` : undefined
      case 'string':
        return `s${JSON.stringify(v)}`
      case 'boolean':
        return v ? 'T' : 'F'
      case 'object': {
        if (seen.has(v as object)) return undefined
        seen.add(v as object)
        try {
          const k = shapeOpKeyOf(v)
          if (k !== undefined) return `K${JSON.stringify(k)}`
          if (Array.isArray(v)) {
            const parts: string[] = []
            for (const item of v) {
              const p = ser(item, depth + 1)
              if (p === undefined) return undefined
              parts.push(p)
            }
            return `[${parts.join(',')}]`
          }
          const proto = Object.getPrototypeOf(v)
          if (proto !== Object.prototype && proto !== null) return undefined
          const obj = v as Record<string, unknown>
          const out: string[] = []
          for (const key of Object.keys(obj).sort()) {
            const p = ser(obj[key], depth + 1)
            if (p === undefined) return undefined
            out.push(`${JSON.stringify(key)}:${p}`)
          }
          return `{${out.join(',')}}`
        } finally {
          seen.delete(v as object)
        }
      }
      default:
        return undefined
    }
  }
  const parts: string[] = []
  for (const a of args) {
    const p = ser(a, 0)
    if (p === undefined) return undefined
    parts.push(p)
  }
  return `${op}(${parts.join(';')})`
}
