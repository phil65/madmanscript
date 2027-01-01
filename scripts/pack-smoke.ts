/** Packs the package, installs the file in an empty folder and uses it there: what somebody gets from npm. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { $ } from 'bun'

const root = join(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'madmanscript-pack-'))
const packed = join(folder, 'madmanscript.tgz')
const USE = `import { CodeError, lazy, openFile } from 'madmanscript'
import { valuesOf } from 'madmanscript/options'
const limits = { timeout: 1000, most: 1000 }
const file = await openFile('export default (n: number) => n + it.one', { ...limits, functions: { it: { one: lazy(() => 1) } } })
const broken = await openFile('export default (', limits).catch((error) => error instanceof CodeError)
const asking = await openFile("export default async () => (await ask('How many?', { n: { type: 'integer' } })).n", limits)
const run = asking.start(null, { on: (event) => { if (event.type === 'ask') run.answer(event.id, { n: 7 }) } })
console.log(await file.make(4), broken, await run.result, typeof valuesOf)`
const SAID = '5 true 7 function'

try {
  await $`bun pm pack --filename ${packed}`.cwd(root).quiet()
  writeFileSync(join(folder, 'package.json'), '{"name": "try", "private": true}')
  await $`bun add ${packed}`.cwd(folder).quiet()
  writeFileSync(join(folder, 'use.mjs'), USE)
  for (const engine of ['bun', 'node']) {
    const said = (await $`${engine} use.mjs`.cwd(folder).text()).trim()
    if (said !== SAID) throw new Error(`in ${engine} the packed package said ${said}, not ${SAID}`)
  }
  const types = readFileSync(join(folder, 'node_modules/madmanscript/dist/index.d.ts'), 'utf8')
  if (/from ['"]psychoscript/.test(types)) throw new Error('the types name the interpreter')
  console.log('madmanscript works from its packed file, in Bun and in Node')
} finally {
  rmSync(folder, { recursive: true, force: true })
}
