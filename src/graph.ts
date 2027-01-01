/**
 * Files joined to a graph (a trial, not in the package). The graph is plain data and is checked as a whole before anything runs.
 * The same file, input, options and seed give the same, so programs run side by side and nothing is made twice.
 */
import { type CodeError } from './code.js'
import { oddKey } from './fields.js'
import type { OpenFile } from './file.js'
import { fits } from './fits.js'
import { type GraphFault, GraphError, runGraph, type GraphResult, type GraphRunOptions } from './flow.js'
import { here, type HostOptions, opener } from './jobs.js'
import { optionFaults } from './options.js'
import { type GraphNode, type GraphPlan, isFrom, needsOf, partsOf } from './plan.js'
import { checked, type Port, type Ports, wrongPorts } from './ports.js'
import { closest, got, isRecord, joined } from './words.js'

export interface GraphOptions extends HostOptions {
  /** The texts by name. */
  files: Readonly<Record<string, string>>
  /** For one run of one file. */
  timeout: number
  most: number
}
export interface Graph {
  readonly input: Ports
  readonly gives: Ports
  /** The nodes, each after those it needs. */
  readonly order: readonly string[]
  /** What the schemas leave open, so that only a run shows it. */
  readonly maybe: readonly string[]
  /** Throws a `GraphError` when a node fails; what doesn't depend on it is made all the same. */
  run(input?: unknown, options?: GraphRunOptions): Promise<GraphResult>
}

const TALKING = ['ask', 'show', 'tools']
const unknown = (what: string, name: string, all: readonly string[]) => {
  const [like] = closest(name, all, 1)
  return `there is no ${what} ${got(name)}; ${like ? `did you mean "${like}"?` : `there is ${joined(all) || 'none'}`}`
}

