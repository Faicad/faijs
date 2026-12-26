#!/usr/bin/env tsx
/**
 * check-api-test-coverage — source-based API test coverage gate
 *
 * Source-level export surface + parameter manifest extractor + L1/L2 coverage gate.
 * Reads package.json exports → maps to source files → builds ts.Program →
 * extracts exported symbols + their parameters → checks test/ files for coverage.
 *
 * Usage: npx tsx scripts/check-api-test-coverage.ts --package=<dir> [options]
 *   --package=<dir>        package directory under packages/ (e.g. "core", "sheetmetal")
 *   --report-only          produce manifest only, do not fail
 *   --generate-exemptions  write classified current gaps to api-coverage-exemptions.json and exit
 *
 * P3-1: the legacy anonymous api-coverage-baseline.json is retired. Remaining gaps
 * must be classified in api-coverage-exemptions.json with a category + reason;
 * only classified gaps are suppressed, and any NEW gap fails the gate.
 */

import * as ts from 'typescript'
import { readFileSync, existsSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { resolve, join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

// ── CLI args ──
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=')
    return [k, v ?? 'true']
  }),
)

const pkgDir = args.package
if (!pkgDir) {
  console.error('Usage: npx tsx scripts/check-api-test-coverage.ts --package=<dir>')
  process.exit(1)
}

const pkgRoot = args['package-dir'] ? resolve(args['package-dir']) : resolve(ROOT, 'packages', pkgDir)
const pkgJsonPath = join(pkgRoot, 'package.json')
if (!existsSync(pkgJsonPath)) {
  console.error(`package.json not found: ${pkgJsonPath}`)
  process.exit(1)
}

const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'))
const reportOnly = args['report-only'] === 'true'

// P3-1: the legacy suppression baseline has been retired. Remaining gaps must be
// explicitly classified in api-coverage-exemptions.json (category + reason); any
// unclassified gap fails the gate. A leftover api-coverage-baseline.json is an
// error (zombie baseline), never a silent suppression mechanism.
const baselinePath = join(pkgRoot, 'api-coverage-baseline.json')
const exemptionsPath = join(pkgRoot, 'api-coverage-exemptions.json')
const ALLOWED_CATEGORIES = new Set([
  'type-or-constant',
  'integration-consumer',
  'internal-bridge',
  'advanced-api',
  'optional-option',
])
interface ExemptionEntry {
  kind: 'l1' | 'l2'
  name: string
  param?: string
  category: string
  reason: string
}
interface ExemptionFile {
  schemaVersion: number
  entries: ExemptionEntry[]
}
const generateExemptions = args['generate-exemptions'] === 'true'
let exemptions: ExemptionFile | null = null
if (!generateExemptions && existsSync(exemptionsPath)) {
  exemptions = JSON.parse(readFileSync(exemptionsPath, 'utf-8')) as ExemptionFile
}
const zombieBaseline = existsSync(baselinePath)
if (zombieBaseline && !generateExemptions) {
  console.error(
    `❌ Zombie api-coverage-baseline.json found in ${relative(ROOT, pkgRoot)} — ` +
    'delete it and move still-needed entries to api-coverage-exemptions.json with a category.',
  )
  process.exit(1)
}

// ── 1. Map exports to source files ──

interface ExportEntry {
  /** The export key from package.json (e.g. ".", "./api"). */
  key: string
  /** The resolved source .ts file path (absolute). */
  sourceFile: string
}

function exportsToSourceFiles(exports: Record<string, { types?: string }>): ExportEntry[] {
  const entries: ExportEntry[] = []
  for (const [key, val] of Object.entries(exports)) {
    // Skip wildcard keys (they are patterns, not concrete entries)
    if (key.includes('*')) continue
    if (!val?.types) continue
    // dist/ mirrors src/: strip .d.ts, replace dist/ with src/, add .ts
    let typesPath = val.types.replace(/\.d\.ts$/, '')
    typesPath = typesPath.replace(/^\.\/dist\//, './src/')
    // Try .ts, then .tsx
    const tsPath = join(pkgRoot, typesPath + '.ts')
    const tsxPath = join(pkgRoot, typesPath + '.tsx')
    if (existsSync(tsPath)) {
      entries.push({ key, sourceFile: tsPath })
    } else if (existsSync(tsxPath)) {
      entries.push({ key, sourceFile: tsxPath })
    } else {
      console.warn(`  WARN: source not found for "${key}": ${typesPath}.ts(.tsx)`)
    }
  }
  return entries
}

const exportEntries = exportsToSourceFiles(pkgJson.exports)
if (exportEntries.length === 0) {
  console.error(`No concrete export entries found for ${pkgJson.name}`)
  process.exit(0)
}

console.log(`\nPackage: ${pkgJson.name} (${pkgDir})`)
console.log(`Export entries: ${exportEntries.length}`)
for (const e of exportEntries) {
  console.log(`  ${e.key} → ${relative(pkgRoot, e.sourceFile)}`)
}

// ── 2. Build ts.Program from source files ──

// Collect all source files reachable from the entry points
const rootFiles = exportEntries.map((e) => e.sourceFile)

// Read tsconfig for compiler options
const tsconfigPath = join(pkgRoot, 'tsconfig.json')
let compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  esModuleInterop: true,
  skipLibCheck: true,
  noEmit: true,
}

if (existsSync(tsconfigPath)) {
  const tsconfigRaw = ts.readConfigFile(tsconfigPath, ts.sys.readFile)
  if (tsconfigRaw.config) {
    // Use parseJsonConfigFileContent to properly parse string-valued options
    const parsed = ts.parseJsonConfigFileContent(
      tsconfigRaw.config,
      ts.sys,
      pkgRoot,
    )
    compilerOptions = {
      ...parsed.options,
      noEmit: true,
      declaration: false,
      declarationMap: false,
      sourceMap: false,
    }
  }
}

const program = ts.createProgram(rootFiles, compilerOptions)
const checker = program.getTypeChecker()

