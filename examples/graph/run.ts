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
  type Store,
  workers,
} from '../../src/graph.js'
import { street } from './by-hand.js'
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
const STREET = { plots: 24, changes: [] }

type Run = () => Promise<{ value: unknown; ran: string }>
/** Milliseconds, and the processor's: of all threads together. */
async function timed(run: Run) {
  const [start, cpu] = [performance.now(), process.cpuUsage()]
  const { value, ran } = await run()
  const { user, system } = process.cpuUsage(cpu)
  return { value: JSON.stringify(value), ran, ms: performance.now() - start, cpu: (user + system) / 1000 }
}
type Timed = Awaited<ReturnType<typeof timed>>
const asGraph =
  (own: Graph, input: unknown, options: GraphRunOptions): Run =>
  async () => {
    const { value, report } = await own.run(input, options)
    const counts = Object.entries(report.nodes).map(([name, { ran, kept }]) => `${name} ${ran}/${ran + kept}`)
    return { value, ran: counts.join(', ') }
  }
const byHand =
  (input: unknown, options: { store?: Store; season?: string }): Run =>
  async () => {
    const { value, ran } = await street(input, { files, runner: pool, ...options })
    return { value, ran: `${ran} in all` }
  }
const show = (what: string, { ran, ms, cpu }: Timed) =>
  console.log(`  ${what.padEnd(30)} ${ms.toFixed(0).padStart(5)} ms ${cpu.toFixed(0).padStart(6)} ms cpu   ran ${ran}`)
const same = (what: string, a: Timed, b: Timed) => {
  if (a.value !== b.value) throw new Error(`${what}: not the same result`)
}

console.log('\nWithout a store, the best of 5 each')
const ways: [string, Run][] = [
  ['one after the other', asGraph(graph, STREET, {})],
  [`${SIZE} workers`, asGraph(graph, STREET, { runner: pool })],
  [`${SIZE} workers, 6 houses a start`, asGraph(graph, STREET, { runner: pool, batch: 6 })],
  [`${SIZE} workers, by hand`, byHand(STREET, {})],
]
const all: Timed[][] = ways.map(() => [])
for (let round = 0; round < 5; round++) for (const [i, [, run]] of ways.entries()) all[i]!.push(await timed(run))
const reference = all[0]![0]!
for (const [i, [what]] of ways.entries()) {
  for (const one of all[i]!) same(what, one, reference)
  show(what, all[i]!.toSorted((a, b) => a.ms - b.ms)[0]!)
}
show(`${SIZE} workers, their first run`, all[1]![0]!)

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
  ['two plots more', plan, { ...STREET, plots: 26 }],
]
const other = memoryStore()
for (const [what, own, input] of steps) {
  const opened = own === plan ? graph : await open(own)
  const kept = await timed(asGraph(opened, input, { runner: pool, store }))
  const hand = await timed(
    byHand({ changes: [], ...(input as object) }, { store: other, ...(own === winter && { season: 'winter' }) }),
  )
  const anew = await timed(asGraph(opened, input, {}))
  same(what, kept, anew)
  same(what, hand, anew)
  show(what, kept)
  show('  by hand', hand)
}
pool.close()
console.log('  all the same, byte for byte, as when made anew in one thread')

const lines = async (name: string) => (await textOf(name)).trimEnd().split('\n').length
console.log(`\nLines: ${await lines('village.graph.json')} of JSON, ${await lines('by-hand.ts')} by hand`)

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
