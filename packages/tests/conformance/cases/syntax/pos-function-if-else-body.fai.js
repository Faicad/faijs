function pick(n) {
  if (n > 5) {
    return cad.box(20, 20, 20)
  } else {
    return cad.box(5, 5, 5)
  }
}
const b = pick(10)
const v = cad.volume(b)
