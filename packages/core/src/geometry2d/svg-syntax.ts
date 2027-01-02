/**
 * Pure SVG syntax layer: element extraction, path tokenizer, transform parsing.
 *
 * Shared by the SVG BREP parser and the pure 2D SVG-to-curves contour layer.
 * No BREP/kernel dependency.
 *
 * @module
 */
/** SVG 2D 点（原始坐标系，Y-down）。 */
export interface SvgPoint2 {
  x: number
  y: number
}

/** SVG path 分词单元。 */
export interface PathToken {
  command: string
  args: number[]
}

/** 闭合子路径（折线化后）：顶点 + bbox + 有符号面积（SVG 坐标系，Y-down）。 */
export interface SvgSubpath {
  points: SvgPoint2[]
  bbox: { minX: number; minY: number; maxX: number; maxY: number }
  signedArea: number
  closed: boolean
}

/** SVG 2D 仿射变换矩阵 [a, b, c, d, e, f]（matrix(a,b,c,d,e,f)）。 */
export type SvgTransform = [number, number, number, number, number, number]

// ─── SVG 元素提取（将 <rect>/<circle>/… 转为 <path d>） ───

/**
 * 从 SVG 字符串中提取所有图形元素的 path `d` 属性。
 *
 * 支持：<path>, <rect>, <circle>, <ellipse>, <line>, <polyline>, <polygon>。
 * 使用正则提取，无 DOMParser 依赖（可在 Web Worker / Node 中运行）。
 *
 * @param svgString - the raw SVG markup to extract paths from.
 * @returns an array of path `d` strings.
 */
export function extractSvgPaths(svgString: string): string[] {
  const paths: string[] = []

  extractPathDAttributes(svgString, paths)
  extractRectPaths(svgString, paths)
  extractCirclePaths(svgString, paths)
  extractEllipsePaths(svgString, paths)
  extractLinePaths(svgString, paths)
  extractPolylinePaths(svgString, paths, false)
  extractPolylinePaths(svgString, paths, true)

  return paths
}

function extractPathDAttributes(svg: string, out: string[]): void {
  const re = /<path\b[^>]*\bd\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(svg)) !== null) {
    const d = m[1] ?? m[2]
    if (d) out.push(d)
  }
}

function extractRectPaths(svg: string, out: string[]): void {
  const re = /<rect\b([^>]*)\/?>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(svg)) !== null) {
    const attrs = parseAttrs(m[1] ?? '')
    const x = parseFloat(attrs.x ?? '0')
    const y = parseFloat(attrs.y ?? '0')
    const w = parseFloat(attrs.width ?? '0')
    const h = parseFloat(attrs.height ?? '0')
    const rx = parseFloat(attrs.rx ?? '0')
    const ry = parseFloat(attrs.ry ?? '0')
    if (w <= 0 || h <= 0) continue

    const rectTransform = attrs.transform ? parseSvgTransform(attrs.transform) : undefined
    if (rectTransform) {
      const corners: [number, number][] = [
        [x, y], [x + w, y], [x + w, y + h], [x, y + h],
      ]
      const tc = corners.map(([cx, cy]) => [
        rectTransform[0] * cx + rectTransform[2] * cy + rectTransform[4],
        rectTransform[1] * cx + rectTransform[3] * cy + rectTransform[5],
      ])
      let d = `M ${tc[0][0]},${tc[0][1]}`
      for (let i = 1; i < tc.length; i++) d += ` L ${tc[i][0]},${tc[i][1]}`
      out.push(d + ' Z')
    } else if (rx > 0 || ry > 0) {
      const r = Math.min(rx || ry, w / 2, h / 2)
      out.push(rectToPathRounded(x, y, w, h, r))
    } else {
      out.push(`M ${x},${y} h ${w} v ${h} h ${-w} Z`)
    }
  }
}

function rectToPathRounded(x: number, y: number, w: number, h: number, r: number): string {
  return [
    `M ${x + r},${y}`,
    `h ${w - 2 * r}`,
    `A ${r},${r} 0 0 1 ${x + w},${y + r}`,
    `v ${h - 2 * r}`,
    `A ${r},${r} 0 0 1 ${x + w - r},${y + h}`,
    `h ${-(w - 2 * r)}`,
    `A ${r},${r} 0 0 1 ${x},${y + h - r}`,
    `v ${-(h - 2 * r)}`,
    `A ${r},${r} 0 0 1 ${x + r},${y}`,
    'Z',
  ].join(' ')
}

function extractCirclePaths(svg: string, out: string[]): void {
  const re = /<circle\b([^>]*)\/?>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(svg)) !== null) {
    const attrs = parseAttrs(m[1] ?? '')
    const cx = parseFloat(attrs.cx ?? '0')
    const cy = parseFloat(attrs.cy ?? '0')
    const r = parseFloat(attrs.r ?? '0')
    if (r <= 0) continue
    out.push(`M ${cx - r},${cy} A ${r},${r} 0 1 0 ${cx + r},${cy} A ${r},${r} 0 1 0 ${cx - r},${cy} Z`)
  }
}

