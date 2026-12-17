/**
 * collect-three-r162-golden — 一次性标定工具：采集 three r162 的固定输入/输出，
 * 固化为 parity 测试的 golden 常量。
 *
 * 背景：math3d / meshdata 是与 three r162 逐位等价的自研实现。为使测试不再依赖
 * three（删掉 three-162 devDependency），把 three 侧参照输出预先采集为常量。
 * 每个 golden 用例同时存 **输入** 与 **three 输出**，因此测试遍历用例时不必复现
 * PRNG 调用顺序 —— 用例自包含，可重复跑、可独立验证。
 *
 * 来源：three r162（npm `three@0.162.0`，REVISION=162），固定种子 mulberry32。
 * 采集日为 2026-12-17，采集后 three-162 从依赖中移除。
 *
 * 重跑方式（需要临时装回 three）：
 *   npm i --no-save three-162@npm:three@0.162.0
 *   node scripts/collect-three-r162-golden.mjs
 * 采集完成后再 npm install 恢复干净依赖树。
 */
import * as THREE from 'three-162'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
if (Number(THREE.REVISION) !== 162) throw new Error(`expected three r162, got ${THREE.REVISION}`)

const H = '// GOLDEN: three r162 (npm three@0.162.0, REVISION=162) fixed-input reference.\n' +
  '// Collected 2026-12-17 via scripts/collect-three-r162-golden.mjs; each case stores\n' +
  '// [inputs, threeOutput] so tests are self-contained and do not depend on PRNG order.\n' +
  '// Re-collect: npm i --no-save three-162@npm:three@0.162.0 && node scripts/collect-three-r162-golden.mjs\n\n'

// Object.is 区分 -0/+0，序列化必须保留符号；NaN/Infinity 作全局标识符输出。
const cell = (v) => typeof v === 'string' ? JSON.stringify(v) : Object.is(v, -0) ? '-0' : String(v)
const fmt = (arr) => '[' + Array.from(arr).map(cell).join(', ') + ']'
const write = (rel, body) => {
  const path = join(ROOT, rel)
  writeFileSync(path, H + body, 'utf8')
  console.log('wrote', rel)
}

