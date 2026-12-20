const p = cad.box(10, 10, 10)
const q = cad.place(p, { rotation: [0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)], position: [10, 0, 0] })
const c = cad.bboxCenter(q)
