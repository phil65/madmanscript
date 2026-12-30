/** What a worker costs beside the work itself: `bun examples/graph/cost.ts`. The best of several, on whatever machine. */
import { type Job, openGraph, type Runner, workers } from '../../src/graph.js'
import { here, opener } from '../../src/jobs.js'
import { HOST } from './kinds.js'

const job = (text: string, input: unknown): Job => ({
  text,
  items: [{ input: JSON.stringify(input), seed: '0' }],
  set: {},
  timeout: 5000,
  most: 5_000_000,
})
const start = () => new Worker(new URL('./worker.ts', import.meta.url).href)
const best = async (times: number, work: () => Promise<unknown>) => {
  let [ms, cpu] = [Infinity, Infinity]
  for (let i = 0; i < times; i++) {
    const [begin, before] = [performance.now(), process.cpuUsage()]
    await work()
    const { user, system } = process.cpuUsage(before)
    ms = Math.min(ms, performance.now() - begin)
    cpu = Math.min(cpu, (user + system) / 1000)
  }
  return { ms, cpu }
}
const show = (what: string, { ms, cpu }: { ms: number; cpu: number }) =>
  console.log(`${what.padEnd(54)} ${ms.toFixed(2).padStart(8)} ms ${cpu.toFixed(2).padStart(8)} ms cpu`)

const SAME = 'export default (given) => given'
const house = await Bun.file(new URL('./house.step.ts', import.meta.url)).text()
const HOUSE = { plot: { width: 9, depth: 7, floors: 2 } }
const ended = async (work: (runner: Runner) => Promise<unknown>) => {
  const runner = workers(start, { size: 1 })
  await work(runner)
  runner.close()
}
show('start a worker, first tiny program', await best(6, () => ended((runner) => runner.run(job(SAME, 1)))))
show('start a worker, first house', await best(6, () => ended((runner) => runner.run(job(house, HOUSE)))))

const there = workers(start, { size: 1 })
const own = here(opener(HOST))
for (const [what, runner] of [
  ['here', own],
  ['worker', there],
] as const) {
  show(`${what}: a house`, await best(30, () => runner.run(job(house, HOUSE))))
  for (const kb of [0, 10, 100, 1000]) {
    const data = Array.from({ length: kb * 48 }, (_, i) => 1e9 + i * 12345 + 0.123456789012345).map((n) =>
      n.toString().slice(0, 48),
    )
    const one = job(SAME, data)
    show(
      `${what}: gives back ${(one.items[0]!.input.length / 1000).toFixed(0)} kB`,
      await best(kb > 100 ? 15 : 100, () => runner.run(one)),
    )
  }
}

// Many tiny programs, each in a start of its own or many in one.
const TINY = `const round = (n) => Math.round(n * 1000) / 1000
const leg = (size) => (x, y) => ({ x: round(x), y: round(y), width: size, depth: size })
export const gives = { parts: { type: 'array', items: { type: 'object', properties: {
  x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, depth: { type: 'number' } } } } }
export const input = { size: { type: 'object', properties: { width: { type: 'number' }, depth: { type: 'number' } } } }
export default function table({ size: { width, depth } }, dice) {
  const thick = dice.between('leg', 0.04, 0.08)
  const legs = [[0, 0], [width - thick, 0], [0, depth - thick], [width - thick, depth - thick]].map(([x, y]) => leg(thick)(x, y))
  return { parts: [{ x: 0, y: 0, width, depth }, ...legs] }
}`
const sizes = Array.from({ length: 800 }, (_, i) => ({ width: 1 + (i % 7) / 10, depth: 0.6 + (i % 5) / 10 }))
const tables = await openGraph(
  { nodes: { table: { file: 'table', each: 'size', input: { size: sizes } } }, gives: { parts: 'table.parts' } },
  { files: { table: TINY }, timeout: 5000, most: 2_000_000 },
)
const results = new Set<string>()
for (const [where, options] of [
  ['here', {}],
  ['worker', { runner: there }],
] as const)
  for (const batch of [1, 10, 100, 800]) {
    let starts = 0
    const cost = await best(4, async () => {
      const { value, report } = await tables.run({}, { ...options, batch })
      results.add(JSON.stringify(value))
      starts = report.nodes.table!.starts
    })
    show(`${where}: 800 tiny ones, up to ${batch} a start: ${starts} starts`, cost)
  }
if (results.size !== 1) throw new Error('not the same results')
there.close()
