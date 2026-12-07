// Naming-cost probe — quantifies the per-boolean role-table (naming) overhead
// on the occt engine by timing the same 30-cut sequence twice:
//   A) cutWithHistoryBrep        — kernel boolean only (no role table)
//   B) booleanWithRoleTable      — boolean + S4a/S4b/S8 geom-key bookkeeping
// Run: npx tsx scripts/probe-naming-cost.ts
import { performance } from 'node:perf_hooks'
import { createOcctPrimitives } from '../src/occt-kernel/occt-primitives'
import { booleanWithRoleTable, cutWithHistoryBrep, HASH_UPPER_BOUND } from '../src/brep/face-evolution'
import type { BrepHandle } from '../src/brep/engine/types'

const kernel = await createOcctPrimitives()

// Slab + 10x6 grid of through-top pockets (each cut adds ~5 faces, final ~306).
const xs = [5, 25, 45, 65, 85, 105, 125, 145, 165, 185]
const ys = [5, 25, 45, 65, 85, 105]
const tools: BrepHandle[] = []
for (const y of ys) {
  for (const x of xs) {
    tools.push(kernel.makeBoxFromCorners({ x, y, z: 5 }, { x: x + 10, y: y + 10, z: 35 }))
  }
}

function faceCount(shape: BrepHandle): number {
  return kernel.subShapeHashes(shape, 'face', HASH_UPPER_BOUND).length
}

// Variant A: kernel boolean only.
{
  let acc = kernel.makeBox(200, 120, 20)
  const t0 = performance.now()
  for (let i = 0; i < tools.length; i++) {
    const { result } = cutWithHistoryBrep(kernel, acc, tools[i]!)
    acc = result
  }
  const dt = performance.now() - t0
  console.log(`A cutWithHistoryBrep   : ${(dt / 1000).toFixed(2)}s total, ${(dt / tools.length).toFixed(0)}ms/op, final faces ${faceCount(acc)}`)
}

// Variant B: boolean + role-table geom-key bookkeeping.
{
  let acc = kernel.makeBox(200, 120, 20)
  const empty = new Map<unknown, unknown>()
  const t0 = performance.now()
  for (let i = 0; i < tools.length; i++) {
    const { result } = booleanWithRoleTable(kernel, 'cut', acc, tools[i]!, empty, empty, `cut${i}`)
    acc = result
  }
  const dt = performance.now() - t0
  console.log(`B booleanWithRoleTable : ${(dt / 1000).toFixed(2)}s total, ${(dt / tools.length).toFixed(0)}ms/op, final faces ${faceCount(acc)}`)
}
