const part0 = cad.box(40, 40, 20)
part0.addGeneralSurfaceTexture({ profile: 'R', parameter: 'Ra', value: 3.2 })
const textures = cad.pmiGeneralSurfaceTextures(part0)
