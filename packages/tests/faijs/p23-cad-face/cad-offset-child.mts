/**
 * Pure-Node child process for the P23 cad.torus / cad.offset / cad.fuse / cad.cut
 * end-to-end check. `cad.offset` deadlocks inside the vitest worker (thread/event
 * loop env issue, see docs/analysis/2026-09-04-p23-cad-face-offset-vitest-hang.md);
 * running the identical script through plain Node + tsx finishes in ~56ms.
 *
 * Output: one JSON line on stdout: {"ok":true,"names":[...]} or {"ok":false,"error":...}.
 */
import { createRuntime, registerOcctBrepEngine } from '../../../core/src/index.ts'
import { createNodePorts } from '../../../core/src/node.ts'
import { asPartName } from '../../../core/src/identity.ts'
import { isShape, hasBrep } from '../../../core/src/shape.ts'

const code = [
  'const p0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
  'const p1 = cad.torus({ majorRadius: 8, minorRadius: 2 })',
  'const p2 = cad.offset(p0, { distance: 1 })',
  'const p3 = cad.fuse(p2, p1)',
  'const p4 = cad.cut(p3, p0)',
].join('\n')

const rt = createRuntime(createNodePorts())
try {
  await registerOcctBrepEngine()
  const res = await rt.execute(code)
  if (res.failedAt !== undefined) {
    console.log(JSON.stringify({ ok: false, error: `failedAt=${String(res.failedAt)}` }))
    process.exitCode = 1
  } else {
    const names: string[] = []
    let ok = true
    for (const name of ['p0', 'p1', 'p2', 'p3', 'p4']) {
      const s = res.outputs.get(asPartName(name)) as Parameters<typeof isShape>[0] | undefined
      if (!s || !isShape(s) || !hasBrep(s)) {
        ok = false
        console.log(JSON.stringify({ ok: false, error: `bad output ${name}` }))
        break
      }
      names.push(name)
    }
    if (ok) console.log(JSON.stringify({ ok: true, names }))
    if (!ok) process.exitCode = 1
  }
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }))
  process.exitCode = 1
} finally {
  rt.dispose()
}