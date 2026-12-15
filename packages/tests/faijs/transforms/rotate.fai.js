let part0 = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [-10 * MM, -10 * MM, -10 * MM] })
part0 = cad.rotate_euler(part0, { angles:[45 * DEGREE,0 * DEGREE,0 * DEGREE] })
part0 = cad.rotate_euler(part0, { angles:[0 * DEGREE,90 * DEGREE,0 * DEGREE], pivot:[0 * MM,0 * MM,10 * MM] })