/** Opens all files and checks how they are joined. Throws a `GraphError` with everything that is wrong. */
export async function openGraph(given: GraphPlan, options: GraphOptions): Promise<Graph> {
  const { timeout, most, ...host } = options
  // Copies: what runs later is what was checked here.
  const [plan, files] = [structuredClone(given), { ...options.files }]
  const faults: GraphFault[] = []
  const maybe: string[] = []
  if (!isRecord(plan) || !isRecord(plan.nodes) || !isRecord(plan.gives))
    throw new GraphError([
      { message: "a graph must be like { nodes: { house: { file: 'house.ts' } }, gives: { house: 'house.house' } }" },
    ])
  const inputs = plan.input ?? {}
  const wrongInput = wrongPorts(inputs, host.kinds ?? {})
  if (wrongInput) throw new GraphError([{ message: `the input of the graph: ${wrongInput.message}` }])

  const open = opener(host)
  const opened = new Map<string, OpenFile>()
  for (const name of new Set(Object.values(plan.nodes).map((node) => (isRecord(node) ? node.file : undefined)))) {
    if (typeof name !== 'string' || !Object.hasOwn(files, name)) continue
    try {
      opened.set(name, await open(files[name]!, { timeout, most }))
    } catch (error) {
      const { message, line } = error as CodeError
      faults.push({ message: `${name}${line === undefined ? '' : `, line ${line}`}: ${message}`, line })
    }
  }

  /** What a reference gives, or what is wrong with it; nothing when that is said elsewhere. */
  const portAt = (from: string): Port | string | undefined => {
    const [name, port] = partsOf(from)
    if (name === 'input')
      return Object.hasOwn(inputs, port) ? inputs[port]! : unknown('input', port, Object.keys(inputs))
    if (!Object.hasOwn(plan.nodes, name)) return unknown('node', name, ['input', ...Object.keys(plan.nodes)])
    const node = plan.nodes[name]!
    const gives = opened.get(node.file)?.gives
    if (!gives) return undefined
    if (!Object.hasOwn(gives, port)) return `${name}: ${unknown('port', port, Object.keys(gives))}`
    return node.each === undefined ? gives[port]! : { type: 'array', items: gives[port]! }
  }

  for (const [name, node] of Object.entries(plan.nodes)) {
    const wrong = (message: string, input?: string) => {
      faults.push({ node: name, ...(input && { input }), message: `${name}${input ? `.${input}` : ''}: ${message}` })
    }
    if (!/^[a-z]\w*$/i.test(name) || name === 'input') wrong('a node needs a word as its name, and not "input"')
    if (!isRecord(node) || typeof node.file !== 'string') {
      wrong(`must be like { file: 'house.ts', input: { plot: { from: 'layout.plot' } } }, got ${got(node)}`)
      continue
    }
    const odd = oddKey(node, ['file', 'set', 'input', 'each', 'by'])
    if (odd) wrong(odd)
    if (!Object.hasOwn(files, node.file)) wrong(unknown('file', node.file, Object.keys(files)))
    const file = opened.get(node.file)
    if (!file) continue
    const talks = TALKING.find((one) => file.globals.includes(one))
    if (talks) wrong(`${node.file} uses ${talks}, but in a graph a file only makes something: give it that as input`)
    if (!file.gives) wrong(`${node.file} doesn't say what it gives: export const gives = { width: { type: 'number' } }`)
    for (const { message } of optionFaults(file.options, node.set ?? {})) wrong(`${node.file} ${message}`)

    const takes = file.input ?? {}
    const given = node.input ?? {}
    if (node.each !== undefined && !Object.hasOwn(given, node.each))
      wrong(`each must be the name of an input that is given a list, got ${got(node.each)}`)
    if (node.by !== undefined && node.each === undefined) wrong('by is only for a node with each')
    for (const [port, value] of Object.entries(given)) {
      if (!Object.hasOwn(takes, port)) {
        wrong(`${node.file} takes no such input; ${unknown('input', port, Object.keys(takes))}`, port)
        continue
      }
      const own = takes[port]!
      const wants: Port = port === node.each ? { type: 'array', items: own } : own
      if (!isFrom(value)) {
        for (const { message } of checked({ [port]: wants }, { [port]: value }, host).faults) wrong(message, port)
        continue
      }
      const from = portAt(value.from)
      if (from === undefined) continue
      if (typeof from === 'string') {
        wrong(from, port)
        continue
      }
      const { fits: how, why } = fits(from, wants)
      if (how === 'no') wrong(`${value.from} doesn't fit: ${why}`, port)
      if (how === 'maybe') maybe.push(`${name}.${port} from ${value.from}: ${why}`)
      if (port === node.each && node.by !== undefined && 'items' in from) {
        const item = from.items as Port
        const by = 'properties' in item ? item.properties[node.by] : undefined
        if (by ? !('type' in by && /^(string|number|integer)$/.test(by.type)) : 'type' in item)
          wrong(`by must be a field of each item with a text or a number, got ${got(node.by)}`, port)
      }
    }
    for (const [port, { optional, default: usual }] of Object.entries(takes))
      if (!Object.hasOwn(given, port) && !optional && usual === undefined)
        wrong(`nothing is given: write a value, or { from: 'node.port' }`, port)
  }

  const gives: Record<string, Port> = {}
  for (const [name, from] of Object.entries(plan.gives)) {
    const port = typeof from === 'string' ? portAt(from) : `must be like "house.walls", got ${got(from)}`
    if (typeof port === 'string') faults.push({ message: `gives.${name}: ${port}` })
    else if (port) gives[name] = port
  }

  const { order, circle } = sorted(plan.nodes)
  if (circle) faults.push({ message: `goes in a circle: ${circle.join(' needs ')}` })
  if (faults.length) throw new GraphError(faults)
  const checkedPlan = {
    plan,
    inputs,
    files,
    opened,
    limits: { timeout, most },
    kinds: host.kinds,
    refuse: host.refuse,
  }
  return {
    input: structuredClone(inputs),
    gives,
    order,
    maybe,
    run: (input, settings) => runGraph(checkedPlan, input, { runner: here(open), ...settings }),
  }
}

/** Each after those it needs, or the first circle there is. */
function sorted(nodes: GraphPlan['nodes']): { order: string[]; circle?: string[] } {
  const order: string[] = []
  const visit = (name: string, path: string[]): string[] | undefined => {
    if (path.includes(name)) return [...path.slice(path.indexOf(name)), name]
    if (order.includes(name) || !Object.hasOwn(nodes, name) || !isRecord(nodes[name])) return undefined
    for (const other of needsOf(nodes[name] as GraphNode)) {
      const circle = visit(other, [...path, name])
      if (circle) return circle
    }
    order.push(name)
    return undefined
  }
  for (const name of Object.keys(nodes)) {
    const circle = visit(name, [])
    if (circle) return { order, circle }
  }
  return { order }
}

export { type Fit, fits } from './fits.js'
export { type GraphFault, GraphError, type GraphReport, type GraphResult, type GraphRunOptions } from './flow.js'
export {
  type Cancel,
  type HostOptions,
  type Job,
  type Runner,
  serveJobs,
  type WorkerLike,
  workers,
  type WorkersOptions,
} from './jobs.js'
export type { From, GraphNode, GraphPlan } from './plan.js'
export { memoryStore, type Store } from './store.js'
