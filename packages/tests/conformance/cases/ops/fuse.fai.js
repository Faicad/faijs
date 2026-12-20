const a = cad.box(20, 20, 20)
const b = cad.box(20, 20, 20, { pnt: [10, 0, 0] })
const u = cad.fuse(a, b)
const v = cad.volume(u)
