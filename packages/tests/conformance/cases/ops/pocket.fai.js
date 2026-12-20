const p = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })
const w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
const q = cad.pocket(p, { profile: w, depth: 3 })
const v = cad.volume(q)
