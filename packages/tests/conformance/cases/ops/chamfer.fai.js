const p = cad.box(40, 40, 20)
const q = cad.chamfer(p, { edges: '|Z', type: 'equal', width: 1 })
const v = cad.volume(q)
