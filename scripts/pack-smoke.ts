/** Packs the package, installs the file in an empty folder and uses it there: what somebody gets from npm. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { $ } from 'bun'

const root = join(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'madmanscript-pack-'))
const packed = join(folder, 'madmanscript.tgz')
const USE = `import { openFile } from 'madmanscript'
const file = await openFile('export default (n: number) => n + 1', { timeout: 1000, most: 1000 })
console.log(await file.make(4))`

try {
  await $`bun pm pack --filename ${packed}`.cwd(root).quiet()
  writeFileSync(join(folder, 'package.json'), '{"name": "try", "private": true}')
  await $`bun add ${packed}`.cwd(folder).quiet()
  writeFileSync(join(folder, 'use.ts'), USE)
  const said = (await $`bun use.ts`.cwd(folder).text()).trim()
  if (said !== '5') throw new Error(`the packed package said ${said}, not 5`)
  const types = readFileSync(join(folder, 'node_modules/madmanscript/dist/index.d.ts'), 'utf8')
  if (/from ['"]psychoscript/.test(types)) throw new Error('the types name the interpreter')
  console.log('madmanscript works from its packed file')
} finally {
  rmSync(folder, { recursive: true, force: true })
}
