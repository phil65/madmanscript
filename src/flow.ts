/** Runs a graph that was checked: only what is wanted, side by side, and nothing that is in the store. */
import { CodeError } from './code.js'
import type { OpenFile } from './file.js'
import { type Cancel, gate, type Runner } from './jobs.js'
import { type OptionValues, valuesOf } from './options.js'
import { type GraphNode, type GraphPlan, isFrom, partsOf } from './plan.js'
import { checked, type Kinds, type Ports } from './ports.js'
import { hashOf, type Store } from './store.js'
import { got, isRecord } from './words.js'

export interface GraphFault {
  node?: string
  /** The input of the node. */
  input?: string
  /** Its place in the list, from 0. */
  item?: number
  /** Of the file. */
  line?: number | undefined
  message: string
}
export interface GraphReport {
  /** Of the nodes that were needed: how many results were made and how many were in the store, how often a program was started for it, and the milliseconds of that. */
  nodes: Record<string, { ran: number; kept: number; starts: number; ms: number }>
  /** From start to end. */
  ms: number
}
export interface GraphResult {
  value: Record<string, unknown>
  report: GraphReport
}
/** All that is wrong with a graph, or what failed in a run: then `result` has what could be made. */
export class GraphError extends Error {
  constructor(
    readonly faults: readonly GraphFault[],
    readonly result?: GraphResult,
  ) {
    super(faults.map(({ message }) => message).join('\n'))
  }
}

export interface GraphRunOptions {
  seed?: string | number
  /** Which of `gives`; without it all. */
  want?: readonly string[]
  /** Where results are kept. Without one nothing is. */
  store?: Store
  /** Part of what results are kept by: another one when `functions` or `kinds` of the host changed. */
  version?: string
  /** Where programs run: `workers(…)`, or this thread. */
  runner?: Runner
  /** How many items of an `each` one start may make, for small programs; without it one. The results are the same. */
  batch?: number
  signal?: Cancel
}

interface Checked {
  plan: GraphPlan
  inputs: Ports
  files: Readonly<Record<string, string>>
  opened: ReadonlyMap<string, OpenFile>
  limits: { timeout: number; most: number }
  kinds: Kinds | undefined
  refuse: Readonly<Record<string, string>> | undefined
}
type Ported = Record<string, unknown>

