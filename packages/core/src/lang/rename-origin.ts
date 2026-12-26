/**
 * Scope-aware AST variable renaming for `.faijs` sources.
 * Renames the top-level binding `oldName` (declarations and bound references)
 * without touching property names, string literals, or shadowed inner locals.
 */
import { parse as acornParse } from 'acorn'

interface AstNode {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

interface Binding {
  name: string
  occurrences: AstNode[]
}

interface Scope {
  parent: Scope | null
  bindings: Map<string, Binding>
}

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'export', 'extends', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof',
  'new', 'return', 'super', 'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void', 'while',
  'with', 'yield', 'let', 'static', 'enum', 'await', 'implements', 'package', 'protected',
  'interface', 'private', 'public', 'null', 'true', 'false',
])

function assertIdentifier(name: string, label: string): void {
  if (!IDENTIFIER_RE.test(name) || RESERVED.has(name)) {
    throw new Error(`renameOriginInSource: ${label} must be a valid JS identifier (got ${JSON.stringify(name)})`)
  }
}

function isNode(value: unknown): value is AstNode {
  return !!value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string'
}

function childrenOf(node: AstNode): AstNode[] {
  const out: AstNode[] = []
  for (const [key, value] of Object.entries(node)) {
    if (key === 'start' || key === 'end' || key === 'type' || key === 'loc' || key === 'range') continue
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) out.push(item)
    } else if (isNode(value)) {
      out.push(value)
    }
  }
  return out
}

function newScope(parent: Scope | null): Scope {
  return { parent, bindings: new Map() }
}

function bindingInScope(scope: Scope, name: string): Binding {
  let b = scope.bindings.get(name)
  if (!b) {
    b = { name, occurrences: [] }
    scope.bindings.set(name, b)
  }
  return b
}

function resolveBinding(scope: Scope, name: string): Binding | undefined {
  let s: Scope | null = scope
  while (s) {
    const b = s.bindings.get(name)
    if (b) return b
    s = s.parent
  }
  return undefined
}

function collectPatternIdentifiers(pattern: AstNode | null | undefined, scope: Scope, asDecl: boolean): void {
  if (!pattern) return
  if (pattern.type === 'Identifier') {
    const name = pattern.name as string
    if (asDecl) {
      bindingInScope(scope, name).occurrences.push(pattern)
    } else {
      resolveBinding(scope, name)?.occurrences.push(pattern)
    }
    return
  }
  if (pattern.type === 'AssignmentPattern') {
    collectPatternIdentifiers(pattern.left as AstNode, scope, asDecl)
    visit(pattern.right as AstNode, scope)
    return
  }
  if (pattern.type === 'RestElement') {
    collectPatternIdentifiers(pattern.argument as AstNode, scope, asDecl)
    return
  }
  if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements as Array<AstNode | null>) collectPatternIdentifiers(el, scope, asDecl)
    return
  }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties as AstNode[]) {
      if (prop.type === 'RestElement') collectPatternIdentifiers(prop.argument as AstNode, scope, asDecl)
      else collectPatternIdentifiers(prop.value as AstNode, scope, asDecl)
    }
  }
}

function visitFunction(node: AstNode, outer: Scope): void {
  const scope = newScope(outer)
  const params = (node.params as AstNode[] | undefined) ?? []
  for (const p of params) collectPatternIdentifiers(p, scope, true)
  if (node.id && (node.id as AstNode).type === 'Identifier') {
    bindingInScope(outer, (node.id as AstNode).name as string).occurrences.push(node.id as AstNode)
  }
  const body = node.body as AstNode
  if (body.type === 'BlockStatement') {
    for (const stmt of body.body as AstNode[]) visit(stmt, scope)
  } else {
    visit(body, scope)
  }
}

function declareHoisted(body: AstNode[], scope: Scope): void {
  for (const stmt of body) {
    if (stmt.type === 'VariableDeclaration' && stmt.kind === 'var') {
      for (const d of stmt.declarations as AstNode[]) collectPatternIdentifiers(d.id as AstNode, scope, true)
    } else if (stmt.type === 'FunctionDeclaration' && stmt.id) {
      collectPatternIdentifiers(stmt.id as AstNode, scope, true)
    }
  }
}

function visitStatements(body: AstNode[], scope: Scope): void {
  // var/function hoisting within this scope (block-level let/const handled in order).
  declareHoisted(body, scope)
  for (const stmt of body) {
    if (stmt.type === 'VariableDeclaration') {
      const isVar = stmt.kind === 'var'
      // var declarations were already registered during hoisting (avoid double declarations).
      for (const d of stmt.declarations as AstNode[]) {
        if (isVar) {
          // register reference occurrences for declared names again would duplicate; just visit initializer
          collectPatternReferences(d.id as AstNode, scope)
        } else {
          collectPatternIdentifiers(d.id as AstNode, scope, true)
        }
        if (d.init) visit(d.init as AstNode, scope)
      }
      continue
    }
    if (stmt.type === 'FunctionDeclaration') {
      if (stmt.id) collectPatternReferences(stmt.id as AstNode, scope)
      visitFunction(stmt, scope)
      continue
    }
    visit(stmt, scope)
  }
}

