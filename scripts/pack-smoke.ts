/** Packs the package, installs the file in an empty folder and uses it there: what somebody gets from npm. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { $ } from 'bun'

const root = join(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'madmanscript-pack-'))
const packed = join(folder, 'madmanscript.tgz')
const USE = `import { CodeError, codeOf, lazy, openFile } from 'madmanscript'
import { valuesOf } from 'madmanscript/options'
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
  await $`bun add ${packed}`.cwd(folder).quiet()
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
