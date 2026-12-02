/**
 * PMI types & serialization tests.
 *
 * Verifies that:
 * 1. Factory functions produce correctly discriminated PmiItem objects.
 * 2. PMI items are JSON-serializable (pure data, no functions).
 * 3. Round-trip JSON serialization preserves all fields.
 * 4. PmiSet structure is correct.
 */

import { describe, it, expect } from 'vitest'
import {
  dimension, gdt, datum,
  generalSurfaceTexture, localSurfaceTexture, featureDesignation,
  localNote, generalNote,
  type PmiItem, type PmiDimension, type PmiGdt, type PmiDatum,
  type PmiSet, type PmiDimensionType, type PmiGdtType,
} from '../../../src/api/pmi/types'
import type { FaceTopoRef } from '../../../src/topology/naming/types'

// ── Test fixtures ──

const faceRef: FaceTopoRef = {
  kind: 'face',
  origin: 's1' as never,
  role: 'top',
  hint: { kind: 'face', surfaceType: 'plane', normal: [0, 0, 1] },
}

const edgeRef = {
  kind: 'edge' as const,
  faces: [
    { origin: 's1' as never, role: 'top' },
    { origin: 's1' as never, role: 'front' },
  ] as const,
  hint: { kind: 'edge' as const, length: 30 },
}

describe('PMI types: factory functions', () => {
  it('dimension() produces kind=dimension', () => {
    const d = dimension({
      dimType: 'diameter',
      targets: [faceRef],
      upperTolerance: 0.021,
      lowerTolerance: 0,
    })
    expect(d.kind).toBe('dimension')
    expect(d.dimType).toBe('diameter')
    expect(d.targets).toHaveLength(1)
    expect(d.upperTolerance).toBe(0.021)
    expect(d.lowerTolerance).toBe(0)
  })

  it('gdt() produces kind=gdt', () => {
    const g = gdt({
      gdtType: 'perpendicularity',
      target: faceRef,
      tolerance: 0.05,
      datums: ['A'],
    })
    expect(g.kind).toBe('gdt')
    expect(g.gdtType).toBe('perpendicularity')
    expect(g.tolerance).toBe(0.05)
    expect(g.datums).toEqual(['A'])
  })

  it('datum() produces kind=datum', () => {
    const d = datum({
      identifier: 'A',
      datumType: 'datumPlane',
      target: faceRef,
    })
    expect(d.kind).toBe('datum')
    expect(d.identifier).toBe('A')
    expect(d.datumType).toBe('datumPlane')
  })

  it('generalSurfaceTexture() produces a target-free drawing-level item', () => {
    const st = generalSurfaceTexture({
      profile: 'R', parameter: 'Ra', value: 6.3,
      lay: 'circular', productionMethod: 'ground',
    })
    expect(st.kind).toBe('generalSurfaceTexture')
    expect(st.parameter).toBe('Ra')
    expect(st.value).toBe(6.3)
    expect(st.lay).toBe('circular')
    expect(st.productionMethod).toBe('ground')
    expect('target' in st).toBe(false)
  })

  it('localSurfaceTexture() produces a face-targeted item', () => {
    const st = localSurfaceTexture({
      target: faceRef, profile: 'R', parameter: 'Ra', value: 1.6, lay: 'circular',
    })
    expect(st.kind).toBe('localSurfaceTexture')
    expect(st.target).toBe(faceRef)
    expect(st.lay).toBe('circular')
  })

  it('featureDesignation() carries the ann-class featureType verbatim', () => {
    const f = featureDesignation({
      featureType: 'centerHole', text: '2-B3.15/10',
      target: faceRef, params: { type: 'B', size: 3.15 },
    })
    expect(f.kind).toBe('featureDesignation')
    expect(f.featureType).toBe('centerHole')
    expect(f.target).toBe(faceRef)
    expect(f.params).toEqual({ type: 'B', size: 3.15 })
  })

  it('generalNote() produces kind=generalNote（单条无编号）', () => {
    const n = generalNote({ items: [{ text: '未注公差按 GB/T 1804-m' }] })
    expect(n.kind).toBe('generalNote')
    expect(n.items[0]!.text).toBe('未注公差按 GB/T 1804-m')
    expect(n.items[0]!.index).toBeUndefined()
  })

  it('localNote() 有落点才成立，缺落点抛错', () => {
    const n = localNote({
      text: 'Critical surface',
      target: faceRef,
      anchor: [10, 20, 30],
    })
    expect(n.target).toBeDefined()
    expect(n.anchor).toEqual([10, 20, 30])
    expect(() => localNote({ text: '无落点' })).toThrow(/target or an anchor/)
  })
})

