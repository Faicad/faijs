const f = cad.profile({ contours: [{ segments: [
    { kind: 'line', x1: 10, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { kind: 'line', x1: 20, y1: 10, x2: 10, y2: 10 },
    { kind: 'line', x1: 10, y1: 10, x2: 10, y2: 0 },
  ] }], plane: 'XZ' })
const p = cad.revolve(f, { axis: [0, 0, 1], axisPoint: [0, 0, 0], angle: DEGREE(180) })
const v = cad.volume(p)