// ───────────────────────── core/math3d ─────────────────────────
{
  function mulberry32(seed) {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const r = mulberry32(20261011)
  const num = () => (r() - 0.5) * 200
  const small = () => (r() - 0.5) * 4
  const unit = () => r() * 2 - 1
  const ORDERS = ['XYZ', 'YXZ', 'ZXY', 'ZYX', 'YZX', 'XZY']
  const C = {}
  const add = (k, inputs, output) => (C[k] ||= []).push([inputs, typeof output === 'number' ? output : Array.from(output)])

  for (let i = 0; i < 200; i++) {
    const ax = num(), ay = num(), az = num()
    const bx = num(), by = num(), bz = num()
    const a = new THREE.Vector3(ax, ay, az), b = new THREE.Vector3(bx, by, bz)
    const inputs = [ax, ay, az, bx, by, bz]
    add('VEC3_ADD', inputs, a.clone().addVectors(b, a.clone()).toArray())
    add('VEC3_SUB', inputs, a.clone().subVectors(b, a.clone()).toArray())
    add('VEC3_CROSS', inputs, a.clone().crossVectors(b, a.clone()).toArray())
    add('VEC3_DOT', inputs, a.clone().dot(b))
    add('VEC3_LEN', inputs.slice(0, 3), a.clone().length())
    add('VEC3_DIST2', inputs, a.clone().distanceToSquared(b))
    add('VEC3_NORM', inputs.slice(0, 3), a.clone().normalize().toArray())
    const s = small()
    add('VEC3_MUL', [...inputs.slice(0, 3), s], a.clone().multiplyScalar(s).toArray())
  }
  add('VEC3_NORM_ZERO', [], new THREE.Vector3(0, 0, 0).normalize().toArray())
  add('VEC3_CROSS_SELF', [], new THREE.Vector3().copy(new THREE.Vector3(3, -4, 5)).cross(new THREE.Vector3(3, -4, 5)).toArray())

  for (let i = 0; i < 100; i++) {
    const order = ORDERS[i % 6]
    const ex = small(), ey = small(), ez = small()
    const tm = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(ex, ey, ez, order))
    const x = num(), y = num(), z = num()
    add('VEC3_APPLY_M4', [order, ex, ey, ez, x, y, z], new THREE.Vector3(x, y, z).applyMatrix4(tm).toArray())
    const ux = unit(), uy = unit(), uz = unit()
    const tq = new THREE.Quaternion().setFromEuler(new THREE.Euler(ux, uy, uz, order))
    add('VEC3_APPLY_Q', [order, ux, uy, uz, x, y, z], new THREE.Vector3(x, y, z).applyQuaternion(tq).toArray())
  }

  for (let i = 0; i < 100; i++) {
    const ax = num(), ay = num(), bx = num(), by = num()
    const a = new THREE.Vector2(ax, ay), b = new THREE.Vector2(bx, by)
    const inputs = [ax, ay, bx, by]
    add('VEC2_DOT', inputs, a.clone().dot(b))
    add('VEC2_CROSS', inputs, a.clone().cross(b))
    add('VEC2_LEN', inputs.slice(0, 2), a.clone().length())
    add('VEC2_NORM', inputs.slice(0, 2), a.clone().normalize().toArray())
    add('VEC2_ADDV', inputs, a.clone().addVectors(b, new THREE.Vector2(ay, bx)).toArray())
  }

  for (const order of ORDERS) {
    const x = unit(), y = unit(), z = unit()
    add('QUAT_EULER', [order, x, y, z], new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, order)).toArray())
  }

  for (let i = 0; i < 100; i++) {
    const ax = unit(), ay = unit(), az = unit()
    const angle = small()
    add('QUAT_AXIS', [ax, ay, az, angle], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(ax, ay, az), angle).toArray())
    const fx = num(), fy = num(), fz = num()
    const tx = num(), ty = num(), tz = num()
    add('QUAT_UNITVEC', [fx, fy, fz, tx, ty, tz], new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(fx, fy, fz), new THREE.Vector3(tx, ty, tz)).toArray())
    const ex = unit(), ey = unit(), ez = unit()
    const qa = new THREE.Quaternion().setFromEuler(new THREE.Euler(ex, ey, ez, 'XYZ'))
    const qb = new THREE.Quaternion().setFromEuler(new THREE.Euler(ez, ex, ey, 'ZYX'))
    add('QUAT_MUL', [ex, ey, ez], qa.clone().multiply(qb).toArray())
    add('QUAT_SLERP', [ex, ey, ez], qa.clone().slerp(qb, 0.37).toArray())
  }
  add('QUAT_OPPOSITE', [], new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)).toArray())

  for (let i = 0; i < 60; i++) {
    const t = small()
    add('M4_ROTX', [t], new THREE.Matrix4().makeRotationX(t).elements)
    add('M4_ROTY', [t], new THREE.Matrix4().makeRotationY(t).elements)
    add('M4_ROTZ', [t], new THREE.Matrix4().makeRotationZ(t).elements)
    const tx = num(), ty = num(), tz = num()
    add('M4_TRANS', [tx, ty, tz], new THREE.Matrix4().makeTranslation(tx, ty, tz).elements)
    add('M4_SCALE', [tx, ty, tz], new THREE.Matrix4().makeScale(tx, ty, tz).elements)
    const xa = num(), ya = num(), za = num(), xb = num(), yb = num(), zb = num(), xc = num(), yc = num(), zc = num()
    add('M4_BASIS', [xa, ya, za, xb, yb, zb, xc, yc, zc], new THREE.Matrix4().makeBasis(new THREE.Vector3(xa, ya, za), new THREE.Vector3(xb, yb, zb), new THREE.Vector3(xc, yc, zc)).elements)
  }
  for (let i = 0; i < 120; i++) {
    const order = ORDERS[i % 6]
    const ex = small(), ey = small(), ez = small()
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(ex, ey, ez, order))
    add('M4_EULER', [order, ex, ey, ez], m.elements)
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(ex, ey, ez, order))
    add('M4_FROMQ', [order, ex, ey, ez], new THREE.Matrix4().makeRotationFromQuaternion(q).elements)
    const ang = small()
    add('M4_MUL', [order, ex, ey, ez, ang], m.clone().multiply(new THREE.Matrix4().makeRotationX(ang)).elements)
    add('M4_PREMUL', [order, ex, ey, ez, ang], m.clone().premultiply(new THREE.Matrix4().makeRotationX(ang)).elements)
  }
  for (let i = 0; i < 60; i++) {
    const ex = small(), ey = small(), ez = small()
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(ex, ey, ez, 'XYZ'))
    const px = num(), py = num(), pz = num()
    m.setPosition(px, py, pz)
    add('M4_INVERT', [ex, ey, ez, px, py, pz], m.clone().invert().elements)
  }

  for (let i = 0; i < 60; i++) {
    // 存原始 unit 输入，让 three 自己归一化——保证 golden 与 three r162 的
    // normalize 逐位一致（不预先用 Math.hypot，避免 1 ULP 差异）。
    const nx = unit(), ny = unit(), nz = unit()
    const px = num(), py = num(), pz = num(), qx = num(), qy = num(), qz = num()
    const nVec = new THREE.Vector3(nx, ny, nz).normalize()
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(nVec, new THREE.Vector3(px, py, pz))
    add('PLANE_CONST', [nx, ny, nz, px, py, pz], plane.constant)
    add('PLANE_NORMAL', [nx, ny, nz, px, py, pz], plane.normal.toArray())
    add('PLANE_DIST', [nx, ny, nz, px, py, pz, qx, qy, qz], plane.distanceToPoint(new THREE.Vector3(qx, qy, qz)))
  }
  {
    const arr = []
    const inputs = []
    for (let i = 0; i < 90; i++) {
      const x = num(), y = num(), z = num()
      inputs.push(x, y, z)
      arr.push(x, y, z)
    }
    const b = new THREE.Box3()
    for (let i = 0; i < arr.length; i += 3) b.expandByPoint(new THREE.Vector3(arr[i], arr[i + 1], arr[i + 2]))
    add('BOX3_MIN', inputs, b.min.toArray())
    add('BOX3_MAX', inputs, b.max.toArray())
    add('BOX3_CENTER', inputs, b.getCenter(new THREE.Vector3()).toArray())
    add('BOX3_SIZE', inputs, b.getSize(new THREE.Vector3()).toArray())
    const b2 = new THREE.Box3().setFromArray(arr)
    add('BOX3_ARR_MIN', inputs, b2.min.toArray())
    add('BOX3_ARR_MAX', inputs, b2.max.toArray())
  }

  let body = 'export type GCase = { i: (number | string)[]; o: number | number[] }\n\n'
  body += 'export const GOLDEN: Record<string, GCase[]> = {\n'
  for (const [k, cases] of Object.entries(C)) {
    body += `  ${k}: [\n`
    for (const [inputs, output] of cases) {
      const fi = fmt(inputs)
      const fo = Array.isArray(output) ? fmt(output) : String(output)
      body += `    { i: ${fi}, o: ${fo} },\n`
    }
    body += '  ],\n'
  }
  body += '}\n'
  write('packages/core/test/math3d/three-r162.golden.ts', body)
  console.log('  core cases:', Object.values(C).reduce((s, a) => s + a.length, 0))
}

