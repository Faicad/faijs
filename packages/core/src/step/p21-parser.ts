/**
 * ISO 10303-21 (STEP physical file) lexical + entity parser.
 *
 * Pure string processing: no platform imports, no kernel. Usable in the browser,
 * the weapp bundle and Node alike. Higher layers (`parse-step-text.ts`,
 * `extract-step-geometry.ts`) add byte limits, the type index and geometry
 * resolution on top of this scanner.
 *
 * Grammar handled: the `ISO-10303-21; HEADER; ... ENDSEC; DATA; ... ENDSEC;
 * END-ISO-10303-21;` skeleton, `#id = TYPE(params);`, complex instances
 * (`#id = (A(...) B(...));`), aliases (`#id = #other;`), multiple DATA
 * sections, and the full parameter value grammar (string / number / enum /
 * reference / list / typed / omitted).
 *
 * 迁移自 2026-12-13 的 P21 设计：`stepColorParser` 的单行正则假设不沿用——
 * 实体可以跨行，字符串里可以有 `;` 和括号。
 */

/** A parsed STEP parameter value. */
export type StepValue =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number; raw: string }
  | { kind: 'enum'; value: string }
  | { kind: 'ref'; id: number }
  | { kind: 'list'; items: StepValue[] }
  | { kind: 'typed'; name: string; items: StepValue[] }
  | { kind: 'omitted' }

/** One `#id = ...;` instance from the DATA section. */
export interface StepEntity {
  id: number
  /** Entity type in upper case; `COMPLEX` for `(A(..) B(..))`, `ALIAS` for `#a = #b;`. */
  type: string
  params: StepValue[]
  /** Raw source slice, only when `includeRaw` is on. */
  raw?: string
  /** Character offsets in the source text. */
  span?: { start: number; end: number }
}

/** Parse diagnostic. `offset` is a character offset into the decoded text. */
export interface StepDiagnostic {
  code: 'E_STEP_UNSUPPORTED_ENTITY' | 'E_STEP_MISSING_REF' | 'E_STEP_SYNTAX' | 'E_STEP_TOO_LARGE'
  message: string
  entityId?: number
  /** Character offset of a syntax error. */
  offset?: number
}

/** STEP header fields (entities before the first DATA section). */
export interface StepHeader {
  schema?: string
  fileName?: Record<string, string>
  description?: string[]
}

/** Options for the raw P21 scanner. */
export interface P21ParseOptions {
  /** Throw on the first syntax error instead of recovering. Default false. */
  strict?: boolean
  /** Keep each entity's raw source slice. Default false. */
  includeRaw?: boolean
}

/** Scanner output before the type index / byte limits are applied. */
export interface P21ParseResult {
  header: StepHeader
  entities: Map<number, StepEntity>
  diagnostics: StepDiagnostic[]
  /** Number of DATA sections seen (real exports occasionally split them). */
  dataSections: number
}

/** Thrown for fatal parse failures (strict syntax error, oversize input). */
export class StepParseError extends Error {
  /** Machine-readable code, stable across versions. */
  readonly code: 'E_STEP_SYNTAX' | 'E_STEP_TOO_LARGE' | 'E_STEP_BAD_LIMIT'
  /** Character offset in the decoded text, when the failure has one. */
  readonly offset?: number
  /** Input size in bytes; set only for `E_STEP_TOO_LARGE`. */
  readonly bytes?: number
  /** Effective byte limit; set only for `E_STEP_TOO_LARGE`. */
  readonly limit?: number

  constructor(
    code: 'E_STEP_SYNTAX' | 'E_STEP_TOO_LARGE' | 'E_STEP_BAD_LIMIT',
    message: string,
    offset?: number,
    bytes?: number,
    limit?: number,
  ) {
    super(message)
    this.name = 'StepParseError'
    this.code = code
    this.offset = offset
    this.bytes = bytes
    this.limit = limit
  }
}

const IDENT_START = /[A-Za-z_]/
const IDENT_BODY = /[A-Za-z0-9_-]/
const DIGIT = /[0-9]/

