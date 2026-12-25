/**
 * gen-engine-namespaces — static generator for the `occt` / `smlib` engine
 * namespaces and the cad member kernel map.
 *
 * Inputs:
 * - node_modules/occt-wasm/dist/index.d.ts + @faicad/smlib-wasm/dist/index.d.ts
 * - docs/analysis/2026-12-18-occt-smlib-api-classification.json (category ledger)
 *
 * Output:
 * - packages/core/src/api/engine-namespaces.generated.ts
 *
 * The generated namespace exposes ONLY engine-unique methods (common methods
 * are excluded — calling them through `occt`/`smlib` is misuse; use `cad`).
 * Lifecycle methods (release/scope/checkpoint/...), opaque XCAF entry points and
 * other non-exposed methods are omitted as well.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const ledgerPath = resolve(root, 'docs/analysis/2026-12-18-occt-smlib-api-classification.json')
const occtDts = resolve(root, 'node_modules/occt-wasm/dist/index.d.ts')
const smlibDts = resolve(root, 'node_modules/@faicad/smlib-wasm/dist/index.d.ts')
const outPath = resolve(here, '../src/api/engine-namespaces.generated.ts')

type Cat = { name: string; category: string; cadOp?: string; extra?: string }
const ledger = JSON.parse(readFileSync(ledgerPath, 'utf-8')) as {
  occt: Cat[]
  smlib: Cat[]
}

interface MethodInfo {
  name: string
  returns: string
}

function extractClassMethods(dtsPath: string, className: string): MethodInfo[] {
  const src = ts.createSourceFile(dtsPath, readFileSync(dtsPath, 'utf-8'), ts.ScriptTarget.Latest, true)
  const out: MethodInfo[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) && node.name?.text === className) {
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) {
          const name = member.name.text
          if (name.startsWith('[')) continue
          const returns = member.type ? member.type.getText(src) : 'unknown'
          out.push({ name, returns })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(src)
  // De-duplicate overloads (last signature wins for return type).
  const map = new Map<string, MethodInfo>()
  for (const m of out) map.set(m.name, m)
  return [...map.values()]
}

function returnKind(engine: 'occt' | 'smlib', returns: string): 'none' | 'shape' | 'shape[]' {
  const r = returns.replace(/\s+/g, '')
  if (engine === 'occt') {
    if (r === 'ShapeHandle') return 'shape'
    if (r === 'ShapeHandle[]' || r === 'Array<ShapeHandle>') return 'shape[]'
    return 'none'
  }
  const shapeIds = ['SolidId', 'FaceId', 'EdgeId', 'ShellId', 'WireId', 'CompoundId', 'VertexId']
  if (shapeIds.includes(r)) return 'shape'
  if (r.endsWith('[]') && shapeIds.includes(r.slice(0, -2))) return 'shape[]'
  return 'none'
}

function emitNamespace(engine: 'occt' | 'smlib', methods: MethodInfo[], cats: Cat[]): string[] {
  const allowed = new Set(
    cats
      .filter((c) => (engine === 'occt'
        ? c.category === 'occt-only' || c.category === 'exempt-candidate' || c.category === 'occt-only-opaque'
        : c.category === 'smlib-only'))
      .map((c) => c.name),
  )
  return methods
    .filter((m) => allowed.has(m.name))
    .map((m) => ({ name: m.name, kind: returnKind(engine, m.returns) }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((m) => `  { name: '${m.name}', returns: '${m.kind}' },`)
}

// cad members that only work on OCCT (curated ledger from
// docs/analysis/2026-12-18-occt-smlib-api-classification.md §5.1).
const CAD_OCCT_ONLY = [
  'screw', 'sketchOnSurface', 'punchHole', 'draft', 'thicken', 'reverseShape',
  'sweepRaw', 'loftAdvanced', 'surface', 'interpolateSurface', 'nurbsSurface',
  'offset2d', 'solidFromFaces', 'halfSpace',
  'approximatePoints', 'approximateCurve', 'interpolateWithTangents', 'interpolateCurve',
  'nurbsCurve', 'curveDegreeElevate',
  'curveKnotInsert', 'curveKnotRemove', 'faceOnSurface', 'nonPlanarFace', 'fillSurface', 'makeSolid',
  'reverseSurfaceU', 'outerWire', 'draftPrism', 'liftCurve2d', 'commonCells',
  'boolean', 'import_brep', 'complexExtrude', 'twistExtrude', 'roof', 'thread',
  'locate', 'split', 'offset', 'heal', 'simplify', 'autoHeal', 'fixSelfIntersection',
  'isEdge', 'isFace', 'isShell', 'isVertex', 'isWire', 'isCompound', 'isCompSolid',
  'isEqual', 'toSVG', 'toMultiviewSVG', 'toPNG', 'toMultiviewPNG', 'containsPoint',
  'distanceBetween', 'inertia', 'linearCenterOfMass', 'projectPointOnEdge',
  'projectPointOnFace', 'classifyPointOnFace', 'uvFromPoint', 'vertexPosition',
  'subShapeCount', 'iterShapes', 'curveIsPeriodic', 'exportBrep',
  'filletVariable', 'ellipsoid', 'defeature', 'unifySameDomain', 'sew',
  'sewAndSolidify', 'removeHolesFromFace', 'convexHull',
]
const CAD_PARTIAL = ['chamfer', 'loft']

function emitKernelMap(): string[] {
  const lines: string[] = []
  for (const name of [...CAD_OCCT_ONLY].sort()) {
    lines.push(`  ${JSON.stringify(name)}: { kernel: 'occt' },`)
  }
  for (const name of [...CAD_PARTIAL].sort()) {
    lines.push(`  ${JSON.stringify(name)}: { kernel: 'common', partial: true },`)
  }
  return lines
}

const occtMethods = extractClassMethods(occtDts, 'OcctKernel')
const smlibMethods = extractClassMethods(smlibDts, 'SmlibKernel')

// A method that exists in the engine `.d.ts` but has no ledger category would be
// silently dropped from the namespace — that silently shrinks the escape hatch
// whenever the engine dependency is upgraded. Refuse to generate instead.
function assertClassified(engine: 'occt' | 'smlib', methods: MethodInfo[], cats: Cat[]): void {
  const known = new Set(cats.map((c) => c.name))
  const unclassified = methods.map((m) => m.name).filter((n) => !known.has(n))
  if (unclassified.length > 0) {
    throw new Error(
      `[gen-engine-namespaces] ${engine}: ${unclassified.length} method(s) in the engine .d.ts have no ` +
        `category in ${ledgerPath}:\n  ${unclassified.join(', ')}\n` +
        'Classify them (common / <engine>-only / exempt-candidate / not-exposed) before regenerating.',
    )
  }
  const present = new Set(methods.map((m) => m.name))
  const stale = cats.map((c) => c.name).filter((n) => !present.has(n) && !n.startsWith('['))
  if (stale.length > 0) {
    console.warn(`[gen-engine-namespaces] ${engine}: ledger entries with no counterpart in .d.ts: ${stale.join(', ')}`)
  }
}
assertClassified('occt', occtMethods, ledger.occt)
assertClassified('smlib', smlibMethods, ledger.smlib)

const occtEntries = emitNamespace('occt', occtMethods, ledger.occt)
const smlibEntries = emitNamespace('smlib', smlibMethods, ledger.smlib)

// Engine methods that have a portable `cad.<op>` counterpart. Calling one through
// `occt` / `smlib` is refused with E_USE_CAD_OP instead of a bare "not a function".
const sharedMethods = [...new Set(
  [...ledger.occt, ...ledger.smlib].filter((c) => c.category === 'common').map((c) => c.name),
)].sort()

const out = `/**
 * AUTO-GENERATED by packages/core/scripts/gen-engine-namespaces.ts — DO NOT EDIT.
 *
 * Static method tables for the engine-unique \`occt\` / \`smlib\` namespaces and
 * the explicit kernel tag map for every single-engine \`cad\` member.
 * Regenerate with: npx tsx packages/core/scripts/gen-engine-namespaces.ts
 */

