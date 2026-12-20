const p = cad.box(40, 40, 20)
const { front, back } = cad.fai_split(p, { normal: [0, 0, 1], offset: 10, cutMode: 'plane' })
const v1 = cad.volume(front)
const v2 = cad.volume(back)