/** Case-insensitive keyword test on the remaining text at `pos`. */
function startsWithKeyword(text: string, pos: number, keyword: string): boolean {
  return text.slice(pos, pos + keyword.length).toUpperCase() === keyword
}

/**
 * Decode STEP string escapes.
 *
 * Handles `''` (apostrophe), `\X\hh`, `\X2\hhhh...\X0\`, `\X4\hhhhhhhh...\X0\`
 * and `\S\c`; an unknown backslash sequence is kept verbatim so no content is
 * silently lost. Escapes are decoded only when they are well formed — a broken
 * sequence must not swallow the rest of the string.
 *
 * @param raw - String body between the quotes (quotes excluded).
 * @returns The decoded value.
 */
export function decodeStepString(raw: string): string {
  let out = ''
  let i = 0
  while (i < raw.length) {
    const ch = raw[i]
    if (ch === "'") {
      // `''` is the P21 escape for one apostrophe (the tokenizer keeps the pair
      // intact); a lone quote is kept as-is rather than dropped.
      if (raw[i + 1] === "'") {
        out += "'"
        i += 2
        continue
      }
      out += "'"
      i += 1
      continue
    }
    if (ch !== '\\') {
      out += ch
      i += 1
      continue
    }
    if (raw.startsWith('\\X2\\', i) || raw.startsWith('\\X4\\', i)) {
      const wide = raw.startsWith('\\X2\\', i)
      const bodyStart = i + (wide ? 4 : 4)
      const end = raw.indexOf('\\X0\\', bodyStart)
      const width = wide ? 4 : 8
      if (end > bodyStart && (end - bodyStart) % width === 0) {
        let decoded = ''
        for (let p = bodyStart; p < end; p += width) {
          const cp = Number.parseInt(raw.slice(p, p + width), 16)
          if (Number.isNaN(cp)) {
            decoded = ''
            break
          }
          decoded += String.fromCodePoint(cp)
        }
        if (decoded !== '') {
          out += decoded
          i = end + 4
          continue
        }
      }
      out += ch
      i += 1
      continue
    }
    if (raw.startsWith('\\X\\', i)) {
      const hex = raw.slice(i + 3, i + 5)
      const code = /^[0-9A-Fa-f]{2}$/.test(hex) ? Number.parseInt(hex, 16) : NaN
      if (!Number.isNaN(code)) {
        out += String.fromCharCode(code)
        i += 5
        continue
      }
      out += ch
      i += 1
      continue
    }
    if (raw.startsWith('\\S\\', i)) {
      const code = raw.charCodeAt(i + 3)
      if (!Number.isNaN(code) && i + 3 < raw.length) {
        out += String.fromCharCode(code + 128)
        i += 4
        continue
      }
      out += ch
      i += 1
      continue
    }
    // Unknown escape: keep the backslash and move on (never drop content).
    out += ch
    i += 1
  }
  return out
}

/**
 * Line-oriented scanner over one STEP text.
 *
 * Deliberately tolerant: `parse()` always returns whatever it could read and
 * records diagnostics; callers that want strictness check `diagnostics` or pass
 * `strict: true` to make it throw at the first syntax error.
 */
class P21Scanner {
  private readonly diagnostics: StepDiagnostic[] = []
  private readonly entities = new Map<number, StepEntity>()
  private readonly header: StepHeader = {}
  private dataSections = 0
  private pos = 0

  constructor(
    private readonly text: string,
    private readonly options: P21ParseOptions,
  ) {}

