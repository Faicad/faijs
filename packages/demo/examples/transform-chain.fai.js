let part0 = cad.box(20 * MM, 10 * MM, 5 * MM, { pnt: [-10 * MM, -5 * MM, -2.5 * MM] })
part0 = cad.rotate_euler(part0, { angles:[0 * DEGREE, 0 * DEGREE, 30 * DEGREE] })
part0 = cad.translate(part0, { offset:[5 * MM, 0 * MM, 0 * MM] })
part0 = cad.scale3d(part0, { factor:[1,1,2] })