// ───────────────────────── mesh/parametric ─────────────────────────
{
  const C = {}
  const add = (k, inputs, positions, indices) => (C[k] ||= []).push({ inputs, positions: Array.from(positions), indices: Array.from(indices) })
  const cases = {
    BOX: [[2, 3, 4, 1, 1, 1], [10, 20, 30, 2, 3, 4]],
    CYL: [[1, 1, 3, 16], [2, 1, 5, 12]],
    CONE: [[3, 4, 12]],
    SPHERE: [[5, 12, 8], [2, 16, 10]],
  }
  for (const [w, h, d, ws, hs, ds] of cases.BOX) {
    const g = new THREE.BoxGeometry(w, h, d, ws, hs, ds)
    add('BOX', [w, h, d, ws, hs, ds], g.attributes.position.array, g.index.array)
  }
  for (const [rt, rb, h, seg] of cases.CYL) {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg)
    add('CYL', [rt, rb, h, seg], g.attributes.position.array, g.index.array)
  }
  for (const [r, h, seg] of cases.CONE) {
    const g = new THREE.ConeGeometry(r, h, seg)
    add('CONE', [r, h, seg], g.attributes.position.array, g.index.array)
  }
  for (const [r, ws, hs] of cases.SPHERE) {
    const g = new THREE.SphereGeometry(r, ws, hs)
    add('SPHERE', [r, ws, hs], g.attributes.position.array, g.index.array)
  }
  let body = 'export type ParametricCase = { inputs: number[]; positions: number[]; indices: number[] }\n\n'
  body += 'export const GOLDEN: Record<string, ParametricCase[]> = {\n'
  for (const [k, cs] of Object.entries(C)) {
    body += `  ${k}: [\n`
    for (const c of cs) {
      body += `    { inputs: ${fmt(c.inputs)}, positions: ${fmt(c.positions)}, indices: ${fmt(c.indices)} },\n`
    }
    body += '  ],\n'
  }
  body += '}\n'
  write('packages/mesh/test/mesh/meshdata-parametric.golden.ts', body)
  console.log('  parametric cases:', Object.values(C).reduce((s, a) => s + a.length, 0))
}

