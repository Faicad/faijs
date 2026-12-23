// A2. 非体积祖先链一起藏（方案 2026-12-14 §8 A2）
//
// `outerWire(f)` 是非体积由非体积派生：f 是 w 的祖先。`extrude(face)` 把 face 吸收成
// 实体的同时，face 的整条非体积祖先链（w → f）也不该留在画布上——否则用户会看见
// 一层"幽灵草图"。
//
// 与方案原文的偏差（有意）：原文写 `cad.extrude(w, 10)`，但 `extrude` 的预检明确
// 拒绝 1D 输入（Wire 不是面，见 api/extrude.ts 的 E_EXTRUDE_NEEDS_FACE），所以这里
// 补一步 `cad.faceFromWire(w)` —— 链条结构（非体积→非体积→体积）与原文完全相同，
// 只是中间多一个合法的"线→面"转换。
const f = cad.beginSketch('XY').rect(60, 40).build()
const w = cad.outerWire(f)
const face = cad.faceFromWire(w)
const plate = cad.extrude(face, 10)