// B. 求截面不吞实体（方案 2026-12-14 §8 B）
//
// 旧规则下 `sectionByPlane` 的产物是非体积面，于是"2D←solid"也被判成消费，
// 实体 p 被吞掉、只剩一个面终端，导出直接报 "All 1 live terminal(s) are 2D"。
const p = cad.box(40, 40, 10, { align: 'min' })
const sec = cad.sectionByPlane(p, { point: [0, 0, 5], normal: [0, 0, 1], as: 'faces' })