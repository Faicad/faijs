// Hash-stability probe — precondition for a {face hash -> geomKey} memo:
// does subShapeHashes change when a shape is translated (Location change)?
// If hashes survive translation, a hash-keyed memo would return stale keys.
// Run: npx tsx scripts/probe-hash-stability.ts
import { createOcctPrimitives } from '../src/occt-kernel/occt-primitives'
import { HASH_UPPER_BOUND } from '../src/brep/face-evolution'

const kernel = await createOcctPrimitives()
const box = kernel.makeBox(10, 10, 10)
const before = Array.from(kernel.subShapeHashes(box, 'face', HASH_UPPER_BOUND))
const moved = kernel.translate(box, 5, 0, 0)
const after = Array.from(kernel.subShapeHashes(moved, 'face', HASH_UPPER_BOUND))
console.log('before:', before.join(','))
console.log('after :', after.join(','))
console.log('same  :', before.length === after.length && before.every((h, i) => h === after[i]))