/** One engine-unique method exposed on a static engine namespace. */
export interface EngineMethodSpec {
  readonly name: string
  readonly returns: 'none' | 'shape' | 'shape[]'
}

/** OCCT-unique methods reachable as \`occt.<name>(...)\`. */
export const OCCT_NAMESPACE_METHODS: readonly EngineMethodSpec[] = [
${occtEntries.join('\n')}
]

/** smlib-unique methods reachable as \`smlib.<name>(...)\`. */
export const SMLIB_NAMESPACE_METHODS: readonly EngineMethodSpec[] = [
${smlibEntries.join('\n')}
]

/** Kernel tag for one \`cad\` member: which engines can run it, and whether only partially. */
export interface CadKernelEntry {
  readonly kernel: 'common' | 'occt' | 'smlib'
  readonly partial?: boolean
}

/** Explicit kernel tags overriding the generated default for a \`cad\` member. */
export const CAD_KERNEL_OVERRIDES: Readonly<Record<string, CadKernelEntry>> = {
${emitKernelMap().join('\n')}
}

/**
 * Engine methods that also exist as a portable \`cad.<op>\`. They are absent from
 * the engine namespaces on purpose, so accessing one is reported as
 * \`E_USE_CAD_OP\` rather than an unhelpful "not a function".
 */
export const ENGINE_SHARED_METHODS: readonly string[] = [
${sharedMethods.map((n) => `  ${JSON.stringify(n)},`).join('\n')}
]
`

writeFileSync(outPath, out, 'utf-8')
console.log(`[gen-engine-namespaces] occt=${occtEntries.length} smlib=${smlibEntries.length} shared=${sharedMethods.length} cadOverrides=${CAD_OCCT_ONLY.length + CAD_PARTIAL.length}`)