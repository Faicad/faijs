# loft 带孔与 cutThruAll 组合探针（F15）

日期：2026-12-25

## 结论

- faijs 不新增 `cutThruAll` / 带孔 `loft` 专用 op；现有脚本面 API 组合已能写出等价模型。
- `cutThruAll` 配方：`cad.extrude(profile, { both: true, upTo: 'last', baseFeature: base })`（或足够大的 `length` + `both: true`）生成双向穿透工具 → `cad.cut(base, tool)`。20×20×10 基体、中心 4×4 通槽实测体积 `3840 = 4000 − 4×4×10`，两种工具构造均正确。
- 带孔 loft 配方：`cad.loft(outerSections) − cad.loft(innerSections)`。外方 10×10（z=0/10）、内圆 r=2 实测体积 `874.336293856408 = (100−4π)×10`，与解析值一致。
- `cad.loft` 的 Face 截面按其文档口径只取外环（`面取其外环（孔环不参与放样）`）；含孔 Face 直接作为单次 `loft` 截面不会自动挖孔：
  - 纯平面直纹多边形快路径（`tryPlanarRuledLoft`，两平行平面、全直线边）会识别并保留孔环：外方 10×10 − 内方 4×4（z=0/10）实测 `840 = (100−16)×10`；
  - 含曲线孔（内圆）不满足多边形快路径，回落到内核 loft 外环路径，结果是实心 `1000`，需使用上面的布尔相减配方（CQ `test_history_loft` 已按此组合实现）。

## 备注

`cad.loft` 的 JSDoc 已写明面截面取外环；上述结果与文档一致，不属于内核或布尔错误。`test/api/loft-hole-and-cutthruall-composition.test.ts` 锁定两种组合配方。