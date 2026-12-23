const f = cad.profile({ contours: [{ segments: [
    { kind: 'line', x1: -10, y1: -10, x2: 10, y2: -10 },
    { kind: 'line', x1: 10, y1: -10, x2: 10, y2: 10 },
    { kind: 'line', x1: 10, y1: 10, x2: -10, y2: 10 },
    { kind: 'line', x1: -10, y1: 10, x2: -10, y2: -10 },
  ] }] })
const s = cad.thicken(f, 2)
const v = cad.volume(s)
