// M1: user-named scenario — load(stl) + box → union (STL imports to BREP since v0.35.6, so mixed → brep)
let part0 = cad.load({ file: 'cube-10x5x5.stl' })
let part1 = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [-10 * MM, -10 * MM, -10 * MM] })
let part2 = cad.union(part0, part1)
