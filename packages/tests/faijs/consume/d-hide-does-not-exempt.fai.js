// D. 主动隐藏只改可见性，不豁免消费（方案 2026-12-14 §8 D）
//
// jig 是普通实体（有体积、可被布尔消费），`hide()` 只让它不导出、不预览。
// 方案还要求"写在 union 之后同样生效"——那一条由 consume/consume-2d-hidden.test.ts
// 的 hideAfterUse 用例覆盖（本夹具锁的是"写在之前也不改变消费语义"）。
const jig = cad.box(120, 80, 6, { align: 'min' })
const boss = cad.box(20, 20, 10, { at: [0, 0, 6] })
jig.hide()
const part = cad.union(jig, boss)