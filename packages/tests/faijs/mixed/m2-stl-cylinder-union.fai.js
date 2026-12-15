// M2: curved BREP triangulation — load(stl) + cylinder → union (mixed)
let part0 = cad.load({ file: 'cube-10x5x5.stl' })
let part1 = cad.cylinder(8 * MM, 20 * MM, { pnt: [0, 0, -10 * MM] })
let part2 = cad.union(part0, part1)
