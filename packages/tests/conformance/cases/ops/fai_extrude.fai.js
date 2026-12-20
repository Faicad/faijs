const p = cad.box(40, 40, 10)
const q = cad.fai_extrude(p, { length: 10 })
const v = cad.volume(q)