function extractEllipsePaths(svg: string, out: string[]): void {
  const re = /<ellipse\b([^>]*)\/?>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(svg)) !== null) {
    const attrs = parseAttrs(m[1] ?? '')
    const cx = parseFloat(attrs.cx ?? '0')
    const cy = parseFloat(attrs.cy ?? '0')
    const rx = parseFloat(attrs.rx ?? '0')
    const ry = parseFloat(attrs.ry ?? '0')
    if (rx <= 0 || ry <= 0) continue
    out.push(`M ${cx - rx},${cy} A ${rx},${ry} 0 1 0 ${cx + rx},${cy} A ${rx},${ry} 0 1 0 ${cx - rx},${cy} Z`)
  }
}

function extractLinePaths(svg: string, out: string[]): void {
  const re = /<line\b([^>]*)\/?>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(svg)) !== null) {
    const attrs = parseAttrs(m[1] ?? '')
    const x1 = parseFloat(attrs.x1 ?? '0')
    const y1 = parseFloat(attrs.y1 ?? '0')
    const x2 = parseFloat(attrs.x2 ?? '0')
    const y2 = parseFloat(attrs.y2 ?? '0')
    out.push(`M ${x1},${y1} L ${x2},${y2}`)
  }
}

function extractPolylinePaths(svg: string, out: string[], closed: boolean): void {
  const tag = closed ? 'polygon' : 'polyline'
  const re = new RegExp(`<${tag}\\b([^>]*)\\/??>`, 'gi')
  let m: RegExpExecArray | null
  while ((m = re.exec(svg)) !== null) {
    const attrs = parseAttrs(m[1] ?? '')
    const pointsStr = attrs.points ?? ''
    const nums = pointsStr.split(/[\s,]+/).filter((s) => s.length > 0).map(Number)
    if (nums.length < 4) continue
    let d = `M ${nums[0]},${nums[1]}`
    for (let i = 2; i + 1 < nums.length; i += 2) {
      d += ` L ${nums[i]},${nums[i + 1]}`
    }
    if (closed) d += ' Z'
    out.push(d)
  }
}

function parseAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /(\w[\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? ''
  }
  return attrs
}

// ─── SVG path 分词（d 属性 → 命令序列） ───

/**
 * 将 SVG path `d` 属性拆分为命令序列。
 *
 * 支持完整命令集：M/L/H/V/C/S/Q/T/A/Z（含相对形式小写）。
 * 每个 token 保留命令字与已解析的数值参数（多参数组由消费方按命令语义切分）。
 *
 * @param d - the SVG path `d` attribute value.
 * @returns the token list.
 */
export function tokenizeSvgPath(d: string): PathToken[] {
  const tokens: PathToken[] = []
  const re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(d)) !== null) {
    const command = match[1] ?? ''
    const argStr = (match[2] ?? '').trim()
    const args: number[] = []
    if (argStr) {
      const numRe = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g
      let numMatch: RegExpExecArray | null
      while ((numMatch = numRe.exec(argStr)) !== null) {
        args.push(parseFloat(numMatch[0]))
      }
    }
    tokens.push({ command, args })
  }
  return tokens
}

// ─── SVG transform 处理 ───

/**
 * 解析 SVG transform 字符串（仅支持 matrix 形式）。
 * @param transformStr - 形如 `matrix(a,b,c,d,e,f)` 的变换字符串。
 * @returns 六元仿射矩阵 [a,b,c,d,e,f]，非 matrix 形式返回 undefined。
 */
export function parseSvgTransform(transformStr: string): SvgTransform | undefined {
  const m = transformStr.match(
    /matrix\s*\(\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*\)/,
  )
  if (m) {
    return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), parseFloat(m[4]), parseFloat(m[5]), parseFloat(m[6])]
  }
  return undefined
}

/**
 * 从 SVG 字符串中提取 `<g transform="matrix(...)">` 的变换矩阵。
 * @param svgString - SVG 文档字符串。
 * @returns 首个 `<g>` 的 matrix 变换（六元数组），无匹配返回 undefined。
 */
export function extractGroupTransform(svgString: string): SvgTransform | undefined {
  const m = svgString.match(/<g\b[^>]*\btransform\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/i)
  if (m) {
    return parseSvgTransform(m[1] ?? m[2] ?? '')
  }
  return undefined
}

/**
 * Apply a 2D affine transform to an SVG point (Y-down coordinates).
 *
 * @param p point to transform
 * @param gt SVG transform matrix `[a, b, c, d, e, f]`
 * @returns transformed point
 */
export function applySvgTransform(p: SvgPoint2, gt: SvgTransform): SvgPoint2 {
  return {
    x: gt[0] * p.x + gt[2] * p.y + gt[4],
    y: gt[1] * p.x + gt[3] * p.y + gt[5],
  }
}
