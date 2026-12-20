const p = cad.box(40, 40, 20)
const { positive, negative } = cad.splitByPlane(p, { point: [0, 0, 10], normal: [0, 0, 1] })
const v1 = cad.volume(positive)
const v2 = cad.volume(negative)