// ── 3. Extract exported symbols + parameters ──

interface ApiParam {
  name: string
  /** Whether this parameter is an options object (has named properties). */
  isObject: boolean
  /** If isObject, the property names extracted from the type. */
  properties?: string[]
  /** Whether the parameter is optional. */
  optional: boolean
}

interface ApiEntry {
  name: string
  /** The export key this symbol comes from. */
  exportKey: string
  /** Parameter list (positional). */
  params: ApiParam[]
  /** Whether this is a function (vs class/const/type). */
  kind: 'function' | 'class' | 'const' | 'type'
  /** Whether this function is a dual-op (defineOp/compatOp). */
  isOp?: boolean
  /** If isOp, the schema-declared parameter names (from DualOpMeta.schema). */
  schemaParams?: string[]
  /** Refined L2 option keys when JSDoc fell back to positional signature params. */
  opL2Params?: string[]
}

/** Known option-container parameter names whose properties are testable parameters. */
const OPTION_PARAM_NAMES = new Set([
  'options', 'opts', 'config', 'params', 'args', 'settings', 'props',
])

/** Well-known Array/Object prototype methods — not testable parameters. */
const ARRAY_METHODS = new Set([
  'length', 'toString', 'toLocaleString', 'valueOf', 'pop', 'push',
  'concat', 'join', 'reverse', 'shift', 'slice', 'sort', 'splice',
  'unshift', 'indexOf', 'lastIndexOf', 'every', 'some', 'forEach',
  'map', 'filter', 'reduce', 'reduceRight', 'find', 'findIndex',
  'fill', 'copyWithin', 'entries', 'keys', 'values', 'includes',
  'flatMap', 'flat', 'at', 'findLast', 'findLastIndex', 'toReversed',
  'toSorted', 'toSpliced', 'with', 'constructor', 'hasOwnProperty',
  'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString',
  '__@iterator@93', '__@unscopables@95', '__@iterator@166',
  '__@unscopables@168',
])

/** Extract parameter info from a function declaration's signature. */
function extractParams(sig: ts.Signature): ApiParam[] {
  const params: ApiParam[] = []
  for (const decl of sig.getParameters()) {
    const sym = decl
    const name = sym.getName()
    if (name === 'this') continue

    const decls = sym.getDeclarations()
    if (!decls || decls.length === 0) continue

    const paramDecl = decls[0] as ts.ParameterDeclaration
    const optional = !!paramDecl.questionToken || !!paramDecl.initializer

    // Check if the type is an object type。可选参数 `opts?: Foo` 在 strictNullChecks
    // 下的类型是 `Foo | undefined`（TypeFlags.Union），必须剥掉 null/undefined 成员
    // 再取 Object 属性——否则全部可选 options 参数都会被漏判成非对象参数。
    const rawType = checker.getTypeOfSymbolAtLocation(sym, paramDecl)
    const nonNullTypes = rawType.isUnion()
      ? rawType.types.filter((t) => (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) === 0)
      : [rawType]
    const type = nonNullTypes.length === 1 ? nonNullTypes[0] : rawType
    const isObjectType = type && (type.flags & ts.TypeFlags.Object)

    // Only extract properties for option-container params or anonymous object
    // types (inline `{ foo: number, bar: string }`). Named types like `Shape`
    // are positional geometry inputs, not option bags — their properties are
    // not testable parameters.
    let properties: string[] | undefined
    if (isObjectType) {
      const isOptionName = OPTION_PARAM_NAMES.has(name)
      // Check if the type is anonymous (inline object literal type) vs named
      // type.symbol !== undefined means it's a named type (interface/class)
      const isNamedType = type.symbol && type.symbol.name !== '__type' && type.symbol.name !== 'Object'
      const shouldExtractProps = isOptionName || !isNamedType
      if (shouldExtractProps) {
        const props = checker.getPropertiesOfType(type)
        if (props.length > 0) {
          // Filter out numeric indices, array methods, and Object.prototype
          // methods — these are not testable parameters.
          const filtered = props
            .map((p) => p.getName())
            .filter((p) => {
              // Skip numeric indices (e.g. "0", "1", "2")
              if (/^\d+$/.test(p)) return false
              // Skip well-known array/Object methods
              if (ARRAY_METHODS.has(p)) return false
              // Skip Symbol-well-known properties (e.g. __@iterator@335)
              if (p.startsWith('__@')) return false
              return true
            })
          if (filtered.length > 0) {
            properties = filtered
          }
        }
      }
    }

    params.push({
      name,
      isObject: !!properties,
      properties,
      optional,
    })
  }
  return params
}

/** Follow re-export chains to find the ultimate value declaration. */
function resolveSymbol(sym: ts.Symbol): ts.Symbol {
  let current = sym
  let depth = 0
  while (depth < 20) {
    // If the symbol has no value declaration, it might be a re-export
    if (current.flags & ts.SymbolFlags.Alias) {
      const aliased = checker.getAliasedSymbol(current)
      if (aliased && aliased !== current) {
        current = aliased
        depth++
        continue
      }
    }
    break
  }
  return current
}

/**
 * Extract parameter names from JSDoc @param tags.
 * Handles dotted params like `@param params.depth` by extracting
 * the object property name (`.depth` → `depth`).
 *
 * JSDoc @param tags for ops are typically attached to the
 * VariableDeclaration / FirstStatement (the `export const xxx = defineOp(...)`
 * node), not to the defineOp call itself. The tag's `.name` is an AST node
 * (QualifiedName for dotted names, Identifier for simple names), so we use
 * `getText()` to get the full name string.
 */
