// A. 一草图两拉伸：草图不该被第一个 extrude 消费掉
//
// 方案 2026-12-14 §8 A。期望：两个实体都成为普通终端（可见、可导出），
// 草图 f 因被实体吸收而**隐式隐藏**，且不出现任何 "already consumed" 提示。
const f = cad.beginSketch('XY').rect(60, 40).build()
const plate = cad.extrude(f, 10)
const plate2 = cad.extrude(f, 6)