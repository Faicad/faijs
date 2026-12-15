// C. 面上长凸台不需要 keep()（方案 2026-12-14 §8 C）
//
// `sketchOnFace` 读实体 base 只为取一张面：产物是非体积面，所以 base 不被消费。
// 随后 `union(base, boss)` 是实体语义，base 照常被消费（这条不该变）。
const base = cad.box(40, 40, 10, { align: 'min' })
const s = cad.sketchOnFace({
  contours: [{ segments: [
    { kind: 'line', x1: -10, y1: -10, x2: 10, y2: -10 },
    { kind: 'line', x1: 10, y1: -10, x2: 10, y2: 10 },
    { kind: 'line', x1: 10, y1: 10, x2: -10, y2: 10 },
    { kind: 'line', x1: -10, y1: 10, x2: -10, y2: -10 },
  ] }],
  on: base,
  face: '>Z',
})
const boss = cad.extrude(s, 6)
const part = cad.union(base, boss)