function extractJsdocParams(decl: ts.Node): string[] | undefined {
  // JSDoc tags may be on the VariableStatement, FirstStatement, or other
  // ancestor nodes. Walk up the parent chain to find JSDoc tags.
  let jsdocTags: readonly ts.JSDocTag[] | undefined
  let current: ts.Node | undefined = decl
  while (current) {
    const tags = ts.getJSDocTags(current)
    if (tags && tags.length > 0) {
      jsdocTags = tags
      break
    }
    current = current.parent
  }
  if (!jsdocTags || jsdocTags.length === 0) return undefined

  const params: string[] = []
  for (const tag of jsdocTags) {
    if (tag.tagName.text !== 'param') continue
    // ts.JSDocParameterTag has a .name property which is an AST node
    // (QualifiedName for dotted names like "params.depth", Identifier for
    // simple names like "input").
    const paramTag = tag as unknown as { name?: ts.Node }
    const nameNode = paramTag.name
    if (!nameNode) continue
    // Use getText() to get the full name string from the AST node
    const name = nameNode.getText ? nameNode.getText() : ''
    if (!name) continue
    // For dotted names like "params.depth", extract the property name
    if (name.includes('.')) {
      const parts = name.split('.')
      // Use the last part (the property name)
      params.push(parts[parts.length - 1])
    } else {
      // Simple names — keep for now, filter wrappers below
      params.push(name)
    }
  }

  // Filter out positional wrapper param names (the Shape input / params container)
  const wrapperNames = new Set([
    'inputOrParams', 'maybeParams', 'args', 'params', 'options',
    'input', 'shape', 'shapes', 'solid', 'part',
  ])
  const filtered = params.filter((p) => !wrapperNames.has(p))
  return filtered.length > 0 ? filtered : undefined
}

/** Extract schema params from a defineOp/compatOp call expression. */
function extractSchemaParams(node: ts.Node): string[] | undefined {
  if (!ts.isCallExpression(node)) return undefined
  const fn = node.expression
  let fnName = ''
  if (ts.isIdentifier(fn)) fnName = fn.text
  else if (ts.isPropertyAccessExpression(fn)) fnName = fn.name.text

  if (fnName !== 'defineOp' && fnName !== 'compatOp') return undefined

  // First argument is the declaration object
  const arg = node.arguments[0]
  if (!arg || !ts.isObjectLiteralExpression(arg)) return undefined

  // Find the "schema" property
  for (const prop of arg.properties) {
    if (!ts.isPropertyAssignment(prop)) continue
    const propName = prop.name
    if (!ts.isIdentifier(propName) || propName.text !== 'schema') continue

    const schemaInit = prop.initializer
    if (!ts.isObjectLiteralExpression(schemaInit)) return undefined

    const schemaKeys: string[] = []
    for (const sProp of schemaInit.properties) {
      if (ts.isPropertyAssignment(sProp) && ts.isIdentifier(sProp.name)) {
        schemaKeys.push(sProp.name.text)
      } else if (ts.isShorthandPropertyAssignment(sProp)) {
        schemaKeys.push(sProp.name.text)
      }
    }
    return schemaKeys
  }
  return undefined
}

/**
 * Extract paramDims keys from a defineOp/compatOp call expression.
 * `paramDims` declares per-parameter dimension names (e.g.
 * `{ diameter: 'length', depth: 'length' }`), so its keys are a
 * reliable source of parameter names for ops without `schema`.
 */
function extractParamDimsKeys(node: ts.Node): string[] | undefined {
  if (!ts.isCallExpression(node)) return undefined
  const fn = node.expression
  let fnName = ''
  if (ts.isIdentifier(fn)) fnName = fn.text
  else if (ts.isPropertyAccessExpression(fn)) fnName = fn.name.text

  if (fnName !== 'defineOp' && fnName !== 'compatOp') return undefined

  const arg = node.arguments[0]
  if (!arg || !ts.isObjectLiteralExpression(arg)) return undefined

  for (const prop of arg.properties) {
    if (!ts.isPropertyAssignment(prop)) continue
    const propName = prop.name
    if (!ts.isIdentifier(propName) || propName.text !== 'paramDims') continue

    const dimsInit = prop.initializer
    if (!ts.isObjectLiteralExpression(dimsInit)) return undefined

    const keys: string[] = []
    for (const dProp of dimsInit.properties) {
      if (ts.isPropertyAssignment(dProp) && ts.isIdentifier(dProp.name)) {
        keys.push(dProp.name.text)
      } else if (ts.isShorthandPropertyAssignment(dProp)) {
        keys.push(dProp.name.text)
      }
    }
    return keys.length > 0 ? keys : undefined
  }
  return undefined
}

