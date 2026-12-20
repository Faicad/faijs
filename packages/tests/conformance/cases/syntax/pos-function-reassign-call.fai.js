function mk() {
  return cad.box(10, 10, 10)
}
let b = cad.box(1, 1, 1)
b = mk()
const v = cad.volume(b)
