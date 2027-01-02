/** Packs the package, installs the file in an empty folder and uses it there: what somebody gets from npm. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { $ } from 'bun'

const root = join(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'madmanscript-pack-'))
const packed = join(folder, 'madmanscript.tgz')
const sandbox = process.argv.includes('--sandbox')
const USE = `import { CodeError, codeOf, lazy, openFile } from 'madmanscript'
import { valuesOf } from 'madmanscript/options'
import { Pictures, planSheet } from 'madmanscript/pictures'
import { drawCanvas } from 'madmanscript/canvas'
const pictures = new Pictures(drawCanvas)
if (!planSheet([{width: 800, height: 600}]).length || pictures.size) throw Error('cannot plan a sheet')
const limits = { timeout: 1000, most: 1000 }
const file = await openFile('export default (n: number) => n + it.one', { ...limits, functions: { it: { one: lazy(() => 1) } } })
const broken = await openFile('export default (', limits).catch((error) => error instanceof CodeError)
const asking = await openFile("export default async () => (await ask('How many?', { n: { type: 'integer' } })).n", limits)
const run = asking.start(null, { on: (event) => { if (event.type === 'ask') run.answer(event.id, { n: 7 }) } })
const code = codeOf("await ask('Go?'); return Date.now() > 0", { ...limits, clock: true })
const first = code.start()
await first.turn()
const saved = JSON.parse(JSON.stringify(await first.save()))
first.stop()
const next = code.start({ saved, on: e => { if (e.type === 'ask') next.answer(e.id) } })
console.log(await file.make(4), broken, await run.result, typeof valuesOf, await next.result)`
const SAID = '5 true 7 function true'

try {
  await $`bun pm pack --filename ${packed}`.cwd(root).quiet()
  writeFileSync(join(folder, 'package.json'), '{"name": "try", "private": true}')
  if (sandbox) {
    const server = join(folder, 'mcp-sandbox.tgz')
    await $`bun pm pack --filename ${server}`.cwd(join(root, 'packages/mcp-sandbox')).quiet()
    // The packed workspace dependency names the published version. Test the local build throughout.
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({
        private: true,
        dependencies: { madmanscript: 'file:./madmanscript.tgz', 'mcp-sandbox': 'file:./mcp-sandbox.tgz' },
        overrides: { madmanscript: 'file:./madmanscript.tgz' },
      }),
    )
    await $`bun install`.cwd(folder).quiet()
    writeFileSync(
      join(folder, 'server.ts'),
      `
      import { openSandbox } from 'mcp-sandbox'
      import { draw } from 'mcp-sandbox/draw'
      import { planSheet } from 'madmanscript/pictures'
      const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
      const [plan] = planSheet([{width: 1, height: 1}])
      const page = await draw(plan, () => pixel)
      if (!page.bytes.length || !(await openSandbox({})).server()) throw Error('cannot draw or serve')
    `,
    )
    await $`bun server.ts`.cwd(folder)
    console.log('mcp-sandbox draws and opens from its packed file')
  } else await $`bun add ${packed}`.cwd(folder).quiet()
  writeFileSync(join(folder, 'use.mjs'), USE)
  for (const engine of ['bun', 'node']) {
    const said = (await $`${engine} use.mjs`.cwd(folder).text()).trim()
    if (said !== SAID) throw new Error(`in ${engine} the packed package said ${said}, not ${SAID}`)
  }
  const dist = join(folder, 'node_modules/madmanscript/dist')
  for (const file of readdirSync(dist).filter((name) => name.endsWith('.d.ts'))) {
    if (/from ['"]psychoscript/.test(readFileSync(join(dist, file), 'utf8')))
      throw new Error(`${file} names the interpreter`)
  }
  console.log('madmanscript works from its packed file, in Bun and in Node')
} finally {
  rmSync(folder, { recursive: true, force: true })
}