/** Find all defineOp/compatOp call expressions in a source file. */
function findOpCalls(sourceFile: ts.SourceFile): ts.CallExpression[] {
  const calls: ts.CallExpression[] = []
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const fn = node.expression
      let fnName = ''
      if (ts.isIdentifier(fn)) fnName = fn.text
      else if (ts.isPropertyAccessExpression(fn)) fnName = fn.name.text
      if (fnName === 'defineOp' || fnName === 'compatOp') {
        calls.push(node)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return calls
}

const apiEntries: ApiEntry[] = []
const seenSymbols = new Set<string>()

for (const entry of exportEntries) {
  const sourceFile = program.getSourceFile(entry.sourceFile)
  if (!sourceFile) {
    console.warn(`  WARN: could not get source file for ${entry.sourceFile}`)
    continue
  }

  const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
  if (!moduleSymbol) {
    console.warn(`  WARN: no module symbol for ${entry.sourceFile}`)
    continue
  }

  const exports = checker.getExportsOfModule(moduleSymbol)

  // Also find op calls in this file (for schema/paramDims extraction)
  const opCalls = findOpCalls(sourceFile)
  const opSchemaMap = new Map<string, string[]>() // var name → schema params
  const opParamDimsMap = new Map<string, string[]>() // var name → paramDims keys

  // Map export declarations to their initializer call expressions
  // to detect defineOp/compatOp and extract schema + paramDims
  for (const opCall of opCalls) {
    const schemaParams = extractSchemaParams(opCall)
    const paramDimsKeys = extractParamDimsKeys(opCall)
    // Find which variable this call is assigned to
    let parent = opCall.parent
    while (parent) {
      if (ts.isVariableDeclaration(parent)) {
        const varName = (parent.name as ts.Identifier).text
        if (schemaParams) opSchemaMap.set(varName, schemaParams)
        if (paramDimsKeys) opParamDimsMap.set(varName, paramDimsKeys)
        break
      }
      if (ts.isExportAssignment(parent)) {
        // Anonymous export — skip
        break
      }
      parent = parent.parent
    }
  }

  for (const exp of exports) {
    const name = exp.getName()
    if (seenSymbols.has(name)) continue
    seenSymbols.add(name)

    // `export type { X }`（或 `export { type X }`）只是类型再导出，即使底层符号恰好是
    // class/interface 也不能按值 API 计入 L1/L2。
    const decls0 = exp.declarations ?? []
    const explicitTypeReExport = decls0.some((d) => {
      if (ts.isExportSpecifier(d)) {
        if (d.isTypeOnly) return true
        const named = d.parent
        if (ts.isNamedExports(named) && ts.isExportDeclaration(named.parent) && named.parent.isTypeOnly) return true
      }
      if (ts.isExportDeclaration(d) && d.isTypeOnly) return true
      return false
    })
    if (explicitTypeReExport) {
      apiEntries.push({ name, exportKey: entry.key, params: [], kind: 'type' })
      continue
    }

    // Follow re-export chains to find the ultimate definition
    const resolved = resolveSymbol(exp)
    const symValueDecl = resolved.valueDeclaration ?? exp.valueDeclaration
    let kind: ApiEntry['kind'] = 'const'
    let params: ApiParam[] = []
    let isOp = false
    let schemaParams: string[] | undefined

    if (symValueDecl) {
      if (ts.isFunctionDeclaration(symValueDecl) || ts.isFunctionExpression(symValueDecl)) {
        kind = 'function'
        const sig = checker.getSignatureFromDeclaration(symValueDecl as ts.SignatureDeclaration)
        if (sig) {
          params = extractParams(sig)
        }
      } else if (ts.isClassDeclaration(symValueDecl)) {
        kind = 'class'
        const ctor = (symValueDecl as ts.ClassDeclaration).members.find(
          (m) => m.kind === ts.SyntaxKind.Constructor,
        ) as ts.ConstructorDeclaration | undefined
        if (ctor) {
          const sig = checker.getSignatureFromDeclaration(ctor)
          if (sig) params = extractParams(sig)
        }
      } else if (ts.isVariableDeclaration(symValueDecl)) {
        const init = symValueDecl.initializer
        if (init) {
          if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
            kind = 'function'
            const sig = checker.getSignatureFromDeclaration(init)
            if (sig) params = extractParams(sig)
          } else if (ts.isCallExpression(init)) {
            kind = 'function'
            const fn = init.expression
            let fnName = ''
            if (ts.isIdentifier(fn)) fnName = fn.text
            else if (ts.isPropertyAccessExpression(fn)) fnName = fn.name.text
            if (fnName === 'defineOp' || fnName === 'compatOp') {
              isOp = true
              schemaParams = extractSchemaParams(init)
              const type = checker.getTypeAtLocation(symValueDecl)
              const sigs = type.getCallSignatures()
              if (sigs.length > 0) {
                params = extractParams(sigs[0])
              }
            } else {
              const type = checker.getTypeAtLocation(symValueDecl)
              const sigs = type.getCallSignatures()
              if (sigs.length > 0) {
                kind = 'function'
                params = extractParams(sigs[0])
              }
            }
          }
        }
      }
    }

    // Also check opSchemaMap for this name (ops defined in the same file)
    if (!schemaParams && opSchemaMap.has(name)) {
      isOp = true
      schemaParams = opSchemaMap.get(name)
    }

    // For ops without schema, try JSDoc @param tags first (most complete),
    // then fall back to paramDims keys (partial but reliable).
    if (isOp && !schemaParams) {
      // Try all declarations (re-exported symbols may have JSDoc on original)
      const allDecls = resolved.declarations ?? exp.declarations ?? []
      for (const d of allDecls) {
        const jsdocParams = extractJsdocParams(d)
        if (jsdocParams) {
          schemaParams = jsdocParams
          break
        }
      }
    }
    if (isOp && !schemaParams && opParamDimsMap.has(name)) {
      schemaParams = opParamDimsMap.get(name)
    }

    // 非 schema 型 defineOp（`brep(profile, spine, opts)` 位置参数签名）若用 JSDoc
    // `@param` 兜底，会把位置参数名（profile/spine）误当成对象键要求 L2。
    // 这里从内层 brep 实现函数签名的对象参数提取真正的 options 键集作为 opL2Params。
    let opL2Params: string[] | undefined
    if (isOp && !opSchemaMap.has(name)) {
      const allDecls = resolved.declarations ?? exp.declarations ?? []
      for (const d of allDecls) {
        if (!ts.isVariableDeclaration(d) || !d.initializer || !ts.isCallExpression(d.initializer)) continue
        const cfgArg = d.initializer.arguments[0]
        if (!cfgArg || !ts.isObjectLiteralExpression(cfgArg)) continue
        for (const prop of cfgArg.properties) {
          const keyName = ts.isPropertyAssignment(prop) || ts.isMethodDeclaration(prop)
            ? (ts.isIdentifier(prop.name) ? prop.name.text : undefined)
            : undefined
          if (!keyName || (keyName !== 'brep' && keyName !== 'occt' && keyName !== 'execute')) continue
          const fnExpr = ts.isMethodDeclaration(prop) ? prop : (ts.isPropertyAssignment(prop) ? prop.initializer : undefined)
          if (!fnExpr || (!ts.isFunctionExpression(fnExpr) && !ts.isArrowFunction(fnExpr) && !ts.isMethodDeclaration(fnExpr))) continue
          const sig = checker.getSignatureFromDeclaration(fnExpr)
          if (!sig) continue
          const innerParams = extractParams(sig)
          const keys: string[] = []
          for (const p of innerParams) {
            if (p.isObject && p.properties && OPTION_PARAM_NAMES.has(p.name)) keys.push(...p.properties)
          }
          if (keys.length > 0) opL2Params = [...new Set(keys)]
        }
      }
    }

    // Skip type-only exports (interfaces, type aliases) with no value declaration
    if (!symValueDecl && !resolved.declarations?.length && !exp.declarations?.length) continue
    if (!symValueDecl && (exp.flags & ts.SymbolFlags.Type || resolved.flags & ts.SymbolFlags.Type)) {
      apiEntries.push({
        name,
        exportKey: entry.key,
        params: [],
        kind: 'type',
      })
      continue
    }

    apiEntries.push({
      name,
      exportKey: entry.key,
      params,
      kind,
      isOp,
      schemaParams,
      opL2Params,
    })
  }
}

