const part0 = cad.box(20, 20, 10)
const part1 = cad.box(10, 10, 10, { pnt: [5, 5, 20] })
let asm1 = cad.assembly({ name: 'a1', members: [part0, part1], constraints: [{ type: 'fixed', part: 'part0' }] })
asm1.solve()