export async function runGraph(
  { plan, inputs, files, opened, limits, kinds, refuse }: Checked,
  input: unknown,
  {
    seed = 0,
    want = Object.keys(plan.gives),
    store,
    version = '',
    runner,
    batch = 1,
    signal,
  }: GraphRunOptions & { runner: Runner },
): Promise<GraphResult> {
  const begin = performance.now()
  const { value: own, faults: wrong } = checked(inputs, input ?? {}, { ...(kinds && { kinds }) })
  const odd = want.filter((name) => !Object.hasOwn(plan.gives, name))
  const first = [
    ...wrong.map(({ message }) => ({ message: `the input of the graph: ${message}` })),
    ...odd.map((name) => ({ message: `the graph doesn't give ${got(name)}` })),
  ]
  if (first.length) throw new GraphError(first)
  signal?.throwIfAborted()

  const faults: GraphFault[] = []
  const report: GraphReport = { nodes: {}, ms: 0 }
  const turn = gate(runner.atOnce)
  /** Of a node nothing when it failed, or one that it needs. */
  const made = new Map<string, Promise<Ported | undefined>>()
  const need = (name: string) => {
    if (!made.has(name)) made.set(name, make(name, plan.nodes[name]!))
    return made.get(name)!
  }
  const at = async (from: string): Promise<{ value: unknown } | undefined> => {
    const [name, port] = partsOf(from)
    const all = name === 'input' ? own : await need(name)
    return all && { value: all[port] }
  }

  async function make(name: string, node: GraphNode): Promise<Ported | undefined> {
    const told = { ran: 0, kept: 0, starts: 0, ms: 0 }
    report.nodes[name] = told
    const given: Ported = {}
    const entries = await Promise.all(
      Object.entries(node.input ?? {}).map(async ([port, value]) => {
        const found = isFrom(value) ? await at(value.from) : { value }
        if (found) given[port] = found.value
        return found
      }),
    )
    if (entries.includes(undefined)) return undefined

    const file = opened.get(node.file)!
    const text = files[node.file]!
    // As JSON like all else, which knows only one zero.
    const set = JSON.parse(JSON.stringify(valuesOf(file.options, node.set))) as OptionValues
    const hash = store && (await hashOf(JSON.stringify([version, text, limits.most, refuse])))
    let failed = false
    const fail = (message: string, item?: number, by?: string, line?: number) => {
      failed = true
      const where = `${name}${item === undefined ? '' : `[${item}]`}${by === undefined ? '' : ` (${by})`}`
      const place = line === undefined ? '' : `, ${node.file} line ${line}`
      faults.push({ node: name, ...(item !== undefined && { item }), line, message: `${where}${place}: ${message}` })
    }

    interface Work {
      item: { input: string; seed: string }
      at?: number
      by?: string
      key?: string
      result?: string
    }
    const workFor = async (values: Ported, at?: number): Promise<Work | undefined> => {
      const by = at === undefined || node.by === undefined ? undefined : byOf(values[node.each!], node.by)
      if (by === null) return void fail(`the item has no ${got(node.by)} with a text or a number to go by`, at)
      // Without what the file doesn't declare: it can't see that, so another value there is no reason to run again.
      const cut = checked(file.input ?? {}, values, {})
      const input = JSON.stringify(cut.faults.length ? values : cut.value)
      const item = { input, seed: [seed, name, ...(at === undefined ? [] : [by ?? at])].join('/') }
      const key = store && (await hashOf(JSON.stringify([hash, input, set, item.seed])))
      const result = key && (await store.get(key))
      if (result !== undefined) told.kept++
      return { item, ...(at !== undefined && { at }), ...(by !== undefined && { by }), key, result }
    }
    const run = (work: readonly Work[]): Promise<unknown> =>
      turn(async () => {
        // One that fails is enough: with a list the others mostly fail as well.
        if (failed || signal?.aborted) return true
        const start = performance.now()
        told.starts++
        try {
          const results = await runner.run({ text, set, items: work.map(({ item }) => item), ...limits }, signal)
          results?.forEach((result, i) => (work[i]!.result = result))
          return results
        } catch (error) {
          if (signal?.aborted || work.length > 1) return undefined
          const { at, by } = work[0]!
          fail((error as Error).message, at, by, error instanceof CodeError ? error.line : undefined)
          return true
        } finally {
          told.ms += performance.now() - start
        }
      })
    const all = async (list: readonly Promise<Work | undefined>[]): Promise<(Ported | undefined)[]> => {
      const work = await Promise.all(list)
      const open = work.filter((one) => one !== undefined && one.result === undefined) as Work[]
      const groups = Array.from({ length: Math.ceil(open.length / batch) }, (_, i) =>
        open.slice(i * batch, (i + 1) * batch),
      )
      await Promise.all(
        groups.map(async (group) => {
          if (!(await run(group))) await Promise.all(group.map((one) => run([one])))
          for (const { key, result } of group) {
            if (result === undefined) continue
            told.ran++
            if (key) await store!.set(key, result)
          }
        }),
      )
      return work.map((one) => (one?.result === undefined ? undefined : (JSON.parse(one.result) as Ported)))
    }

    if (node.each === undefined) return (await all([workFor(given)]))[0]
    const { each } = node
    const list = given[each]
    if (!Array.isArray(list)) return void fail(`${each} must be a list, for it runs once for each, got ${got(list)}`)
    const made = await all(list.map((item: unknown, i) => workFor({ ...given, [each]: item }, i)))
    if (made.includes(undefined)) return undefined
    return Object.fromEntries(Object.keys(file.gives!).map((port) => [port, made.map((one) => one![port] ?? null)]))
  }

  const value: Ported = {}
  await Promise.all(
    want.map(async (name) => {
      const found = await at(plan.gives[name]!)
      if (found) value[name] = found.value
    }),
  )
  signal?.throwIfAborted()
  report.ms = performance.now() - begin
  if (faults.length) throw new GraphError(faults, { value, report })
  return { value, report }
}

/** What an item is called, or null when it can't be told. */
function byOf(item: unknown, field: string): string | null {
  const by = isRecord(item) ? item[field] : undefined
  return typeof by === 'string' || typeof by === 'number' ? String(by) : null
}