// ── 4. Produce api-manifest.json ──

interface ManifestEntry {
  name: string
  exportKey: string
  kind: string
  isOp: boolean
  params: Array<{
    name: string
    isObject: boolean
    properties?: string[]
    optional: boolean
  }>
  /** Op schema-declared parameter names (when isOp=true). */
  schemaParams?: string[]
  /** Unified parameter list: for ops, schemaParams takes precedence; for functions, signature params. */
  unifiedParams?: string[]
  /**
   * L2-testable parameters: for ops, the schema/JSDoc params (passed as
   * object literal at call site); for non-op functions, only the properties
   * of option-container params (not positional params like `shape`, `part`).
   */
  l2Params?: string[]
}

const manifest: ManifestEntry[] = apiEntries.map((e) => {
  const entry: ManifestEntry = {
    name: e.name,
    exportKey: e.exportKey,
    kind: e.kind,
    isOp: !!e.isOp,
    params: e.params.map((p) => ({
      name: p.name,
      isObject: p.isObject,
      properties: p.properties,
      optional: p.optional,
    })),
  }

  if (e.isOp) {
    // For ops, schemaParams (from schema, JSDoc, or paramDims) is the
    // authoritative parameter list. Signature params (input Shape, params
    // Record) are positional containers, not testable parameters.
    if (e.schemaParams) {
      entry.schemaParams = e.schemaParams
      entry.unifiedParams = e.schemaParams
      // L2: schema params (or inner brep implementation options keys) are testable
      entry.l2Params = e.opL2Params ?? e.schemaParams
    } else if (e.opL2Params) {
      entry.l2Params = e.opL2Params
    } else {
      // Op with no extractable params (e.g. copy only takes a Shape input)
      entry.schemaParams = []
      entry.unifiedParams = []
      entry.l2Params = []
    }
  } else if (e.params.length > 0) {
    // For non-ops, flatten positional params + object properties
    const unified: string[] = []
    const l2: string[] = []
    for (const p of e.params) {
      if (p.isObject && p.properties) {
        unified.push(...p.properties)
        // L2: only option-container params (options/opts/config/params/...) properties
        // are testable at call sites — positional record params like `program` are
        // passed as whole values, not decomposed option bags.
        if (OPTION_PARAM_NAMES.has(p.name)) l2.push(...p.properties)
      } else {
        unified.push(p.name)
        // L2: positional params (shape, part, etc.) are not checked as
        // object literal properties — they're just passed positionally.
      }
    }
    entry.unifiedParams = unified
    entry.l2Params = l2
  }

  return entry
})

const manifestPath = join(pkgRoot, 'api-manifest.json')
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
console.log(`\nManifest written: ${relative(pkgRoot, manifestPath)} (${manifest.length} entries)`)

// Summary
const ops = manifest.filter((e) => e.isOp)
const functions = manifest.filter((e) => !e.isOp && e.kind === 'function')
const classes = manifest.filter((e) => e.kind === 'class')
const types = manifest.filter((e) => e.kind === 'type')
const consts = manifest.filter((e) => e.kind === 'const')

console.log(`  Ops: ${ops.length}, Functions: ${functions.length}, Classes: ${classes.length}, Types: ${types.length}, Consts: ${consts.length}`)

// List ops with their schema params
if (ops.length > 0) {
  console.log(`\n  Op schema parameters:`)
  for (const op of ops) {
    console.log(`    ${op.name}: [${op.schemaParams?.join(', ') ?? ''}]`)
  }
}

// List functions with params
if (functions.length > 0) {
  console.log(`\n  Function parameters:`)
  for (const fn of functions) {
    const params = fn.params.map((p) =>
      p.isObject ? `${p.name}: { ${p.properties?.join(', ')} }` : p.name,
    )
    console.log(`    ${fn.name}: (${params.join(', ')})`)
  }
}

if (reportOnly) {
  console.log('\n[report-only mode — no failure]')
  process.exit(0)
}

// ── 5. P3: L1/L2 coverage gate ──

/**
 * Collect all test files in the package's test directory.
 * Scans test dir for .test.ts and .test.tsx files.
 */
function collectTestFiles(testDir: string): string[] {
  if (!existsSync(testDir)) return []
  const results: string[] = []
  function scan(dir: string) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) {
        scan(full)
      } else if (st.isFile()) {
        if (full.endsWith('.test.ts') || full.endsWith('.test.tsx')) {
          results.push(full)
        }
      }
    }
  }
  scan(testDir)
  return results
}

/**
 * Collect .faijs fixture files used by tests.
 * Scans packages/tests/faijs/ for .faijs files that exercise this package's ops.
 */
function collectFaiJsFixtures(_pkgName: string): string[] {
  const fixturesDir = join(ROOT, 'packages', 'tests', 'faijs')
  if (!existsSync(fixturesDir)) return []
  const results: string[] = []
  function scan(dir: string) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) {
        scan(full)
      } else if (st.isFile() && full.endsWith('.faijs')) {
        results.push(full)
      }
    }
  }
  scan(fixturesDir)
  return results
}

