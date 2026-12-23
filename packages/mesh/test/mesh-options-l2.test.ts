/**
 * mesh-options-l2.test.ts — L1/L2 覆盖补强（质量改进 Phase 0C）
 *
 * 补齐此前未被真实参数调用覆盖的公开 API 与 option 键：
 *   - `runSdf`（注入 mock SdfBackend 验证默认参数与透传）；
 *   - `computeSection` `options.stitchTol`；
 *   - `createNodeMeshPorts` `opts.csg` / `opts.sdf`；
 *   - `applyDisplacement` 角度遮罩与旋转双单位参数（Rad/Deg 别名对）；
 *   - `applyKnurlDisplacement` `rotation`/`bottomAngleLimit`/`topAngleLimit`；
 *   - `computeUV` `rotation`/`capAngle`。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { Vec3 as Vec3C, Plane } from '@faicad/faijs/math3d'
import { runSdf, setSdfBackend } from '../src/sdf/sdf-runner'
import { computeSection } from '../src/boolean/cross-section'
import { createNodeMeshPorts } from '../src/node'
import { applyDisplacement } from '../src/mesh/knurl/displacement'
import { applyKnurlDisplacement, KNURL_DEFAULTS } from '../src/mesh/knurl/KnurlGenerator'
import { setKnurlTextureLoader } from '../src/mesh/knurl/textureLoader'
import { computeUV, MODE_CYLINDRICAL, MODE_TRIPLANAR } from '../src/mesh/knurl/mapping'
import type { SdfBackend, CsgBackend } from '@faicad/faijs/cad-runtime/ports'
import type { Shape } from '@faicad/faijs/shape/types'

afterEach(() => {
  setSdfBackend(null as unknown as SdfBackend)
  setKnurlTextureLoader(null as unknown as Parameters<typeof setKnurlTextureLoader>[0])
})

const BOUNDS = {
  min: new Vec3C(0, 0, 0),
  max: new Vec3C(1, 1, 1),
  center: new Vec3C(0.5, 0.5, 0.5),
  size: new Vec3C(1, 1, 1),
}

describe('L1 exports with direct value calls', () => {
  it('runSdf delegates to injected SdfBackend with default level and tolerance', async () => {
    const calls: unknown[][] = []
    const fake: SdfBackend = {
      runSdf: async (...args: unknown[]) => {
        calls.push(args)
        return { positions: new Float32Array([0, 0, 0]), indices: new Uint32Array([0, 0, 0]) }
      },
    } as unknown as SdfBackend
    setSdfBackend(fake)
    const out = await runSdf('code', { a: 1 }, [-1, -1, -1, 1, 1, 1], 0.25)
    expect(out.positions).toBeInstanceOf(Float32Array)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual(['code', { a: 1 }, [-1, -1, -1, 1, 1, 1], 0.25, 0, -1])
  })

  it('computeSection honors explicit stitchTol option', () => {
    // Closed unit cube (0..1)^3 cut by plane x = 0.5 → single closed square loop.
    const positions = new Float32Array([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    ])
    const indices = new Uint32Array([
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
      0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
    ])
    const geometry = { positions, indices } as unknown as Shape
    const sec = computeSection(geometry, new Plane(new Vec3C(1, 0, 0), -0.5), { stitchTol: 1e-4 })
    expect(sec.outers.length + sec.rings.length).toBeGreaterThan(0)
  })

  it('createNodeMeshPorts passes through injected csg and sdf backends', () => {
    const csg = { tag: 'custom-csg' }
    const sdf = { tag: 'custom-sdf' }
    const ports = createNodeMeshPorts({ csg: csg as unknown as CsgBackend, sdf: sdf as unknown as SdfBackend })
    expect(ports.csg).toBe(csg)
    expect(ports.sdf).toBe(sdf)
  })
})

describe('knurl L2 angle parameter coverage', () => {
  it('applyDisplacement accepts rotation/cap/bottomAngle/topAngle Rad options inline', () => {
    const out = applyDisplacement(
      { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]) } as unknown as Shape,
      { data: new Uint8ClampedArray(16).fill(255), width: 2, height: 2 },
      2,
      2,
      {
        mappingMode: MODE_TRIPLANAR,
        scaleU: 1,
        scaleV: 1,
        offsetU: 0,
        offsetV: 0,
        amplitude: 0.5,
        rotationRad: 0.2,
        capAngleRad: 0.3,
        bottomAngleLimitRad: 0.4,
        topAngleLimitRad: 0.5,
      },
      BOUNDS,
    )
    expect(out.positions.length).toBeGreaterThan(0)
  })

  it('applyKnurlDisplacement accepts rotation/bottomAngle/topAngle Deg options inline', async () => {
    setKnurlTextureLoader(async () => ({ data: new Uint8ClampedArray(4 * 4 * 4).fill(255), width: 4, height: 4 }))
    const out = await applyKnurlDisplacement(
      { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) } as unknown as Shape,
      (() => {
        // GOTCHA: KNURL_DEFAULTS carries Rad fields and Deg/Rad are mutually exclusive;
        // destructure out Rad keys before overriding with Deg aliases.
        const { rotationRad: _r, bottomAngleLimitRad: _b, topAngleLimitRad: _t, ...degBase } = KNURL_DEFAULTS
        return { ...degBase, rotationDeg: 12, bottomAngleLimitDeg: 6, topAngleLimitDeg: 4 }
      })(),
      undefined,
      BOUNDS,
    )
    expect(out.positions.length).toBeGreaterThan(0)
  })

  it('computeUV accepts rotation and capAngle Rad options inline', () => {
    const uv = computeUV(
      { x: 0.2, y: 0.3, z: 0.5 },
      { x: 0, y: 0, z: 1 },
      MODE_CYLINDRICAL,
      {
        scaleU: 1,
        scaleV: 1,
        offsetU: 0,
        offsetV: 0,
        rotationRad: 0.25,
        capAngleRad: 0.2,
      },
      BOUNDS,
    )
    expect(uv).toBeDefined()
  })
})
