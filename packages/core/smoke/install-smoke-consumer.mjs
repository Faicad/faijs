/**
 * install-smoke-consumer — executed inside the isolated install directory.
 *
 * One sketch through the full solve pipeline: a rectangle with horizontal +
 * length constraints, solved by planegcs. Asserts the solved geometry matches
 * the analytical answer and prints a JSON summary on stdout.
 *
 * Import specifiers are the **published subpaths** of the packed tarball, i.e.
 * exactly what a downstream consumer writes after the 2026-10-13 merge
 * (sketch lives in core: `@faicad/faijs/sketch` + `@faicad/faijs/sketch/node`).
 * A missing/broken export subpath or an un-fixed import extension in `dist/`
 * surfaces here and nowhere else.
 *
 * This file is NOT compiled by tsc (lives outside src/) and NOT included in the
 * tarball (`files: ["dist","NOTICE","LICENSE"]`) — it is copied into the temp
 * install dir by `test/install-smoke.test.ts`.
 */
import * as rootMod from '@faicad/faijs'
import { executeScript } from '@faicad/faijs/node'
import { solveSketch } from '@faicad/faijs/sketch'
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node'

if (typeof rootMod.createRuntime !== 'function') {
  console.error('ROOT EXPORT MISSING: createRuntime is not a function on @faicad/faijs root entry')
  process.exit(1)
}

const solver = await createNodePlanegcsSolver()

const geoms = [
  { tag: 'bottom', kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 },
  { tag: 'right', kind: 'line', x1: 40, y1: 0, x2: 40, y2: 30 },
  { tag: 'top', kind: 'line', x1: 40, y1: 30, x2: 0, y2: 30 },
  { tag: 'left', kind: 'line', x1: 0, y1: 30, x2: 0, y2: 0 },
]
const constraints = [
  { kind: 'horizontal', of: { tag: 'bottom' } },
  { kind: 'horizontal', of: { tag: 'top' } },
  { kind: 'vertical', of: { tag: 'left' } },
  { kind: 'vertical', of: { tag: 'right' } },
  { kind: 'coincident', a: { tag: 'bottom', at: 'end' }, b: { tag: 'right', at: 'start' } },
  { kind: 'coincident', a: { tag: 'right', at: 'end' }, b: { tag: 'top', at: 'start' } },
  { kind: 'coincident', a: { tag: 'top', at: 'end' }, b: { tag: 'left', at: 'start' } },
  { kind: 'coincident', a: { tag: 'left', at: 'end' }, b: { tag: 'bottom', at: 'start' } },
  { kind: 'length', of: { tag: 'bottom' }, value: 50 },
  { kind: 'length', of: { tag: 'left' }, value: 40 },
]

const out = await solveSketch(geoms, constraints, { solver })

if (!out.converged) {
  console.error('SOLVE FAILED:', out.reason)
  process.exit(1)
}

const bottom = out.geoms[0]
const left = out.geoms[3]
const bottomLen = Math.hypot(bottom.x2 - bottom.x1, bottom.y2 - bottom.y1)
const leftLen = Math.hypot(left.x2 - left.x1, left.y2 - left.y1)

const summary = {
  converged: out.converged,
  status: out.status,
  bottomLen,
  leftLen,
  bottomLenOk: Math.abs(bottomLen - 50) < 1e-4,
  leftLenOk: Math.abs(leftLen - 40) < 1e-4,
}

// BREP publish-state checks (Phase 0E): BREP box + STEP export/re-import roundtrip + default-font text
// (omitting `font` forces NodeFontProvider to locate OpenSans-Regular.ttf inside the installed package's
// dist/assets — catches core packaging missing src/assets/fonts copy or tsc-only build).
const brep = await executeScript([
  "import * as cad from '@faicad/faijs'",
  'let part0 = cad.box(10, 20, 30)',
  'let stepText = cad.exportStep(part0)',
  "let label = cad.text({ text: 'Hi', size: 10, depth: 2 })",
  'let labelStep = cad.exportStep(label)',
].join('\n'), { includeOutputs: true })

if (brep.failedAt) {
  console.error('BREP SCRIPT FAILED:', JSON.stringify(brep.failedAt))
  process.exit(1)
}
const boxEntry = brep.brepSolids.get('part0')
const boxVol = boxEntry.kernel.getVolume(boxEntry.solid)
const stepText = brep.activeValues.get('stepText')
const reimported = boxEntry.kernel.importStep(stepText)
const roundtripVol = boxEntry.kernel.getVolume(reimported)
const labelStepText = brep.activeValues.get('labelStep')

Object.assign(summary, {
  boxVol,
  roundtripVol,
  boxOk: Math.abs(boxVol - 6000) < 1e-3,
  roundtripOk: Math.abs(roundtripVol - 6000) < 1e-2,
  defaultFontTextOk: typeof labelStepText === 'string' && labelStepText.includes('ISO-10303-21') && labelStepText.length > 5000,
})

console.log(JSON.stringify(summary))

if (!summary.bottomLenOk || !summary.leftLenOk || !summary.boxOk || !summary.roundtripOk || !summary.defaultFontTextOk) {
  console.error('GEOMETRY MISMATCH:', JSON.stringify(summary))
  process.exit(1)
}
