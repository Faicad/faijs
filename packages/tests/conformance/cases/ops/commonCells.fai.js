const a = cad.box(20, 20, 20)
const b = cad.box(20, 20, 20, { pnt: [10, 0, 0] })
const c = cad.box(20, 20, 20, { pnt: [20, 0, 0] })
const overlap = cad.commonCells([a, b, c])
