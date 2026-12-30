/** Packs the package, installs the file in an empty folder and uses it there: what somebody gets from npm. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { $ } from 'bun'

const root = join(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'madmanscript-pack-'))
const packed = join(folder, 'madmanscript.tgz')
const USE = `import { CodeError, lazy, openFile } from 'madmanscript'
import { openGraph, type GraphError } from 'madmanscript/graph'
const file = await openFile('export default (n: number) => n + 1', { timeout: 1000, most: 1000 })
// Both entries have to share what they are made of: a lazy field of the one is read by the other.
const files = { a: "export const gives = { n: { type: 'integer' } }\\nexport default () => { if (it.four < 4) throw new Error('no'); return { n: it.four } }" }
const of = async (four: number) => {
  const graph = await openGraph({ nodes: { a: { file: 'a' } }, gives: { n: 'a.n' } }, { files, functions: { it: { four: lazy(() => four) } }, timeout: 1000, most: 1000 })
  return (await graph.run()).value.n
}
const line = await of(3).catch((error: GraphError) => error.faults[0]?.line)
const read = await openFile('export default (', { timeout: 1000, most: 1000 }).catch((error) => error instanceof CodeError)
console.log(await file.make(4), await of(4), line, read)`

try {
  await $`bun pm pack --filename ${packed}`.cwd(root).quiet()
  writeFileSync(join(folder, 'package.json'), '{"name": "try", "private": true}')
  await $`bun add ${packed}`.cwd(folder).quiet()
  writeFileSync(join(folder, 'use.ts'), USE)
  const said = (await $`bun use.ts`.cwd(folder).text()).trim()
  if (said !== '5 4 2 true') throw new Error(`the packed package said ${said}, not 5 4 2 true`)
  const types = readFileSync(join(folder, 'node_modules/madmanscript/dist/index.d.ts'), 'utf8')
  if (/from ['"]psychoscript/.test(types)) throw new Error('the types name the interpreter')
  console.log('madmanscript works from its packed file')
} finally {
  rmSync(folder, { recursive: true, force: true })
}
