const p = cad.box(10, 10, 10, { pnt: [20, 0, 0] })
const q = cad.circularPattern(p, [0, 0, 1], 4)
const v = cad.volume(q)
