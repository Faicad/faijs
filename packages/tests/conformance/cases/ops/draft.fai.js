const p = cad.box(40, 40, 20, { pnt: [0, 0, 0] })
const q = cad.draft(p, { faces: '#Z', angleRad: DEGREE(3) })
const v = cad.volume(q)
