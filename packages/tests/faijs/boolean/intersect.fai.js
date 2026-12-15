let part0 = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [-10 * MM, -10 * MM, -10 * MM] })
let part1 = cad.sphere({ radius:12 * MM, pnt: [0, 0, 0] })
let part2 = cad.intersect(part0, part1)