// ───────────────────────── mesh/extrude ─────────────────────────
{
  const dedupPos = (arr) => {
    const seen = new Set(), out = []
    for (let i = 0; i < arr.length / 3; i++) {
      const k = `${arr[i * 3]},${arr[i * 3 + 1]},${arr[i * 3 + 2]}`
      if (!seen.has(k)) { seen.add(k); out.push(arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]) }
    }
    return out.sort((a, b) => a - b)
  }
  const faceNormals = (arr) => {
    const set = new Set()
    for (let i = 0; i < arr.length; i += 9) {
      const ax = arr[i], ay = arr[i + 1], az = arr[i + 2]
      const bx = arr[i + 3], by = arr[i + 4], bz = arr[i + 5]
      const cx = arr[i + 6], cy = arr[i + 7], cz = arr[i + 8]
      const ux = bx - ax, uy = by - ay, uz = bz - az
      const vx = cx - ax, vy = cy - ay, vz = cz - az
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
      nx /= len; ny /= len; nz /= len
      set.add(`${nx},${ny},${nz}`)
    }
    return [...set].sort()
  }
  const rectWithHole = (cwOuter) => {
    const outer = cwOuter ? [[0, 0], [0, 10], [10, 10], [10, 0]] : [[0, 0], [10, 0], [10, 10], [0, 10]]
    const hole = cwOuter ? [[3, 3], [7, 3], [7, 7], [3, 7]] : [[3, 3], [3, 7], [7, 7], [7, 3]]
    return { outer, holes: [hole] }
  }
  const threeExtrude = (contours, depth) => {
    const shapes = contours.map((c) => {
      const s = new THREE.Shape()
      s.moveTo(c.outer[0][0], c.outer[0][1])
      for (let i = 1; i < c.outer.length; i++) s.lineTo(c.outer[i][0], c.outer[i][1])
      s.closePath()
      for (const h of c.holes) {
        const p = new THREE.Path()
        p.moveTo(h[0][0], h[0][1])
        for (let i = 1; i < h.length; i++) p.lineTo(h[i][0], h[i][1])
        p.closePath()
        s.holes.push(p)
      }
      return s
    })
    const geo = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false, curveSegments: 12 })
    return geo.getAttribute('position').array
  }

  const cases = [
    { name: 'RECT_CCW_CW', contours: [rectWithHole(false)], depth: 5 },
    { name: 'RECT_CW_CCW', contours: [rectWithHole(true)], depth: 3 },
    { name: 'TWO_CONTOURS', contours: [rectWithHole(false), { outer: [[20, 0], [24, 0], [24, 4], [20, 4]], holes: [] }], depth: 2 },
    { name: 'L_SHAPE', contours: [{ outer: [[0, 0], [10, 0], [10, 10], [4, 10], [4, 4], [0, 4]], holes: [] }], depth: 7 },
  ]
  let body = 'export type ExtrudeCase = { verts: number[]; normals: number[] }\n\n'
  body += 'export const GOLDEN: Record<string, ExtrudeCase> = {\n'
  for (const c of cases) {
    const pos = threeExtrude(c.contours, c.depth)
    const verts = dedupPos(pos)
    const normals = faceNormals(pos).flatMap((s) => s.split(',').map(Number))
    body += `  ${c.name}: { verts: ${fmt(verts)}, normals: ${fmt(normals)} },\n`
    console.log('  extrude', c.name, 'verts', verts.length / 3, 'normal-triples', normals.length / 3)
  }
  body += '}\n'
  write('packages/mesh/test/mesh/meshdata-extrude.golden.ts', body)
}

console.log('done')
