const p = cad.box(10, 10, 10)
const q = cad.applyMatrix(p, [
  [1, 0, 0, 10],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
])
const c = cad.bboxCenter(q)