  parse(): P21ParseResult {
    while (this.pos < this.text.length) {
      this.skipTrivia()
      if (this.pos >= this.text.length) break
      if (startsWithKeyword(this.text, this.pos, 'END-ISO-10303-21')) {
        this.consumeTo(';')
        break
      }
      if (startsWithKeyword(this.text, this.pos, 'ISO-10303-21')) {
        this.consumeTo(';')
        continue
      }
      if (startsWithKeyword(this.text, this.pos, 'HEADER')) {
        this.consumeTo(';')
        this.parseHeaderSection()
        continue
      }
      if (startsWithKeyword(this.text, this.pos, 'DATA')) {
        this.dataSections += 1
        this.consumeTo(';')
        continue
      }
      if (startsWithKeyword(this.text, this.pos, 'ENDSEC')) {
        this.consumeTo(';')
        continue
      }
      if (this.text.startsWith('&SCOPE', this.pos)) {
        this.fail('E_STEP_SYNTAX', '&SCOPE/ENDSCOPE scoping is not supported; entities inside are skipped', this.pos)
        this.skipScope()
        continue
      }
      if (this.peek() === '#') {
        this.parseEntity()
        continue
      }
      // Anything else at top level: record once and resync.
      this.fail('E_STEP_SYNTAX', `unexpected token '${this.text.slice(this.pos, this.pos + 16)}' at top level`, this.pos)
      this.resyncToSemicolon()
    }
    return {
      header: this.header,
      entities: this.entities,
      diagnostics: this.diagnostics,
      dataSections: this.dataSections,
    }
  }

  private peek(): string {
    return this.text[this.pos] ?? ''
  }