const testDir = join(pkgRoot, 'test')
const testFiles = collectTestFiles(testDir)

// Also collect .faijs fixtures (they exercise ops via cad.* calls)
const faiJsFiles = collectFaiJsFixtures(pkgDir)

if (testFiles.length === 0 && faiJsFiles.length === 0) {
  console.error(`\n❌ No test files found in ${relative(ROOT, testDir)} or packages/tests/faijs/`)
  console.error('   Cannot verify API coverage without tests.')
  process.exit(1)
}

console.log(`\nTest files: ${testFiles.length} (.test.ts/.tsx) + ${faiJsFiles.length} (.faijs fixtures)`)

// ── Parse test files to AST and collect references ──

/**
 * Build test coverage signals for L1/L2.
 *
 * L1 只认「值引用」与真实调用，不再把纯 import 声明或未使用的类型引用算作覆盖：
 *   - 排除 ImportClause / ImportSpecifier / NamespaceImport 内的标识符；
 *   - 排除类型位置（TypeReferenceNode 等）与对象字面量纯 key；
 *   - 计入 PropertyAccessExpression 的属性名（`cad.box(...)`）与值位置标识符；
 *   - 计入测试代码字符串模板里的 `cad.<api>(...)` / `<ns>.<api>(...)`（本仓大量
 *     BREP 测试通过 `.faijs` 脚本字符串执行 op，这是真实调用而非注释假绿）。
 *
 * L2 把调用点实参解析到本文件 const 变量初始化器 / 本地工厂函数返回的对象字面量，
 * 穿透 SpreadAssignment 与 as/satisfies，并按导入绑定把 `b(...)` 映射回导出名 `box`，
 * 避免跨类同名方法裸名聚合污染。
 */
interface TestCoverage {
  /** Value-level identifiers referenced in tests (L1). */
  identifiers: Set<string>
  /** Map from exported function name to call-site object property names (L2). */
  callProps: Map<string, Set<string>>
}

function isInsideTypeNode(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent
  while (cur) {
    if (ts.isTypeNode(cur)) return true
    if (ts.isStatement(cur) || ts.isCallExpression(cur) || ts.isObjectLiteralExpression(cur)) return false
    cur = cur.parent
  }
  return false
}

