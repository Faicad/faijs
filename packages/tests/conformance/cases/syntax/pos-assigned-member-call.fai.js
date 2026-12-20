const b = cad.box(20, 20, 20)
const c = b.fillet({ edges: '|Z', radius: 2 })
const v = cad.volume(c)
