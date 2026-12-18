/**
 * testing/compare — 封装 `@faicad/cq-compat-compare` 的 STEP 等价性比对（W3 起用）。
 *
 * 放在 `src/testing/` 而不是库源码里：比对属**测试期依赖**
 * （`@faicad/cq-compat-compare` 是 devDependency），库运行时不依赖它，
 * `tsconfig.build.json` 已排除本目录。
 *
 * 一个事实一个家：**容差只在这里定义**，`src/thread.test.ts` 与
 * `scripts/compare-all.ts` 共用同一份（方案 §7.3 红线：禁止就地放宽消 FAIL）。
 *
 * ⚠️ 比对必须走 `compareAssemblyFiles`（装配一致性比对），不能走 `compareStepFiles`
 * ——后者只比整件 solid 数，区分不了「N 个独立零件」与「1 个 compound」（cq_gears
 * slide_top 案例已实证）。参考 STEP 的 PRODUCT 名是 OCC 默认名，与我们的不同，
 * 故 `matchNames: false`（按索引配对）。
 */

import {
  compareAssemblyFiles,
  type AssemblyCompareOptions,
  type AssemblyCompareResult,
} from '@faicad/cq-compat-compare'

/**
 * 标定后的基线容差（沿用 cq_gears 的标定值，方案 §7.3）。
 *
 * | 维度 | 值 | 依据 |
 * |---|---|---|
 * | `strictTopology` | false | 螺旋/齿面是 B 样条曲面，两侧面数与次数必然不同 |
 * | `linearTolerance` | 1e-3 mm | W3 实测 bbox 最坏 1.75e-6 → 余量 570×（**未放宽**）|
 * | `volumeRelativeTolerance` | 1e-6 | 见下：线程族整体超此值 → **逐类 override**，全局默认不动（§7.3.1：全局默认值只在 W8 调）|
 * | `booleanVolumeTolerance` | 1e-3 | 布尔差不进主判据（`skipFusedBoolean`）|
 *
 * ⚠️ 这些数字是**实测标定的差异量级**，不是「允许的建模误差」。
 */
export const CALIBRATED_COMPARE: AssemblyCompareOptions = {
  strictTopology: false,
  linearTolerance: 1e-3,
  volumeRelativeTolerance: 1e-6,
  booleanVolumeTolerance: 1e-3,
  matchNames: false,
  // 方案 §7.3：螺纹这类**近重合曲面**上整体布尔差不可靠（cq_gears 已证 cut 会返回
  // 反向/垃圾实体），故比对一律跳过融合布尔，判定以逐件体积/质心/bbox 为准。
  skipFusedBoolean: true,
}

/**
 * 逐类容差覆盖（方案 §7.3.1 第 3 步：确属上游方法差异才允许按类 override）。
 *
 * 每条都必须带实测最坏值 + 指向分析文档。**未实测的类不得预先写进来**
 * ——W4–W7 各自标定后追加。
 *
 * 2026-12-18 重标定（occt-wasm 5.24.1 → 5.28.0）：螺纹/螺母/锥轴承三族的复算残差
 * 降到 1e-7~1e-9 量级（原标定 2.289e-5 / 4.577e-3 / 2.086e-4），说明当年那批差异
 * **主要来自我方 STEP 写出与螺旋 B 样条求积**，5.28 修好后这些 override 不再是承力项，
 * 已按「override 失效即删除」的政策撤掉；仍越界的 screw / dgb 深沟球 / sprocket 保留。
 */
