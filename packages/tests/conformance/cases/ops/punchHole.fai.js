const plate = cad.box(40, 40, 4)
const loop = { segments: [{ kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }] }
const p = cad.punchHole({ contours: [loop], on: plate, face: '>Z' })
const v = cad.volume(p)