function parseTestCoverage(filePath: string, apiNames: Set<string>, pkgName: string): TestCoverage {
  const content = readFileSync(filePath, 'utf-8')
  const identifiers = new Set<string>()
  const callProps = new Map<string, Set<string>>()

  const isJs = filePath.endsWith('.faijs') || filePath.endsWith('.js')
  const sf = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    isJs ? ts.ScriptKind.JS : ts.ScriptKind.TS,
  )

  // 本文件顶层/块级 const 变量与本地函数（用于追踪 options 变量与 settings() 工厂）
  const localInits = new Map<string, ts.Expression>()
  const localFnReturns = new Map<string, ts.Expression[]>()
  const localDecls = new Set<string>()
  const importMap = new Map<string, string>() // local -> exported name
  const nsImports = new Set<string>() // namespace local names from this package

  function unwrapExpr(e: ts.Expression): ts.Expression {
    let cur = e
    while (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isParenthesizedExpression(cur)) {
      cur = cur.expression
    }
    return cur
  }

  function preScan(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const mod = node.moduleSpecifier.text
      const clause = node.importClause
      if (clause && (mod === pkgName || mod.startsWith(pkgName + '/'))) {
        if (clause.name) importMap.set(clause.name.text, 'default')
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            nsImports.add(clause.namedBindings.name.text)
          } else {
            for (const el of clause.namedBindings.elements) {
              importMap.set(el.name.text, el.propertyName ? el.propertyName.text : el.name.text)
            }
          }
        }
      }
      return
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      localDecls.add(node.name.text)
      if (ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0) {
        localInits.set(node.name.text, unwrapExpr(node.initializer))
      }
    } else if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      localDecls.add(node.name.text)
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      localDecls.add(node.name.text)
      const rets: ts.Expression[] = []
      function collectRets(n: ts.Node) {
        if (ts.isFunctionLike(n) && n !== node) return
        if (ts.isReturnStatement(n) && n.expression) rets.push(unwrapExpr(n.expression))
        ts.forEachChild(n, collectRets)
      }
      if (node.body) collectRets(node.body)
      localFnReturns.set(node.name.text, rets)
    }
    ts.forEachChild(node, preScan)
  }
  preScan(sf)

  // 收集字符串字面量里的脚本调用 `cad.foo(` / `ns.foo(`（.faijs 内联测试脚本）
  function scanScriptStrings(text: string) {
    const re = /\b(?:cad|mesh|api|[a-zA-Z_$][\w$]*)\.([a-zA-Z_$][\w$]*)\s*\(/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      if (apiNames.has(m[1])) identifiers.add(m[1])
    }
  }

  const resolvedCallCache = new Set<ts.Node>()
  function collectResolvedProps(expr: ts.Expression, into: Set<string>, depth: number, resolveOuter = true) {
    if (depth > 4) return
    const e = unwrapExpr(expr)
    if (ts.isObjectLiteralExpression(e)) {
      collectObjectProps(e, into, depth, resolveOuter)
      return
    }
    if (!resolveOuter) return
    if (ts.isIdentifier(e)) {
      const init = localInits.get(e.text)
      if (init && init !== e) collectResolvedProps(init, into, depth + 1, resolveOuter)
      return
    }
    if (ts.isCallExpression(e) && ts.isIdentifier(e.expression)) {
      // 工厂函数模式：`settings({ rotationDeg: 5 })` 把入参 spread 进返回对象——
      // 调用实参里的对象属性同样流入最终 options，必须一并计入 L2。
      for (const a of e.arguments ?? []) collectResolvedProps(a, into, depth + 1, resolveOuter)
      const rets = localFnReturns.get(e.expression.text)
      if (rets) {
        for (const r of rets) collectResolvedProps(r, into, depth + 1, resolveOuter)
      }
    }
  }

  function collectScriptSnippetProps(text: string) {
    if (!/\w+\s*\(/.test(text)) return
    const scriptSf = ts.createSourceFile('inline-script.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    function walkScript(n: ts.Node) {
      if (ts.isCallExpression(n)) {
        const ex = n.expression
        let fnName: string | undefined
        if (ts.isPropertyAccessExpression(ex)) fnName = ex.name.text
        else if (ts.isIdentifier(ex)) fnName = ex.text
        if (fnName && apiNames.has(fnName)) {
          const propNames = callProps.get(fnName) ?? new Set<string>()
          for (const a of n.arguments) collectResolvedProps(a, propNames, 0, false)
          callProps.set(fnName, propNames)
        }
      }
      ts.forEachChild(n, walkScript)
    }
    walkScript(scriptSf)
  }

  function collectObjectProps(obj: ts.ObjectLiteralExpression, into: Set<string>, depth: number, resolveOuter: boolean) {
    for (const prop of obj.properties) {
      if (ts.isSpreadAssignment(prop)) {
        collectResolvedProps(prop.expression, into, depth + 1, resolveOuter)
        continue
      }
      if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
        into.add(prop.name.text)
        collectResolvedProps(prop.initializer, into, depth + 1, resolveOuter)
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        into.add(prop.name.text)
      }
    }
  }

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) return // 纯 import 声明不算 L1 值引用

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      scanScriptStrings(node.text)
      collectScriptSnippetProps(node.text)
    } else if (ts.isTemplateExpression(node)) {
      for (const span of node.templateSpans) scanScriptStrings(span.literal.text)
      scanScriptStrings(node.head.text)
      // 模板插值用占位表达式 `0` 拼回合法脚本源码，再解析对象实参 L2
      let reconstructed = node.head.text
      for (const span of node.templateSpans) reconstructed += '0' + span.literal.text
      collectScriptSnippetProps(reconstructed)
    }

    if (ts.isPropertyAccessExpression(node)) {
      if (!isInsideTypeNode(node)) identifiers.add(node.name.text)
    } else if (ts.isIdentifier(node)) {
      // 排除对象属性 key、类型引用、import specifier 绑定名
      const p = node.parent
      const isPropKey = ts.isPropertyAssignment(p) && p.name === node
      const isBindingProp = ts.isBindingElement(p) && p.propertyName === node
      if (!isPropKey && !isBindingProp && !isInsideTypeNode(node)) {
        identifiers.add(node.text)
      }
    }

    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expr = node.expression
      let fnName: string | undefined
      if (ts.isIdentifier(expr)) {
        if (importMap.has(expr.text)) {
          fnName = importMap.get(expr.text)
        } else if (apiNames.has(expr.text) && !localDecls.has(expr.text)) {
          fnName = expr.text
        }
      } else if (ts.isPropertyAccessExpression(expr)) {
        // `ns.foo(...)`（命名空间导入）或 `cad.foo(...)` 计入目标 API；其它任意对象
        // 的同名方法只有在其名称确为本包导出 API 时才计入，避免 helper.foo 假覆盖。
        if (ts.isIdentifier(expr.expression) && nsImports.has(expr.expression.text)) {
          fnName = expr.name.text
        } else if (ts.isIdentifier(expr.expression) && (expr.expression.text === 'cad' || expr.expression.text === 'mesh')) {
          fnName = expr.name.text
        } else if (apiNames.has(expr.name.text)) {
          fnName = expr.name.text
        }
      }

      if (fnName && apiNames.has(fnName)) {
        const propNames = callProps.get(fnName) ?? new Set<string>()
        for (const arg of node.arguments ?? []) {
          collectResolvedProps(arg, propNames, 0)
        }
        callProps.set(fnName, propNames)
        if (ts.isCallExpression(node)) resolvedCallCache.add(node)
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sf)
  return { identifiers, callProps }
}

// Aggregate coverage from all test files
const apiNames = new Set(manifest.filter((e) => e.kind !== 'type').map((e) => e.name))
const allIdentifiers = new Set<string>()
const allCallProps = new Map<string, Set<string>>()

for (const tf of [...testFiles, ...faiJsFiles]) {
  const cov = parseTestCoverage(tf, apiNames, pkgJson.name)
  for (const id of cov.identifiers) allIdentifiers.add(id)
  for (const [fn, props] of cov.callProps) {
    const existing = allCallProps.get(fn) ?? new Set<string>()
    for (const p of props) existing.add(p)
    allCallProps.set(fn, existing)
  }
}

// ── L1: Function coverage (hard gate) ──
// Only check value exports (functions, ops, classes, consts) — skip types.
const l1Missing: string[] = []
for (const entry of manifest) {
  if (entry.kind === 'type') continue
  if (!allIdentifiers.has(entry.name)) {
    l1Missing.push(entry.name)
  }
}

// ── L2: Parameter coverage (hard gate) ──
// Dual-unit alias pairs (`fooDeg`/`fooRad`, sharing a stem in l2Params) are satisfied
// when either member is exercised: the API's resolveAnglePair reads either alias.
function isParamCovered(param: string, l2Params: string[], props: Set<string>): boolean {
  if (props.has(param)) return true
  const m = /^(.*)(Deg|Rad)$/.exec(param)
  if (m) {
    const other = m[1] + (m[2] === 'Deg' ? 'Rad' : 'Deg')
    if (l2Params.includes(other) && props.has(other)) return true
  }
  return false
}

const l2Missing: Array<{ name: string; missing: string[] }> = []
for (const entry of manifest) {
  if (entry.kind === 'type') continue
  if (!entry.l2Params || entry.l2Params.length === 0) continue

  if (!allIdentifiers.has(entry.name)) continue

  const props = allCallProps.get(entry.name) ?? new Set<string>()
  const missing = entry.l2Params.filter((p) => !isParamCovered(p, entry.l2Params!, props))
  if (missing.length > 0) {
    l2Missing.push({ name: entry.name, missing })
  }
}

