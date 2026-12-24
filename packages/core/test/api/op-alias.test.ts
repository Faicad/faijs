/**
 * @vitest-environment node
 *
 * Op alias / deprecated-name registries:
 * - formal aliases are supported second spellings of one implementation;
 * - deprecated names are dev-time guidance only and must not overlap aliases.
 */
import { describe, expect, it } from 'vitest'
import { OP_ALIAS, aliasesOf, canonicalOp, isOpAlias } from '../../src/op-alias'
import {
  DEPRECATED_OP_NAMES,
  deprecatedOpInfo,
  isDeprecatedOpName,
} from '../../src/deprecated-op-names'
import { SYMBOL_TABLE } from '../../src/lang/symbol-table'

describe('formal op aliases', () => {
  it('normalizes aliases to canonical names and leaves canonical names unchanged', () => {
    expect(OP_ALIAS).toMatchObject({ cut: 'subtract', fuse: 'union', sketch: 'createSketch' })
    expect(canonicalOp('cut')).toBe('subtract')
    expect(canonicalOp('fuse')).toBe('union')
    expect(canonicalOp('sketch')).toBe('createSketch')
    expect(canonicalOp('subtract')).toBe('subtract')
    expect(canonicalOp('unknownOp')).toBe('unknownOp')
  })

  it('has one-hop targets, known canonical symbols, and no self-aliases', () => {
    for (const [alias, target] of Object.entries(OP_ALIAS)) {
      expect(alias).not.toBe(target)
      expect(isOpAlias(target)).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(SYMBOL_TABLE, target)).toBe(true)
      expect(Object.prototype.hasOwnProperty.call(SYMBOL_TABLE, alias)).toBe(true)
    }
    expect(aliasesOf('subtract')).toEqual(['cut'])
    expect(aliasesOf('union')).toEqual(['fuse'])
    expect(aliasesOf('createSketch')).toEqual(['sketch'])
  })
})

describe('deprecated op names', () => {
  it('points each deprecated name at a live canonical replacement', () => {
    expect(Object.keys(DEPRECATED_OP_NAMES).sort()).toEqual([
      'approximatePoints',
      'interpolateWithTangents',
      'surface',
    ])
    for (const [name, info] of Object.entries(DEPRECATED_OP_NAMES)) {
      expect(isDeprecatedOpName(name)).toBe(true)
      expect(deprecatedOpInfo(name)).toEqual(info)
      expect(Object.prototype.hasOwnProperty.call(OP_ALIAS, name)).toBe(false)
      expect(isDeprecatedOpName(info.replacement)).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(SYMBOL_TABLE, info.replacement)).toBe(true)
    }
    expect(isDeprecatedOpName('box')).toBe(false)
    expect(deprecatedOpInfo('box')).toBeUndefined()
  })
})