# DXF 测试夹具

[English](README.md) | 中文

这些 `.dxf` 文件是 faijs `dxf` 命名空间读写器的已提交测试输入，由 `packages/core/test/dxf/dxf-read-fixtures.test.ts` 消费；测试套件从不调用 Python 或 ezdxf。

重新生成（仅开发期使用，需要 ezdxf 1.4.x）：

```powershell
python packages/fixtures/data/dxf/generate_fixtures.py
```

夹具覆盖：

| 文件 | 用途 |
| --- | --- |
| `basic-r2000.dxf` | R2000 样例：LINE/CIRCLE/ARC/LWPOLYLINE/POINT/TEXT/MTEXT/ELLIPSE/SPLINE、DOT 线型、关闭且不打印图层、自定义 `$EXTMIN`/`$EXTMAX` |
| `version-ac1015.dxf` … `version-ac1032.dxf` | 同一子集分别以 AC1015/AC1018/AC1021/AC1024/AC1027/AC1032 写出；读入规范化为 R2000 并记录 `sourceAcadRelease` |
| `blocks-insert.dxf` | INSERT 展开：等比与非均匀缩放（圆/圆弧 → 椭圆）、嵌套块、旋转 90° 的 2×3 MINSERT 阵列、未引用块警告 |
| `spline.dxf` | 控制点样条与 fit-only 样条 |
| `spline-bad-knots.dxf` | 少一个节点的控制点样条（警告 + 重新生成夹持节点） |
| `spline-bad-weights.dxf` | 少一个权重的有理样条（警告 + 丢弃权重） |
| `polyline3d.dxf` | 带逐顶点 Z 的 3D POLYLINE；带组码 38 elevation 的 LWPOLYLINE |
| `insert-missing-block.dxf` | 手写最小 DXF：INSERT 引用缺失块 |
| `insert-cycle.dxf` | 手写最小 DXF：A→B→A 块循环，另含未引用块 |
| `legacy-default-closed.dxf` | 手写最小 DXF：缺少组码 70 视为闭合，显式 `70=0` 为开放 |

最后三个文件是手写的最小 ASCII DXF，因为 ezdxf 拒绝写出无效块引用/块循环或缺失组码 70。
