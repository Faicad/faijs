const p = cad.box(10, 10, 10)
const q = cad.rotate_euler(p, { angles: [0, 0, DEGREE(45)] })
const b = cad.bounds3D(q)