const CASE_TOLERANCE_OVERRIDES: Array<{
  match: RegExp
  options: AssemblyCompareOptions
  reason: string
}> = [
  {
    // screw 族唯一越界例：`simple=false` → 真实螺旋外螺纹 + 圆柱头（杆长 25，螺纹段 ~20）。
    // 原始标定见 W5（2026-09-14，复现台 scripts/kernel-screw-probe.ts，断言在
    // src/screw.test.ts）：当时 GProps 体积相对差 4.149e-4、质心 5.472e-2 mm。
    // 2026-12-18 以 occt-wasm 5.28.0 复算（两侧 STEP 同一内核，全局默认容差下测量）：
    //   体积相对差 1.683e-6（↓246×）、质心 2.440e-5 mm（↓2243×）、bbox 0。
    // 仍是 screw 族里唯一越 1e-6 的例（同族 simple=true 光杆的体积相对差 < 1e-15），
    // 门禁按「实测最坏 ×~6」收紧：vol 1e-5 = 1.683e-6 × 5.9、linear 1e-4 = 2.440e-5 × 4.1。
    match: /^screw-shcs-m6-iso4762-threaded$/,
    options: { volumeRelativeTolerance: 1e-5, linearTolerance: 1e-4 },
    reason:
      'Helical external-thread GProps quadrature aliasing: each side is self-inconsistent by 1.221e-2 (A) / 5.779e-2 (B) mm between its own GProps and tessellated CoM; tessellated metrics converge with mesh refinement (2.133e-4 → 5.818e-6 rel. volume; 1.554e-3 → 4.203e-5 mm CoM), while the unthreaded control case agrees to 1.010e-15 / 5.135e-11 mm',
  },
  {
    // 深沟球（无盖）两例：**A 侧 STEP 写出即损坏**——球面片与圆角滚道（torus）的
    // 裁剪交集在 STEP roundtrip 后丢失（W6 实测，2026-09-14）：
    //   | 量 | A live（Python） | A STEP 重导入（同一 occt-wasm） | B（本包） |
    //   |---|---|---|---|
    //   | dgb-m6 体积 | 1133.613019 | **1218.8194**（+7.5%） | 1133.629（对 A live 差 1.4e-5 相对）|
    //   | dgb-m8 体积 | 1644.749126 | **1825.9880**（+11.0%） | 1644.757（差 4.9e-6 相对）|
    //   | 球面片面积 | 14×16.517（被滚道裁剪）| 7/14 片变 **20.992**（≈完整球，丢裁剪）| 14×16.517 |
    // 证据链：① Python 侧自身 roundtrip 同样损坏（live 1133.6130 → reimport 1218.8194，
    // `BRepCheck_Analyzer(reimport).IsValid() = False`）——损坏发生在 A 侧写出器/读回器，
    // 与我方内核无关；② A live 体积与 B 差 1.4e-5/4.9e-6 相对（远小于任何合理门禁）；
    // ③ 补救实验全数无效：`write.surfacecurve.mode=0`（更差 1240.12）、读侧
    // `read.precision.mode/val`、`read.minprecision`、`ShapeFix_Shape` 均不恢复。
    // 门禁政策同线程族（实测最坏 ×~4）：vol 0.4 = 9.925e-2 ×4.0、linear 1e-1 = 2.715e-2 ×3.7。
    // 几何等价由「B ≈ A live」直接证明；重导入体积差全部来自 A 侧 STEP 损坏。
    // 2026-12-18 复算（occt-wasm 5.28.0）：dgb-m8 仍是 9.926e-2 / 2.715e-2（与标定一致）
    // ——A 侧文件是冻结的，升内核不会改变它，故此 override 仍然承力。
    match: /^bearing-dgb-(m6-19-6|m8-22-7)$/,
    options: { volumeRelativeTolerance: 0.4, linearTolerance: 1e-1 },
    reason:
      'A-side STEP writer corrupts sphere-torus trimmed intersections on roundtrip: A live 1133.6130/1644.7491, A STEP reimport 1218.8194/1825.9880 (7/14 sphere patches lose their trimming, area 16.517→20.992, BRepCheck invalid — reproduced in pure Python), while B matches A live to 1.4e-5/4.9e-6 relative',
  },
  {
    // sprocket 平齿例（16t / 32t-mount；尖齿例 16t-inch 在默认容差下即过，vol 3.4e-12%）。
    // W7 实测（2026-09-15，两侧 STEP 同一 occt-wasm 内核）：
    //   16t        vol 相对差 7.112e-5、com 5.731e-4 mm、bbox 1.4e-7；
    //   32t-mount  vol 相对差 4.851e-5、com 4.766e-4 mm、bbox 1.3e-7。
    // 根因：cq 的 BRepFilletAPI_MakeChamfer 在 32×2 个弧-弧交点角部有近似处理
    // （角部三角扇），本实现用解析锥环切割（圆柱−圆锥），倒角面本身精确重合
    // （无倒角基体逐位一致：A/B 6590.2887 vs 6590.2887）；残差全部来自角部。
    // 门禁政策同线程族（实测最坏 ×~4）：vol 3e-4 = 7.1e-5 ×4.2、linear 2.5e-3 = 5.7e-4 ×4.4。
    match: /^sprocket-(16t|32t-mount)$/,
    options: { volumeRelativeTolerance: 3e-4, linearTolerance: 2.5e-3 },
    reason:
      'cq chamfer corner approximation at arc-arc junctions vs analytical cone-ring cut: unchamfered base matches bit-exact (6590.2887 both sides), residual is corner-only (measured worst vol 7.112e-5 rel, CoM 5.731e-4 mm; spiky case with no chamfer passes at 3.4e-12)',
  },
]

/**
 * 已知 **A 侧**伪差清单（按用例 id）——不是容差放宽，是**显式分类**。
 *
 * 判定机制：`compareAssemblyFiles` 的体积与质心都走 `BRepGProp` 精确曲面积分。
 * 2026-09-14 标定时该积分对**螺旋 B 样条面**存在求积混叠（A 侧 Thread raw/raw 的
 * GProps 体积 49.9615 vs 三角化 43.6800，差 14.379%），并由此产生过一条质心伪差：
 * `iso-m10x1.5-fade-square` 的 A 侧 GProps 质心 x=+0.143267，与它**自身三角化**
 * 质心 −0.006756 相矛盾。
 *
 * 2026-12-18 复算（occt-wasm 5.28.0）：同一个 raw/raw 螺纹体 GProps=43.686566 vs
 * 三角化 43.680657，相对差 **1.353e-4**（不再是 14%），`iso-m10x1.5-fade-square`
 * 在全局默认容差下直接等价（vol 1.686e-6 %、com 6.732e-9 mm）→ 混叠已由内核对
 * B 样条面求积的修复消除，白名单**清空**。清单为空即等于「无例外」，这是预期状态。
 */
