let part0 = cad.box(30 * MM, 30 * MM, 30 * MM, { pnt: [-15 * MM, -15 * MM, -15 * MM] })
let part1 = cad.sphere({ radius:10 * MM, pnt: [0, 0, 0] })
let part2 = cad.subtract(part0, part1)