function collectPatternReferences(pattern: AstNode | null | undefined, scope: Scope): void {
  if (!pattern) return
  if (pattern.type === 'Identifier') {
    resolveBinding(scope, pattern.name as string)?.occurrences.push(pattern)
    return
  }
  if (pattern.type === 'AssignmentPattern') {
    collectPatternReferences(pattern.left as AstNode, scope)
    visit(pattern.right as AstNode, scope)
    return
  }
  if (pattern.type === 'RestElement') {
    collectPatternReferences(pattern.argument as AstNode, scope)
    return
  }
  if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements as Array<AstNode | null>) collectPatternReferences(el, scope)
    return
  }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties as AstNode[]) {
      if (prop.type === 'RestElement') collectPatternReferences(prop.argument as AstNode, scope)
      else collectPatternReferences(prop.value as AstNode, scope)
    }
  }
}

function visit(node: AstNode | null | undefined, scope: Scope): void {
  if (!node) return
  switch (node.type) {
    case 'Program': {
      visitStatements(node.body as AstNode[], scope)
      return
    }
    case 'BlockStatement': {
      const child = newScope(scope)
      visitStatements(node.body as AstNode[], child)
      return
    }
    case 'VariableDeclaration': {
      for (const d of node.declarations as AstNode[]) {
        collectPatternIdentifiers(d.id as AstNode, scope, true)
        if (d.init) visit(d.init as AstNode, scope)
      }
      return
    }
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression': {
      visitFunction(node, scope)
      return
    }
    case 'Identifier': {
      resolveBinding(scope, node.name as string)?.occurrences.push(node)
      return
    }
    case 'MemberExpression': {
      visit(node.object as AstNode, scope)
      if (node.computed) visit(node.property as AstNode, scope)
      return
    }
    case 'Property': {
      if (node.computed) visit(node.key as AstNode, scope)
      visit(node.value as AstNode, scope)
      return
    }
    case 'MethodDefinition':
    case 'PropertyDefinition': {
      if (node.computed) visit(node.key as AstNode, scope)
      visit(node.value as AstNode | undefined, scope)
      return
    }
    case 'LabeledStatement': {
      visit(node.body as AstNode, scope)
      return
    }
    case 'BreakStatement':
    case 'ContinueStatement': {
      return
    }
    case 'CatchClause': {
      const child = newScope(scope)
      if (node.param) collectPatternIdentifiers(node.param as AstNode, child, true)
      const body = node.body as AstNode
      visitStatements(body.body as AstNode[], child)
      return
    }
    case 'ForStatement':
    case 'ForInStatement':
    case 'ForOfStatement': {
      const child = newScope(scope)
      // Visit declaration/init (declarations in loop header live in child scope).
      const init = node.init ?? node.left
      if (isNode(init as unknown)) visit(init as AstNode, child)
      visit(node.test as AstNode | undefined, child)
      visit(node.update as AstNode | undefined, child)
      visit(node.right as AstNode | undefined, child)
      visit(node.body as AstNode, child)
      return
    }
    case 'Literal':
    case 'TemplateElement':
    case 'ThisExpression':
    case 'Super':
    case 'MetaProperty':
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
      return
    case 'ExportNamedDeclaration': {
      if (node.declaration) visit(node.declaration as AstNode, scope)
      return
    }
    case 'ExportDefaultDeclaration': {
      if (node.declaration) visit(node.declaration as AstNode, scope)
      return
    }
    case 'AssignmentExpression': {
      visit(node.left as AstNode, scope)
      visit(node.right as AstNode, scope)
      return
    }
    default: {
      for (const child of childrenOf(node)) visit(child, scope)
    }
  }
}

/**
 * Renames the top-level variable `oldName` to `newName` in `.faijs` source.
 * Uses acorn AST + lexical scope resolution: only the matching binding's
 * declaration and references change; property names, string literals and
 * shadowed inner variables are preserved.
 * @param source - original script source.
 * @param oldName - top-level variable name to rename (bare identifier, no `var:` prefix).
 * @param newName - replacement identifier.
 * @returns rewritten source.
 */
export function renameOriginInSource(source: string, oldName: string, newName: string): string {
  assertIdentifier(oldName, 'oldName')
  assertIdentifier(newName, 'newName')
  if (oldName === newName) return source
  const program = acornParse(source, { ecmaVersion: 'latest', sourceType: 'module' }) as unknown as AstNode
  const root = newScope(null)
  visit(program, root)
  const binding = root.bindings.get(oldName)
  if (!binding) return source
  const existing = root.bindings.get(newName)
  if (existing && existing !== binding) {
    throw new Error(`renameOriginInSource: "${newName}" is already declared in the same scope`)
  }
  const positions = new Set<number>()
  for (const occ of binding.occurrences) positions.add(occ.start)
  const sorted = [...positions].sort((a, b) => b - a)
  let out = source
  for (const start of sorted) {
    const occ = binding.occurrences.find((o) => o.start === start)!
    out = out.slice(0, start) + newName + out.slice(occ.end)
  }
  return out
}