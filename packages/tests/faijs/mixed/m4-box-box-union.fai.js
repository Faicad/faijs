// M4: all-BREP control — box + box → union (must stay on BREP path, zero change)
let part0 = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [-10 * MM, -10 * MM, -10 * MM] })
let part1 = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, -10 * MM, -10 * MM] })
let part2 = cad.union(part0, part1)
