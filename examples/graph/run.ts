/**
 * A street as a graph: `bun examples/graph/run.ts [picture.svg]`. Prints the plan, runs it in this thread and in workers,
 * runs it again with small changes, and shows what a wrong graph says.
 */
import { join } from 'node:path'
import {
  type Graph,
  type GraphError,
  type GraphPlan,
  type GraphRunOptions,
  memoryStore,
  openGraph,
  workers,
} from '../../src/graph.js'
import { HOST } from './kinds.js'

const textOf = (name: string) => Bun.file(join(import.meta.dir, name)).text()
const names = ['layout.step.ts', 'house.step.ts', 'village.step.ts']
const files = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await textOf(name)] as const)))
const plan = JSON.parse(await textOf('village.graph.json')) as GraphPlan
const open = (own: GraphPlan) => openGraph(own, { ...HOST, files, timeout: 5000, most: 2_000_000 })
const graph = await open(plan)

console.log('The plan')
for (const name of graph.order) {
  const { file, each, input = {} } = plan.nodes[name]!
  const from = Object.entries(input).map(([port, value]) => `${port} ← ${(value as { from: string }).from}`)
  console.log(
    `  ${name.padEnd(8)} ${file}${each ? `, once for each ${each}` : ''}\n${' '.repeat(11)}${from.join(', ')}`,
  )
}
for (const one of graph.maybe) console.log(`  only a run can show: ${one}`)

const SIZE = 4
const pool = workers(() => new Worker(new URL('./worker.ts', import.meta.url).href), { size: SIZE })
const STREET = { plots: 24 }

/** Milliseconds, and the processor's: of all threads together. */
async function timed(own: Graph, input: unknown, options: GraphRunOptions) {
  const [start, cpu] = [performance.now(), process.cpuUsage()]
  const { value, report } = await own.run(input, options)
  const { user, system } = process.cpuUsage(cpu)
  return { value: JSON.stringify(value), report, ms: performance.now() - start, cpu: (user + system) / 1000 }
}
type Timed = Awaited<ReturnType<typeof timed>>
const show = (what: string, { report, ms, cpu }: Timed) => {
  const counts = Object.entries(report.nodes).map(([name, { ran, kept }]) => `${name} ${ran}/${ran + kept}`)
  console.log(
    `  ${what.padEnd(30)} ${ms.toFixed(0).padStart(5)} ms ${cpu.toFixed(0).padStart(6)} ms cpu   ran ${counts.join(', ')}`,
  )
}
const same = (what: string, a: Timed, b: Timed) => {
  if (a.value !== b.value) throw new Error(`${what}: not the same result`)
}

console.log('\nWithout a store, the best of 4 each')
const ways: [string, GraphRunOptions][] = [
  ['one after the other', {}],
  [`${SIZE} workers`, { runner: pool }],
]
const all: Timed[][] = ways.map(() => [])
for (let round = 0; round < 4; round++)
  for (const [i, [, options]] of ways.entries()) all[i]!.push(await timed(graph, STREET, options))
const reference = all[0]![0]!
for (const [i, [what]] of ways.entries()) {
  for (const one of all[i]!) same(what, one, reference)
  show(what, all[i]!.toSorted((a, b) => a.ms - b.ms)[0]!)
}
show('  their first run', all[1]![0]!)

console.log('\nWith a store')
const store = memoryStore()
const winter = structuredClone(plan) as GraphPlan & { nodes: { village: { set: Record<string, string> } } }
winter.nodes.village.set.season = 'winter'
const steps: [string, GraphPlan, unknown][] = [
  ['the first time', plan, STREET],
  ['again, unchanged', plan, STREET],
  ['winter', winter, STREET],
  ['north-3 with one floor', plan, { ...STREET, changes: [{ id: 'north-3', floors: 1 }] }],
  ['north-3 left empty', plan, { ...STREET, changes: [{ id: 'north-3', empty: true }] }],
  ['two plots more', plan, { plots: 26 }],
]
for (const [what, own, input] of steps) {
  const opened = own === plan ? graph : await open(own)
  const kept = await timed(opened, input, { runner: pool, store })
  same(what, kept, await timed(opened, input, {}))
  show(what, kept)
}
pool.close()
console.log('  all the same, byte for byte, as when made anew in one thread')

console.log('\nA wrong graph')
const wrong: GraphPlan = {
  nodes: {
    layout: { file: 'layout.step.ts', input: { plots: 300 } },
    house: { file: 'house.step.ts', input: { plot: { from: 'layout.plots' } }, set: { tires: 100 } },
    village: {
      file: 'village.step.ts',
      input: {
        length: { from: 'layout.lenght' },
        bend: 0,
        plots: { from: 'layout.plots' },
        houses: { from: 'layout.plots' },
      },
    },
  },
  gives: { picture: 'village.svg' },
}
console.log(
  (
    await open(wrong).then(
      () => 'nothing is wrong?',
      (error: GraphError) => error.message,
    )
  ).replace(/^/gm, '  '),
)

const path = Bun.argv[2]
if (path) await Bun.write(path, (JSON.parse(reference.value) as { picture: string }).picture)
