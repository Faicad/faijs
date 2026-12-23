const b = cad.box(20, 20, 10)
const loop = { segments: [{ kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }] }
const f = cad.sketchOnFace({ contours: [loop], on: b, face: '>Z' })
const a = cad.area(f)