export const KNOWN_A_SIDE_COM_ARTIFACTS: Readonly<Record<string, string>> = {}

/** 已知伪差的分类结论。 */
export interface ArtifactVerdict {
  /** true = 除该项外的全部逐件指标均合格（即 DIFFERENT 由已知伪差解释） */
  artifact: boolean
  /** 分类依据（artifact=false 时为 undefined） */
  reason?: string
}

/**
 * 把 DIFFERENT 分类为「已知 A 侧伪差」。
 *
 * 判据（全部满足才算，缺一不可——与 cq_gears 的 `isFusedBooleanArtifact` 同构）：
 * 1. 结构匹配（leaf 数一致）；
 * 2. 逐件**体积、bbox 全部合格**（伪差只可能出在质心这一项）；
 * 3. 该用例在 `KNOWN_A_SIDE_COM_ARTIFACTS` 白名单内（附证据）。
 *
 * 这是**显式分类**而非放宽容差：白名单为空则等价于无例外；列入必须附实测证据。
 *
 * @param id 用例 id
 * @param r 比对结果
 * @returns 分类结论
 */
export function classifyKnownArtifact(id: string, r: AssemblyCompareResult): ArtifactVerdict {
  if (r.equivalent) return { artifact: false }
  if (!r.structure.match || r.parts.length === 0) return { artifact: false }
  const nonComOk = r.parts.every(
    (p) => p.found && p.volume?.match !== false && p.bbox?.match !== false,
  )
  if (!nonComOk) return { artifact: false }
  const reason = KNOWN_A_SIDE_COM_ARTIFACTS[id]
  return reason ? { artifact: true, reason } : { artifact: false }
}

/**
 * 按用例 id 取逐类容差覆盖。
 *
 * @param id 用例 id（manifest 的 `id` 字段）
 * @returns 覆盖项（叠加在 `CALIBRATED_COMPARE` 之上；无命中返回空对象）
 */
export function toleranceOverridesFor(id: string): AssemblyCompareOptions {
  for (const o of CASE_TOLERANCE_OVERRIDES)
    if (o.match.test(id)) return { ...o.options }
  return {}
}

/** 布尔差容差按参考体积缩放（大件需放缩，但不无上限放宽）。
 *
 * @param refVolume 参考件体积（mm³）
 * @returns 该件适用的布尔差绝对容差（mm³）
 */
export function booleanToleranceFor(refVolume: number): number {
  return Math.max(1e-3, refVolume * 1e-6)
}

/** 单个用例的比对输入（两侧 STEP 路径 + 参考体积）。 */
export interface CaseCompareInput {
  id: string
  referenceStep: string
  ourStep: string
  /** 参考体积，用于放缩布尔差容差 */
  refVolume: number
}

/**
 * 比对一个用例（装配一致性比对）。容差叠加顺序：标定容差 → 布尔差按件放缩 →
 * 逐类覆盖（最后生效，可覆盖前两者）。
 *
 * @param input 用例输入（两侧 STEP 路径 + 参考体积）
 * @param overrides 对最终容差的临时覆盖（仅测试诊断用，勿用于消 FAIL）
 * @returns 四级装配比对结果（structure / per-part / overall）
 */
export async function compareCase(
  input: CaseCompareInput,
  overrides: AssemblyCompareOptions = {},
): Promise<AssemblyCompareResult> {
  return compareAssemblyFiles(input.referenceStep, input.ourStep, {
    ...CALIBRATED_COMPARE,
    booleanVolumeTolerance: booleanToleranceFor(input.refVolume),
    ...toleranceOverridesFor(input.id),
    ...overrides,
  })
}

/** 把比对结果压成一行（测试失败信息 / 报告表共用）。
 *
 * @param r 比对结果
 * @returns 单行文本摘要
 */
export function formatCompareLine(r: AssemblyCompareResult): string {
  const vol = r.parts[0]?.volume
  const com = r.parts[0]?.centerOfMass
  const bb = r.parts[0]?.bbox
  return (
    `${r.fileA.split(/[\\/]/).pop() ?? r.fileA} vs ${r.fileB.split(/[\\/]/).pop() ?? r.fileB}: ` +
    `${r.equivalent ? 'EQUIVALENT' : 'DIFFERENT'} | ` +
    `leaves ${r.structure.leafCountA} vs ${r.structure.leafCountB} (${r.structure.match ? 'ok' : 'MISMATCH'}) | ` +
    `bbox ${bb ? bb.maxDiff.toExponential(3) : 'n/a'} | ` +
    `vol ${vol ? vol.diffPct.toExponential(3) : 'n/a'}% | ` +
    `com ${com ? com.maxDiff.toExponential(3) : 'n/a'}`
  )
}