// ── Classified exemptions ──
// Every remaining gap must be explicitly classified (category + reason). This
// replaces the legacy anonymous baseline; unclassified gaps always fail.
function classifyL1(name: string): { category: string; reason: string } {
  if (/^[A-Z]/.test(name)) {
    return { category: 'type-or-constant', reason: '类型、错误类或单位/常量导出；运行时由类型测试或消费方类型检查覆盖，不属于行为测试面。' }
  }
  if (/^(ensure|get|set|register|unregister|dispose|is[A-Z].*Registered|build|parse|format|load|export|create|resolve|replace|decode|encode)/.test(name)) {
    return { category: 'internal-bridge', reason: '低层宿主/内核/zip/版本桥接辅助导出，供适配层调用；端到端行为由集成套件覆盖。' }
  }
  return { category: 'advanced-api', reason: '高级或跨包消费 API，由 packages/tests 集成套件与下游仓直接消费，不要求包内单测逐个引用。' }
}

if (generateExemptions) {
  const entries: ExemptionEntry[] = []
  for (const name of [...l1Missing].sort()) {
    const c = classifyL1(name)
    entries.push({ kind: 'l1', name, category: c.category, reason: c.reason })
  }
  for (const { name, missing } of [...l2Missing].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const param of [...missing].sort()) {
      entries.push({
        kind: 'l2',
        name,
        param,
        category: 'optional-option',
        reason: '选项对象中的可选参数；该 API 已至少被一处测试调用（默认路径已覆盖），此选项组合未单独展开。',
      })
    }
  }
  const out: ExemptionFile = { schemaVersion: 1, entries }
  writeFileSync(exemptionsPath, JSON.stringify(out, null, 2) + '\n', 'utf-8')
  console.log(`Exemptions written: ${exemptionsPath}`)
  console.log(`  L1: ${l1Missing.length} classified, L2: ${l2Missing.reduce((s, e) => s + e.missing.length, 0)} option params classified`)
  process.exit(0)
}

// Validate exemption file categories/reasons and filter classified gaps.
let l1New = [...l1Missing]
let l2New = [...l2Missing]
const exemptionProblems: string[] = []
if (exemptions) {
  if (exemptions.schemaVersion !== 1 || !Array.isArray(exemptions.entries)) {
    exemptionProblems.push('E_API_EXEMPTIONS_SCHEMA: expected { schemaVersion: 1, entries: [] }')
  } else {
    for (const e of exemptions.entries) {
      if (!e || !ALLOWED_CATEGORIES.has(e.category) || typeof e.reason !== 'string' || e.reason.trim().length < 8) {
        exemptionProblems.push(`E_API_EXEMPTIONS_INVALID: ${e?.kind}:${e?.name}${e?.param ? `:${e.param}` : ''} needs a known category and concrete reason`)
      }
    }
    const exL1 = new Set(exemptions.entries.filter((e) => e.kind === 'l1').map((e) => e.name))
    const exL2 = new Set(exemptions.entries.filter((e) => e.kind === 'l2').map((e) => `${e.name}:${e.param}`))
    l1New = l1Missing.filter((name) => !exL1.has(name))
    l2New = l2Missing
      .map(({ name, missing }) => ({
        name,
        missing: missing.filter((p) => !exL2.has(`${name}:${p}`)),
      }))
      .filter((e) => e.missing.length > 0)
  }
}

// ── Report ──

const totalL1 = manifest.filter((e) => e.kind !== 'type').length
const totalL2 = manifest.filter((e) => e.l2Params?.length).length

const l2GapParams = l2Missing.reduce((s, e) => s + e.missing.length, 0)
if (l1New.length === 0 && l2New.length === 0 && exemptionProblems.length === 0) {
  console.log('\n✅ API coverage gate passed')
  console.log(`   L1: ${totalL1} exports checked, ${l1Missing.length} classified exemptions`)
  console.log(`   L2: ${totalL2} APIs with params checked, ${l2GapParams} classified option params`)
  reportStaleExemptions()
  process.exit(0)
}

console.error('\n❌ API coverage gate failed')

if (exemptionProblems.length > 0) {
  console.error(`\n  Exemption file problems (${exemptionProblems.length}):`)
  for (const p of exemptionProblems) console.error(`    ${p}`)
}

if (l1New.length > 0) {
  console.error(`\n  L1 — exported APIs not referenced in tests (${l1New.length}):`)
  for (const name of l1New.sort()) {
    console.error(`    ${name}`)
  }
}

if (l2New.length > 0) {
  const missingCount = l2New.reduce((s, e) => s + e.missing.length, 0)
  console.error(`\n  L2 — parameters not covered at call sites (${missingCount}):`)
  for (const { name, missing } of l2New.sort((a, b) => a.name.localeCompare(b.name))) {
    console.error(`    ${name}: missing [${missing.join(', ')}]`)
  }
}

reportStaleExemptions()

process.exit(1)

/** 已闭合的分类豁免条目提示清理（不静默掩盖，也不阻断正确改进）。 */
function reportStaleExemptions(): void {
  if (!exemptions || !Array.isArray(exemptions.entries)) return
  const curL1 = new Set(l1Missing)
  const curL2 = new Set<string>()
  for (const e of l2Missing) for (const p of e.missing) curL2.add(`${e.name}:${p}`)
  const staleL1 = exemptions.entries.filter((e) => e.kind === 'l1' && !curL1.has(e.name)).length
  const staleL2 = exemptions.entries.filter((e) => e.kind === 'l2' && !curL2.has(`${e.name}:${e.param}`)).length
  if (staleL1 || staleL2) {
    console.log(
      `   [exemptions-tighten] ${staleL1} L1 + ${staleL2} L2 classified entries are now closed and can be removed ` +
        '(run with --generate-exemptions to refresh, review diff before committing)',
    )
  }
}