  private skipTrivia(): void {
    for (;;) {
      const ch = this.text[this.pos]
      if (ch === undefined) return
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f') {
        this.pos += 1
        continue
      }
      if (ch === '/' && this.text[this.pos + 1] === '*') {
        const end = this.text.indexOf('*/', this.pos + 2)
        this.pos = end === -1 ? this.text.length : end + 2
        continue
      }
      return
    }
  }

  /** Consume up to and including the next `;` (naive; used on keywords only). */
  private consumeTo(semicolon: string): void {
    const idx = this.text.indexOf(semicolon, this.pos)
    this.pos = idx === -1 ? this.text.length : idx + 1
  }

  private skipScope(): void {
    const end = this.text.toUpperCase().indexOf('ENDSCOPE', this.pos)
    if (end === -1) {
      this.pos = this.text.length
      return
    }
    this.pos = end
    this.consumeTo(';')
  }

  /**
   * Record a diagnostic, and throw in strict mode.
   *
   * @param code - diagnostic code
   * @param message - human readable message
   * @param offset - character offset in the source
   * @param entityId - owning entity, when known
   */
  private fail(code: StepDiagnostic['code'], message: string, offset?: number, entityId?: number): void {
    if (this.options.strict && code === 'E_STEP_SYNTAX') {
      throw new StepParseError(code, message, offset)
    }
    this.diagnostics.push({ code, message, ...(offset === undefined ? {} : { offset }), ...(entityId === undefined ? {} : { entityId }) })
  }

  private parseHeaderSection(): void {
    for (;;) {
      this.skipTrivia()
      if (this.pos >= this.text.length) return
      if (startsWithKeyword(this.text, this.pos, 'ENDSEC')) {
        this.consumeTo(';')
        return
      }
      if (!IDENT_START.test(this.peek())) {
        this.fail('E_STEP_SYNTAX', `unexpected token in HEADER at offset ${this.pos}`, this.pos)
        this.resyncToSemicolon()
        continue
      }
      const keyword = this.readIdentifier().toUpperCase()
      try {
        const params = this.readParenList()
        this.expect(';')
        this.applyHeader(keyword, params)
      } catch (err) {
        this.fail('E_STEP_SYNTAX', `malformed HEADER entry ${keyword}: ${(err as Error).message}`, this.pos)
        this.resyncToSemicolon()
      }
    }
  }

  private applyHeader(keyword: string, params: StepValue[]): void {
    if (keyword === 'FILE_SCHEMA') {
      const list = params[0]
      const first = list?.kind === 'list' ? list.items[0] : undefined
      if (first?.kind === 'string') this.header.schema = first.value
      return
    }
    if (keyword === 'FILE_DESCRIPTION') {
      const list = params[0]
      if (list?.kind === 'list') {
        this.header.description = list.items.flatMap((v) => (v.kind === 'string' ? [v.value] : []))
      }
      return
    }
    if (keyword === 'FILE_NAME') {
      // Map BY POSITION: `author`/`organization` are lists of strings, so
      // flattening first would shift every later field left.
      const fields = ['name', 'time_stamp', 'author', 'organization', 'preprocessor_version', 'originating_system', 'authorization']
      const mapped: Record<string, string> = {}
      params.forEach((value, i) => {
        const name = fields[i]
        if (!name) return
        if (value.kind === 'string') mapped[name] = value.value
        else if (value.kind === 'list') {
          const parts = value.items.flatMap((v) => (v.kind === 'string' && v.value !== '' ? [v.value] : []))
          if (parts.length > 0) mapped[name] = parts.join(', ')
        }
      })
      this.header.fileName = mapped
    }
  }

  private parseEntity(): void {
    const start = this.pos
    this.expect('#')
    const id = this.readUnsigned()
    this.skipTrivia()
    if (!this.text.startsWith('=', this.pos)) {
      this.fail('E_STEP_SYNTAX', `entity #${id}: expected '='`, this.pos, id)
      this.resyncToSemicolon()
      return
    }
    this.pos += 1
    this.skipTrivia()

    let entity: StepEntity
    try {
      let type: string
      let params: StepValue[]
      if (this.peek() === '(') {
        type = 'COMPLEX'
        params = this.readParenList(true)
      } else if (this.peek() === '#') {
        type = 'ALIAS'
        params = [{ kind: 'ref', id: this.readRefId() }]
      } else {
        type = this.readIdentifier().toUpperCase()
        params = this.readParenList()
      }
      this.skipTrivia()
      this.expect(';')
      entity = { id, type, params, span: { start, end: this.pos } }
    } catch (err) {
      this.fail('E_STEP_SYNTAX', `entity #${id}: ${(err as Error).message}`, this.pos, id)
      this.resyncToSemicolon()
      return
    }

    if (this.entities.has(id)) {
      this.fail('E_STEP_SYNTAX', `duplicate entity id #${id}; the first definition is kept`, start, id)
      return
    }
    if (this.options.includeRaw) entity.raw = this.text.slice(start, this.pos)
    this.entities.set(id, entity)
  }

  /**
   * Read `( v, v, ... )`; an empty list is valid.
   *
   * @param allowAdjacentTyped - Accept whitespace-separated typed items. P21
   *   complex instances are written `( A(..) B(..) C(..) )` with NO commas, so
   *   only that outer list may relax the separator rule.
   */
  private readParenList(allowAdjacentTyped = false): StepValue[] {
    this.skipTrivia()
    this.expect('(')
    const items: StepValue[] = []
    this.skipTrivia()
    if (this.peek() === ')') {
      this.pos += 1
      return items
    }
    for (;;) {
      items.push(this.readValue())
      this.skipTrivia()
      const ch = this.peek()
      if (ch === ',') {
        this.pos += 1
        continue
      }
      if (ch === ')') {
        this.pos += 1
        return items
      }
      if (allowAdjacentTyped && IDENT_START.test(ch)) continue
      throw new Error(`expected ',' or ')' inside a parameter list at offset ${this.pos}`)
    }
  }

  private readValue(): StepValue {
    this.skipTrivia()
    const ch = this.peek()
    if (ch === "'") return { kind: 'string', value: this.readString() }
    if (ch === '#') return { kind: 'ref', id: this.readRefId() }
    if (ch === '(') return { kind: 'list', items: this.readParenList() }
    if (ch === '$' || ch === '*') {
      this.pos += 1
      return { kind: 'omitted' }
    }
    if (ch === '.') return { kind: 'enum', value: this.readEnum() }
    if (ch === '-' || ch === '+' || DIGIT.test(ch) || (ch === '.' && DIGIT.test(this.text[this.pos + 1] ?? ''))) {
      return this.readNumber()
    }
    if (IDENT_START.test(ch)) {
      const name = this.readIdentifier().toUpperCase()
      this.skipTrivia()
      if (this.peek() === '(') {
        return { kind: 'typed', name, items: this.readParenList() }
      }
      // Bare keyword (e.g. `UNSPECIFIED`): keep it as a symbolic value.
      return { kind: 'enum', value: name }
    }
    throw new Error(`unexpected '${ch}' in a parameter value at offset ${this.pos}`)
  }

  /** Read a quoted string including the quotes; `''` becomes a single quote. */
  private readString(): string {
    this.expect("'")
    let body = ''
    for (;;) {
      const ch = this.text[this.pos]
      if (ch === undefined) throw new Error('unterminated string')
      if (ch === "'") {
        if (this.text[this.pos + 1] === "'") {
          body += "''"
          this.pos += 2
          continue
        }
        this.pos += 1
        return decodeStepString(body)
      }
      body += ch
      this.pos += 1
    }
  }

  private readIdentifier(): string {
    const start = this.pos
    if (!IDENT_START.test(this.peek())) {
      throw new Error(`expected an identifier at offset ${this.pos}`)
    }
    this.pos += 1
    while (this.pos < this.text.length && IDENT_BODY.test(this.text[this.pos])) this.pos += 1
    return this.text.slice(start, this.pos)
  }

  private readUnsigned(): number {
    const start = this.pos
    while (this.pos < this.text.length && DIGIT.test(this.text[this.pos])) this.pos += 1
    if (this.pos === start) throw new Error(`expected an integer at offset ${start}`)
    return Number.parseInt(this.text.slice(start, this.pos), 10)
  }

  private readRefId(): number {
    this.expect('#')
    return this.readUnsigned()
  }

  private readEnum(): string {
    this.expect('.')
    const start = this.pos
    while (this.pos < this.text.length && this.text[this.pos] !== '.') this.pos += 1
    if (this.peek() !== '.') throw new Error(`unterminated enumeration at offset ${start}`)
    const value = this.text.slice(start, this.pos)
    this.pos += 1
    return value
  }

  private readNumber(): StepValue {
    const start = this.pos
    if (this.peek() === '-' || this.peek() === '+') this.pos += 1
    while (this.pos < this.text.length && DIGIT.test(this.text[this.pos])) this.pos += 1
    if (this.peek() === '.') {
      this.pos += 1
      while (this.pos < this.text.length && DIGIT.test(this.text[this.pos])) this.pos += 1
    }
    if (this.peek() === 'e' || this.peek() === 'E') {
      this.pos += 1
      if (this.peek() === '-' || this.peek() === '+') this.pos += 1
      while (this.pos < this.text.length && DIGIT.test(this.text[this.pos])) this.pos += 1
    }
    const raw = this.text.slice(start, this.pos)
    const value = Number.parseFloat(raw)
    if (Number.isNaN(value)) throw new Error(`malformed number '${raw}' at offset ${start}`)
    return { kind: 'number', value, raw }
  }

  private expect(ch: string): void {
    this.skipTrivia()
    if (this.text[this.pos] !== ch) {
      throw new Error(`expected '${ch}' at offset ${this.pos}`)
    }
    this.pos += 1
  }

  /** Skip to the next `;` that is outside a string. */
  private resyncToSemicolon(): void {
    for (;;) {
      const ch = this.text[this.pos]
      if (ch === undefined) return
      if (ch === "'") {
        this.pos += 1
        while (this.pos < this.text.length) {
          if (this.text[this.pos] === "'") {
            if (this.text[this.pos + 1] === "'") {
              this.pos += 2
              continue
            }
            this.pos += 1
            break
          }
          this.pos += 1
        }
        continue
      }
      if (ch === ';') {
        this.pos += 1
        return
      }
      this.pos += 1
    }
  }
}

/**
 * Scan a STEP text into raw entities plus diagnostics.
 *
 * @param text - The decoded STEP text.
 * @param options - `strict` (throw on first syntax error) / `includeRaw`.
 * @returns Header fields, the entity table, diagnostics and DATA-section count.
 */
export function parseP21(text: string, options: P21ParseOptions = {}): P21ParseResult {
  return new P21Scanner(text, options).parse()
}