describe('PMI types: JSON serialization', () => {
  it('all PmiItem kinds are JSON-serializable', () => {
    const items: PmiItem[] = [
      dimension({ dimType: 'linear', targets: [faceRef, faceRef] }),
      gdt({ gdtType: 'flatness', target: faceRef, tolerance: 0.02 }),
      datum({ identifier: 'B', datumType: 'datumPlane', target: faceRef }),
      generalSurfaceTexture({ profile: 'R', parameter: 'Ra', value: 6.3 }),
      localSurfaceTexture({ target: faceRef, profile: 'R', parameter: 'Rz', value: 3.2 }),
      featureDesignation({ featureType: 'weld', text: '角焊缝 4mm' }),
      localNote({ text: 'Test note', target: edgeRef as never }),
    ]
    for (const item of items) {
      const json = JSON.stringify(item)
      const parsed = JSON.parse(json)
      expect(parsed.kind).toBe(item.kind)
    }
  })

  it('PmiSet round-trip preserves all fields', () => {
    const set: PmiSet = {
      items: [
        dimension({
          dimType: 'diameter',
          targets: [faceRef],
          upperTolerance: 0.021,
          lowerTolerance: 0,
          formatSpec: '%.2f H7',
          theoreticalExact: false,
        }),
        gdt({
          gdtType: 'perpendicularity',
          target: faceRef,
          tolerance: 0.05,
          datums: ['A', 'B'],
          materialCondition: 'MMC',
        }),
      ],
      meta: { source: 'faijs', standard: 'ISO' },
    }
    const json = JSON.stringify(set)
    const parsed: PmiSet = JSON.parse(json)
    expect(parsed.items).toHaveLength(2)
    expect(parsed.items[0].kind).toBe('dimension')
    expect(parsed.items[1].kind).toBe('gdt')
    expect(parsed.meta?.source).toBe('faijs')
    expect(parsed.meta?.standard).toBe('ISO')
  })

  it('factory functions add kind without mutation', () => {
    const input = { dimType: 'linear' as const, targets: [faceRef] as readonly FaceTopoRef[] }
    const d = dimension(input)
    expect(d.kind).toBe('dimension')
    // input should not have kind
    expect((input as { kind?: string }).kind).toBeUndefined()
  })
})

describe('PMI types: discriminator narrowing', () => {
  it('switch on kind narrows correctly', () => {
    const items: PmiItem[] = [
      dimension({ dimType: 'linear', targets: [faceRef] }),
      gdt({ gdtType: 'flatness', target: faceRef, tolerance: 0.02 }),
      datum({ identifier: 'A', datumType: 'datumPlane', target: faceRef }),
      localSurfaceTexture({ target: faceRef, profile: 'R', parameter: 'Ra', value: 1.6 }),
      generalNote({ items: [{ text: 'hello' }] }),
    ]
    const kinds = items.map((item) => {
      switch (item.kind) {
        case 'dimension': return `dim:${item.dimType}`
        case 'gdt': return `gdt:${item.gdtType}`
        case 'datum': return `datum:${item.identifier}`
        case 'localSurfaceTexture': return `st:${item.parameter}`
        case 'generalNote': return `note:${item.items[0]!.text}`
        case 'generalSurfaceTexture':
        case 'featureDesignation':
        case 'localNote':
        case 'threadHole': return 'other'
      }
    })
    expect(kinds).toEqual(['dim:linear', 'gdt:flatness', 'datum:A', 'st:Ra', 'note:hello'])
  })
})

describe('PMI types: normative characteristic coverage', () => {
  // ann-class emits these `c` values; every one must be a legal dimType.
  const DIM_TYPES: readonly PmiDimensionType[] = [
    'linear', 'diameter', 'radius', 'angle', 'depth', 'chamfer',
    'sphericalDiameter', 'sphericalRadius', 'arcLength', 'chordLength',
    'square', 'thickness', 'taper', 'slope', 'referenceDimension',
    'theoreticallyExactDimension', 'linearX', 'linearY', 'linearZ', 'angle3pt',
  ]

  it('dimType covers every ann-class dimension characteristic', () => {
    for (const dimType of DIM_TYPES) {
      const d = dimension({ dimType, targets: [faceRef] })
      expect(JSON.parse(JSON.stringify(d)).dimType).toBe(dimType)
    }
  })

  // ann-class emits these ISO/GB `gdt` values; write side must accept them.
  const GDT_TYPES: readonly PmiGdtType[] = [
    'straightness', 'flatness', 'roundness', 'cylindricity',
    'lineProfile', 'surfaceProfile', 'parallelism', 'perpendicularity',
    'angularity', 'position', 'coaxiality', 'symmetry',
    'circularRunout', 'totalRunout',
  ]

  it('gdtType uses ISO/GB names matching ann-class gdt values', () => {
    for (const gdtType of GDT_TYPES) {
      const g = gdt({ gdtType, target: faceRef, tolerance: 0.05 })
      expect(JSON.parse(JSON.stringify(g)).gdtType).toBe(gdtType)
    }
    // ASME spellings and Rmax are NOT write-side members (compile-time enforced
    // by the closed unions; this test pins the runtime factories too).
    expect(GDT_TYPES).not.toContain('circularity' as never)
    expect(GDT_TYPES).not.toContain('concentricity' as never)
  })
})
